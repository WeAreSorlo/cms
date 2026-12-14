import { loadContentMigrations } from '../src/content'
import { uuidv7 } from '../src/db'
import { Migration, loadMigrations, migrate, migrationsDir, readMigrations, rollback, status } from '../src/migrator'
import { db, resetDb } from './database'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, expect, test } from 'vitest'

beforeEach(resetDb)
afterAll(() => db.destroy())

// Creates a table on the way up and drops it on the way down
const table = (name: string): Migration => ({
  up: (db) => db.schema.createTable(name).addColumn('id', 'integer').execute(),
  down: (db) => db.schema.dropTable(name).execute(),
})

const tables = async () => (await db.introspection.getTables()).map((table) => table.name).sort()

test('runs pending migrations as a batch and rolls back one batch at a time', async () => {
  const first = { '2026_01_01_a': table('a'), '2026_01_02_b': table('b') }
  expect(await migrate(db, first)).toEqual(['2026_01_01_a', '2026_01_02_b'])
  expect(await migrate(db, first)).toEqual([])

  const later = { ...first, '2026_01_03_c': table('c') }
  expect(await migrate(db, later)).toEqual(['2026_01_03_c'])
  expect(await status(db, later)).toEqual([
    { name: '2026_01_01_a', batch: 1 },
    { name: '2026_01_02_b', batch: 1 },
    { name: '2026_01_03_c', batch: 2 },
  ])

  expect(await rollback(db, later)).toEqual(['2026_01_03_c'])
  expect(await tables()).toEqual(['a', 'b', 'migrations'])

  expect(await rollback(db, later)).toEqual(['2026_01_02_b', '2026_01_01_a'])
  expect(await tables()).toEqual(['migrations'])
  expect(await status(db, later)).toEqual([
    { name: '2026_01_01_a', batch: null },
    { name: '2026_01_02_b', batch: null },
    { name: '2026_01_03_c', batch: null },
  ])

  expect(await rollback(db, later)).toEqual([])
})

test('a failing migration leaves nothing behind and stops the batch', async () => {
  const failing: Migration = {
    up: async (db) => {
      await db.schema.createTable('half_done').addColumn('id', 'integer').execute()
      throw new Error('Something broke')
    },
    down: async () => {},
  }
  const migrations = { '2026_01_01_a': table('a'), '2026_01_02_fails': failing, '2026_01_03_c': table('c') }

  await expect(migrate(db, migrations)).rejects.toThrow('Something broke')
  expect(await tables()).toEqual(['a', 'migrations'])
  expect(await status(db, migrations)).toEqual([
    { name: '2026_01_01_a', batch: 1 },
    { name: '2026_01_02_fails', batch: null },
    { name: '2026_01_03_c', batch: null },
  ])
})

test('sets of migrations run in the order given, as one batch, and roll back in reverse', async () => {
  // The CMS's migrations run before the site project's, even ones with earlier names
  const cms = { '2026_02_01_cms': table('cms') }
  const content = { '2026_01_01_content': table('content') }
  expect(await migrate(db, cms, content)).toEqual(['2026_02_01_cms', '2026_01_01_content'])
  expect(await status(db, content)).toEqual([{ name: '2026_01_01_content', batch: 1 }])
  expect(await rollback(db, { ...cms, ...content })).toEqual(['2026_01_01_content', '2026_02_01_cms'])
})

test("loads a folder's migrations, skipping other files, and needs an up and a down in content migrations", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sorlo-migrations-'))
  await writeFile(join(dir, '2026_01_01_000000_blog.ts'), 'export const up = () => {}\nexport const down = () => {}\n')
  await writeFile(join(dir, '.snapshot.json'), '{}')
  await writeFile(join(dir, 'notes.md'), 'Not a migration')
  expect(Object.keys(await loadContentMigrations(dir))).toEqual(['2026_01_01_000000_blog'])
  expect(await loadMigrations(join(dir, 'missing'))).toEqual({})

  await writeFile(join(dir, '2026_01_02_000000_docs.ts'), 'export const up = () => {}\n')
  await expect(loadContentMigrations(dir)).rejects.toThrow(
    'The content migration 2026_01_02_000000_docs must export an up and a down function.',
  )
})

