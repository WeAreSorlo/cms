import { grantsOf, permissionsOf, personGrants } from '../src/access'
import { createApp } from '../src/app'
import { uuidv7 } from '../src/db'
import { createApiKey } from '../src/keys'
import { hashToken } from '../src/passwords'
import type { FieldLevel } from '../src/roleFields'
import { callTool, tools } from '../src/tools'
import type { ContentType } from '../src/types'
import { db } from './database'
import { giveRoles, setUp, toolContext } from './fixtures'
import { beforeAll, expect, test } from 'vitest'

// Field rules on roles: a role's row for a type gives each top-level field Hidden, Read only or Edit, within what its
// actions allow. They hold for people and everything acting as them, while API keys read every field.

const suppliers: ContentType = {
  id: 'typ_suppliers',
  name: 'suppliers',
  label: 'Suppliers',
  structure: 'collection',
  titleField: 'name',
  fields: [
    { id: 'fld_name', type: 'text', name: 'name', label: 'Name' },
    { id: 'fld_terms', type: 'textarea', name: 'terms', label: 'Terms' },
  ],
}

const products: ContentType = {
  id: 'typ_products',
  name: 'products',
  label: 'Products',
  structure: 'collection',
  titleField: 'title',
  fields: [
    { id: 'fld_title', type: 'text', name: 'title', label: 'Title', required: true },
    { id: 'fld_price', type: 'number', name: 'price', label: 'Price' },
    // Spread, since a field's restricted is the CMS's, not core's
    { id: 'fld_cost', type: 'number', name: 'cost', label: 'Cost', ...{ restricted: true } },
    { id: 'fld_notes', type: 'textarea', name: 'notes', label: 'Notes' },
    {
      id: 'fld_supplier',
      type: 'relationship',
      name: 'supplier',
      label: 'Supplier',
      options: { types: ['typ_suppliers'], maximum: 1 },
    },
    { id: 'fld_sku', type: 'text', name: 'sku', label: 'SKU', required: true },
  ],
}

const site = new Map([products, suppliers].map((type) => [type.name, type]))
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

async function person(name: string, roles: Array<string>) {
  const id = uuidv7()
  await db
    .insertInto('users')
    .values({ id, name, email: `${name.toLowerCase()}-${id}@example.com`, password_hash: 'x' })
    .execute()
  if (roles.length) await giveRoles(id, roles)
  const token = `token-${id}`
  await db
    .insertInto('sessions')
    .values({ id: uuidv7(), user_id: id, token_hash: hashToken(token), expires_at: new Date(Date.now() + 60_000) })
    .execute()
  return { id, name, cookie: `sorlo_session=${token}` }
}

type Row = { type: string; actions: Array<string>; fields?: Record<string, FieldLevel>; otherFields?: FieldLevel }

const makeRole = async (name: string, rows: Array<Row>, areas: Array<string> = []) => {
  const { status, body } = await call('POST', '/roles', ada, { name, types: rows, areas })
  expect(status).toBe(201)
  return body.data.id as string
}

const refused = (message: string) => ({ status: 403, body: { message } })

// A role's rows for grantsOf, as the roles table stores them
const role = (id: string, rows: Array<Row>) => ({ id, types: rows, areas: [] })
const levels = (roles: Array<ReturnType<typeof role>>) => permissionsOf(grantsOf(roles, site), site).fields

// The clerks edit products but only read their price, never see their cost, which is restricted, or their supplier,
// and never see suppliers' terms
const clerkRows: Array<Row> = [
  {
    type: 'typ_products',
    actions: ['create', 'read', 'update'],
    fields: { fld_price: 'read', fld_supplier: 'hidden' },
  },
  { type: 'typ_suppliers', actions: ['read'], fields: { fld_terms: 'hidden' } },
]

