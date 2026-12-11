import { createApp } from '../src/app'
import { uuidv7 } from '../src/db'
import { createApiKey } from '../src/keys'
import type { ContentType } from '../src/types'
import { db } from './database'
import { setUp } from './fixtures'
import { afterAll, beforeAll, expect, test } from 'vitest'

// Filters and sorts inside groups and through links, the operators for text and lists, not, publishedAt and
// delivery.maxPerPage

const companies: ContentType = {
  id: 'typ_companies',
  name: 'companies',
  label: 'Companies',
  structure: 'collection',
  fields: [{ id: 'fld_company_name', type: 'text', name: 'name' }],
}

const people: ContentType = {
  id: 'typ_people',
  name: 'people',
  label: 'People',
  structure: 'collection',
  fields: [
    { id: 'fld_person_name', type: 'text', name: 'name' },
    { id: 'fld_company', type: 'relationship', name: 'company', options: { types: ['typ_companies'], maximum: 1 } },
  ],
}

const tags: ContentType = {
  id: 'typ_tags',
  name: 'tags',
  label: 'Tags',
  structure: 'collection',
  fields: [{ id: 'fld_tag_slug', type: 'identifier', name: 'slug' }],
}

const posts: ContentType = {
  id: 'typ_posts',
  name: 'posts',
  label: 'Posts',
  structure: 'collection',
  fields: [
    { id: 'fld_title', type: 'text', name: 'title' },
    {
      id: 'fld_seo',
      type: 'group',
      name: 'seo',
      options: {
        fields: [
          { id: 'fld_seo_title', type: 'text', name: 'title' },
          {
            id: 'fld_meta',
            type: 'group',
            name: 'meta',
            options: { fields: [{ id: 'fld_robots', type: 'text', name: 'robots' }] },
          },
        ],
      },
    },
    { id: 'fld_author', type: 'relationship', name: 'author', options: { types: ['typ_people'], maximum: 1 } },
    { id: 'fld_tags', type: 'relationship', name: 'tags', options: { types: ['typ_tags'] } },
    { id: 'fld_hero', type: 'media', name: 'hero', options: { maximum: 1 } },
    {
      id: 'fld_topics',
      type: 'checkbox',
      name: 'topics',
      options: { choices: [{ value: 'News' }, { value: 'news' }, { value: 'tech' }] },
    },
    {
      id: 'fld_credits',
      type: 'repeater',
      name: 'credits',
      options: { fields: [{ id: 'fld_role', type: 'text', name: 'role' }] },
    },
  ],
}

const types = new Map([companies, people, tags, posts].map((type) => [type.name, type]))
const app = createApp(db, types, { delivery: { maxPerPage: 200, maxDepth: 2, depth: 1 } })
const ids: Record<string, string> = {}
let key: string
let cookie: string

// An entry, live unless it's a draft or archived, with its live copy published at the time given
async function insert(
  name: string,
  type: string,
  values: Record<string, unknown>,
  { live = true, archived = false, publishedAt = '2026-06-01' } = {},
) {
  ids[name] = uuidv7()
  const { archived_at, created_by, updated_by, taken_down_at, ...row } = await db
    .insertInto('entries')
    .values({ id: ids[name], type, values, slug: name, archived_at: archived ? new Date() : null })
    .returningAll()
    .executeTakeFirstOrThrow()
  await db.insertInto('entry_versions').values({ entry_id: ids[name], number: 1, values }).execute()
  if (live && !archived) {
    await db
      .insertInto('published_entries')
      .values({ ...row, version: 1, published_at: new Date(publishedAt) })
      .execute()
  }
}