test('loads a migration as its file is now, after it was edited since it was first loaded', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sorlo-migrations-'))
  const file = join(dir, '2026_01_01_000000_blog.ts')
  await writeFile(file, "export const up = () => 'first'\nexport const down = () => {}\n")
  expect(await (await loadContentMigrations(dir))['2026_01_01_000000_blog'].up({} as any)).toBe('first')
  await writeFile(file, "export const up = () => 'second'\nexport const down = () => {}\n")
  expect(await (await loadContentMigrations(dir))['2026_01_01_000000_blog'].up({} as any)).toBe('second')
})

test("won't load a migration whose file changed after it was read, so what was read of it is what runs", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sorlo-migrations-'))
  const file = join(dir, '2026_01_01_000000_blog.ts')
  await writeFile(file, "// TODO: write it\nexport const up = () => 'stub'\nexport const down = () => {}\n")
  const [read] = await readMigrations(dir)
  await writeFile(file, "export const up = () => 'written'\nexport const down = () => {}\n")
  await expect(read.load()).rejects.toThrow('It changed while it loaded. Load it again.')
})

test('refuses to roll back a migration whose file is gone', async () => {
  await migrate(db, { '2026_01_01_a': table('a') })
  await expect(rollback(db, {})).rejects.toThrow("Can't roll back 2026_01_01_a, its file is missing")
})

// The migration adding roles, which the tests of the migrations before it stop short of
const roles = '2026_12_14_000030_add_roles'

test("the CMS's own migrations run forward and back", async () => {
  const migrations = await loadMigrations(migrationsDir)
  expect(Object.keys(migrations)).toEqual([
    '2026_10_28_000000_create_users_table',
    '2026_10_28_000001_create_sessions_table',
    '2026_10_28_000002_create_entries_table',
    '2026_10_28_000003_create_entry_versions_table',
    '2026_10_28_000004_create_api_keys_table',
    '2026_10_28_000005_create_media_table',
    '2026_10_28_000006_create_entry_relations_table',
    '2026_10_28_000007_create_forms_table',
    '2026_10_28_000008_create_form_versions_table',
    '2026_10_28_000009_create_submissions_table',
    '2026_10_28_000010_create_events_table',
    '2026_10_28_000011_create_automations_table',
    '2026_10_28_000012_create_automation_runs_table',
    '2026_10_28_000013_create_published_entries_table',
    '2026_10_30_000014_add_api_key_permissions',
    '2026_10_30_000015_add_version_names_and_publishes',
    '2026_10_31_000016_add_version_parents',
    '2026_11_02_000017_create_personal_tokens_table',
    '2026_11_02_000018_create_chats_tables',
    '2026_11_02_000019_add_changes_through_ai',
    '2026_11_02_000020_add_proposal_publishing',
    '2026_11_02_000021_add_form_first_opened',
    '2026_11_02_000022_add_type_proposals',
    '2026_11_02_000023_create_rebuilds_table',
    '2026_11_03_000024_add_chat_message_files',
    '2026_11_03_000025_add_published_via',
    '2026_11_03_000026_add_entry_take_downs',
    '2026_11_03_000027_add_people',
    '2026_11_03_000028_add_reset_makers',
    '2026_11_12_000029_add_neutral_chat_parts',
    '2026_12_14_000030_add_roles',
  ])

  await migrate(db, migrations)
  expect(await tables()).toEqual([
    'api_keys',
    'automation_runs',
    'automations',
    'chat_messages',
    'chats',
    'entries',
    'entry_relations',
    'entry_versions',
    'events',
    'form_versions',
    'forms',
    'invites',
    'media',
    'migrations',
    'password_resets',
    'personal_tokens',
    'proposals',
    'published_entries',
    'rebuilds',
    'roles',
    'sessions',
    'submissions',
    'user_roles',
    'users',
  ])

  await rollback(db, migrations)
  expect(await tables()).toEqual(['migrations'])
})