test("a role's actions cap its fields, roles add up field by field, and restricted fields need a row naming them", () => {
  // Restricted fields are hidden unless named, and a role that only reads gets read only fields at most
  expect(levels([role('a', clerkRows)])).toEqual({
    products: { price: 'read', cost: 'hidden', supplier: 'hidden' },
    suppliers: { terms: 'hidden' },
  })
  const auditors = role('b', [{ type: 'typ_products', actions: ['read'], fields: { fld_cost: 'read' } }])
  expect(levels([auditors])).toEqual({})
  expect(grantsOf([auditors], site).access!.fields.get('products')).toEqual(
    new Map(products.fields.map((field) => [field.name, 'read'])),
  )
  // Together: cost and supplier read through the auditors' row, and price kept read only, since the auditors' default
  // edit is capped by their actions before it adds up with the clerks' Update
  expect(levels([role('a', clerkRows), auditors])).toEqual({
    products: { price: 'read', cost: 'read', supplier: 'read' },
    suppliers: { terms: 'hidden' },
  })

  // Every type, *, covers no restricted field, and a row for a type replaces it within its role
  const every = role('c', [{ type: '*', actions: ['read', 'update'] }])
  expect(levels([every])).toEqual({ products: { cost: 'hidden' } })
  const overridden = role('d', [
    { type: '*', actions: ['read', 'update'] },
    { type: 'typ_products', actions: ['read', 'update'], fields: { fld_cost: 'edit' } },
  ])
  expect(levels([overridden])).toEqual({})

  // Other fields hidden shows only what a row names, and a type's title, which names its entries everywhere
  const narrow = role('e', [
    { type: 'typ_products', actions: ['read', 'update'], otherFields: 'hidden', fields: { fld_price: 'read' } },
  ])
  expect(levels([narrow])).toEqual({
    products: { title: 'read', price: 'read', cost: 'hidden', notes: 'hidden', supplier: 'hidden', sku: 'hidden' },
  })
  const untitled = role('f', [{ type: 'typ_products', actions: ['read', 'update'], otherFields: 'hidden' }])
  expect(levels([untitled]).products.title).toBe('read')
})

test("a role's field rules are checked: on named types only, by field id, and never hiding a title", async () => {
  const bad = async (rows: Array<Record<string, unknown>>) =>
    (await call('POST', '/roles', ada, { name: `Bad ${uuidv7()}`, types: rows })).status
  expect(await bad([{ type: '*', actions: ['read'], fields: { fld_price: 'read' } }])).toBe(422)
  expect(await bad([{ type: 'typ_products', actions: ['read'], fields: { fld_gone: 'read' } }])).toBe(422)
  expect(await bad([{ type: 'typ_products', actions: ['read'], fields: { fld_price: 'secret' } }])).toBe(422)
  expect(await bad([{ type: 'typ_products', actions: ['read'], otherFields: 'nothing' }])).toBe(422)
  const { body } = await call('POST', '/roles', ada, {
    name: 'Untitled',
    types: [{ type: 'typ_products', actions: ['read'], fields: { fld_title: 'hidden' } }],
  })
  expect(body.fields.types.messages).toEqual([
    "Title on Products can't be hidden, since it names its entries everywhere.",
  ])

  // Saved as sent, with Other fields left out where it's edit
  const id = await makeRole('Stored rules', [
    { type: 'typ_products', actions: ['update'], fields: { fld_price: 'read' }, otherFields: 'edit' },
  ])
  expect((await call('GET', `/roles/${id}`, ada)).body.data.types).toEqual([
    { type: 'typ_products', actions: ['read', 'update'], fields: { fld_price: 'read' } },
  ])
})

test('the session says which fields are below what the actions allow', async () => {
  const clerk = await person('Session clerk', [await makeRole('Session clerks', clerkRows)])
  const { permissions } = (await call('GET', '/session', clerk)).body.data
  expect(permissions.fields).toEqual({
    products: { price: 'read', cost: 'hidden', supplier: 'hidden' },
    suppliers: { terms: 'hidden' },
  })
  expect((await call('GET', '/session', ada)).body.data.permissions.fields).toEqual({})
})