beforeAll(async () => {
  ;({ cookie } = await setUp())
  key = await createApiKey(db, 'Website')

  ids.photo = uuidv7()
  ids.chart = uuidv7()
  await db
    .insertInto('media')
    .values([
      { id: ids.photo, disk: 'local', path: 'photo.jpg', name: 'photo.jpg', mime: 'image/jpeg', size: 1, width: 1200 },
      { id: ids.chart, disk: 'local', path: 'chart.png', name: 'chart.png', mime: 'image/png', size: 1, width: 400 },
    ])
    .execute()

  await insert('acme', 'companies', { name: 'Acme' })
  await insert('globex', 'companies', { name: 'Globex' })
  await insert('ada', 'people', { name: 'Ada', company: ids.acme })
  await insert('grace', 'people', { name: 'Grace', company: ids.globex })
  await insert('news', 'tags', { slug: 'news' })
  await insert('tech', 'tags', { slug: 'tech' })
  // Only a draft, so live reads can't link to it, and archived, which no read links to
  await insert('secret', 'tags', { slug: 'secret' }, { live: false })
  await insert('gone', 'tags', { slug: 'gone' }, { archived: true })

  await insert(
    'first',
    'posts',
    {
      title: 'Release notes',
      seo: { title: 'Sorlo 1.0 is out', meta: { robots: 'index' } },
      author: ids.ada,
      tags: [ids.news, ids.tech],
      hero: ids.photo,
      topics: ['News'],
    },
    { publishedAt: '2026-03-01' },
  )
  await insert(
    'second',
    'posts',
    {
      title: 'A guide',
      seo: { title: 'How to start' },
      author: ids.grace,
      tags: [ids.tech, ids.secret],
      hero: ids.chart,
      topics: ['news', 'tech'],
    },
    { publishedAt: '2026-01-01' },
  )
  await insert('third', 'posts', { title: 'Untagged', tags: [ids.gone] }, { publishedAt: '2026-02-01' })
})

afterAll(() => db.destroy())

const get = async (path: string, headers: Record<string, string> = { authorization: `Bearer ${key}` }) => {
  const response = await app.request(`/v1${path}`, { headers })
  return { status: response.status, body: await response.json() }
}

const params = (query: Record<string, unknown>) =>
  new URLSearchParams(
    Object.entries(query).map(([name, value]) => [name, typeof value === 'string' ? value : JSON.stringify(value)]),
  )

// The slugs of the posts a query finds, live or, with draft, drafts as a person reads them
async function find(query: Record<string, unknown>, draft = false) {
  const { status, body } = draft
    ? await get(`/types/posts/entries?${params({ ...query, status: 'draft' })}`, { cookie, origin: 'http://localhost' })
    : await get(`/types/posts/entries?${params(query)}`)
  expect(status, JSON.stringify(body)).toBe(200)
  return body.data.map((entry: { slug: string }) => entry.slug)
}

const rejects = async (query: Record<string, unknown>) => (await get(`/types/posts/entries?${params(query)}`)).body

const where = (field: string, op: string, value?: unknown) => ({ where: [[{ field, op, value }]] })

test('filters and sorts by fields inside groups, at any depth', async () => {
  expect(await find(where('values.seo.title', 'contains', 'Sorlo'))).toEqual(['first'])
  expect(await find(where('values.seo.meta.robots', '=', 'index'))).toEqual(['first'])
  expect(await find(where('values.seo.meta.robots', 'not exists'))).toEqual(['second', 'third'])
  expect(await find({ order: { 'values.seo.title': 'asc' } })).toEqual(['second', 'first', 'third'])
})

test('filters through relationship fields, by the linked entry as a query of its type names it', async () => {
  expect(await find(where('values.author.values.name', '=', 'Grace'))).toEqual(['second'])
  expect(await find(where('values.author.slug', 'in', ['ada', 'grace']))).toEqual(['first', 'second'])
  // Two links along, up to delivery.maxDepth
  expect(await find(where('values.author.values.company.values.name', '=', 'Acme'))).toEqual(['first'])
  // A list matches when any of what it links to does
  expect(await find(where('values.tags.slug', '=', 'tech'))).toEqual(['first', 'second'])
  expect(await find(where('values.tags.id', '=', ids.news))).toEqual(['first'])
})

test('links reach only what the read can see: live copies, or drafts that are not archived', async () => {
  expect(await find(where('values.tags.slug', '=', 'secret'))).toEqual([])
  expect(await find(where('values.tags.slug', '=', 'secret'), true)).toEqual(['second'])
  expect(await find(where('values.tags.slug', '=', 'gone'), true)).toEqual([])
})

test('filters through media fields by their properties', async () => {
  expect(await find(where('values.hero.mime', '=', 'image/png'))).toEqual(['second'])
  expect(await find(where('values.hero.width', '>', 1000))).toEqual(['first'])
})

test('sorts through links that hold one', async () => {
  // Missing values sort first when descending, as Postgres sorts nulls
  expect(await find({ order: { 'values.author.values.name': 'desc' } })).toEqual(['third', 'second', 'first'])
  expect(await find({ order: { 'values.hero.width': 'asc' } })).toEqual(['second', 'first', 'third'])
})