test('the migration that adds live copies publishes every saved entry that is not archived, as it stands', async () => {
  const migrations = await loadMigrations(migrationsDir)
  const published = '2026_10_28_000013_create_published_entries_table'
  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name < published)))

  const user = uuidv7()
  await db.insertInto('users').values({ id: user, name: 'Ada', email: 'ada@example.com', password_hash: 'x' }).execute()
  await db.insertInto('api_keys').values({ id: uuidv7(), name: 'Website', token_hash: 'x' }).execute()

  const entry = (type: string, values: object, columns: object = {}) => ({ id: uuidv7(), type, values, ...columns })
  // A content migration has changed its values since its newest version
  const post = entry('blog', { headline: 'Hello' }, { slug: 'hello' })
  const guide = entry('docs', { title: 'Guide' }, { slug: 'guide', uri: 'guide', position: 0 })
  const install = entry('docs', { title: 'Install' }, { slug: 'install', uri: 'guide/install', parent_id: guide.id })
  const archived = entry('blog', { title: 'Old' }, { slug: 'old', archived_at: new Date() })
  // A singleton that's been opened but never saved
  const home = entry('home', {})
  await db.insertInto('entries').values([post, guide, install, archived, home]).execute()
  const version = (entry: { id: string }, number: number, created_at = new Date()) => ({
    entry_id: entry.id,
    number,
    values: {},
    created_by: user,
    created_at,
  })
  await db
    .insertInto('entry_versions')
    .values([
      version(post, 1, new Date('2026-10-01')),
      version(post, 2, new Date('2026-10-02')),
      version(guide, 1),
      version(install, 1),
      version(archived, 1),
    ])
    .execute()

  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name <= published)))
  const live = await db.selectFrom('published_entries').selectAll().execute()
  expect(live.map((row) => row.id).sort()).toEqual([post.id, guide.id, install.id].sort())
  expect(live.find((row) => row.id === post.id)).toMatchObject({
    type: 'blog',
    values: { headline: 'Hello' },
    slug: 'hello',
    version: 2,
    published_at: new Date('2026-10-02'),
    published_by: user,
  })
  expect(live.find((row) => row.id === install.id)).toMatchObject({ parent_id: guide.id, uri: 'guide/install' })
  // Keys read what's live as before, and none can preview
  expect(await db.selectFrom('api_keys').select('scopes').execute()).toEqual([{ scopes: [] }])

  expect(await rollback(db, migrations)).toEqual([published])
  expect(await tables()).not.toContain('published_entries')
  expect(await db.selectFrom('entries').select('id').execute()).toHaveLength(5)
})

test('the migration that adds key permissions gives every key types and submit, which every key could do before', async () => {
  const migrations = await loadMigrations(migrationsDir)
  const permissions = '2026_10_30_000014_add_api_key_permissions'
  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name < permissions)))
  await db
    .insertInto('api_keys')
    .values([
      { id: uuidv7(), name: 'Website', token_hash: 'a' },
      { id: uuidv7(), name: 'Previews', token_hash: 'b', scopes: ['preview'] },
    ])
    .execute()

  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name <= permissions)))
  const keys = () => db.selectFrom('api_keys').selectAll().orderBy('name').execute()
  expect(await keys()).toMatchObject([
    { name: 'Previews', scopes: ['preview', 'types', 'submit'], created_by: null, last_used_at: null },
    { name: 'Website', scopes: ['types', 'submit'], created_by: null, last_used_at: null },
  ])

  expect(await rollback(db, migrations)).toEqual([permissions])
  expect((await keys()).map(({ scopes, ...rest }) => [scopes, Object.keys(rest)])).toEqual([
    [['preview'], ['id', 'name', 'token_hash', 'created_at']],
    [[], ['id', 'name', 'token_hash', 'created_at']],
  ])
})

