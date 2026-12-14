import type {
  DeliveryOptions,
  FormOptions,
  MailOptions,
  McpOptions,
  MediaOptions,
  Preview,
  Storage,
  VersionOptions,
  WebhookOptions,
} from '.'
import { type ApiEnv, allow, bearerOf, can, permissionsOf, principals } from './access'
import { webhookNetworks } from './actions'
import type { AiProvider } from './ai'
import { automationRoutes } from './automations'
import { chatRoutes } from './chats'
import { type ContentMigrationFile, loadContentMigrations } from './content'
import { Database } from './db'
import { checkPreviews, entryRoutes } from './entries'
import { formRoutes, proxyList, publicFormRoutes } from './forms'
import { type HookSettings, Refusal } from './hooks'
import { keyRoutes } from './keys'
import { mcpRoutes, tokenRoutes } from './mcp'
import { mediaRoutes } from './media'
import { hashToken } from './passwords'
import { roleRoutes } from './roles'
import { migrationRoutes } from './runMigrations'
import { connectHooks, hookRuntime } from './sorlo'
import { EditorDirs, typeRoutes, typeSaver } from './typeEditor'
import type { ContentType, SharedGroup } from './types'
import { typesFile } from './typescript'
import { FirstAccount, peopleLimits, sessionCookie, sessionRoutes, userRoutes } from './users'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { deleteCookie, getCookie } from 'hono/cookie'
import { cors } from 'hono/cors'
import { csrf } from 'hono/csrf'
import { HTTPException } from 'hono/http-exception'
import { logger } from 'hono/logger'
import { Kysely, sql } from 'kysely'
import { STATUS_CODES } from 'node:http'