test('includes finds a value in a list, by its exact value', async () => {
  expect(await find(where('values.tags', 'includes', ids.news))).toEqual(['first'])
  expect(await find(where('values.topics', 'includes', 'news'))).toEqual(['second'])
  // A missing list includes nothing
  expect(await find(where('values.topics', 'not includes', 'News'))).toEqual(['second', 'third'])
})

test('text comparisons heed case, unless they ignore it', async () => {
  const ignoring = (field: string, op: string, value: unknown) => ({
    where: [[{ field, op, value, ignoreCase: true }]],
  })

  expect(await find(where('values.title', 'starts with', 'Release'))).toEqual(['first'])
  expect(await find(where('values.title', 'starts with', 'release'))).toEqual([])
  expect(await find(ignoring('values.title', 'starts with', 'release'))).toEqual(['first'])
  expect(await find(where('values.title', 'ends with', 'guide'))).toEqual(['second'])
  expect(await find(ignoring('values.title', 'ends with', 'GUIDE'))).toEqual(['second'])
  expect(await find(where('values.title', 'contains', 'NOTES'))).toEqual([])
  expect(await find(ignoring('values.title', 'contains', 'NOTES'))).toEqual(['first'])
  expect(await find(ignoring('values.title', 'not contains', 'NOTES'))).toEqual(['second', 'third'])
  expect(await find(where('slug', 'starts with', 'th'))).toEqual(['third'])
  // Wildcards are text like any other
  expect(await find(where('values.title', 'starts with', '%'))).toEqual([])

  expect(await find(where('values.title', '=', 'untagged'))).toEqual([])
  expect(await find(ignoring('values.title', '=', 'untagged'))).toEqual(['third'])
  expect(await find(ignoring('values.title', '=', 'untag'))).toEqual([])
  expect(await find(ignoring('values.title', '!=', 'UNTAGGED'))).toEqual(['first', 'second'])
  expect(await find(ignoring('values.title', 'in', ['a guide', 'UNTAGGED']))).toEqual(['second', 'third'])
  expect(await find(ignoring('values.title', 'not in', ['a guide']))).toEqual(['first', 'third'])
  expect(await find(ignoring('slug', '=', 'FIRST'))).toEqual(['first'])
  // Through links too
  expect(await find(ignoring('values.author.values.name', '=', 'grace'))).toEqual(['second'])
})

test('not matches what its conditions do not, missing values included', async () => {
  const not = (...conditions: Array<object>) => ({ not: [conditions] })
  const has = (slug: string) => ({ field: 'values.tags.slug', op: '=', value: slug })

  expect(await find({ where: [[not(has('tech'))]] })).toEqual(['third'])
  expect(await find({ where: [[not({ field: 'values.seo.meta.robots', op: '=', value: 'index' })]] })).toEqual([
    'second',
    'third',
  ])
  expect(await find({ where: [[{ field: 'values.tags', op: 'exists' }, not(has('news'))]] })).toEqual([
    'second',
    'third',
  ])
  // Groups inside a not: neither news nor untagged
  expect(
    await find({ where: [[{ not: [[has('news')], [{ field: 'values.title', op: '=', value: 'Untagged' }]] }]] }),
  ).toEqual(['second'])
  expect(await find({ where: [[{ not: [[{ not: [[has('news')]] }]] }]] })).toEqual(['first'])
})

test('filters and sorts by publishedAt', async () => {
  expect(await find({ order: { publishedAt: 'desc' } })).toEqual(['first', 'third', 'second'])
  expect(await find(where('publishedAt', '<', '2026-02-15'))).toEqual(['second', 'third'])
  expect(await find({ order: { publishedAt: 'asc' } }, true)).toEqual(['second', 'third', 'first'])
})

test('pages hold up to delivery.maxPerPage', async () => {
  expect((await get(`/types/posts/entries?perPage=200`)).status).toBe(200)
  expect(await rejects({ perPage: '201' })).toEqual({ message: 'perPage must be a whole number from 1 to 200.' })
  expect(() => createApp(db, types, { delivery: { maxPerPage: 0 } })).toThrow('delivery.maxPerPage')
})