test('the migration that names versions gives each live version the publish its live copy records', async () => {
  const migrations = await loadMigrations(migrationsDir)
  const names = '2026_10_30_000015_add_version_names_and_publishes'
  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name < names)))

  const user = uuidv7()
  await db.insertInto('users').values({ id: user, name: 'Ada', email: 'ada@example.com', password_hash: 'x' }).execute()
  const post = { id: uuidv7(), type: 'blog', values: {}, slug: 'hello' }
  const draft = { id: uuidv7(), type: 'blog', values: {}, slug: 'draft' }
  await db.insertInto('entries').values([post, draft]).execute()
  const version = (entry: { id: string }, number: number) => ({
    entry_id: entry.id,
    number,
    values: {},
    created_by: user,
  })
  await db
    .insertInto('entry_versions')
    .values([version(post, 1), version(post, 2), version(post, 3), version(draft, 1)])
    .execute()
  const at = new Date('2026-10-05T09:00:00Z')
  await db
    .insertInto('published_entries')
    .values({ ...post, created_at: at, updated_at: at, version: 2, published_at: at, published_by: user })
    .execute()

  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name <= names)))
  const versionsOf = (entry: { id: string }) =>
    db
      .selectFrom('entry_versions')
      .select(['number', 'name', 'published_at', 'published_by'])
      .where('entry_id', '=', entry.id)
      .orderBy('number')
      .execute()
  const unpublished = { name: null, published_at: null, published_by: null }
  expect(await versionsOf(post)).toEqual([
    { number: 1, ...unpublished },
    { number: 2, name: null, published_at: at, published_by: user },
    { number: 3, ...unpublished },
  ])
  expect(await versionsOf(draft)).toEqual([{ number: 1, ...unpublished }])

  expect(await rollback(db, migrations)).toEqual([names])
  const columns = await db.introspection.getTables()
  expect(columns.find((table) => table.name === 'entry_versions')?.columns.map((column) => column.name)).toEqual([
    'entry_id',
    'number',
    'values',
    'migration',
    'created_by',
    'created_at',
  ])
})

test("the migration that records versions' parents gives each version the parent its entry has now", async () => {
  const migrations = await loadMigrations(migrationsDir)
  const parents = '2026_10_31_000016_add_version_parents'
  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name < parents)))

  const guide = { id: uuidv7(), type: 'docs', values: {}, slug: 'guide', uri: 'guide', position: 0 }
  const install = { id: uuidv7(), type: 'docs', values: {}, slug: 'install', parent_id: guide.id, position: 0 }
  await db.insertInto('entries').values([guide, install]).execute()
  const version = (entry: { id: string }, number: number) => ({ entry_id: entry.id, number, values: {} })
  await db
    .insertInto('entry_versions')
    .values([version(guide, 1), version(install, 1), version(install, 2)])
    .execute()

  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name <= parents)))
  const parentsOf = async (entry: { id: string }) =>
    (
      await db
        .selectFrom('entry_versions')
        .select('parent_id')
        .where('entry_id', '=', entry.id)
        .orderBy('number')
        .execute()
    ).map((row) => row.parent_id)
  expect(await parentsOf(guide)).toEqual([null])
  expect(await parentsOf(install)).toEqual([guide.id, guide.id])

  expect(await rollback(db, migrations)).toEqual([parents])
  const columns = (await db.introspection.getTables()).find((table) => table.name === 'entry_versions')?.columns
  expect(columns?.map((column) => column.name)).not.toContain('parent_id')
})

