import { everything, personGrants } from '../src/access'
import type { AiProvider } from '../src/ai'
import { createApp } from '../src/app'
import { uuidv7 } from '../src/db'
import { hashToken } from '../src/passwords'
import { areaActions } from '../src/roleFields'
import { callTool, tools } from '../src/tools'
import type { ContentType } from '../src/types'
import { db } from './database'
import { authors, contactFields, giveRoles, setUp, toolContext, types } from './fixtures'
import { sql } from 'kysely'
import { beforeAll, expect, test } from 'vitest'

// Roles grant people what they can do: actions on types, by a type's id or on every type, and the CMS's other areas.
// A person's roles add up, a token keeps within its maker's, and nobody gives or acts beyond what they can do.

// The site's types, which a test adds to and renames as the type editor would
const site = new Map(types)
const app = createApp(db, site, { mcp: true })

let ada: { id: string; cookie: string }

beforeAll(async () => {
  const { userId, cookie } = await setUp()
  ada = { id: userId, cookie }
})

const call = async (method: string, path: string, as: { cookie: string } | { token: string }, body?: unknown) => {
  const headers: Record<string, string> =
    'cookie' in as ? { cookie: as.cookie } : { authorization: `Bearer ${as.token}` }
  headers['content-type'] = 'application/json'
  const response = await app.request(`/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, body: response.status === 204 ? null : await response.json() }
}

// Someone signed in with roles
async function person(name: string, roles: Array<string>) {
  const id = uuidv7()
  await db
    .insertInto('users')
    .values({ id, name, email: `${name.toLowerCase()}@example.com`, password_hash: 'x' })
    .execute()
  if (roles.length) await giveRoles(id, roles)
  const token = `token-${id}`
  await db
    .insertInto('sessions')
    .values({ id: uuidv7(), user_id: id, token_hash: hashToken(token), expires_at: new Date(Date.now() + 60_000) })
    .execute()
  return { id, cookie: `sorlo_session=${token}` }
}

const makeRole = async (
  name: string,
  grants: Array<{ type: string; actions: Array<string> }>,
  areas: string[] = [],
) => {
  const { status, body } = await call('POST', '/roles', ada, { name, types: grants, areas })
  expect(status).toBe(201)
  return body.data.id as string
}

const post = (title: string, values: Record<string, unknown> = {}) => ({
  values: { title, slug: title.toLowerCase().replaceAll(' ', '-'), ...values },
})

const refused = (message: string) => ({ status: 403, body: { message } })

test('someone who can publish but not update puts drafts live as they are', async () => {
  const sol = await person('Sol', [await makeRole('Senders', [{ type: '*', actions: ['read', 'publish'] }])])
  const guides = (await call('POST', '/types/docs/entries', ada, { ...post('Guides'), publish: true })).body.data
  const setup = (await call('POST', '/types/docs/entries', ada, { ...post('Setup'), parentId: guides.id })).body.data
  const live = () => call('GET', `/entries/${setup.id}`, sol)
  expect((await live()).status).toBe(404)

  // A change, a move, a save that doesn't publish and a new entry each need more
  expect(await call('PUT', `/entries/${setup.id}`, sol, { values: { title: 'Install' }, publish: true })).toEqual(
    refused("Your roles don't let you edit Title on Docs."),
  )
  expect(await call('PUT', `/entries/${setup.id}`, sol, { values: {}, parentId: null, publish: true })).toEqual(
    refused("Your roles don't let you edit Docs."),
  )
  expect(await call('PUT', `/entries/${setup.id}`, sol, { values: {} })).toEqual(
    refused("Your roles don't let you edit Docs."),
  )
  expect(await call('POST', '/types/docs/entries', sol, { ...post('Upgrade'), publish: true })).toEqual(
    refused("Your roles don't let you make Docs."),
  )
  expect((await live()).status).toBe(404)

  // Publishing sends nothing, or the draft as it is, and the page stays where it is
  expect((await call('PUT', `/entries/${setup.id}`, sol, { values: {}, publish: true })).status).toBe(200)
  expect((await live()).body.data).toMatchObject({ parentId: guides.id, values: { title: 'Setup', slug: 'setup' } })
})

test("a role's every-type grant covers types added later, and its row for one type replaces it", async () => {
  const writers = await makeRole(
    'Writers',
    [
      { type: '*', actions: ['update'] },
      { type: 'typ_authors', actions: ['read'] },
    ],
    ['media.upload'],
  )
  const role = (await call('GET', `/roles/${writers}`, ada)).body.data
  // Each action brings what it needs
  expect(role).toMatchObject({
    name: 'Writers',
    builtIn: false,
    types: [
      { type: '*', actions: ['read', 'update'] },
      { type: 'typ_authors', actions: ['read'] },
    ],
    areas: ['media.upload', 'media.read'],
    people: [],
  })

  const wren = await person('Wren', [writers])
  const { id } = (await call('POST', '/types/blog/entries', ada, post('First'))).body.data
  expect(await call('POST', '/types/blog/entries', wren, post('Mine'))).toEqual(
    refused("Your roles don't let you make Blog posts."),
  )
  expect((await call('PUT', `/entries/${id}`, wren, post('Edited'))).status).toBe(200)
  expect(await call('PUT', `/entries/${id}`, wren, { ...post('Live'), publish: true })).toEqual(
    refused("Your roles don't let you publish Blog posts."),
  )
  expect(await call('POST', `/entries/${id}/archive`, wren)).toEqual(
    refused("Your roles don't let you archive Blog posts."),
  )
  // Read is live copies and drafts, and the row for Authors replaces Every type's Update for it
  expect((await call('GET', '/types/authors/entries?status=draft', wren)).status).toBe(200)
  const author = (await call('POST', '/types/authors/entries', ada, { values: { name: 'Ann' } })).body.data
  expect(await call('PUT', `/entries/${author.id}`, wren, { values: { name: 'Anne' } })).toEqual(
    refused("Your roles don't let you edit Authors."),
  )
  expect((await call('GET', `/roles/${writers}`, ada)).body.data.people).toEqual([{ id: wren.id, name: 'Wren' }])

  // A type the type editor adds is covered by Every type, as the session's permissions say
  const podcasts: ContentType = {
    id: 'typ_podcasts',
    name: 'podcasts',
    label: 'Podcasts',
    structure: 'collection',
    fields: [{ id: 'fld_episode', type: 'text', name: 'episode', label: 'Episode' }],
  }
  site.set('podcasts', podcasts)
  try {
    expect((await call('GET', '/types/podcasts/entries?status=draft', wren)).status).toBe(200)
    const { permissions } = (await call('GET', '/session', wren)).body.data
    expect(permissions).toEqual({
      admin: false,
      areas: ['media.upload', 'media.read'],
      types: {
        blog: ['read', 'update'],
        docs: ['read', 'update'],
        home: ['read', 'update'],
        authors: ['read'],
        podcasts: ['read', 'update'],
      },
      fields: {},
    })
    // A role that names its types gets none it doesn't name
    const blogOnly = await person('Blythe', [await makeRole('Blog only', [{ type: 'typ_blog', actions: ['read'] }])])
    expect(await call('GET', '/types/podcasts/entries', blogOnly)).toEqual(
      refused("Your roles don't let you read Podcasts."),
    )
  } finally {
    site.delete('podcasts')
  }
})

test('several roles add up, and the session names them', async () => {
  const drafting = await makeRole('Drafting', [{ type: '*', actions: ['create', 'update'] }])
  const publishing = await makeRole('Publishing blog', [{ type: 'typ_blog', actions: ['publish'] }])
  const sam = await person('Sam', [drafting, publishing])
  const { status, body } = await call('POST', '/types/blog/entries', sam, { ...post('Both'), publish: true })
  expect(status).toBe(201)
  expect(body.data.status).toBe('published')
  // Publishing blog's row for blog doesn't take away Drafting's every-type grant on it
  expect((await call('GET', '/session', sam)).body.data).toMatchObject({
    roles: [
      { id: drafting, name: 'Drafting' },
      { id: publishing, name: 'Publishing blog' },
    ],
    permissions: { types: { blog: ['create', 'read', 'update', 'publish'] } },
  })
  expect((await call('POST', '/types/docs/entries', sam, { ...post('Docs'), publish: true })).status).toBe(403)
})

test('grants name types by id, so a renamed type keeps them', async () => {
  const readers = await person('Rae', [await makeRole('Author readers', [{ type: 'typ_authors', actions: ['read'] }])])
  site.delete('authors')
  site.set('writers', { ...authors, name: 'writers' })
  try {
    expect((await call('GET', '/types/writers/entries?status=draft', readers)).status).toBe(200)
    expect((await call('POST', '/types/writers/entries', readers, { values: { name: 'Bo' } })).status).toBe(403)
  } finally {
    site.delete('writers')
    site.set('authors', authors)
  }
})

test("a type a role can't read stays out of every read across types", async () => {
  const author = (await call('POST', '/types/authors/entries', ada, { values: { name: 'Secret Sam' }, publish: true }))
    .body.data
  const { id } = (
    await call('POST', '/types/blog/entries', ada, {
      ...post('Linked post', { author: author.id, credits: [{ person: author.id, role: 'Words' }] }),
      publish: true,
    })
  ).body.data
  const bo = await person('Bo', [
    await makeRole('Bloggers', [{ type: 'typ_blog', actions: ['create', 'read', 'update'] }]),
  ])
  const linked = encodeURIComponent(JSON.stringify(['author', 'credits']))

  const replies = []
  for (const path of [
    `/types/blog/entries?with=${linked}`,
    `/types/blog/entries?status=draft&with=${linked}`,
    `/entries/${id}?with=${linked}`,
    `/entries/${id}?status=draft&with=${linked}`,
    `/types/blog/entries/${id}?with=${linked}`,
    '/search?q=Secret',
    '/search?q=Secret&status=draft',
    `/entries/${id}/used-by`,
  ]) {
    const reply = await call('GET', path, bo)
    expect(reply.status, path).toBe(200)
    replies.push(reply.body)
  }
  expect(replies[0].data.find((entry: { id: string }) => entry.id === id).values).toMatchObject({
    author: null,
    credits: [{ person: null, role: 'Words' }],
  })
  expect(replies[5].data).toEqual([])
  expect(JSON.stringify(replies)).not.toContain('Secret Sam')
  expect(JSON.stringify(replies)).not.toContain(author.id)

  // Asking for the type itself, or going through a link to it, is refused
  const where = encodeURIComponent(JSON.stringify([[{ field: 'values.author.name', op: '=', value: 'Secret Sam' }]]))
  expect(await call('GET', `/types/blog/entries?where=${where}`, bo)).toEqual(
    refused("Your roles don't let you read Authors, which values.author links to."),
  )
  const sort = encodeURIComponent(JSON.stringify({ 'values.author.name': 'asc' }))
  expect((await call('GET', `/types/blog/entries?order=${sort}`, bo)).status).toBe(403)
  for (const path of [
    `/entries/${author.id}`,
    `/entries/${author.id}/used-by`,
    `/entries/${author.id}/versions`,
    '/search?q=Secret&types=authors',
  ]) {
    expect((await call('GET', path, bo)).status, path).toBe(403)
  }
  expect((await call('POST', '/replace', bo, { find: 'Secret', replace: 'Open', types: ['authors'] })).status).toBe(403)
  // Replace across types goes through only those it can edit
  expect((await call('POST', '/replace', bo, { find: 'Secret', replace: 'Open' })).body.data).toEqual([])
  expect((await call('GET', `/entries/${author.id}?status=draft`, ada)).body.data.values.name).toBe('Secret Sam')
})

test('people only make and give roles, and act on others, within what they can do', async () => {
  const managing = await makeRole('People managers', [{ type: '*', actions: ['read'] }], ['people', 'roles'])
  const pat = await person('Pat', [managing])
  const editor = await person('Eddie', ['rol_editor'])

  expect(
    await call('POST', '/roles', pat, { name: 'Publishers', types: [{ type: '*', actions: ['publish'] }] }),
  ).toEqual(refused('You can only make a role that does what you can do.'))
  expect(
    (await call('POST', '/roles', pat, { name: 'Readers', types: [{ type: '*', actions: ['read'] }] })).status,
  ).toBe(201)
  expect(await call('PUT', '/roles/rol_editor', pat, { name: 'Editor', types: [] })).toEqual(
    refused('You can only change a role that does no more than you can.'),
  )
  expect(await call('DELETE', '/roles/rol_editor', pat)).toEqual(
    refused('You can only delete a role that does no more than you can.'),
  )
  expect(await call('POST', '/invites', pat, { email: 'new@example.com', roles: ['rol_editor'] })).toEqual(
    refused('You can only give roles within what you can do.'),
  )
  expect((await call('POST', '/invites', pat, { email: 'new@example.com', roles: [managing] })).status).toBe(201)
  expect(await call('PUT', `/users/${editor.id}/roles`, pat, { roles: [managing] })).toEqual(
    refused('You can only change the roles of someone who can do no more than you can.'),
  )
  expect(await call('POST', `/users/${editor.id}/remove`, pat)).toEqual(
    refused('You can only remove someone who can do no more than you can.'),
  )
  expect(await call('POST', `/users/${ada.id}/reset`, pat)).toEqual(
    refused('You can only make a reset link for someone who can do no more than you can.'),
  )
  expect(await call('PUT', `/users/${pat.id}/roles`, pat, { roles: ['rol_admin'] })).toEqual(
    refused('You can only give roles within what you can do.'),
  )
  expect((await call('GET', '/keys', pat)).body).toEqual({ message: "Your roles don't let you do this." })

  // Someone within them is theirs to change
  const reader = await person('Reed', [await makeRole('Live readers', [{ type: '*', actions: ['read'] }])])
  const changed = await call('PUT', `/users/${reader.id}/roles`, pat, { roles: [managing] })
  expect(changed.body.data.roles).toEqual([{ id: managing, name: 'People managers' }])

  // A key reads every type, drafts too with Preview, so making one needs reading every type
  const keyholder = await person('Kai', [
    await makeRole('Keyholders', [{ type: '*', actions: ['read'] }], ['keys', 'media.read']),
  ])
  expect((await call('POST', '/keys', keyholder, { name: 'Preview', scopes: ['preview'] })).status).toBe(201)
  const blogKeys = await person('Bea', [
    await makeRole('Blog keyholders', [{ type: 'typ_blog', actions: ['read'] }], ['keys', 'media.read']),
  ])
  expect((await call('POST', '/keys', blogKeys, { name: 'Site', scopes: [] })).status).toBe(403)
})

test("Admin is the CMS's own, and its last holder keeps it", async () => {
  expect((await call('PUT', '/roles/rol_admin', ada, { name: 'Boss', types: [] })).status).toBe(409)
  expect((await call('DELETE', '/roles/rol_admin', ada)).status).toBe(409)
  expect(await call('PUT', `/users/${ada.id}/roles`, ada, { roles: ['rol_editor'] })).toEqual({
    status: 409,
    body: { message: "They're the last Admin, so they keep it. Make someone else an Admin first." },
  })
  const second = await person('Second', ['rol_admin'])
  expect((await call('PUT', `/users/${ada.id}/roles`, ada, { roles: ['rol_admin', 'rol_editor'] })).status).toBe(200)
  expect((await call('PUT', `/users/${second.id}/roles`, ada, { roles: ['rol_editor'] })).status).toBe(200)
  expect((await call('GET', '/session', ada)).body.data.permissions.admin).toBe(true)

  // Removing someone takes their roles, so it can't take the last Admin's, even for someone who can do as much
  const everyAction = ['create', 'read', 'update', 'delete', 'publish']
  const manager = await person('Max', [
    await makeRole('Site managers', [{ type: '*', actions: everyAction }], areaActions),
  ])
  expect(await call('POST', `/users/${ada.id}/remove`, manager)).toEqual({
    status: 409,
    body: { message: "They're the last Admin, so they stay. Make someone else an Admin first." },
  })
  expect((await call('PUT', `/users/${second.id}/roles`, ada, { roles: ['rol_admin'] })).status).toBe(200)
  expect((await call('POST', `/users/${second.id}/remove`, manager)).status).toBe(200)
})

test("a token does what both its scopes and its maker's roles let it", async () => {
  const tess = await person('Tess', [await makeRole('Blog editors', [{ type: 'typ_blog', actions: ['update'] }])])
  const { id } = (await call('POST', '/types/blog/entries', ada, post('For tokens'))).body.data
  const token = (await call('POST', '/tokens', tess, { name: 'Claude', scopes: ['drafts'] })).body.data.token
  expect((await call('PUT', `/entries/${id}`, { token }, post('By token'))).status).toBe(200)
  expect(await call('POST', '/types/blog/entries', { token }, post('New'))).toEqual(
    refused("This token's maker's roles don't let them make Blog posts."),
  )
  expect((await call('GET', '/types/authors/entries', { token })).status).toBe(403)
})

test('taking a role away, or deleting it, works from the next request', async () => {
  const fixers = await makeRole('Fixers', [{ type: '*', actions: ['update'] }])
  const other = await makeRole('Watchers', [{ type: '*', actions: ['read'] }])
  const fay = await person('Fay', [fixers])
  const { id } = (await call('POST', '/types/blog/entries', ada, post('Fixable'))).body.data
  expect((await call('PUT', `/entries/${id}`, fay, post('Fixed'))).status).toBe(200)
  await call('PUT', `/users/${fay.id}/roles`, ada, { roles: [other] })
  expect((await call('PUT', `/entries/${id}`, fay, post('Again'))).status).toBe(403)

  await call('PUT', `/users/${fay.id}/roles`, ada, { roles: [fixers] })
  expect((await call('DELETE', `/roles/${fixers}`, ada)).status).toBe(204)
  expect((await call('PUT', `/entries/${id}`, fay, post('Again'))).status).toBe(403)
  expect((await call('GET', '/session', fay)).body.data.roles).toEqual([])
})

test('a role gives each type one row, and a name no other role has', async () => {
  const twice = await call('POST', '/roles', ada, {
    name: 'Twice',
    types: [
      { type: '*', actions: ['read'] },
      { type: '*', actions: ['update'] },
    ],
  })
  expect(twice.status).toBe(422)
  expect(twice.body.fields.types).toEqual({ isValid: false, messages: ['Each type can have one row.'] })
  // Each action brings Read, and submissions bring forms
  const brings = await call('POST', '/roles', ada, {
    name: 'Brings',
    types: [{ type: '*', actions: ['publish'] }],
    areas: ['submissions.read'],
  })
  expect(brings.body.data).toMatchObject({
    types: [{ type: '*', actions: ['read', 'publish'] }],
    areas: ['forms.read', 'submissions.read'],
  })
  // Read is all a role reads with, live copies and drafts alike
  const drafts = await call('POST', '/roles', ada, { name: 'Drafts', types: [{ type: '*', actions: ['drafts'] }] })
  expect(drafts.body.fields.types).toEqual({
    isValid: false,
    messages: ['Choose actions and fields from the table, for its types.'],
  })
  const taken = await call('POST', '/roles', ada, { name: 'editor', types: [] })
  expect(taken.status).toBe(422)
  expect(taken.body.fields.name).toEqual({ isValid: false, messages: ['Another role has this name.'] })
  expect(
    (await call('POST', '/roles', ada, { name: 'Odd', types: [{ type: 'typ_gone', actions: ['read'] }] })).status,
  ).toBe(422)
})

test('an invite gives its roles, those that still exist, and setting up a site or make:user gives Admin', async () => {
  const kept = await makeRole('Kept', [{ type: '*', actions: ['read'] }])
  const gone = await makeRole('Gone soon', [{ type: '*', actions: ['read'] }])
  const { link } = (await call('POST', '/invites', ada, { email: 'joiner@example.com', roles: [kept, gone] })).body.data
  expect((await call('GET', '/invites', ada)).body.data[0].roles).toEqual([
    { id: gone, name: 'Gone soon' },
    { id: kept, name: 'Kept' },
  ])
  await call('DELETE', `/roles/${gone}`, ada)
  const joined = await app.request('/v1/session/invite', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: link.split('/').pop(), name: 'Joiner', password: 'correct horse' }),
  })
  expect(joined.status).toBe(200)
  const { id } = (await joined.json()).data
  expect((await call('GET', `/users/${id}`, ada)).body.data.roles).toEqual([{ id: kept, name: 'Kept' }])
})

test('before the migration adding roles runs, everyone signed in can do everything', async () => {
  await db
    .transaction()
    .execute(async (trx) => {
      await sql`drop table user_roles`.execute(trx)
      expect(await personGrants(trx, ada.id, site)).toEqual({ allowed: everything })
      throw new Error('rolled back')
    })
    .catch((error) => expect(error.message).toBe('rolled back'))
})

test("a hook's sorlo keeps to the roles of the person behind the write", async () => {
  const seen: Array<number> = []
  const hooked = createApp(db, site, {
    hooks: {
      contentHooks: {
        blog: {
          beforeSave: async ({ sorlo }) => {
            seen.push(
              await sorlo
                .entries('authors')
                .drafts()
                .paginate()
                .then(
                  () => 200,
                  (error) => error.status,
                ),
            )
          },
        },
      },
    },
  })
  const wes = await person('Wes', [await makeRole('Hooked', [{ type: 'typ_blog', actions: ['create'] }])])
  for (const who of [wes, ada]) {
    const response = await hooked.request('/v1/types/blog/entries', {
      method: 'POST',
      headers: { cookie: who.cookie, 'content-type': 'application/json' },
      body: JSON.stringify(post(`Hooked ${who.id}`)),
    })
    expect(response.status).toBe(201)
  }
  expect(seen).toEqual([403, 200])
})

test("forms and submissions each grant their table's actions, each bringing its row's Read", async () => {
  const form = (await call('POST', '/forms', ada, { label: 'Contact', name: 'roles_contact', fields: contactFields }))
    .body.data
  const submission = { id: uuidv7() }
  await db
    .insertInto('submissions')
    .values({ ...submission, form_id: form.id, form_version: 1, values: { name: 'Ann' } } as never)
    .execute()

  const role = (
    await call('POST', '/roles', ada, { name: 'Form makers', areas: ['forms.create', 'submissions.update'] })
  ).body.data
  expect(role.areas).toEqual(['forms.create', 'forms.read', 'submissions.read', 'submissions.update'])
  const fran = await person('Fran', [role.id])
  const survey = await call('POST', '/forms', fran, { label: 'Survey', name: 'roles_survey', fields: contactFields })
  expect(survey.status).toBe(201)
  expect((await call('PUT', `/forms/${form.id}`, fran, { label: 'Contact us', fields: contactFields })).status).toBe(
    403,
  )
  expect((await call('GET', `/forms/${form.id}/submissions`, fran)).status).toBe(200)
  expect((await call('POST', `/submissions/${submission.id}/spam`, fran)).status).toBe(200)
  expect(await call('POST', `/submissions/${submission.id}/archive`, fran)).toEqual(
    refused("Your roles don't let you do this."),
  )
  expect((await call('POST', `/forms/${form.id}/close`, fran)).status).toBe(403)
})

test("anyone who reads entries looks up the files they use by id, and only the media library's Read lists them", async () => {
  const file = { id: uuidv7(), disk: 'local', path: 'roles/photo.jpg', name: 'photo.jpg', mime: 'image/jpeg', size: 1 }
  await db.insertInto('media').values(file).execute()
  const byIds = encodeURIComponent(JSON.stringify([[{ field: 'id', op: 'in', value: [file.id] }]]))

  const reader = await person('Rhea', [await makeRole('Entry readers', [{ type: '*', actions: ['read'] }])])
  expect((await call('GET', `/media/${file.id}`, reader)).body.data).toMatchObject({ id: file.id, name: 'photo.jpg' })
  expect((await call('GET', `/media?where=${byIds}`, reader)).body.data).toEqual([
    expect.objectContaining({ id: file.id }),
  ])
  expect(await call('GET', '/media', reader)).toEqual(refused("Your roles don't let you do this."))
  const search = encodeURIComponent(JSON.stringify([[{ field: 'name', op: 'contains', value: 'photo' }]]))
  expect((await call('GET', `/media?where=${search}`, reader)).status).toBe(403)

  // Someone who reads no entries looks up nothing
  const nobody = await person('Nemo', [])
  expect((await call('GET', `/media/${file.id}`, nobody)).status).toBe(403)
  expect((await call('GET', `/media?where=${byIds}`, nobody)).status).toBe(403)
})

test("a hook's sorlo writes as its person, whose roles may make entries without changing them", async () => {
  const made: Array<string> = []
  const hooked = createApp(db, site, {
    hooks: {
      contentHooks: {
        blog: {
          afterSave: async ({ sorlo, values }) => {
            if (!values.title.startsWith('Maker')) return
            made.push(
              await sorlo
                .entries('blog')
                .create(post(`Made by ${values.title}`))
                .then(
                  () => 'made',
                  (error) => error.message,
                ),
            )
          },
        },
      },
    },
  })
  const mo = await person('Mo', [await makeRole('Makers', [{ type: 'typ_blog', actions: ['create'] }])])
  const response = await hooked.request('/v1/types/blog/entries', {
    method: 'POST',
    headers: { cookie: mo.cookie, 'content-type': 'application/json' },
    body: JSON.stringify(post('Maker Mo')),
  })
  expect(response.status).toBe(201)
  expect(made).toEqual(['made'])
})

test("the assistant proposes changes only to the types the person's roles let them change", async () => {
  await call('POST', '/types/authors/entries', ada, { values: { name: 'Acme Author' }, publish: true })
  await call('POST', '/types/blog/entries', ada, post('Acme news'))
  const bow = await person('Bow', [
    await makeRole('Acme bloggers', [{ type: 'typ_blog', actions: ['create', 'read', 'update'] }], ['chats']),
  ])
  const chat = uuidv7()
  await db.insertInto('chats').values({ id: chat, user_id: bow.id }).execute()
  // Proposals are checked here, against the person's grants, rather than through cms
  const user = { id: bow.id, email: 'bow@example.com', name: 'Bow' }
  const context = {
    ...toolContext(app, user, { chat, call: 'toolu_1' }, { types: site }),
    grants: await personGrants(db, bow.id, site),
  }
  const run = async (name: string, input: unknown) => {
    const { content, isError } = await callTool(
      tools.find((tool) => tool.name === name)!,
      context,
      input,
    )
    return { isError: !!isError, text: content.map((block) => (block.type === 'text' ? block.text : '')).join('\n') }
  }

  const replaced = await run('replace_text', { find: 'Acme', replace: 'Acme Inc' })
  const proposed = JSON.parse(replaced.text.split('\n')[0]).data
  expect(proposed.map((change: { title: string }) => change.title)).toEqual(['Acme Inc news'])
  expect(replaced.text).not.toContain('Author')
  expect(await run('replace_text', { find: 'Acme', replace: 'Acme Inc', types: ['authors'] })).toEqual({
    isError: true,
    text: "The person's roles don't let them edit Authors.",
  })
  expect(await run('create_entry', { type: 'authors', values: { name: 'Acme Two' } })).toEqual({
    isError: true,
    text: "The person's roles don't let them make Authors.",
  })
})

test("someone else's chat opens only for those who can do as much as its person", async () => {
  const ai: AiProvider = {
    name: 'fake',
    reply: async () => {
      throw new Error('Not asked.')
    },
  }
  const chats = createApp(db, site, { ai })
  const { id } = (await call('POST', '/types/blog/entries', ada, post('Chatted about'))).body.data
  const chat = uuidv7()
  await db.insertInto('chats').values({ id: chat, user_id: ada.id }).execute()
  await db.updateTable('entry_versions').set({ chat_id: chat }).where('entry_id', '=', id).execute()
  const open = async (who: { cookie: string }) => {
    const response = await chats.request(`/v1/chats/${chat}`, { headers: { cookie: who.cookie } })
    return { status: response.status, body: await response.json() }
  }

  const cal = await person('Cal', [
    await makeRole('Chatting bloggers', [{ type: 'typ_blog', actions: ['read'] }], ['chats']),
  ])
  expect(await open(cal)).toEqual(refused('You can only read the chat of someone who can do no more than you can.'))
  expect((await open(await person('Dee', ['rol_admin']))).status).toBe(200)
})
