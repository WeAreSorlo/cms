import type { VersionOptions } from '.'
import type { Cms } from './client'
import type { ContentMigrationFile } from './content'
import { flattenValidationReport } from './core'
import { Database, uuidv7 } from './db'
import { entrySaver } from './entries'
import { expandedType } from './fields'
import { FormRow, FormValues } from './forms'
import { linesOf } from './hooks'
import { EntryRow, toAdminEntry, withStatus } from './query'
import { formsOf } from './relations'
import { TypeSaver, migrationFor } from './typeEditor'
import type { ContentType } from './types'
import type { ValidationReport } from '@sorlo/forms'
import { type EditedEntry, SorloError, type Warnings } from '@sorlo/sdk'
import { HTTPException } from 'hono/http-exception'
import { Insertable, Kysely, Selectable, sql } from 'kysely'
import { isDeepStrictEqual } from 'node:util'

// The changes the assistant proposes in a chat, which the person applies, saving drafts as themselves, or applies and
// publishes, or skips. They live in a table of their own, since a chat's messages are only ever
// added to, and what became of them reaches the model with the person's next message.

export type ProposalRow = Selectable<Database['proposals']>

// What an entry proposal sets: a new entry's values and parent, or only the top-level fields a change sets, with a
// page's parent when it moves it
export interface EntryChange {
  values: Record<string, any>
  parentId?: string | null
  // For a new entry of a type proposed in the same chat, that type's id, so it goes into that type alone
  typeId?: string
}

// What the chat shows beside a proposal: what it changes is called, an entry's title as it stands, a form's label, a
// file's name or a type's label, and for an entry that exists, its status, since publishing makes all of its draft live,
// and for an image, where it's served. For a content type, how many entries it has, which its migration changes, and
// that migration: what it will say, or once applied, the file written, or none.
interface Shown {
  title?: string | null
  entryStatus?: 'draft' | 'published' | 'changed'
  image?: string | null
  entries?: number
  migration?: { file: string | null; notes: Array<string> } | null
}

// A proposal as the chat shows it, with the proposed forms an entry names, which applying it makes first
export const toProposal = (row: ProposalRow, needs: Array<string> = [], shown: Shown = {}) => ({
  id: row.id,
  kind: row.kind,
  targetId: row.target_id,
  isNew: row.is_new,
  type: row.type,
  before: row.before,
  after: row.after,
  status: row.status,
  version: row.version,
  published: row.published,
  needs,
  ...shown,
})
export type Proposal = ReturnType<typeof toProposal>

// When what a proposal changes has changed since it was proposed, so applying it would overwrite a newer edit
export class Stale extends Error {}
const staleMessage =
  'Not applied: what it changes has been changed since it was proposed. Ask the assistant for a fresh proposal.'
const goneMessage = 'Not applied: what it changes has been deleted since it was proposed.'

// Whether an entry's current values and parent still hold what a change found, for every field it sets and a page's
// parent when it moves it, so applying it can't overwrite an edit made since
export const unchanged = (current: Pick<EntryRow, 'values' | 'parent_id'>, before: EntryChange, after: EntryChange) =>
  Object.keys(after.values).every((name) => isDeepStrictEqual(current.values[name], before.values[name])) &&
  (!Object.hasOwn(after, 'parentId') || current.parent_id === before.parentId)

// What an entry change saves: a new entry as proposed, or the fields it sets on the entry as it is now
export const changedEntry = (after: EntryChange, current?: Pick<EntryRow, 'values' | 'parent_id'>) =>
  current
    ? {
        values: { ...current.values, ...after.values },
        parentId: Object.hasOwn(after, 'parentId') ? after.parentId! : current.parent_id,
      }
    : { values: after.values, parentId: after.parentId ?? null }

export const sameForm = (form: Pick<FormRow, 'name' | 'label' | 'fields'>, values: FormValues) =>
  isDeepStrictEqual({ name: form.name, label: form.label, fields: form.fields }, values)

// A file's name, alt text or caption that a proposal changes, as none when empty
export type MediaChange = Partial<Record<'name' | 'alt' | 'caption', string | null>>

// Whether a file still holds what a change found, for every detail it sets
export const sameMedia = (current: MediaChange, before: MediaChange, after: MediaChange) =>
  (Object.keys(after) as Array<keyof MediaChange>).every((name) => (current[name] ?? null) === (before[name] ?? null))