// What every reply under /admin/ carries, in both servers, so no other site can frame the admin and lay its own page
// over the admin's buttons. X-Frame-Options is for browsers that don't know frame-ancestors.
export const adminHeaders = { 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" }

// What the server uses from the site project, besides its types
export interface AppOptions {
  // Its migrations folder, which the admin's Migrations page lists, and runs where the editor is
  siteMigrations?: string
  // Whether to finish, as it starts, a rebuild of the links between entries that a run left due, as the servers do
  finishLinks?: boolean
  // Its content migrations, loaded by each request that needs them, so a new one counts as soon as it's written. From
  // siteMigrations unless given.
  migrations?: () => Promise<Record<string, ContentMigrationFile>>
  // Its shared groups, which its types come with expanded
  groups?: Map<string, SharedGroup>
  // Its folders, where the type editor writes types, shared groups and migrations, as in sorlo dev
  editor?: EditorDirs
  // Its storage for media, from sorlo.config.ts. The media library and its files need it.
  storage?: Storage
  // What the media library takes, and how it serves files
  media?: MediaOptions
  // The networks webhooks may reach, from sorlo.config.ts, which uploads from a URL may fetch from too
  webhooks?: WebhookOptions
  // How deep the delivery API's with resolves links
  delivery?: DeliveryOptions
  // Who can use the public form routes, and how often
  forms?: FormOptions
  // How many versions each entry keeps
  versions?: VersionOptions
  // The built admin's folder, which sorlo start serves at /admin/. sorlo dev serves the admin with Vite instead.
  admin?: string
  // Whether /mcp and the admin's MCP tokens page are on, and with publish, whether tokens can be given Publish changes
  mcp?: boolean | McpOptions
  // The model provider for the admin's assistant and Chat page, which are off without one
  ai?: AiProvider
  // The site's public address, which emailed links and file URLs start from, and how it sends email, from
  // sorlo.config.ts. Invites and reset links are emailed only with both.
  url?: string
  mail?: MailOptions
  // The networks of the proxies in front of the CMS, beyond loopback and private ones, from sorlo.config.ts
  proxies?: Array<string>
  // The code the servers print for making the first account in the admin while nobody has one. Without it, only sorlo
  // make:user makes the first.
  firstAccount?: FirstAccount
  // The editor's Preview button for each type, from sorlo.config.ts
  previews?: Record<string, Preview | null | undefined>
  // Whether to log each request, as the servers do
  log?: boolean
  // The site's lifecycle hooks, contentHooks, mediaHooks and formHooks from sorlo.config.ts, with its plugins'
  hooks?: HookSettings
}

export function createApp(
  db: Kysely<Database>,
  types = new Map<string, ContentType>(),
  {
    siteMigrations,
    finishLinks = false,
    migrations = siteMigrations ? () => loadContentMigrations(siteMigrations) : async () => ({}),
    groups = new Map(),
    editor,
    storage,
    media,
    webhooks,
    delivery,
    forms,
    versions,
    admin,
    mcp = false,
    ai,
    url,
    mail,
    proxies,
    firstAccount,
    previews = {},
    log = false,
    hooks: hookSettings,
  }: AppOptions = {},
) {
  const { depth = 2, maxDepth = 5, maxLinks = 2000, maxPerPage = 100 } = delivery ?? {}
  if (!(Number.isInteger(maxPerPage) && maxPerPage >= 1)) {
    throw new Error('delivery.maxPerPage in sorlo.config.ts needs a whole number from 1.')
  }
  const publish = typeof mcp === 'object' && mcp.publish === true
  checkPreviews(previews, types)
  const hooks = hookRuntime(hookSettings, types)
  const app = new Hono<ApiEnv>()
  connectHooks(hooks, app)

  // The database each request goes through: the CMS's own requests can bring a write's transaction
  app.use(async (c, next) => {
    c.set('db', c.env?.sorlo?.db ?? db)
    c.set('queries', { types, maxDepth, maxPerPage })
    await next()
  })
  // The type editor's saves, which its routes and the assistant's Apply share, so they take turns
  const saver = editor && typeSaver(db, types, groups, editor)

  // A line as each request arrives and one as it's answered, but none for a host's health checks, which come every few
  // seconds
  if (log) {
    const lines = logger()
    app.use((c, next) => (c.req.path === '/health' || c.env?.sorlo ? next() : lines(c, next)))
  }

  // Emailed links start from the site's address, never a request's Host header, which can say anything
  const site = url === undefined ? undefined : URL.canParse(url) ? new URL(url) : undefined
  if (url !== undefined && !/^https?:$/.test(site?.protocol ?? '')) {
    throw new Error("url in sorlo.config.ts needs to be the admin's address, such as https://cms.example.com.")
  }
  // File URLs start from it too, through origin()
  if (site) {
    app.use(async (c, next) => {
      c.set('origin', site.origin)
      await next()
    })
  }
  // Whose X-Forwarded-For the form limit, the address a submission records and the people limits believe
  const trusted = proxyList(proxies)
  // The limits sign-in and your account's current password share
  const people = { url: site?.origin, mail, limits: peopleLimits(), proxies: trusted, firstAccount }

  // Every error except a failed validation replies { message }, as Laravel does
  app.notFound((c) => c.json({ message: 'Not Found' }, 404))
  app.onError((error, c) => {
    // A hook's refusal of an action that isn't a save, which replies its report as a refused save does
    if (error instanceof Refusal) return c.json(error.report, 422)
    if (error instanceof HTTPException) {
      return c.json({ message: error.message || STATUS_CODES[error.status] }, error.status)
    }

    console.error(error)
    return c.json({ message: 'Server Error' }, 500)
  })

  // Sessions live in a cookie, so refuse form posts from other sites that would act as the session: not those sending a
  // token or key, which act as it rather than the cookie, nor the submissions other sites' forms post, which act as no
  // one, nor the CMS's own requests in its process
  const sameSite = csrf()
  const submission = /^\/v1\/forms\/[^/]+\/submissions$/
  app.use('/v1/*', (c, next) =>
    c.env?.sorlo || bearerOf(c) || (c.req.method === 'POST' && submission.test(c.req.path))
      ? next()
      : sameSite(c, next),
  )

  // Who each request acts as, from its personal token, API key or session cookie
  const resolving = principals(db, { tokens: !!mcp, publish, types })
  app.use('/v1/*', resolving)
  app.use('/mcp', resolving)

  // Any site's JavaScript can read the content, unless sorlo.config.ts names the sites that can. Ahead of the routes, as
  // a browser asks first without a key. Keys go in a header, never a cookie, so a site gets nothing a visitor's session
  // could give. The form routes allow their own sites.
  const crossSite = cors({ origin: delivery?.origins ?? '*', allowMethods: ['GET'] })
  app.use('/v1/*', (c, next) => (c.req.path.startsWith('/v1/forms/') ? next() : crossSite(c, next)))

  app.get('/', (c) => c.redirect('/admin/'))

  // For a host's health checks, with no key or session: up while the database answers
  app.get('/health', async (c) => {
    try {
      await sql`select 1`.execute(db)
      return c.json({ status: 'ok' })
    } catch (error) {
      console.error("The health check couldn't reach the database:", error)
      return c.json({ message: "The database can't be reached." }, 503)
    }
  })

  // The built admin. It routes by the URL's hash, so its page at /admin/ is the only page the browser asks for.
  if (admin) {
    // Each build names new files in the page, so browsers check for a new page every time
    app.use('/admin/*', async (c, next) => {
      await next()
      for (const [name, value] of Object.entries(adminHeaders)) c.header(name, value)
      if (c.res.headers.get('content-type')?.startsWith('text/html')) c.header('Cache-Control', 'no-cache')
    })
    // What sorlo build built it with, the CMS's version and the plugins' paths, is the server's business only
    app.get('/admin/build.json', (c) => c.notFound())
    app.use('/admin/*', serveStatic({ root: admin, rewriteRequestPath: (path) => path.slice('/admin'.length) }))
  }

  // Sign in, make the first account, join with an invite, and ask for and use a reset link, which need no session
  app.route('/v1', sessionRoutes(db, people))

  // The signed-in person, with their roles and what those let them do
  app.get('/v1/session', async (c) => {
    const { principal } = c.var
    if (principal.kind !== 'session') return c.json({ message: 'Unauthenticated.' }, 401)
    const roles = await db
      .selectFrom('user_roles')
      .innerJoin('roles', 'roles.id', 'user_roles.role_id')
      .select(['roles.id', 'roles.name'])
      .where('user_roles.user_id', '=', principal.user!.id)
      .orderBy(sql`lower(roles.name)`)
      .execute()
      // Before the migration adding roles, everyone could do everything
      .catch((error) => (error?.code === '42P01' ? [] : Promise.reject(error)))
    return c.json({ data: { ...c.var.user, roles, permissions: permissionsOf(principal, types) } })
  })

  // Sign out
  app.delete('/v1/session', async (c) => {
    const token = getCookie(c, sessionCookie)
    if (token) await db.deleteFrom('sessions').where('token_hash', '=', hashToken(token)).execute()

    deleteCookie(c, sessionCookie, { path: '/' })
    return c.body(null, 204)
  })

  // The areas that each need one permission throughout
  app.use('/v1/groups/*', allow('typeEditor'))
  app.use('/v1/migrations/*', allow('migrations'))
  app.use('/v1/automations/*', allow('automations'))
  app.use('/v1/keys/*', allow('keys'))
  app.use('/v1/users/*', allow('people'))
  app.use('/v1/invites/*', allow('people'))
  app.use('/v1/account/*', allow('account'))
  if (mcp) app.use('/v1/tokens/*', allow('tokens'))
  if (ai) app.use('/v1/chats/*', allow('chats'))
  app.route(
    '/v1',
    typeRoutes(types, groups, saver, {
      mcp: !!mcp && { publish },
      ai: !!ai,
      mail: !!(people.url && mail),
      previews: Object.keys(previews).filter((name) => previews[name] != null),
    }),
  )
  app.route('/v1', entryRoutes(types, migrations, versions, previews, hooks, { depth, maxDepth, maxLinks }))
  // Migrations run from the admin only where the type editor is, in sorlo dev
  app.route(
    '/v1',
    migrationRoutes(db, types, {
      dir: siteMigrations,
      runnable: !!editor,
      queued: saver?.queued,
      finish: finishLinks,
      hooks,
    }),
  )
  // The submissions first, as their cross-site headers cover reading forms too
  app.route('/v1', publicFormRoutes(forms, trusted, hooks))
  app.route('/v1', formRoutes(hooks))
  app.route('/v1', automationRoutes(db, types))
  app.route('/v1', keyRoutes(db, types))
  app.route('/v1', userRoutes(db, types, people))
  app.route('/v1', roleRoutes(db, types))
  app.route('/', mediaRoutes(storage, media, hooks, webhookNetworks(webhooks?.allowNetworks)))

  // AI clients work with the site's content as a person, with a token that person made
  if (mcp) {
    app.route('/v1', tokenRoutes(db, publish))
    app.route('/', mcpRoutes(db, types, migrations, versions, app))
  }

  // The admin's assistant does the same, with the site's own model
  if (ai) app.route('/v1', chatRoutes(db, types, migrations, ai, versions, storage, saver, app))

  // What the API returns and the forms take, as TypeScript, for `npx sorlo types pull`. Made for each request, since
  // the type editor can change the types, and the admin the forms.
  app.get('/v1/types.ts', async (c) => {
    can(c, 'types')
    const found = await db.selectFrom('forms').select(['name', 'fields']).orderBy('name').execute()
    return c.text(typesFile(types, depth, found, groups))
  })

  // With the site's hooks, which sorlo import and migrate run their writes' hooks with
  return Object.assign(app, { hooks })
}
