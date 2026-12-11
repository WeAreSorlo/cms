import { Database } from './db'
import { type HookSource, type Run, type SiteHooks, Write } from './hooks'
import { hashToken } from './passwords'
import type { Queries } from './query'
import { markActive, sessionCookie } from './users'
import { Context, MiddlewareHandler } from 'hono'
import { getCookie } from 'hono/cookie'
import { HTTPException } from 'hono/http-exception'
import { Kysely, sql } from 'kysely'

// Who a request acts as, and what it may do. Every route asks can() rather than which credential came, so the admin,
// sites, AI clients and the CMS's own code share one API.

// What a route asks permission for. Roles will grant these to people, for every type or named ones.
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
  'forms.write',
  'forms.open',
  // Posting to a form without the rate limit, as a site's own server does for its visitors
  'forms.submit',
  'submissions',
  // The content types and shared groups, as JSON and as TypeScript
  'types',
  'typeEditor',
  'migrations',
  'automations',
  'people',
  'keys',
  'tokens',
  'chats',
  'account',
] as const

export type Action = (typeof actions)[number]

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

// Until roles exist, everyone signed in can do everything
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
  'forms.write',
  'forms.open',
  'forms.submit',
  'submissions',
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
      ? (['entries.create', 'entries.update', 'forms.write', 'media.upload'] as const)
      : []),
    // A file's details go live at once, as a publish does
    ...(publish && scopes.includes('publish') ? (['entries.publish', 'forms.open', 'media.update'] as const) : []),
  ])

// A key reads what's live, and with its scopes drafts, the types and unlimited submissions
const keyActions = (scopes: Array<string>) =>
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
}

// Works out each request's principal: a personal token or an API key in its Authorization header, or else the
// session cookie. A credential that's wrong counts as none, so a route that needs one replies 401.
export async function principalOf(db: Kysely<Database>, c: Context, { tokens, publish }: PrincipalOptions) {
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
    return { kind: 'token', user, id: token, allowed: tokenActions(scopes, publish) } satisfies Principal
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
  return user ? ({ kind: 'session', user, allowed: everything } satisfies Principal) : nothing
}

// The CMS's own requests come with their principal
export const principals =
  (db: Kysely<Database>, options: PrincipalOptions): MiddlewareHandler<ApiEnv> =>
  async (c, next) => {
    const principal = c.env?.sorlo?.principal ?? (await principalOf(db, c, options))
    c.set('principal', principal)
    if (principal.user) c.set('user', principal.user)
    await next()
  }

// Why a key or token can't, naming how to get one that can where there's a way
const refusals: Partial<Record<Action, string>> = {
  'entries.drafts': "This key can't read drafts. Make one that can with sorlo make:api-key --preview.",
  types: "This key can't pull types. Make one that can with sorlo make:api-key --types.",
}

// Refuses the request unless its principal may take the action: 401 with no credential, 403 with one that can't
export function can(c: Context<ApiEnv>, action: Action) {
  const { kind, allowed } = c.var.principal
  if (allowed.has(action)) return
  if (kind === 'none') throw new HTTPException(401, { message: 'Unauthenticated.' })
  const message =
    kind === 'key'
      ? (refusals[action] ?? "API keys can't do this.")
      : kind === 'token'
        ? "This token can't do this. Its maker can give it more on the admin's MCP tokens page."
        : "You can't do this."
  throw new HTTPException(403, { message })
}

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
    source: run?.source ?? source ?? sourceOf(c),
    origin: origin(c),
    context: run?.context,
    parent: run?.parent,
  })
}
