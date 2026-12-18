import { MediaOptions, Storage, defaultMediaTypes } from '.'
import { type ApiEnv, allow, can, may, origin, peopleFor, seesLink, userId, visibleTo, writeOf } from './access'
import { download, webhookNetworks } from './actions'
import { inputs, pickValues, validateServerValues } from './core'
import { Database, isUuid, transaction, uuidv7 } from './db'
import { addEvents } from './events'
import { allows } from './fields'
import { Refusal, type SiteHooks, Write, refusedReport } from './hooks'
import {
  MediaRow,
  Named,
  listMedia,
  mediaFiles,
  nameOf,
  parseMediaQuery,
  personOf,
  toAdminEntry,
  usedBy,
} from './query'
import { mediaSchema } from './schemas'
import { fileTypeFromBuffer, supportedMimeTypes } from 'file-type'
import { DriveManager } from 'flydrive'
import { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { Kysely, sql } from 'kysely'
import { extname } from 'node:path'
import { Readable } from 'node:stream'
import sharp from 'sharp'

// file-type knows files by their content, but an SVG is XML text, known here by an svg root element after any XML
// declaration, comments and doctype. A doctype that declares entities, as XML bombs do, doesn't count. A comment stops
// at its first -->, since one that could run on to a later one would try every way to split a run of them.
const isSvg = (bytes: Buffer) =>
  /^\s*(<\?xml[^>]*\?>\s*)?(<!--(?:(?!-->)[\s\S])*-->\s*|<!DOCTYPE[^>[]*>\s*)*<svg[\s>]/.test(
    bytes.toString('utf8', 0, 4096),
  )

// A file's real type and extension, from its content, never from its name or the type its client sent
const detect = async (bytes: Buffer) =>
  isSvg(bytes) ? { ext: 'svg', mime: 'image/svg+xml' } : await fileTypeFromBuffer(bytes)

// The other extensions some types go by, since file-type gives each type one
const aliases: Record<string, Array<string>> = {
  jpg: ['jpeg', 'jpe', 'jfif'],
  tif: ['tiff'],
  heic: ['heif'],
  mp4: ['m4v'],
  mpg: ['mpeg'],
  ogg: ['oga'],
}

// A name that's safe to show and to download: no folders, no control, invisible or reserved characters, and an
// extension of the file's real type, so a file can't be saved as something it isn't, such as evil.html
function safeName(name: string, ext: string) {
  const extensions = [ext, ...(aliases[ext] ?? [])]
  const clean = (name.split(/[\\/]/).pop() ?? '')
    .replace(/[\p{Cc}\p{Cf}\p{Cs}<>:"|?*]/gu, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '')
  const dot = clean.lastIndexOf('.')
  const extension = clean.slice(dot + 1).toLowerCase()
  const kept = dot > 0 && extensions.includes(extension)
  const stem = [...(kept ? clean.slice(0, dot) : clean)].slice(0, 200).join('')
  return `${stem || 'file'}.${kept ? extension : ext}`
}

// The size an image shows at, after its EXIF rotation, or nulls for other files and images sharp can't read, such as BMP
async function dimensions(bytes: Buffer, mime: string) {
  const metadata = mime.startsWith('image/')
    ? await sharp(bytes)
        .metadata()
        .catch(() => undefined)
    : undefined
  return { width: metadata?.autoOrient.width ?? null, height: metadata?.autoOrient.height ?? null }
}

// Such as 512 KB or 50 MB
const formatSize = (bytes: number) =>
  bytes < 1024 ** 2 ? `${Math.round(bytes / 1024)} KB` : `${Math.round((bytes / 1024 ** 2) * 10) / 10} MB`

// Pictures, video, audio and PDFs open in the browser's own viewers. Anything else a browser could open as a page of the
// site, such as an SVG or XML file, is served in a sandbox that runs no scripts.
const viewable = /^(image\/(?!svg\+xml)|video\/|audio\/|application\/pdf)/

// A media file as the delivery API returns it, with the URL that serves it
export const toMedia = (row: MediaRow, origin: string) => ({
  id: row.id,
  name: row.name,
  mime: row.mime,
  size: row.size,
  width: row.width,
  height: row.height,
  alt: row.alt,
  caption: row.caption,
  url: `${origin}/media/${row.id}/${encodeURIComponent(row.name)}`,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

export const toAdminMedia = (row: MediaRow & Named, origin: string) => ({
  ...toMedia(row, origin),
  createdBy: personOf(row.created_by, row.created_by_name),
})

export type AdminMedia = ReturnType<typeof toAdminMedia>

// A file's name, alt text and caption as they're saved: the name kept to an extension of the type the file was stored
// as, and empty alt text or caption as none
export const detailsOf = (
  row: { path: string },
  values: { name: string; alt?: string | null; caption?: string | null },
) => ({
  name: safeName(values.name, extname(row.path).slice(1)),
  alt: values.alt || null,
  caption: values.caption || null,
})

export interface MediaSaveOptions {
  // Runs on the file as it is, locked, before it's changed, and can throw to stop the save
  guard?: (current: MediaRow) => void
  // Runs in the save's transaction once it's written, such as to claim the proposal it applies
  during?: (trx: Kysely<Database>) => Promise<void>
  // The site's media hooks for the save, who it's by and where it came from
  write?: Write
}

// The media hooks' core check of what beforeSave returns: the details as the media library's form checks them
export const checkDetails = async (values: Record<string, any>) => {
  const picked = pickValues(mediaSchema, values, inputs)
  return { values: picked, report: await validateServerValues(mediaSchema, picked, inputs) }
}

const detailValues = (row: { name: string; alt: string | null; caption: string | null }) => ({
  name: row.name,
  alt: row.alt,
  caption: row.caption,
})

// Saves a file's checked name, alt text and caption, as the media library's details do, with the event automations
// take, keeping any of the three that values leaves out. Files have no drafts, so the change shows on the site at once.
// With a write, the media hooks run around it, and a refusal throws a Refusal.
export async function saveMediaDetails(
  db: Kysely<Database>,
  id: string,
  values: Partial<{ name: string; alt: string | null; caption: string | null }>,
  origin: string,
  { guard, during, write }: MediaSaveOptions = {},
) {
  try {
    // Inside the transaction of a write whose before hook makes this one through sorlo, as a savepoint
    const saved = await transaction(db, async (trx) => {
      const row = await trx
        .selectFrom('media')
        .selectAll()
        .select(nameOf('created_by', 'media'))
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst()
      if (!row) throw new HTTPException(404)
      guard?.(row)
      let merged = { ...detailValues(row), ...values }
      const original = detailValues(row)
      if (write) {
        const base = { operation: 'update' as const, values: merged, original, entry: toAdminMedia(row, origin) }
        const saving = await write.before('media', undefined, 'beforeSave', base, {
          check: checkDetails,
          id: row.id,
          trx,
        })
        if (saving.refused) throw new Refusal(refusedReport(saving.refused))
        merged = saving.values as typeof merged
      }
      const updated = await trx
        .updateTable('media')
        .set({ ...detailsOf(row, merged), updated_at: sql`now()` })
        .where('id', '=', row.id)
        .returningAll()
        .returning(nameOf('created_by', 'media'))
        .executeTakeFirstOrThrow()
      await addEvents(trx, 'media.updated', [{ media: toAdminMedia(updated, origin) }])
      await during?.(trx)
      const after = { operation: 'update' as const, values: detailValues(updated), original }
      write?.after('media', undefined, 'afterSave', { ...after, entry: toAdminMedia(updated, origin) })
      return updated
    })
    await write?.flush()
    return saved
  } finally {
    write?.drop()
  }
}

// An image as a model takes it: turned upright and scaled to fit 512 pixels, with an SVG drawn at that size, as a PNG
// where something in it is transparent and otherwise a JPEG, which is far smaller, an alpha channel that's opaque
// throughout included. An animated image gives its first frame.
export async function preview(bytes: Buffer, mime: string) {
  const { width, height, hasAlpha } = await sharp(bytes).metadata()
  // An SVG's size is at 72 dots an inch, so it's drawn at the density that makes it 512 pixels
  const density =
    mime === 'image/svg+xml' && width && height ? Math.min(2400, (72 * 512) / Math.max(width, height)) : undefined
  const image = sharp(bytes, { density }).autoOrient().resize(512, 512, { fit: 'inside', withoutEnlargement: true })
  const drawn = hasAlpha ? await image.png().toBuffer() : undefined
  const transparent = !!drawn && !(await sharp(drawn).stats()).isOpaque
  const data = transparent ? drawn! : await (drawn ? sharp(drawn) : image).jpeg({ quality: 80 }).toBuffer()
  return { data: data.toString('base64'), mimeType: transparent ? 'image/png' : 'image/jpeg' }
}

// A library image's preview, or undefined when it can't be read, such as a BMP, which view_media and the files attached
// to a message to the assistant both show the model
export async function imageOf(drive: DriveManager<Storage['services']>, row: Pick<MediaRow, 'disk' | 'path' | 'mime'>) {
  return imageFrom(
    Buffer.from(
      await drive
        .use(row.disk)
        .getBytes(row.path)
        .catch(() => new Uint8Array()),
    ),
    row.mime,
  )
}

// The same from a file's bytes, or nothing for bytes that aren't an image
export async function imageFrom(bytes: Buffer, mime: string) {
  try {
    return await preview(bytes, mime)
  } catch {
    return undefined
  }
}

export async function findMedia(db: Kysely<Database>, id: string) {
  const row = isUuid(id) ? await mediaFiles(db).selectAll().where('id', '=', id).executeTakeFirst() : undefined
  if (!row) throw new HTTPException(404)
  return row
}

// A failed upload, as core's report for a field named file
const rejected = (message: string, field = 'file') => ({
  isValid: false,
  fields: { [field]: { isValid: false, messages: [message] } },
})

// A file's details from its content, as an upload and sorlo import store it, or why it can't be stored: a type the
// content can't show, or one the media library doesn't take
export async function checkFile(bytes: Buffer, name: string, types: Array<string>) {
  const type = await detect(bytes)
  if (!type) return { problem: "This file's type can't be told from its content, so it can't be uploaded." }
  if (!allows(types, type.mime)) {
    return { problem: `${type.ext.toUpperCase()} files can't be uploaded. Allowed: ${types.join(', ')}.` }
  }
  return {
    file: {
      ext: type.ext,
      name: safeName(name, type.ext),
      mime: type.mime,
      size: bytes.length,
      ...(await dimensions(bytes, type.mime)),
    },
  }
}

// The media library's admin API, whose routes createApp signs in, and the public route that serves its files
// The media library. Without storage, as on a site with no disks, its files' details can still be read.
export function mediaRoutes(
  storage: Storage | undefined,
  {
    types = defaultMediaTypes,
    // shortcut: each upload is held in memory while it's checked, stream uploads to the disk when limits outgrow memory
    maxFileSize = 50 * 1024 ** 2,
    cacheControl = 'public, max-age=3600',
  }: MediaOptions = {},
  // The site's hooks, which uploads and changes to files' details run
  hooks?: SiteHooks,
  // Whether an upload from a URL may fetch from an address, as webhooks may connect to it
  reaches: (address: string) => boolean = webhookNetworks(),
) {
  // A type the content can't show would turn away every upload of it
  const unknown = types.filter((type) => ![...supportedMimeTypes, 'image/svg+xml'].some((mime) => allows([type], mime)))
  if (unknown.length) {
    throw new Error(
      `media.types in sorlo.config.ts has ${unknown.join(', ')}, which can't be told from a file's content.`,
    )
  }

  const app = new Hono<ApiEnv>()
  // A file as a request reads it, with who uploaded it for those who can see people
  const shown = (c: Context<ApiEnv>, row: MediaRow & Named) => peopleFor(c, toAdminMedia(row, origin(c)))

  // Anyone who reads entries looks up the files they use, by id, as with() gives them anyway and their files are
  // public. Listing and searching the library is the media library's own Read.
  const looksUp = (c: Context<ApiEnv>) => may(c.var.principal, 'media.read') || may(c.var.principal, 'entries.read')

  app.get('/v1/media', async (c) => {
    const query = parseMediaQuery(c.req.query(), c.var.queries.maxPerPage)
    const [group] = query.where
    const condition = group?.length === 1 ? group[0] : undefined
    const byIds =
      query.where.length === 1 &&
      !!condition &&
      'field' in condition &&
      condition.field === 'id' &&
      condition.op === 'in'
    if (!(byIds && looksUp(c))) can(c, 'media.read')
    const { data, pagination } = await listMedia(c.var.db, query)
    return c.json({ data: data.map((row) => shown(c, row)), pagination })
  })

  app.get('/v1/media/:id', async (c) => {
    if (!looksUp(c)) can(c, 'media.read')
    return c.json({ data: shown(c, await findMedia(c.var.db, c.req.param('id'))) })
  })

  if (!storage) return app
  const drive = new DriveManager(storage)
  const tooLarge = `The file must be at most ${formatSize(maxFileSize)}.`

  // The file a request sends: one in the multipart field "file", or with JSON, { url, name }, one the CMS fetches from a
  // URL on a network webhooks may reach, named name or as the URL ends. Its name and type come from the client, so
  // it's checked by its content.
  const sent = async (c: Context<ApiEnv>) => {
    if (c.req.header('content-type')?.includes('json')) {
      const { url, name } = (await c.req.json().catch(() => null)) ?? {}
      if (typeof url !== 'string' || !URL.canParse(url)) return { problem: 'Give the URL of a file.', field: 'url' }
      if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
        return { problem: 'A name must be text.', field: 'name' }
      }
      try {
        const fetched = await download(new URL(url), { reaches, maxBytes: maxFileSize })
        const last = decodeURIComponent(fetched.url.pathname.split('/').pop() || '') || 'file'
        return { bytes: fetched.bytes, name: (name as string | undefined)?.trim() || last }
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        return { problem: `The file couldn't be fetched: ${why}`, field: 'url' }
      }
    }
    const { file } = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>)
    if (!(file instanceof File)) return { problem: 'Choose a file to upload.' }
    if (file.size > maxFileSize) return { problem: tooLarge }
    return { bytes: Buffer.from(await file.arrayBuffer()), name: file.name }
  }

  app.post(
    '/v1/media',
    allow('media.upload'),
    // The multipart boundaries and headers come on top of the file
    bodyLimit({ maxSize: maxFileSize + 64 * 1024, onError: (c) => c.json(rejected(tooLarge), 422) }),
    async (c) => {
      const file = await sent(c)
      if (!file.bytes) return c.json(rejected(file.problem!, file.field), 422)
      const { bytes } = file
      const checked = await checkFile(bytes, file.name, types)
      if (!checked.file) return c.json(rejected(checked.problem, file.field), 422)
      const { ext, ...details } = checked.file

      // The key comes from the ID and the real type, so the file's name never reaches the disk
      const id = uuidv7()
      const disk = String(storage.default)
      const path = `${id}.${ext}`

      const write = writeOf(hooks, c)
      const base = { operation: 'create' as const, original: null, entry: null }

      // A file that can't be stored rolls its row back, and a refusal what the hooks wrote through sorlo
      const row = await transaction(c.var.db, async (trx) => {
        // The media hooks get its name, alt text and caption, which an upload leaves empty
        const values = { name: details.name, alt: null, caption: null }
        const saving = await write.before(
          'media',
          undefined,
          'beforeSave',
          { ...base, values },
          { check: checkDetails, trx },
        )
        if (saving.refused) throw new Refusal(refusedReport(saving.refused))
        const row = await trx
          .insertInto('media')
          .values({
            id,
            disk,
            path,
            ...details,
            ...detailsOf({ path }, saving.values as any),
            created_by: userId(c),
          })
          .returningAll()
          .returning(nameOf('created_by', 'media'))
          .executeTakeFirstOrThrow()
        await addEvents(trx, 'media.created', [{ media: toAdminMedia(row, origin(c)) }])
        await drive.use(disk).put(path, bytes)
        return row
      })
      write.after('media', undefined, 'afterSave', {
        ...base,
        values: detailValues(row),
        entry: toAdminMedia(row, origin(c)),
      })
      await write.flush()

      return c.json({ data: shown(c, row), ...write.reply }, 201)
    },
  )

  // Changes the name, alt text and caption. The name keeps an extension of the type the file was stored as.
  // Only the details sent change, so a change to the others meanwhile stands.
  app.put('/v1/media/:id', allow('media.update'), async (c) => {
    const row = await findMedia(c.var.db, c.req.param('id'))
    const body = await c.req.json().catch(() => ({}))
    const sent: Record<string, unknown> = typeof body === 'object' && body !== null && !Array.isArray(body) ? body : {}
    const values = pickValues(mediaSchema, { ...detailValues(row), ...sent }, inputs)
    const report = await validateServerValues(mediaSchema, values, inputs)
    if (!report.isValid) return c.json(report, 422)

    const write = writeOf(hooks, c)
    const changes = Object.fromEntries(Object.entries(values).filter(([name]) => Object.hasOwn(sent, name)))
    const updated = await saveMediaDetails(c.var.db, row.id, changes, origin(c), { write })
    return c.json({ data: shown(c, updated), ...write.reply })
  })

  // The entries that link to the file, of the types whose drafts the request may read, through fields it can see
  app.get('/v1/media/:id/used-by', allow('entries.drafts'), async (c) => {
    const row = await findMedia(c.var.db, c.req.param('id'))
    const { principal, queries } = c.var
    const rows = (await usedBy(c.var.db, row.id)).flatMap((row) => {
      const type = queries.types.get(row.type)
      // An entry of a removed type has no fields to rule, so it shows as it did before field rules
      const sees =
        may(principal, 'entries.drafts', row.type) &&
        (!type || row.link_fields.some((id) => seesLink(principal, type, id)))
      return sees ? [peopleFor(c, visibleTo(principal, type, toAdminEntry(row)))] : []
    })
    return c.json({ data: rows })
  })

  // Deletes the file with its row. A file that can't be deleted keeps its row, so deleting it can be tried again.
  // shortcut: a save that links the file while it's being deleted can slip past the check, lock it when that matters
  // shortcut: only drafts' links count, so a live copy can keep one its draft has dropped, which with() then leaves out;
  // record live copies' links in entry_relations too when that matters
  app.delete('/v1/media/:id', allow('media.delete'), async (c) => {
    const row = await findMedia(c.var.db, c.req.param('id'))
    const users = (await usedBy(c.var.db, row.id)).length
    if (users) {
      const message = `${users === 1 ? 'An entry links' : `${users} entries link`} to this file. Remove the links before deleting it.`
      throw new HTTPException(409, { message })
    }
    await transaction(c.var.db, async (trx) => {
      await trx.deleteFrom('media').where('id', '=', row.id).execute()
      await addEvents(trx, 'media.deleted', [{ media: toAdminMedia(row, origin(c)) }])
      await drive.use(row.disk).delete(row.path)
    })
    return c.body(null, 204)
  })

  // A file, public so pages can show it. It's found by its ID, so the URL can't name a path on the disk, and any name
  // after the ID serves it.
  app.get('/media/:id/:name', async (c) => {
    const row = await findMedia(c.var.db, c.req.param('id'))
    const disk = drive.use(row.disk)
    if (!(await disk.exists(row.path))) throw new HTTPException(404)

    // Downloads take the file's safe name, not the URL's, which a link could end in evil.html
    const filename = encodeURIComponent(row.name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)
    const headers: Record<string, string> = {
      'content-type': row.mime,
      'accept-ranges': 'bytes',
      'cache-control': cacheControl,
      // Browsers take the file as the type its content was checked as
      'x-content-type-options': 'nosniff',
      'content-disposition': `inline; filename*=UTF-8''${filename}`,
    }
    if (!viewable.test(row.mime)) {
      headers['content-security-policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    }

    // One range of bytes, which video and audio players ask for to seek, and Safari needs to play video at all
    const [, first, last] = c.req.header('range')?.match(/^bytes=(\d*)-(\d*)$/) ?? []
    const range = first || last
    const start = !range ? 0 : first ? Number(first) : Math.max(0, row.size - Number(last))
    const end = first && last ? Math.min(Number(last), row.size - 1) : row.size - 1
    if (start > end) return c.body(null, 416, { 'content-range': `bytes */${row.size}` })
    if (range) headers['content-range'] = `bytes ${start}-${end}/${row.size}`
    headers['content-length'] = String(end - start + 1)

    // HEAD replies with GET's headers and drops the body, which would leave a file open
    const status = range ? 206 : 200
    if (c.req.method === 'HEAD') return c.body(null, status, headers)
    const stream = await disk.getStream(row.path, range ? { range: { start, end } } : {})
    return c.body(Readable.toWeb(stream) as ReadableStream, status, headers)
  })

  return app
}