test('the migrations for changes through AI keep closed forms closed, and count every form so far as opened', async () => {
  const migrations = await loadMigrations(migrationsDir)
  const upTo = (last: string) => Object.fromEntries(Object.entries(migrations).filter(([name]) => name <= last))
  const changes = '2026_11_02_000019_add_changes_through_ai'
  const opened = '2026_11_02_000021_add_form_first_opened'
  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name < changes)))
  await migrate(db, upTo(changes))
  const form = (name: string, open: boolean) => ({ id: uuidv7(), name, label: name, fields: '[]', version: 1, open })
  await db
    .insertInto('forms')
    .values([form('sign_ups', true), form('made_by_ai', false)])
    .execute()

  // Without the open column every form takes submissions, so a closed one stops the rollback
  await expect(rollback(db, migrations)).rejects.toThrow("Can't roll back while forms are closed")
  expect(await db.selectFrom('forms').select('name').where('open', '=', false).execute()).toEqual([
    { name: 'made_by_ai' },
  ])

  await migrate(db, upTo(opened))
  expect(await db.selectFrom('forms').select(['name', 'first_opened_at']).orderBy('name').execute()).toEqual([
    { name: 'made_by_ai', first_opened_at: expect.any(Date) },
    { name: 'sign_ups', first_opened_at: expect.any(Date) },
  ])
  expect(await rollback(db, migrations)).toEqual([opened, '2026_11_02_000020_add_proposal_publishing'])
  await db.updateTable('forms').set({ open: true }).execute()
  expect(await rollback(db, migrations)).toEqual([changes])
})

test("the migration for content types' proposals keeps every proposal's target, and rolls back only without them", async () => {
  const migrations = await loadMigrations(migrationsDir)
  const types = '2026_11_02_000022_add_type_proposals'
  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name < types)))
  const user = uuidv7()
  const chat = uuidv7()
  const entry = uuidv7()
  await db.insertInto('users').values({ id: user, name: 'Ada', email: 'ada@example.com', password_hash: '' }).execute()
  await db.insertInto('chats').values({ id: chat, user_id: user }).execute()
  const proposal = (kind: 'entry' | 'type', target_id: string) => ({
    id: uuidv7(),
    chat_id: chat,
    call_id: 'toolu_1',
    kind,
    target_id,
    is_new: true,
    after: {},
  })
  // Before the column's rename
  const { call_id, ...before } = proposal('entry', entry)
  await db
    .insertInto('proposals')
    .values({ ...before, tool_use_id: call_id } as never)
    .execute()

  await migrate(db, migrations)
  const type = proposal('type', 'typ_k3x9q2mz')
  await db
    .insertInto('proposals')
    .values({ ...type, wrote: { file: '2026_11_02_120000_jobs.ts', notes: [] } })
    .execute()
  expect(await db.selectFrom('proposals').select('target_id').orderBy('id').execute()).toEqual([
    { target_id: entry },
    { target_id: 'typ_k3x9q2mz' },
  ])

  // A type's id isn't a uuid, so its proposals stop the rollback
  await expect(rollback(db, migrations)).rejects.toThrow("Can't roll back while proposals of content types exist")
  await db.deleteFrom('proposals').where('kind', '=', 'type').execute()
  expect(await rollback(db, migrations)).toEqual([types])
  const columns = (await db.introspection.getTables()).find((table) => table.name === 'proposals')?.columns
  expect(columns?.find((column) => column.name === 'target_id')?.dataType).toBe('uuid')
  expect(columns?.map((column) => column.name)).not.toContain('wrote')
  expect(await db.selectFrom('proposals').select('target_id').execute()).toEqual([{ target_id: entry }])
})

