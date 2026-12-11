import { createApp } from '../src/app'
import { uuidv7 } from '../src/db'
import { createApiKey } from '../src/keys'
import { db } from './database'
import { contactFields, setUp, types } from './fixtures'
import { SorloError, createClient } from '@sorlo/sdk'
import { FSDriver } from 'flydrive/drivers/fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, test } from 'vitest'

// The SDK across the whole API, called in the CMS's own process through app.request, as the CMS's tools and hooks
// call it, with a personal token acting as its maker

const root = await mkdtemp(join(tmpdir(), 'sorlo-client-'))
const storage = { default: 'local', services: { local: () => new FSDriver({ location: root, visibility: 'public' }) } }
const app = createApp(db, types, { mcp: { publish: true }, storage })
const inProcess = (token: string) =>
  createClient({ url: 'http://cms.test', token, fetch: (input, init) => Promise.resolve(app.request(input, init)) })
// A browser signed in to the admin on the CMS's address, which sends its cookie and its origin
const signedIn = (cookie: string) =>
  createClient({
    url: 'http://cms.test',
    fetch: (input, init) =>
      Promise.resolve(
        app.request(input, { ...init, headers: { ...init?.headers, cookie, origin: 'http://cms.test' } }),
      ),
  })

let cms: ReturnType<typeof inProcess>
let cookie: string

beforeAll(async () => {
  ;({ cookie } = await setUp())
  const made = await app.request('/v1/tokens', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Client', scopes: ['publish'] }),
  })
  cms = inProcess((await made.json()).data.token)
})

afterAll(() => rm(root, { recursive: true, force: true }))

test('entries are made, saved, published and read back as drafts or live copies', async () => {
  const { data: made } = await cms.entries('blog').create({ values: { title: 'Hello', slug: 'hello' } })
  expect(made).toMatchObject({ status: 'draft', version: 1, values: { title: 'Hello' } })
  expect(await cms.entries('blog').find(made.id)).toBeNull()

  const { data: live } = await cms.entry(made.id).save({ values: made.values, publish: true, version: 1 })
  expect(live.status).toBe('published')
  expect((await cms.entries('blog').bySlug('hello'))?.id).toBe(made.id)
  expect((await cms.entry(made.id).get()).values.title).toBe('Hello')

  await cms.entry(made.id).save({ values: { ...made.values, title: 'Hello again' } })
  const [draft] = await cms.entries('blog').drafts().stored().all()
  expect(draft).toMatchObject({ id: made.id, status: 'changed', values: { title: 'Hello again' } })
  expect((await cms.entry(made.id).get({ drafts: true })).status).toBe('changed')
  expect(await cms.entries('blog').drafts().ids()).toEqual([made.id])
  expect((await cms.entry(made.id).versions.list()).map((version) => version.number)).toEqual([2, 1])

  // A stale version, and a check that fails, throw with what the API replied
  const stale = await cms
    .entry(made.id)
    .save({ values: made.values, version: 1 })
    .catch((error) => error)
  expect(stale).toBeInstanceOf(SorloError)
  expect(stale.status).toBe(409)
  const invalid = await cms
    .entry(made.id)
    .save({ values: {}, publish: true })
    .catch((error) => error)
  expect(invalid.report.fields.title.messages).toEqual(['This field is required.'])

  // And what a token can't do is refused
  await expect(cms.entry(made.id).unpublish()).rejects.toMatchObject({ status: 403 })
  await expect(cms.keys.list()).rejects.toMatchObject({ status: 403 })
})

test('a token uploads files and, with Publish changes, changes their details, while only a person deletes them', async () => {
  const png = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#c00' } })
    .png()
    .toBuffer()
  const { data: file } = await cms.media.upload(new Blob([new Uint8Array(png)]), 'dot.png')
  expect(file).toMatchObject({
    name: 'dot.png',
    mime: 'image/png',
    width: 3,
    createdBy: { id: expect.any(String), name: 'Ada' },
  })

  const { data: changed } = await cms.media.update(file.id, { alt: 'A red dot' })
  expect(changed).toMatchObject({ name: 'dot.png', alt: 'A red dot' })
  await expect(cms.media.delete(file.id)).rejects.toMatchObject({ status: 403 })

  const site = inProcess(await createApiKey(db, 'Site'))
  const read = await site.media.get(file.id)
  expect(read.alt).toBe('A red dot')
  expect(read).not.toHaveProperty('createdBy')
  await expect(site.media.upload(new Blob([new Uint8Array(png)]), 'dot.png')).rejects.toMatchObject({ status: 403 })
})