// A supplier and a product of theirs, made by Ada, who can do everything
async function stock(title: string) {
  const supplier = (
    await call('POST', '/types/suppliers/entries', ada, {
      values: { name: `${title} Supply`, terms: `${title} net 30` },
      publish: true,
    })
  ).body.data
  const product = (
    await call('POST', '/types/products/entries', ada, {
      values: { title, price: 10, cost: 4, notes: `${title} notes`, supplier: supplier.id, sku: `${title}-1` },
      publish: true,
    })
  ).body.data
  return { supplier, product }
}

test('reads leave out hidden fields, through a session and through an MCP token', async () => {
  const clerk = await person('Reading clerk', [await makeRole('Reading clerks', clerkRows, ['chats'])])
  const token = (await call('POST', '/tokens', clerk, { name: 'Claude', scopes: ['drafts'] })).body.data.token
  const { supplier, product } = await stock('Lamp')
  const seen = ['title', 'price', 'notes', 'sku']

  for (const as of [clerk, { token }]) {
    const keys = (entry: { values: object }) => Object.keys(entry.values).sort()
    expect(keys((await call('GET', `/entries/${product.id}?status=draft&values=stored`, as)).body.data)).toEqual(
      [...seen].sort(),
    )
    expect(keys((await call('GET', `/types/products/entries/${product.id}`, as)).body.data)).toEqual([...seen].sort())
    const listed = (await call('GET', '/types/products/entries?status=draft', as)).body.data
    expect(listed.map(keys)).toEqual([[...seen].sort()])
    expect(keys((await call('GET', `/entries/${product.id}/versions/1`, as)).body.data)).toEqual([...seen].sort())
    // A linked entry leaves out what its own type's rules hide
    expect(keys((await call('GET', `/entries/${supplier.id}`, as)).body.data)).toEqual(['name'])
    // Search matches only what it can see
    expect((await call('GET', '/search?q=Lamp%20net&status=draft', as)).body.data).toEqual([])
    expect((await call('GET', '/search?q=Lamp%20notes&status=draft', as)).body.data).toHaveLength(1)
    // Filters, sorts and with on hidden fields are refused, as through links
    const where = (field: string) => encodeURIComponent(JSON.stringify([[{ field, op: 'exists' }]]))
    const doing = 'token' in as ? "This token's maker's roles don't let them" : "Your roles don't let you"
    expect((await call('GET', `/types/products/entries?where=${where('values.cost')}`, as)).status).toBe(403)
    expect(
      (
        await call(
          'GET',
          `/types/products/entries?order=${encodeURIComponent('{"values.supplier.values.name":"asc"}')}`,
          as,
        )
      ).status,
    ).toBe(403)
    expect((await call('GET', `/types/products/entries?with=${encodeURIComponent('["supplier"]')}`, as)).body).toEqual({
      message: `${doing} read Supplier on Products.`,
    })
    expect((await call('GET', `/types/products/entries?where=${where('values.price')}`, as)).status).toBe(200)
    // Used by, and bulk Archive's count, leave out links held in fields it can't see
    expect((await call('GET', `/entries/${supplier.id}/used-by`, as)).body.data).toEqual([])
    const ticked = { ids: [supplier.id] }
    expect((await call('POST', '/types/suppliers/entries/used-by', as, ticked)).body).toEqual({ data: { count: 0 } })
  }
  const ticked = { ids: [supplier.id] }
  expect((await call('POST', '/types/suppliers/entries/used-by', ada, ticked)).body).toEqual({ data: { count: 1 } })
  // And so do links from types it can't read
  const vendor = await person('Vendor', [await makeRole('Vendors', [{ type: 'typ_suppliers', actions: ['read'] }])])
  expect((await call('POST', '/types/suppliers/entries/used-by', vendor, ticked)).body).toEqual({ data: { count: 0 } })

  // An entry linked through with leaves out what its own type's rules hide, where the link itself shows
  const buyer = await person('Buyer', [
    await makeRole('Buyers', [
      { type: 'typ_products', actions: ['read'] },
      { type: 'typ_suppliers', actions: ['read'], fields: { fld_terms: 'hidden' } },
    ]),
  ])
  const linked = await call(
    'GET',
    `/types/products/entries/${product.id}?with=${encodeURIComponent('["supplier"]')}`,
    buyer,
  )
  expect(linked.body.data.values.supplier).toMatchObject({ id: supplier.id, values: { name: 'Lamp Supply' } })
  expect(Object.keys(linked.body.data.values.supplier.values)).toEqual(['name'])

  // The assistant's and MCP's tools read through the same API, and show each type as the person sees it
  const user = { id: clerk.id, email: 'clerk@example.com', name: clerk.name }
  const context = {
    ...toolContext(app, user, undefined, { types: site }),
    grants: await personGrants(db, clerk.id, site),
  }
  const run = async (name: string, input: unknown) => {
    const { content } = await callTool(
      tools.find((tool) => tool.name === name)!,
      context,
      input,
    )
    return JSON.parse((content[0] as { text: string }).text).data
  }
  const [type] = await run('list_content_types', { names: ['products'] })
  expect(type.fields.map((field: { name: string; readonly?: boolean }) => [field.name, !!field.readonly])).toEqual([
    ['title', false],
    ['price', true],
    ['notes', false],
    ['sku', false],
  ])
  expect(type.valuesType).not.toContain('cost')
})