test('the migrations for managing people roll back, leaving someone removed unable to sign in', async () => {
  const migrations = await loadMigrations(migrationsDir)
  const people = '2026_11_03_000027_add_people'
  const makers = '2026_11_03_000028_add_reset_makers'
  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name < people)))
  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name < roles)))

  const id = uuidv7()
  const removed = { removed_at: new Date(), password_hash: '' }
  await db
    .insertInto('users')
    .values({ id, name: 'Sam', email: 'sam@example.com', ...removed })
    .execute()
  await db
    .insertInto('invites')
    .values({ id: uuidv7(), email: 'jo@example.com', token_hash: 'x', expires_at: new Date() })
    .execute()
  // A colleague's link records who made it
  const maker = uuidv7()
  await db.insertInto('users').values({ id: maker, name: 'Bo', email: 'bo@example.com', password_hash: 'x' }).execute()
  await db
    .insertInto('password_resets')
    .values({ user_id: id, token_hash: 'y', made_by: maker, expires_at: new Date() })
    .execute()

  expect(await rollback(db, migrations)).toEqual(['2026_11_12_000029_add_neutral_chat_parts', makers, people])
  const names = (await db.introspection.getTables()).map((table) => table.name)
  expect(names).not.toContain('invites')
  expect(names).not.toContain('password_resets')
  const columns = (await db.introspection.getTables()).find((table) => table.name === 'users')?.columns
  expect(columns?.map((column) => column.name)).toEqual([
    'id',
    'email',
    'name',
    'password_hash',
    'created_at',
    'updated_at',
  ])
  const row = await db.selectFrom('users').select('password_hash').where('id', '=', id).executeTakeFirstOrThrow()
  expect(row.password_hash).toBe('')
})

test('the migration that records take-downs marks every entry that was live and is no longer', async () => {
  const migrations = await loadMigrations(migrationsDir)
  const takeDowns = '2026_11_03_000026_add_entry_take_downs'
  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name < takeDowns)))

  // Live, taken down after it was live, and never live
  const entry = (slug: string) => ({ id: uuidv7(), type: 'blog', values: {}, slug })
  const [live, down, draft] = [entry('live'), entry('down'), entry('draft')]
  await db.insertInto('entries').values([live, down, draft]).execute()
  const version = (of: { id: string }, published: boolean) => ({
    entry_id: of.id,
    number: 1,
    values: {},
    published_at: published ? new Date() : null,
  })
  await db
    .insertInto('entry_versions')
    .values([version(live, true), version(down, true), version(draft, false)])
    .execute()
  const now = new Date()
  await db
    .insertInto('published_entries')
    .values({ id: live.id, type: 'blog', values: {}, slug: 'live', created_at: now, updated_at: now, version: 1 })
    .execute()

  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name <= takeDowns)))
  const marks = await db.selectFrom('entries').select(['slug', 'taken_down_at']).orderBy('slug').execute()
  expect(marks).toEqual([
    { slug: 'down', taken_down_at: expect.any(Date) },
    { slug: 'draft', taken_down_at: null },
    { slug: 'live', taken_down_at: null },
  ])

  expect(await rollback(db, migrations)).toEqual([takeDowns])
  const columns = (await db.introspection.getTables()).find((table) => table.name === 'entries')?.columns
  expect(columns?.map((column) => column.name)).not.toContain('taken_down_at')
})