test('a file uploads from a URL on a network webhooks may reach, and not from one they may not', async () => {
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#00c' } })
    .png()
    .toBuffer()
  const server = createServer((request, response) => {
    if (request.url === '/moved') return response.writeHead(302, { location: '/photos/blue.png' }).end()
    response.writeHead(request.url === '/photos/blue.png' ? 200 : 404, { 'content-type': 'image/png' }).end(png)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  try {
    const url = `http://127.0.0.1:${port}/moved`
    const refused = await cms.media.uploadFrom(url).catch((error) => error)
    expect(refused.report.fields.url.messages[0]).toContain("127.0.0.1 is on a network the CMS can't reach")

    const local = createApp(db, types, { mcp: true, storage, webhooks: { allowNetworks: ['127.0.0.0/8'] } })
    const person = createClient({
      url: 'http://cms.test',
      fetch: (input, init) =>
        Promise.resolve(
          local.request(input, { ...init, headers: { ...init?.headers, cookie, origin: 'http://cms.test' } }),
        ),
    })
    const { data: file } = await person.media.uploadFrom(url)
    expect(file).toMatchObject({ name: 'blue.png', mime: 'image/png', width: 2 })
    const missing = await person.media.uploadFrom(`http://127.0.0.1:${port}/nope.png`).catch((error) => error)
    expect(missing.report.fields.url.messages).toEqual(["The file couldn't be fetched: The URL replied 404."])
  } finally {
    server.close()
  }
})

test('a new entry or form can bring its own id, which a second can’t take', async () => {
  const id = uuidv7()
  const { data: made } = await cms.entries('blog').create({ id, values: { title: 'Mine', slug: 'mine' } })
  expect(made.id).toBe(id)
  const again = await cms
    .entries('blog')
    .create({ id, values: { title: 'Again', slug: 'again' } })
    .catch((e) => e)
  expect(again).toMatchObject({ status: 409, message: 'An entry with this id exists already.' })
  const wrong = await cms
    .entries('blog')
    .create({ id: 'nope', values: { title: 'Wrong' } })
    .catch((e) => e)
  expect(wrong).toMatchObject({ status: 400, message: 'id must be a UUID.' })

  const person = signedIn(cookie)
  const form = { id: uuidv7(), label: 'Mine', name: 'mine', fields: contactFields, open: false }
  expect(await person.forms.create(form)).toMatchObject({ id: form.id, open: false })
  const taken = await person.forms.create({ ...form, name: 'mine_too' }).catch((e) => e)
  expect(taken).toMatchObject({ status: 409, message: 'A form with this id exists already.' })
})

test('bulk saves refuse an entry saved since the version each names, and save the rest', async () => {
  const one = (await cms.entries('blog').create({ values: { title: 'One', slug: 'bulk-one' } })).data
  const two = (await cms.entries('blog').create({ values: { title: 'Two', slug: 'bulk-two' } })).data
  await cms.entry(two.id).save({ values: { ...two.values, title: 'Two, edited' } })
  const { data } = await cms.entries('blog').update([
    { id: one.id, values: { views: 1 }, version: one.version },
    { id: two.id, values: { views: 2 }, version: two.version },
  ])
  expect(data.map((result) => result.status)).toEqual([200, 409])
  expect((await cms.entry(two.id).get({ drafts: true })).values).toMatchObject({ title: 'Two, edited' })
})

test('search finds text across types in live copies or drafts, and replace saves drafts a page at a time', async () => {
  const { data: post } = await cms.entries('blog').create({
    values: { title: 'Zorblax launch', slug: 'zorblax' },
    publish: true,
  })
  await cms.entry(post.id).save({ values: { ...post.values, title: 'Zorblax launch day' }, version: post.version })
  expect((await cms.search('zorblax launch day')).data).toEqual([])
  const drafts = await cms.search('zorblax launch day', { drafts: true, types: ['blog'] })
  expect(drafts.data.map((entry) => [entry.id, entry.status])).toEqual([[post.id, 'changed']])
  expect((await cms.search('zorblax', { types: ['docs'] })).data).toEqual([])
  expect(await cms.search('zorblax', { types: ['nope'] }).catch((e) => e.message)).toBe(
    "There's no content type named nope.",
  )

  const replaced = await cms.replace({ find: 'Zorblax', replace: 'Zorblax Corp' })
  expect(replaced).toMatchObject({ after: null, more: 0, others: [], left: [] })
  expect(replaced.data).toEqual([expect.objectContaining({ id: post.id, status: 200, replaced: 1 })])
  expect((await cms.entry(post.id).get({ drafts: true })).values.title).toBe('Zorblax Corp launch day')
  // The live copy stays until it's published
  expect((await cms.entry(post.id).get()).values.title).toBe('Zorblax launch')
})

test('a file’s details change only as sent', async () => {
  const person = signedIn(cookie)
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#000' } })
    .png()
    .toBuffer()
  const { data: file } = await person.media.upload(new Blob([new Uint8Array(png)]), 'dot.png')
  await person.media.update(file.id, { alt: 'A dot' })
  expect(await person.media.get(file.id)).toMatchObject({ name: 'dot.png', alt: 'A dot', caption: null })
  await person.media.update(file.id, { caption: 'Small' })
  expect(await person.media.get(file.id)).toMatchObject({ alt: 'A dot', caption: 'Small' })
  expect(await (await person.media.file(file.id)).arrayBuffer()).toEqual(new Uint8Array(png).buffer)
})