test('API keys still read every field, restricted ones included', async () => {
  const { product } = await stock('Desk')
  const key = await createApiKey(db, 'Site')
  const { body } = await call(
    'GET',
    `/types/products/entries/${product.id}?with=${encodeURIComponent('["supplier"]')}`,
    {
      token: key,
    },
  )
  expect(body.data.values).toMatchObject({ cost: 4, supplier: { values: { terms: 'Desk net 30' } } })
})

test("saves keep fields someone can't edit as stored, and refuse a change to one", async () => {
  const clerk = await person('Saving clerk', [await makeRole('Saving clerks', clerkRows)])
  const { product, supplier } = await stock('Chair')
  const stored = async () =>
    (await db.selectFrom('entries').select('values').where('id', '=', product.id).executeTakeFirstOrThrow()).values

  // Left out, a field they can't edit keeps its value, and sent as it is, it passes
  const saving = { title: 'Chair', price: 10, notes: 'Chair notes', sku: 'C-2' }
  const saved = await call('PUT', `/entries/${product.id}`, clerk, { values: saving })
  expect(saved.status).toBe(200)
  expect(saved.body.data.values).toEqual({ title: 'Chair', price: 10, notes: 'Chair notes', sku: 'C-2' })
  expect(await stored()).toMatchObject({ cost: 4, supplier: supplier.id, price: 10, sku: 'C-2' })
  // A changed value is refused, naming the field
  expect(await call('PUT', `/entries/${product.id}`, clerk, { values: { ...saving, price: 12 } })).toEqual(
    refused("Your roles don't let you edit Price on Products."),
  )
  expect(await call('PUT', `/entries/${product.id}`, clerk, { values: { ...saving, cost: 1 } })).toEqual(
    refused("Your roles don't let you edit Cost on Products."),
  )
  expect(await stored()).toMatchObject({ cost: 4, price: 10 })

  // Bulk edits refuse that entry the same way
  const bulk = await call('PATCH', '/types/products/entries', clerk, {
    entries: [
      { id: product.id, values: { cost: 2 } },
      { id: (await stock('Stool')).product.id, values: { notes: 'Bulk notes' } },
    ],
  })
  expect(bulk.body.data.map((result: { status: number }) => result.status)).toEqual([403, 200])
  expect(bulk.body.data[0].message).toBe("Your roles don't let you edit Cost on Products.")

  // A new entry gets their defaults, and a token's save keeps to its maker's rules
  const token = (await call('POST', '/tokens', clerk, { name: 'Claude', scopes: ['drafts'] })).body.data.token
  expect(
    await call('POST', '/types/products/entries', { token }, { values: { title: 'Sofa', sku: 'S', price: 99 } }),
  ).toEqual(refused("This token's maker's roles don't let them edit Price on Products."))
  const made = await call('POST', '/types/products/entries', { token }, { values: { title: 'Sofa', sku: 'S' } })
  expect(made.status).toBe(201)

  // Find and replace matches only fields they can read, and changes only those they can edit
  await call('POST', '/types/products/entries', ada, {
    values: { title: 'Bench', sku: 'B', cost: 1, notes: 'Oak bench', supplier: supplier.id },
  })
  const reader = await person('Notes reader', [
    await makeRole('Notes readers', [
      { type: 'typ_products', actions: ['read', 'update'], fields: { fld_notes: 'read' } },
    ]),
  ])
  expect((await call('POST', '/replace', reader, { find: 'Oak', replace: 'Ash' })).body).toMatchObject({ data: [] })
  const replaced = await call('POST', '/replace', clerk, { find: 'Oak', replace: 'Ash' })
  const values = replaced.body.data.map((result: { data: { values: Record<string, unknown> } }) => result.data.values)
  expect(values.map((each: Record<string, unknown>) => [each.notes, 'cost' in each])).toEqual([['Ash bench', false]])
})