// How applying lands: as a draft, or published, for which a form opens, through the SDK as the person applying, linked to
// the chat
export interface ApplyOptions {
  publish?: boolean
  cms: Cms
  // Whether the person's roles let them change content types, which Apply writes through the type editor itself
  typeEditor?: boolean
}

// An entry as the SDK reads it, as the proposals' checks read a row
const rowOf = (entry: EditedEntry) => ({ values: entry.values as Record<string, any>, parent_id: entry.parentId })

// The proposal of the new type an entry proposal was made for, by the type's id it carries
const typeProposalOf = (rows: Array<ProposalRow>, row: ProposalRow) => {
  const typeId = row.kind === 'entry' && (row.after as EntryChange).typeId
  return typeId ? rows.find((each) => each.kind === 'type' && each.target_id === typeId) : undefined
}

// What each pending entry proposal needs applied first, by proposal: the new type it was made for, while that waits,
// and the pending form proposals it names in its form fields
function needsOf(rows: Array<ProposalRow>, types: Map<string, ContentType>, editor?: TypeSaver) {
  const forms = rows.filter((row) => row.kind === 'form' && row.is_new && row.status === 'pending')
  return (row: ProposalRow) => {
    if (row.kind !== 'entry' || row.status !== 'pending') return []
    const proposed = typeProposalOf(rows, row)
    const waiting = proposed?.status === 'pending' ? proposed : undefined
    const type = waiting ? expandedType(waiting.after as ContentType, editor?.groups.values()) : types.get(row.type!)
    const named = type && forms.length ? formsOf(type, row.after.values ?? {}) : []
    const made = forms.filter((form) => named.includes(form.target_id)).map((form) => form.id)
    return [...(waiting ? [waiting.id] : []), ...made]
  }
}

// A core report's messages a line each, by path, such as values.slug: Another entry here already uses this slug.
export const messagesOf = (report: ValidationReport, prefix = '') =>
  Object.entries(flattenValidationReport(report).messages)
    .flatMap(([path, messages]) => messages.map((message) => `${prefix}${path}: ${message}`))
    .join('\n')