test("rejects paths, operators and nesting it can't check", async () => {
  expect(await rejects(where('values.seo.nope', '=', 'x'))).toEqual({
    message: 'Unknown field "values.seo.nope". values.seo holds title, meta.',
  })
  expect(await rejects(where('values.credits.role', '=', 'x'))).toEqual({
    message: "values.credits holds a list of items, which filters and sorts can't reach into.",
  })
  expect(await rejects(where('values.title.x', '=', 'x'))).toEqual({
    message: 'Unknown field "values.title.x". values.title has no fields inside it.',
  })
  expect(await rejects(where('values.author.values.nope', '=', 'x'))).toEqual({
    message:
      'Unknown field "values.author.values.nope". Use values.author.values.<name> for one of people\'s fields, ' +
      'or one of id, slug, uri, parentId, position, createdAt, updatedAt, publishedAt.',
  })
  expect(await rejects(where('values.author.values.company.values.name.x', '=', 'x'))).toEqual({
    message:
      'Unknown field "values.author.values.company.values.name.x". ' +
      'values.author.values.company.values.name has no fields inside it.',
  })
  expect(await rejects(where('values.hero.nope', '=', 'x'))).toEqual({
    message: expect.stringContaining('Unknown field "values.hero.nope". Use one of id, name, mime'),
  })
  expect(await rejects(where('values.author.values.name', 'starts with', 5))).toEqual({
    message: 'values.author.values.name starts with needs text.',
  })
  // Three links along is past this app's maxDepth of 2
  const deep: ContentType = {
    ...companies,
    fields: [...companies.fields, { id: 'fld_owner', type: 'relationship', name: 'owner', options: { maximum: 1 } }],
  }
  const deeper = createApp(db, new Map([...types, ['companies', deep]]), { delivery: { maxDepth: 2, depth: 1 } })
  const response = await deeper.request(
    `/v1/types/posts/entries?${params(where('values.author.values.company.values.owner.slug', '=', 'x'))}`,
    { headers: { authorization: `Bearer ${key}` } },
  )
  expect(await response.json()).toEqual({
    message: 'values.author.values.company.values.owner.slug goes through more than 2 links.',
  })

  expect(await rejects(where('values.title', 'includes', 'x'))).toEqual({
    message: "values.title isn't a list, so it can't use includes.",
  })
  expect(await rejects(where('values.author', 'includes', ids.ada))).toEqual({
    message: "values.author isn't a list, so it can't use includes.",
  })
  const ignoring = (field: string, op: string, value: unknown, ignoreCase: unknown = true) => ({
    where: [[{ field, op, value, ignoreCase }]],
  })
  expect(await rejects(ignoring('values.title', '>', 'a'))).toEqual({ message: "values.title > can't ignore case." })
  expect(await rejects(ignoring('createdAt', '=', '2026-01-01'))).toEqual({ message: "createdAt = can't ignore case." })
  expect(await rejects(ignoring('values.title', 'exists', undefined))).toEqual({
    message: "values.title exists can't ignore case.",
  })
  expect(await rejects(ignoring('values.title', 'in', ['a', 5]))).toEqual({
    message: 'values.title in needs text to ignore case.',
  })
  expect(await rejects(ignoring('values.title', '=', 'a', 'yes'))).toEqual({
    message: 'values.title = needs ignoreCase true or false.',
  })
  expect(await rejects(where('values.title', 'like', 'a'))).toEqual({
    message: expect.stringContaining('Unknown operator "like".'),
  })
  expect(await rejects(where('createdAt', 'starts with', '2026'))).toEqual({
    message: "createdAt can't use starts with.",
  })
  expect(await rejects(where('values.title', 'ends with', 5))).toEqual({
    message: 'values.title ends with needs text.',
  })
  expect(await rejects({ order: { 'values.tags.slug': 'asc' } })).toEqual({
    message: "Sort by values.tags.slug can't, since values.tags holds a list.",
  })

  let nested: object = { field: 'values.title', op: '=', value: 'x' }
  for (let i = 0; i < 6; i++) nested = { not: [[nested]] }
  expect(await rejects({ where: [[nested]] })).toEqual({ message: 'not nests 5 deep at most.' })
  expect(await rejects({ where: [[{ not: 'nope' }]] })).toEqual({
    message: expect.stringContaining('where must be a list of condition groups'),
  })
})

test('Select all takes the same filters', async () => {
  const { status, body } = await get(`/types/posts/entries/ids?${params(where('values.tags.slug', '=', 'secret'))}`, {
    cookie,
    origin: 'http://localhost',
  })
  expect(status).toBe(200)
  expect(body.data).toEqual([ids.second])
})