test("a required field someone can't edit says so, and beforeSave still writes a read only field", async () => {
  const priced = createApp(db, site, {
    hooks: { contentHooks: { products: { beforeSave: async ({ values }) => ({ ...values, price: 42 }) } } },
  })
  const clerk = await person('Hooked clerk', [
    await makeRole('Hooked clerks', [
      {
        type: 'typ_products',
        actions: ['create', 'read', 'update', 'publish'],
        fields: { fld_sku: 'read', fld_price: 'read' },
      },
    ]),
  ])
  const response = await priced.request('/v1/types/products/entries', {
    method: 'POST',
    headers: { cookie: clerk.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ values: { title: 'Lamp shade' } }),
  })
  expect(response.status).toBe(201)
  const { data } = await response.json()
  expect(data.values.price).toBe(42)

  const publish = await priced.request(`/v1/entries/${data.id}`, {
    method: 'PUT',
    headers: { cookie: clerk.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ values: { title: 'Lamp shade' }, publish: true }),
  })
  expect(publish.status).toBe(422)
  expect((await publish.json()).fields.sku.messages).toEqual([
    'This field is required.',
    "Your roles don't let you edit it, so someone whose roles do needs to.",
  ])
})

test('nobody gives or acts beyond what they can see, field by field, and keys and automations need every field', async () => {
  const lead = await person('Lead', [await makeRole('Leads', clerkRows, ['roles', 'people', 'keys', 'automations'])])
  // A role that would show more than they see
  expect(
    (
      await call('POST', '/roles', lead, {
        name: 'Cost readers',
        types: [{ type: 'typ_products', actions: ['read'], fields: { fld_cost: 'read' } }],
      })
    ).status,
  ).toBe(403)
  // One within what they see
  expect(
    (
      await call('POST', '/roles', lead, {
        name: 'Price readers',
        types: [{ type: 'typ_products', actions: ['read'], fields: { fld_supplier: 'hidden' } }],
      })
    ).status,
  ).toBe(201)
  // Giving roles, on an invite or someone's page, that show what they don't see
  const auditors = await makeRole('Cost auditors', [
    { type: 'typ_products', actions: ['read'], fields: { fld_cost: 'read' } },
  ])
  expect((await call('POST', '/invites', lead, { email: 'new@example.com', roles: [auditors] })).status).toBe(403)
  const someone = await person('Someone', [])
  expect((await call('PUT', `/users/${someone.id}/roles`, lead, { roles: [auditors] })).status).toBe(403)

  // A key reads every field, and so does an automation, which sends content out of the CMS
  expect((await call('POST', '/keys', lead, { name: 'Site', scopes: [] })).status).toBe(403)
  expect((await call('POST', '/automations', lead, {})).status).toBe(403)
  expect((await call('POST', '/automations', ada, {})).status).toBe(422)
})
