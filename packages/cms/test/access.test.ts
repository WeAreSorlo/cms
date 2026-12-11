import { createApp } from '../src/app'
import { createApiKey } from '../src/keys'
import { db } from './database'
import { setUp, types } from './fixtures'
import { beforeAll, expect, test } from 'vitest'

// One API for every client: each request acts as a session's person, a personal token's maker, an API key or no one,
// and every route asks what that principal can do. AI's limits hold for a token on any route, not only through MCP.

const app = createApp(db, types, { mcp: { publish: true } })
const off = createApp(db, types)

let cookie: string

beforeAll(async () => {
  ;({ cookie } = await setUp())
})

const call = async (
  method: string,
  path: string,
  credential: { cookie: string } | { token: string },
  body?: unknown,
  to = app,
) => {
  const headers: Record<string, string> =
    'cookie' in credential ? { cookie: credential.cookie } : { authorization: `Bearer ${credential.token}` }
  headers['content-type'] = 'application/json'
  const response = await to.request(`/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, body: response.status === 204 ? null : await response.json() }
}

// A personal token with the scopes given, made through the admin as the signed-in person
const tokenWith = async (scopes: Array<string>) =>
  (await call('POST', '/tokens', { cookie }, { name: scopes.join(' ') || 'Read', scopes })).body.data.token as string

const post = (title: string) => ({ values: { title, slug: title.toLowerCase().replaceAll(' ', '-') } })

test('a token reads as its maker, and saves and publishes only with its scopes', async () => {
  const person = { cookie }
  const { body } = await call('POST', '/types/blog/entries', person, post('First'))
  const id = body.data.id

  const reader = { token: await tokenWith([]) }
  expect((await call('GET', `/entries/${id}?status=draft&values=stored`, reader)).body.data.values.title).toBe('First')
  expect(await call('PUT', `/entries/${id}`, reader, post('Changed'))).toEqual({
    status: 403,
    body: { message: "This token can't do this. Its maker can give it more on the admin's MCP tokens page." },
  })

  const drafter = { token: await tokenWith(['drafts']) }
  const saved = await call('PUT', `/entries/${id}`, drafter, post('Changed'))
  expect(saved.body.data).toMatchObject({ status: 'draft', values: { title: 'Changed' } })
  expect((await call('GET', `/entries/${id}/versions`, person)).body.data[0].via).toMatchObject({ kind: 'token' })
  expect((await call('PUT', `/entries/${id}`, drafter, { ...post('Live'), publish: true })).status).toBe(403)

  const publisher = { token: await tokenWith(['publish']) }
  const live = await call('PUT', `/entries/${id}`, publisher, { ...post('Live'), publish: true, version: 2 })
  expect(live.body.data).toMatchObject({ status: 'published', version: 3 })

  // Tokens stop working with MCP turned off
  expect((await call('GET', `/entries/${id}?status=draft`, publisher, undefined, off)).status).toBe(401)
})

test("a token never takes things off the site, moves pages or names versions, and doesn't put back what a person took down", async () => {
  const person = { cookie }
  const { body } = await call('POST', '/types/blog/entries', person, { ...post('Taken'), publish: true })
  const id = body.data.id
  const publisher = { token: await tokenWith(['publish']) }

  for (const [method, path, sent] of [
    ['POST', `/entries/${id}/unpublish`],
    ['POST', `/entries/${id}/archive`],
    ['PUT', `/entries/${id}/versions/1`, { name: 'First' }],
    ['GET', '/keys'],
    ['GET', '/users'],
  ] as const) {
    expect((await call(method, path, publisher, sent)).status, path).toBe(403)
  }

  expect((await call('POST', `/entries/${id}/unpublish`, person)).status).toBe(200)
  expect(await call('PUT', `/entries/${id}`, publisher, { ...post('Taken'), publish: true })).toEqual({
    status: 403,
    body: {
      message: 'It was taken off the site after it was last published. Only a person publishes it again, in the admin.',
    },
  })
  expect((await call('PUT', `/entries/${id}`, person, { ...post('Taken'), publish: true })).status).toBe(200)
})

test('a save that names its version is refused once someone else has saved since', async () => {
  const person = { cookie }
  const { body } = await call('POST', '/types/blog/entries', person, post('Raced'))
  await call('PUT', `/entries/${body.data.id}`, person, post('Raced again'))
  expect(await call('PUT', `/entries/${body.data.id}`, person, { ...post('Late'), version: 1 })).toEqual({
    status: 409,
    body: { message: 'Its newest version is 2, not 1. Read it again, since it may have changed.' },
  })
})

test('a preview key reads drafts without the people behind them, and never their versions', async () => {
  const { body } = await call('POST', '/types/blog/entries', { cookie }, post('Previewed'))
  const id = body.data.id
  expect(body.data.createdBy).toEqual({ id: expect.any(String), name: expect.any(String) })

  const preview = { token: await createApiKey(db, 'Previews', ['preview']) }
  const draft = (await call('GET', `/entries/${id}?status=draft`, preview)).body.data
  expect(draft).toMatchObject({ id, status: 'draft' })
  expect(draft).not.toHaveProperty('createdBy')
  expect(draft).not.toHaveProperty('updatedBy')
  expect((await call('GET', `/entries/${id}/versions`, preview)).status).toBe(403)

  // By its id under its type, which another type's route doesn't find
  expect((await call('GET', `/types/blog/entries/${id}?status=draft`, preview)).body.data.id).toBe(id)
  expect((await call('GET', `/types/docs/entries/${id}?status=draft`, preview)).status).toBe(404)
  expect((await call('GET', '/types/blog/entries/ids?status=draft', { cookie })).status).toBe(200)
})

test('a key reads only, and with no credential only the public routes answer', async () => {
  const key = { token: await createApiKey(db, 'Site') }
  expect((await call('GET', '/types/blog/entries', key)).status).toBe(200)
  expect(await call('POST', '/types/blog/entries', key, post('Nope'))).toEqual({
    status: 403,
    body: { message: "API keys can't do this." },
  })

  const none = { token: 'nope' }
  expect((await call('GET', '/types/blog/entries', none)).status).toBe(401)
  expect((await call('GET', '/forms/nope', none)).status).toBe(404)
})