// A chat's proposals, and applying and skipping them, as its person
export function proposals(
  db: Kysely<Database>,
  types: Map<string, ContentType>,
  migrations: () => Promise<Record<string, ContentMigrationFile>>,
  versions?: VersionOptions,
  // The type editor's saves, where content types can change, as in sorlo dev
  editor?: TypeSaver,
) {
  const saver = entrySaver(db, types, migrations, versions)
  const rowsOf = (chat: string) =>
    db.selectFrom('proposals').selectAll().where('chat_id', '=', chat).orderBy('created_at').orderBy('id').execute()

  // Records a proposal the assistant made with a tool call
  const propose = async (
    chat: string,
    call: string,
    proposal: Omit<Insertable<Database['proposals']>, 'id' | 'chat_id' | 'call_id'>,
  ) => {
    const id = uuidv7()
    await db
      .insertInto('proposals')
      .values({ ...proposal, id, chat_id: chat, call_id: call })
      .execute()
    return id
  }

  // The ids of the forms proposed in the chat and not made yet, which an entry proposed there can name
  const pendingForms = async (chat: string) =>
    (
      await db
        .selectFrom('proposals')
        .select('target_id')
        .where('chat_id', '=', chat)
        .where('kind', '=', 'form')
        .where('is_new', '=', true)
        .where('status', '=', 'pending')
        .execute()
    ).map((row) => row.target_id)

  // A chat's proposals as it shows them, by the tool call that made each
  const byCall = async (chat: string) => {
    const rows = await rowsOf(chat)
    const needs = needsOf(rows, types, editor)
    const targets = (kind: ProposalRow['kind']) =>
      rows.filter((row) => row.kind === kind && !row.is_new).map((row) => row.target_id)
    const [changed, files] = [targets('entry'), targets('media')]
    const entries = changed.length ? await withStatus(db).selectAll().where('id', 'in', changed).execute() : []
    const media = files.length
      ? await db.selectFrom('media').select(['id', 'name', 'mime']).where('id', 'in', files).execute()
      : []
    // How many entries each type a proposal changes has, archived ones included, as its migration changes them all
    const changing = rows.filter((row) => row.kind === 'type' && !row.is_new).map((row) => row.type!)
    const counts = changing.length
      ? await db
          .selectFrom('entries')
          .select(['type', (eb) => eb.fn.countAll<string>().as('count')])
          .where('type', 'in', changing)
          .groupBy('type')
          .execute()
      : []
    const shownOf = (row: ProposalRow): Shown => {
      if (row.kind === 'form') return { title: row.after.label as string }
      if (row.kind === 'type') {
        const after = row.after as ContentType
        // What its migration will say while it waits, and once it's applied, what it wrote
        const migration =
          row.status === 'applied'
            ? row.wrote
            : row.status === 'pending' && row.before && editor
              ? migrationOrNone(row.before as ContentType, after)
              : null
        const count = counts.find((each) => each.type === row.type)?.count
        // A change is called by the label the type had, which it may change
        const title = (row.before as ContentType | null)?.label ?? after.label
        return { title, ...(!row.is_new && { entries: Number(count ?? 0) }), migration }
      }
      if (row.kind === 'media') {
        const file = media.find((file) => file.id === row.target_id)
        const image = file?.mime.startsWith('image/') ? `/media/${file.id}/${encodeURIComponent(file.name)}` : null
        return { title: file?.name ?? null, image }
      }
      // An entry of a type proposed in the chat takes its title from the proposed type
      const type = types.get(row.type ?? '') ?? (typeProposalOf(rows, row)?.after as ContentType | undefined)
      const entry = entries.find((entry) => entry.id === row.target_id)
      const values = row.is_new ? row.after.values : entry?.values
      const title = type?.titleField && values?.[type.titleField]
      return {
        title: type?.structure === 'singleton' ? type.label : typeof title === 'string' && title.trim() ? title : null,
        ...(entry && { entryStatus: toAdminEntry(entry).status as Shown['entryStatus'] }),
      }
    }
    const calls = new Map<string, Array<Proposal>>()
    for (const row of rows) {
      calls.set(row.call_id, [...(calls.get(row.call_id) ?? []), toProposal(row, needs(row), shownOf(row))])
    }
    return calls
  }

  // A chat's proposals as it shows them, by id
  // What a pending change to a type needs of a content migration, or none when a shared group it uses is gone since
  const migrationOrNone = (before: ContentType, after: ContentType) => {
    try {
      return migrationFor(before, after, editor!.groups)
    } catch {
      return null
    }
  }

  const byId = async (chat: string) =>
    new Map([...(await byCall(chat)).values()].flat().map((proposal) => [proposal.id, proposal]))

  // Claims a pending proposal as applied before applying it, so two requests never both apply it, unless another
  // request got there first. release gives it back when it doesn't apply, and settle records what it saved.
  const claim = async (id: string, user: string) => {
    const { numUpdatedRows } = await db
      .updateTable('proposals')
      .set({ status: 'applied', decided_by: user, decided_at: sql`now()` })
      .where('id', '=', id)
      .where('status', '=', 'pending')
      .executeTakeFirst()
    return numUpdatedRows > 0
  }
  const release = (id: string) =>
    db
      .updateTable('proposals')
      .set({ status: 'pending', decided_by: null, decided_at: null })
      .where('id', '=', id)
      .where('status', '=', 'applied')
      .execute()
  const settle = (id: string, version: number | null, published: boolean) =>
    db.updateTable('proposals').set({ version, published }).where('id', '=', id).execute()

  // Opens the forms a page names that Apply made in the chat and that have never been open, once the page is live, since
  // a live page with a closed form refuses sign-ups
  const openMade = async (cms: Cms, chat: string, named: Array<string>) => {
    if (!named.length) return
    const made = db
      .selectFrom('proposals')
      .select('target_id')
      .where('chat_id', '=', chat)
      .where('kind', '=', 'form')
      .where('is_new', '=', true)
      .where('status', '=', 'applied')
    const closed = await db
      .selectFrom('forms')
      .select('id')
      .where('id', 'in', named)
      .where(sql<string>`id::text`, 'in', made)
      .where('first_opened_at', 'is', null)
      .execute()
    for (const { id } of closed) await cms.forms.open(id)
    if (!closed.length) return
    await db
      .updateTable('proposals')
      .set({ published: true })
      .where('chat_id', '=', chat)
      .where('kind', '=', 'form')
      .where(
        'target_id',
        'in',
        closed.map((form) => form.id),
      )
      .execute()
  }

  const markStale = (id: string, user: string) =>
    db
      .updateTable('proposals')
      .set({ status: 'stale', decided_by: user, decided_at: sql`now()` })
      .where('id', '=', id)
      .where('status', '=', 'pending')
      .execute()

  // What applying did: the version it saved, whether it published, and the warnings the site's hooks added, or the
  // report of the checks it failed
  type Done = { version: number | null; published: boolean; warnings?: Warnings } | { report: ValidationReport }

  // Saves an entry proposal's draft as the person, through the SDK, linked to the chat, and with publish makes it live
  // with every check a publish runs, as the editor's Publish does. A type without drafts publishes every save. What it
  // changes must still be as it was proposed, and it saves as of the version read, so nothing lands between. Going live
  // opens the forms the page shows that Apply made closed.
  const applyEntry = async (row: ProposalRow, publish: boolean, cms: Cms): Promise<Done> => {
    const type = types.get(row.type!)
    if (!type) throw new HTTPException(409, { message: 'Its content type has been removed.' })
    // An entry proposed with a new type goes only into that type, never another that took its name since
    const typeId = (row.after as EntryChange).typeId
    if (typeId && type.id !== typeId) throw new Stale()
    const applied = await saver.migrated()
    // Values proposed before a content migration ran have the fields as they were
    if ((applied.at(-1) ?? null) !== row.migration) throw new Stale()
    const after = row.after as EntryChange
    const live = publish || type.drafts === false
    const current = row.is_new ? undefined : await cms.entry(row.target_id).get({ drafts: true, stored: true })
    if (current && !unchanged(rowOf(current), row.before as EntryChange, after)) throw new Stale()
    const { values, parentId } = changedEntry(after, current && rowOf(current))
    const { data, warnings } = current
      ? await cms
          .entry(current.id)
          .save({ values, parentId, publish: live, version: current.version })
          .catch((error) => {
            // Saved since it was read
            if (error instanceof SorloError && error.status === 409 && !current.archivedAt) throw new Stale()
            throw error
          })
      : await cms
          .entries(type.name)
          .create({ id: row.target_id, values, parentId, publish: live })
          .catch((error) => {
            // Two requests made the same new entry at once, and the first won
            if (error instanceof SorloError && error.status === 409) {
              throw new HTTPException(409, { message: 'It was already applied.' })
            }
            throw error
          })
    if (live) await openMade(cms, row.chat_id, formsOf(type, data.values))
    return { version: data.version, published: live, warnings }
  }

  // Makes or changes a form as the person: closed, as every form through AI is until a person opens it, or open with
  // publish, which is the person opening it
  const applyForm = async (row: ProposalRow, publish: boolean, cms: Cms): Promise<Done> => {
    const after = row.after as FormValues
    if (row.is_new) {
      const made = await cms.forms.create({ ...after, id: row.target_id, open: publish })
      return { version: made.version, published: publish }
    }
    const current = await cms.form(row.target_id).get()
    if (current.open) {
      throw new HTTPException(409, { message: "It's taking submissions now, so only a person can change it." })
    }
    if (!sameForm(current, row.before as FormValues)) throw new Stale()
    const saved = await cms.forms.update(current.id, after)
    if (publish) await cms.forms.open(current.id)
    return { version: saved.version, published: publish }
  }

  // Changes a file's details as the person, through the SDK. Files have no drafts, so it shows on the site at once.
  const applyMedia = async (row: ProposalRow, cms: Cms): Promise<Done> => {
    const after = row.after as MediaChange
    const current = await cms.media.get(row.target_id)
    if (!sameMedia(current, row.before as MediaChange, after)) throw new Stale()
    const { warnings } = await cms.media.update(current.id, after as { name?: string })
    return { version: null, published: true, warnings }
  }

  // Writes a type's file as the person, through the type editor's own save, in its turn, then the content migration for
  // the change, which a developer runs, never Apply. Types have no drafts, so applying publishes nothing. What it
  // changes must still be as it was proposed, on disk too, since someone may have edited its file by hand since.
  const applyType = async (row: ProposalRow, typeEditor: boolean): Promise<Done> => {
    if (!editor) {
      throw new HTTPException(403, { message: 'Content types can only be changed in development, with sorlo dev.' })
    }
    if (!typeEditor) throw new HTTPException(403, { message: "Your roles don't let you change content types." })
    return editor.queued(async () => {
      const after = row.after as ContentType
      const current = [...types.values()].find((type) => type.id === after.id)
      const taken = [...types.keys()].some((name) => name.toLowerCase() === after.name.toLowerCase())
      if (row.is_new && (current || taken)) throw new Stale()
      if (!row.is_new && !current) throw new HTTPException(404)
      if (!row.is_new && !isDeepStrictEqual(await editor.fileOf(current!.name), row.before)) throw new Stale()

      const { type, report } = await editor.check(after, current, after.id)
      if (report) return { report }
      await editor.commit(
        (changes) => editor.writeType(type, current, changes),
        (migration) =>
          db
            .updateTable('proposals')
            .set({ wrote: migration.file ? { file: migration.file, notes: migration.notes } : null })
            .where('id', '=', row.id)
            .execute()
            .then(() => {}),
      )
      return { version: null, published: false }
    })
  }

  // Each proposal's result, with the proposal as it ends up, which a failure leaves pending or makes stale
  type Result = {
    id: string
    status: number
    data?: Proposal
    message?: string
    report?: ValidationReport
    warnings?: Warnings
  }

  // What stopped a proposal applying, or nothing once it's applied
  const tryApply = async (
    row: ProposalRow,
    user: string,
    { publish = false, cms, typeEditor = false }: ApplyOptions,
  ): Promise<Partial<Omit<Result, 'id'>>> => {
    const refused = (report: ValidationReport) => ({
      status: 422,
      message: `Not applied, since it doesn't pass its checks now:\n${linesOf(report).join('\n')}`,
      report,
    })
    if (!(await claim(row.id, user))) return { status: 409, message: 'It was already applied or skipped.' }
    try {
      const done =
        row.kind === 'form'
          ? await applyForm(row, publish, cms)
          : row.kind === 'media'
            ? await applyMedia(row, cms)
            : row.kind === 'type'
              ? await applyType(row, typeEditor)
              : await applyEntry(row, publish, cms)
      if ('report' in done) {
        await release(row.id)
        return refused(done.report)
      }
      await settle(row.id, done.version, done.published)
      return done.warnings ? { warnings: done.warnings } : {}
    } catch (error) {
      await release(row.id)
      if (error instanceof Stale) {
        await markStale(row.id, user)
        return { status: 409, message: staleMessage }
      }
      if (error instanceof SorloError && error.report) return refused(error.report as ValidationReport)
      const status = error instanceof HTTPException || error instanceof SorloError ? error.status : undefined
      if (!status || status >= 500) throw error
      if (status === 404) {
        await markStale(row.id, user)
        return { status: 409, message: goneMessage }
      }
      return { status, message: (error as Error).message }
    }
  }

  // Marks an entry proposal stale along with the new type it was made for
  const stale = async (row: ProposalRow, user: string) => {
    await markStale(row.id, user)
    return { status: 409, message: staleMessage }
  }

  // Applies one of the chat's pending proposals, after the proposed forms it names, replying a result for each. A
  // failed check leaves it pending, and what it changes having changed since makes it stale.
  const applyOne = async (chat: string, id: string, user: string, options: ApplyOptions): Promise<Array<Result>> => {
    const rows = await rowsOf(chat)
    const row = rows.find((row) => row.id === id)
    if (!row) return [{ id, status: 404, message: "There's no proposal with this id in this chat." }]
    const results: Array<Result> = []
    const needs = needsOf(rows, types, editor)(row)
    const failure =
      row.status !== 'pending'
        ? { status: 409, message: 'It was already applied or skipped.' }
        : await (async () => {
            // Made closed, and opened only once the page goes live, since the page may fail its own checks
            for (const need of needs) {
              const [made] = await applyOne(chat, need, user, { ...options, publish: false })
              results.push(made)
              if (made.status === 200) continue
              if (rows.find((each) => each.id === need)?.kind !== 'type') {
                return { status: 409, message: `Not applied, since its form wasn't made: ${made.message}` }
              }
              // An entry whose new type won't be made now turns stale with it
              if ((await rowsOf(chat)).find((each) => each.id === need)?.status === 'stale') return stale(row, user)
              return { status: 409, message: `Not applied, since its content type wasn't made: ${made.message}` }
            }
            if (typeProposalOf(rows, row)?.status === 'stale') return stale(row, user)
            return tryApply(row, user, options)
          })()
    return [...results, { id, status: 200, ...failure }]
  }

  const apply = async (chat: string, ids: Array<string>, user: string, options: ApplyOptions) => {
    const rows = await rowsOf(chat)
    const needs = needsOf(rows, types, editor)
    // A form that a page in the batch shows is made closed, and opens only once the page goes live
    const shown = new Set(rows.filter((row) => ids.includes(row.id)).flatMap(needs))
    // A change to a type that exists goes after the batch's entries, since a migration it writes stops entries saving
    // until it runs. A new type goes before the entries that need it.
    const changing = (id: string) => rows.some((row) => row.id === id && row.kind === 'type' && !row.is_new)
    const ordered = [...ids.filter((id) => !changing(id)), ...ids.filter(changing)]
    // Each id's results, those of what it needed first, which reply in the order the ids came
    const results = new Map<string, Array<Result>>()
    const done = (id: string) => [...results.values()].some((each) => each.some((result) => result.id === id))
    for (const id of ordered) {
      const own = shown.has(id) ? { ...options, publish: false } : options
      // A form that an entry before it named was applied with it
      if (!done(id)) results.set(id, await applyOne(chat, id, user, own))
    }
    // Each with the proposal as the chat shows it now, its warnings and image included
    const now = await byId(chat)
    return ids.flatMap((id) => results.get(id) ?? []).map((result) => ({ ...result, data: now.get(result.id) }))
  }

  // Skips pending proposals, and with a proposed form, the entries proposed to name it
  const skip = async (chat: string, ids: Array<string>, user: string) => {
    const rows = await rowsOf(chat)
    const needs = needsOf(rows, types, editor)
    const skipping = new Set(
      rows.filter((row) => ids.includes(row.id) && row.status === 'pending').map((row) => row.id),
    )
    for (const row of rows) if (needs(row).some((need) => skipping.has(need))) skipping.add(row.id)
    if (!skipping.size) return []
    const skipped = await db
      .updateTable('proposals')
      .set({ status: 'skipped', decided_by: user, decided_at: sql`now()` })
      .where('id', 'in', [...skipping])
      .where('status', '=', 'pending')
      .returningAll()
      .execute()
    const now = await byId(chat)
    return skipped.map((row) => now.get(row.id) ?? toProposal(row))
  }

  // Skips the proposals a round made that was never stored, such as when another tab wrote first, since no step shows
  // them and the model never saw them. No one decided them, so the model never hears of them.
  const drop = async (chat: string, calls: Array<string>) => {
    if (!calls.length) return
    await db
      .updateTable('proposals')
      .set({ status: 'skipped' })
      .where('chat_id', '=', chat)
      .where('call_id', 'in', calls)
      .where('status', '=', 'pending')
      .execute()
  }

  // What became of the chat's proposals since a time, for the system message after the person's next message. Only
  // ids and fixed words, since a system message carries the weight of instructions.
  const outcomes = async (chat: string, since?: Date) => {
    const rows = await rowsOf(chat)
    const decided = (status: ProposalRow['status']) =>
      rows
        .filter((row) => row.status === status && row.decided_at && (!since || row.decided_at > since))
        .map((row) => row.id)
    const [applied, skipped, stale] = [decided('applied'), decided('skipped'), decided('stale')]
    const published = applied.filter((id) => rows.find((row) => row.id === id)!.published)
    // Types have no drafts
    const typed = applied.filter((id) => rows.find((row) => row.id === id)!.kind === 'type')
    const drafts = applied.filter((id) => !published.includes(id) && !typed.includes(id))
    const pending = rows.filter((row) => row.status === 'pending').map((row) => row.id)
    const list = (ids: Array<string>) =>
      ids.length > 20 ? `${ids.slice(0, 20).join(', ')} and ${ids.length - 20} more` : ids.join(', ')
    const of = (count: number) => (count === 1 ? '1 of your proposals' : `${count} of your proposals`)
    const done = [
      drafts.length && `applied ${of(drafts.length)} as drafts: ${list(drafts)}`,
      published.length && `applied and published ${of(published.length)}: ${list(published)}`,
      typed.length && `applied ${of(typed.length)} to content types: ${list(typed)}`,
      skipped.length && `skipped ${of(skipped.length)}: ${list(skipped)}`,
    ].filter(Boolean)
    return [
      done.length && `Since your last reply, the person ${done.join('; ')}.`,
      stale.length &&
        `${of(stale.length)} couldn't be applied, since what they change was changed after you proposed them: ${list(stale)}.`,
      pending.length && `${of(pending.length)} still wait for them: ${list(pending)}.`,
    ]
      .filter(Boolean)
      .join(' ')
  }

  return { propose, pendingForms, byCall, apply, skip, drop, outcomes, saver }
}
