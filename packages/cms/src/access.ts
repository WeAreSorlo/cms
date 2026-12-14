import { Database } from './db'
import { type HookSource, type Run, type SiteHooks, Write } from './hooks'
import { hashToken } from './passwords'
import type { Queries } from './query'
import { type RoleAction, areaActions, roleActions } from './roleFields'
import type { ContentType } from './types'
import { markActive, sessionCookie } from './users'
import { Context, MiddlewareHandler } from 'hono'
import { getCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import { Kysely, sql } from 'kysely'

// Who a request acts as, and what it may do. Every route asks can() rather than which credential came, so the admin,
// sites, AI clients and the CMS's own code share one API.

// What a route asks permission for. Roles grant these to people, the entries' for every type or named ones.
export const actions = [
  // Live copies of entries
  'entries.read',
  // Drafts, versions and archives
  'entries.drafts',
  'entries.create',
  'entries.update',
  'entries.publish',
  'entries.archive',
  // Who made and changed things: people's ids on records, and the version history, which names them
  'people.read',
  'media.read',
  // Uploading files, changing their details, which goes live at once, since files have no drafts, and deleting them
  'media.upload',
  'media.update',
  'media.delete',
  'forms.read',
  'forms.create',
  'forms.update',
  'forms.open',
  // Posting to a form without the rate limit, as a site's own server does for its visitors
  'forms.submit',
  'submissions.read',
  // Marking them as spam or not
  'submissions.update',
  // Archiving and restoring them
  'submissions.archive',
  // The content types and shared groups, as JSON and as TypeScript
  'types',
  'typeEditor',
  'migrations',
  'automations',
  'people',
  'roles',
  'keys',
  'tokens',
  'chats',
  'account',
] as const

export type Action = (typeof actions)[number]

export type EntryAction = Extract<Action, `entries.${string}`>
const isEntryAction = (action: Action): action is EntryAction => action.startsWith('entries.')
const entryActions = actions.filter(isEntryAction)

// The entry actions each of a role's columns grants: Read is live copies and drafts, and Delete archives and deletes
const granted: Record<RoleAction, Array<EntryAction>> = {
  create: ['entries.create'],
  read: ['entries.read', 'entries.drafts'],
  update: ['entries.update'],
  delete: ['entries.archive'],
  publish: ['entries.publish'],
}

// What a role grants besides entries, as its page lists them
export const areas = areaActions as Array<Action>

// What everyone signed in can do, whatever their roles: read the types, see who made and changed things, change their
// own account and tokens, and post to forms without the rate limit
const alwaysOn: ReadonlyArray<Action> = ['types', 'people.read', 'account', 'tokens', 'forms.submit']

// The CMS's own role, which can do everything, areas it adds later included
export const adminRole = 'rol_admin'

// What a person's roles let them do to entries: on each of the site's types, by name, and on types it doesn't have
// yet, which no role names
export interface Access {
  types: ReadonlyMap<string, ReadonlySet<EntryAction>>
  other: ReadonlySet<EntryAction>
}

// The most a principal can do, and for a person, what they can do to each type. With no access, allowed's entry
// actions are on every type.
export interface Grants {
  allowed: ReadonlySet<Action>
  access?: Access
}

export interface RoleGrants {
  id: string
  types: Array<{ type: string; actions: Array<string> }>
  areas: Array<string>
}

// What a person's roles let them do together: each grant's union. Within one role, a grant on a type replaces its grant
// on every type, *. Actions and areas the CMS doesn't know, such as ones a newer version took away, are left out.
export function grantsOf(roles: Array<RoleGrants>, types: Map<string, ContentType>): Grants {
  if (roles.some((role) => role.id === adminRole)) return { allowed: everything }
  const allowed = new Set<Action>(alwaysOn)
  const known = (list: Array<string> = []) =>
    roleActions.filter((action) => list.includes(action)).flatMap((action) => granted[action])
  const other = new Set<EntryAction>()
  const byType = new Map([...types.keys()].map((name) => [name, new Set<EntryAction>()]))
  for (const role of roles) {
    for (const area of areas) if (role.areas.includes(area)) allowed.add(area)
    const every = role.types.find((grant) => grant.type === '*')
    for (const action of known(every?.actions)) other.add(action)
    for (const type of types.values()) {
      const own = role.types.find((grant) => grant.type === type.id) ?? every
      for (const action of known(own?.actions)) byType.get(type.name)!.add(action)
    }
  }
  for (const set of [other, ...byType.values()]) for (const action of set) allowed.add(action)
  return { allowed, access: { types: byType, other } }
}

// The entry actions grants allow on a type, by name, or with null, on a type the site doesn't have yet
function onType({ allowed, access }: Grants, type: string | null) {
  const on = access ? (type !== null && access.types.get(type)) || access.other : allowed
  return entryActions.filter((action) => on.has(action) && allowed.has(action))
}

// Whether a principal may take an action, on a type when it names one. An entry action without a type asks whether it
// may on any type, so a read across types then keeps to typesFor's.
export function may(grants: Grants, action: Action, type?: string) {
  if (!grants.allowed.has(action)) return false
  if (type === undefined || !isEntryAction(action)) return true
  return onType(grants, type).includes(action)
}

// Whether one principal can do all another can, on every type the site has and every type it may add, which is how far
// a person can act on other people and give roles, keys and tokens
export function covers(mine: Grants, theirs: Grants, types: Map<string, ContentType>) {
  if ([...theirs.allowed].some((action) => !isEntryAction(action) && !mine.allowed.has(action))) return false
  return [...types.keys(), null].every((type) => {
    const can = onType(mine, type)
    return onType(theirs, type).every((action) => can.includes(action))
  })
}

// A person's roles, or null before the migration adding roles has run, when everyone could do everything, so people
// can sign in to run it from the Migrations page
export async function rolesOf(db: Kysely<Database>, userId: string): Promise<Array<RoleGrants> | null> {
  try {
    return await db
      .selectFrom('user_roles')
      .innerJoin('roles', 'roles.id', 'user_roles.role_id')
      .select(['roles.id', 'roles.types', 'roles.areas'])
      .where('user_roles.user_id', '=', userId)
      .execute()
  } catch (error) {
    if ((error as { code?: string }).code === '42P01') return null
    throw error
  }
}

// What a person can do, from their roles
export async function personGrants(db: Kysely<Database>, userId: string, types: Map<string, ContentType>) {
  const roles = await rolesOf(db, userId)
  return roles ? grantsOf(roles, types) : { allowed: everything }
}

// What a person can do, as the admin shows and hides its pages and buttons by: whether they're an Admin, the areas
// their roles give, and what they can do to each type's entries
export const permissionsOf = (grants: Grants, types: Map<string, ContentType>) => ({
  admin: !grants.access,
  areas: areas.filter((area) => grants.allowed.has(area)),
  types: Object.fromEntries(
    [...types.keys()].map((name) => [
      name,
      roleActions.filter((action) => granted[action].every((each) => may(grants, each, name))),
    ]),
  ),
})

// A token's or a hook's limits within its person's: what both allow
export const within = (grants: Grants, limit: ReadonlySet<Action>): Grants => ({
  allowed: new Set([...limit].filter((action) => grants.allowed.has(action))),
  access: grants.access,
})

export interface User {
  id: string
  email: string
  name: string
}

export interface Principal {
  // How the request came: signed in to the admin, with a personal token, with an API key, with nothing, or from the
  // CMS's own code in its process, such as the site's hooks
  kind: 'session' | 'token' | 'key' | 'none' | 'internal'
  // The person it acts as, which an API key has none of
  user: User | null
  // The token's or key's id
  id?: string
  allowed: ReadonlySet<Action>
  // What a person's roles let them do to each type, within allowed's entry actions. Without it, those are on every type.
  access?: Access
  // A token's own permissions, within which it does what its maker's roles let them
  limit?: ReadonlySet<Action>
}

// A request the CMS's own code sends its API in its process, through Hono's app.request, which puts it in the request's
// env, where no request from outside can put anything: who it acts as, the database it goes through, such as the
// transaction of the write whose before hook sends it, that write, whose hooks' context it shares, and the chat a save
// comes from
export interface Inside {
  principal: Principal
  db?: Kysely<Database>
  run?: Run
  via?: { chat: string }
}

export type ApiEnv = {
  Bindings: { sorlo?: Inside }
  // queries: how filters and sorts reach through links, and the most a page holds
  Variables: { user: User; origin?: string; principal: Principal; db: Kysely<Database>; queries: Queries }
}

const nothing: Principal = { kind: 'none', user: null, allowed: new Set() }

// What an Admin can do, and everyone could before roles
export const everything: ReadonlySet<Action> = new Set<Action>(actions)

// What the CMS's own code does, as a person or with none, such as the site's hooks: content, files and forms, whose
// routes go through the database its requests bring, so a before hook's writes go with its write
export const internal: ReadonlySet<Action> = new Set<Action>([
  'entries.read',
  'entries.drafts',
  'entries.create',
  'entries.update',
  'entries.publish',
  'entries.archive',
  'people.read',
  'media.read',
  'media.upload',
  'media.update',
  'media.delete',
  'forms.read',
  'forms.create',
  'forms.update',
  'forms.open',
  'forms.submit',
  'submissions.read',
  'submissions.update',
  'submissions.archive',
  'types',
])

// What the CMS's own code reads with, with no person behind it
export const reading: ReadonlySet<Action> = new Set<Action>([
  'entries.read',
  'entries.drafts',
  'media.read',
  'forms.read',
  'types',
  'people.read',
])

// A token reads as its maker, and with its scopes saves drafts and publishes, while the site lets tokens publish
export const tokenActions = (scopes: Array<string>, publish: boolean) =>
  new Set<Action>([
    'entries.read',
    'entries.drafts',
    'media.read',
    'forms.read',
    'types',
    'people.read',
    // A new file shows nowhere until an entry that uses it is published
    ...(scopes.includes('drafts')
      ? (['entries.create', 'entries.update', 'forms.create', 'forms.update', 'media.upload'] as const)
      : []),
    // A file's details go live at once, as a publish does
    ...(publish && scopes.includes('publish') ? (['entries.publish', 'forms.open', 'media.update'] as const) : []),
  ])

// A key reads what's live, and with its scopes drafts, the types and unlimited submissions, on every type
export const keyActions = (scopes: Array<string>) =>
  new Set<Action>([
    'entries.read',
    'media.read',
    ...(scopes.includes('preview') ? (['entries.drafts'] as const) : []),
    ...(scopes.includes('types') ? (['types'] as const) : []),
    ...(scopes.includes('submit') ? (['forms.submit'] as const) : []),
  ])

// What a request sends as Authorization: Bearer <token>
export const bearerOf = (c: Context) => c.req.header('authorization')?.match(/^Bearer (\S+)$/)?.[1]

// When this process last wrote each key's and personal token's last_used_at, so reads don't each write it
const writtenAt = new Map<string, number>()

// Marks a key or a personal token as used, once a minute. Other processes mark it too, so the database only takes a
// time a minute after the last.
export async function markUsed(db: Kysely<Database>, table: 'api_keys' | 'personal_tokens', id: string) {
  if (Date.now() - (writtenAt.get(id) ?? 0) < 60_000) return
  writtenAt.set(id, Date.now())
  await db
    .updateTable(table)
    .set({ last_used_at: sql`now()` })
    .where('id', '=', id)
    .where((eb) =>
      eb.or([eb('last_used_at', 'is', null), eb('last_used_at', '<=', sql<Date>`now() - interval '1 minute'`)]),
    )
    .execute()
}

// The person whose session cookie came, marked as using the admin. Someone removed has no sessions left, since a
// removal deletes them and no session starts while one runs. It reads nothing the migration adding removal makes, so
// people can sign in to run it from the Migrations page.
export async function sessionUser(db: Kysely<Database>, token: string | undefined) {
  const user =
    token &&
    (await db
      .selectFrom('sessions')
      .innerJoin('users', 'users.id', 'sessions.user_id')
      .select(['users.id', 'users.email', 'users.name'])
      .where('sessions.token_hash', '=', hashToken(token))
      .where('sessions.expires_at', '>', new Date())
      .executeTakeFirst())
  // Only a record of when they were last here, which never fails a request, as it would while its migration waits
  if (user) await markActive(db, user.id).catch(() => {})
  return user || undefined
}

export interface PrincipalOptions {
  // Whether personal tokens work, as they do while /mcp is on, and whether they can be given Publish changes
  tokens: boolean
  publish: boolean
  // The site's types, which roles name by id
  types: Map<string, ContentType>
}

// Works out each request's principal: a personal token or an API key in its Authorization header, or else the
// session cookie. A credential that's wrong counts as none, so a route that needs one replies 401.
export async function principalOf(db: Kysely<Database>, c: Context, { tokens, publish, types }: PrincipalOptions) {
  const sent = bearerOf(c)
  if (sent?.startsWith('sorlopat_')) {
    if (!tokens) return nothing
    const found = await db
      .selectFrom('personal_tokens')
      .innerJoin('users', 'users.id', 'personal_tokens.user_id')
      .select(['personal_tokens.id as token', 'personal_tokens.scopes', 'users.id', 'users.email', 'users.name'])
      .where('token_hash', '=', hashToken(sent))
      .where('revoked_at', 'is', null)
      .executeTakeFirst()
    if (!found) return nothing
    await markUsed(db, 'personal_tokens', found.token)
    const { token, scopes, ...user } = found
    const limit = tokenActions(scopes, publish)
    const grants = within(await personGrants(db, user.id, types), limit)
    return { kind: 'token', user, id: token, ...grants, limit } satisfies Principal
  }
  if (sent) {
    const found = await db
      .selectFrom('api_keys')
      .select(['id', 'scopes'])
      .where('token_hash', '=', hashToken(sent))
      .executeTakeFirst()
    if (!found) return nothing
    await markUsed(db, 'api_keys', found.id)
    return { kind: 'key', user: null, id: found.id, allowed: keyActions(found.scopes) } satisfies Principal
  }
  const user = await sessionUser(db, getCookie(c, sessionCookie))
  if (!user) return nothing
  return { kind: 'session', user, ...(await personGrants(db, user.id, types)) } satisfies Principal
}

// The CMS's own requests come with their principal
export const principals =
  (db: Kysely<Database>, options: PrincipalOptions): MiddlewareHandler<ApiEnv> =>
  async (c, next) => {
    const principal = c.env?.sorlo?.principal ?? (await principalOf(db, c, options))
    c.set('principal', principal)
    if (principal.user) c.set('user', principal.user)
    // Filters and sorts go through links only to entries it can read
    const readable = (type: string, draft: boolean) => may(principal, draft ? 'entries.drafts' : 'entries.read', type)
    c.set('queries', { ...c.var.queries, readable })
    await next()
  }

// Why a key or token can't, naming how to get one that can where there's a way
const refusals: Partial<Record<Action, string>> = {
  'entries.drafts': "This key can't read drafts. Make one that can with sorlo make:api-key --preview.",
  types: "This key can't pull types. Make one that can with sorlo make:api-key --types.",
}

// What a role doesn't let someone do to a type's entries, as refusals say it
const verbs: Record<EntryAction, string> = {
  'entries.read': 'read',
  'entries.drafts': 'read the drafts of',
  'entries.create': 'make',
  'entries.update': 'edit',
  'entries.publish': 'publish',
  'entries.archive': 'archive',
}

// Refuses the request unless its principal may take the action, on a type when it names one: 401 with no credential,
// 403 with one that can't
export function can(c: Context<ApiEnv>, action: Action, type?: ContentType) {
  const { principal } = c.var
  if (may(principal, action, type?.name)) return
  const { kind, limit } = principal
  if (kind === 'none') throw new HTTPException(401, { message: 'Unauthenticated.' })
  if (kind === 'key') throw new HTTPException(403, { message: refusals[action] ?? "API keys can't do this." })
  if (kind === 'token' && !limit?.has(action)) {
    throw new HTTPException(403, {
      message: "This token can't do this. Its maker can give it more on the admin's MCP tokens page.",
    })
  }
  const doing = type && isEntryAction(action) ? `${verbs[action]} ${type.label}` : 'do this'
  const message =
    kind === 'token' ? `This token's maker's roles don't let them ${doing}.` : `Your roles don't let you ${doing}.`
  throw new HTTPException(403, { message })
}

// The types whose entries the principal may take an action on, of those given
export const typesFor = (c: Context<ApiEnv>, action: EntryAction, types: Iterable<ContentType>) =>
  [...types].filter((type) => may(c.var.principal, action, type.name))

// can() as a route's middleware
export const allow =
  (action: Action): MiddlewareHandler<ApiEnv> =>
  async (c, next) => {
    can(c, action)
    await next()
  }

// What only a person in the admin does, never AI through a token, such as taking an entry off the site. The site's own
// code does it too, as its hooks do.
export function onlyPeople(c: Context<ApiEnv>, message: string) {
  const { kind } = c.var.principal
  if (kind !== 'session' && kind !== 'internal') throw new HTTPException(403, { message })
}

// Who a write records as making it: its person, or none
export const userId = (c: Context<ApiEnv>) => c.var.principal.user?.id ?? null

// A record as a principal that can't see people gets it, without the ids of the people who made and changed it.
// Typed as it was, since replies only serialise it.
export function peopleFor<T extends object>(c: Context<ApiEnv>, record: T): T {
  if (c.var.principal.allowed.has('people.read')) return record
  const { createdBy, updatedBy, ...rest } = record as T & { createdBy?: unknown; updatedBy?: unknown }
  return rest as T
}

// The source a write's hooks see: the CMS's own code says, and otherwise a token is MCP
export const sourceOf = (c: Context<ApiEnv>) =>
  c.env?.sorlo?.run?.source ?? (c.var.principal.kind === 'token' ? 'mcp' : 'admin')

// Where a save came from besides who made it, which the version it writes records
export const requestVia = (c: Context<ApiEnv>) =>
  c.env?.sorlo?.via ?? (c.var.principal.kind === 'token' ? { token: c.var.principal.id } : undefined)

// The address file URLs start from: url in sorlo.config.ts, which createApp sets for each request, or else the CMS's
// address as its client sees it, https behind a proxy that says so, as the session cookie assumes
export function origin(c: Context) {
  const site: string | undefined = c.get('origin')
  if (site) return site
  const url = new URL(c.req.url)
  if (c.req.header('x-forwarded-proto') === 'https') url.protocol = 'https:'
  return url.origin
}

// A write by the request's principal, for the site's hooks. One the CMS's own code sends from a hook is a write of that
// hook's write: it shares its source and context, and a before hook's joins its after hooks.
export const writeOf = (hooks: SiteHooks | undefined, c: Context<ApiEnv>, source?: HookSource) => {
  const run = c.env?.sorlo?.run
  return new Write(hooks, {
    user: c.var.principal.user,
    as: c.var.principal,
    source: run?.source ?? source ?? sourceOf(c),
    origin: origin(c),
    context: run?.context,
    parent: run?.parent,
  })
}