test("the migration to the CMS's own parts converts every chat's messages from the Claude API's blocks, and back", async () => {
  const migrations = await loadMigrations(migrationsDir)
  const parts = '2026_11_12_000029_add_neutral_chat_parts'
  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name < parts)))
  const user = uuidv7()
  const chat = uuidv7()
  await db.insertInto('users').values({ id: user, name: 'Ada', email: 'ada@example.com', password_hash: '' }).execute()
  await db.insertInto('chats').values({ id: chat, user_id: user }).execute()
  const source = { type: 'base64', media_type: 'image/jpeg', data: 'aGk=' }
  const thinking = { type: 'thinking', thinking: '', signature: 'sig' }
  const declined = { type: 'tool_use', id: 'toolu_0', name: 'list_forms', input: {} }
  const handoff = { type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-opus-5' } }
  const blocks = [
    {
      role: 'user',
      content: [
        { type: 'image', source },
        { type: 'text', text: 'Hi' },
      ],
    },
    { role: 'system', content: [{ type: 'text', text: "It's noon." }] },
    {
      role: 'assistant',
      content: [
        thinking,
        declined,
        handoff,
        { type: 'text', text: 'Looking' },
        { type: 'tool_use', id: 'toolu_1', name: 'get_entry', input: { id: 'x' } },
      ],
    },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'image', source }], is_error: true },
        { type: 'tool_result', tool_use_id: 'toolu_2', content: [{ type: 'text', text: '{}' }] },
      ],
    },
  ]
  const rows = blocks.map(({ role, content }, position) => ({
    chat_id: chat,
    position,
    role: role as 'user',
    content: JSON.stringify(content),
  }))
  await db.insertInto('chat_messages').values(rows).execute()
  await db
    .insertInto('proposals')
    .values({
      id: uuidv7(),
      chat_id: chat,
      tool_use_id: 'toolu_1',
      kind: 'entry',
      target_id: uuidv7(),
      is_new: true,
      after: {},
    } as never)
    .execute()

  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name < roles)))
  const contents = async () =>
    (await db.selectFrom('chat_messages').select('content').orderBy('position').execute()).map((row) => row.content)
  const image = { type: 'image', data: 'aGk=', mimeType: 'image/jpeg' }
  const opaque = (data: unknown) => ({ type: 'opaque', provider: 'anthropic', data })
  expect(await contents()).toEqual([
    [image, { type: 'text', text: 'Hi' }],
    [{ type: 'text', text: "It's noon." }],
    [
      opaque(thinking),
      // The declining model's call, which never ran
      opaque(declined),
      opaque(handoff),
      { type: 'text', text: 'Looking' },
      { type: 'toolCall', id: 'toolu_1', name: 'get_entry', input: { id: 'x' } },
    ],
    [
      { type: 'toolResult', id: 'toolu_1', content: [image], isError: true },
      { type: 'toolResult', id: 'toolu_2', content: [{ type: 'text', text: '{}' }] },
    ],
  ])
  expect(await db.selectFrom('proposals').select('call_id').execute()).toEqual([{ call_id: 'toolu_1' }])

  expect(await rollback(db, migrations)).toEqual([parts])
  expect(await contents()).toEqual(blocks.map((message) => message.content))
  const columns = (await db.introspection.getTables()).find((table) => table.name === 'proposals')?.columns
  expect(columns?.map((column) => column.name)).toContain('tool_use_id')
})

test('the migration adding roles makes everyone there an Admin, and the invites waiting give Admin, and rolls back', async () => {
  const migrations = await loadMigrations(migrationsDir)
  await migrate(db, Object.fromEntries(Object.entries(migrations).filter(([name]) => name < roles)))
  const [ada, sam] = [uuidv7(), uuidv7()]
  await db
    .insertInto('users')
    .values([
      { id: ada, name: 'Ada', email: 'ada@example.com', password_hash: 'x' },
      { id: sam, name: 'Sam', email: 'sam@example.com', password_hash: '', removed_at: new Date() },
    ])
    .execute()
  await db
    .insertInto('invites')
    .values({ id: uuidv7(), email: 'jo@example.com', token_hash: 'x', expires_at: new Date() } as never)
    .execute()

  await migrate(db, migrations)
  expect(await db.selectFrom('user_roles').select(['user_id', 'role_id']).execute()).toEqual([
    { user_id: ada, role_id: 'rol_admin' },
  ])
  expect(await db.selectFrom('invites').select('role_ids').execute()).toEqual([{ role_ids: ['rol_admin'] }])
  expect((await db.selectFrom('roles').select('name').orderBy('name').execute()).map((row) => row.name)).toEqual([
    'Admin',
    'Contributor',
    'Editor',
  ])

  expect(await rollback(db, migrations)).toEqual([roles])
  const names = (await db.introspection.getTables()).map((table) => table.name)
  expect(names).not.toContain('roles')
  expect(names).not.toContain('user_roles')
})
