import { type Principal, internal, reading, within } from './access'
import { inProcess } from './client'
import { type HookSettings, type Run, type SiteHooks, busyKey, depthKey, maxDepth, siteHooks } from './hooks'
import type { ContentType } from './types'
import type { Hono } from 'hono'

// The site's hooks from sorlo.config.ts and its plugins. Warns of hooks for types the site doesn't have, since the type
// editor can add one.
export function hookRuntime(settings: HookSettings = {}, types: Map<string, ContentType>): SiteHooks {
  const hooks = siteHooks(settings)
  for (const name of Object.keys(settings.contentHooks ?? {})) {
    if (name !== '*' && !types.has(name)) {
      console.warn(`contentHooks.${name} in sorlo.config.ts names no content type, so they never run.`)
    }
  }
  return hooks
}

// Gives a write's hooks the SDK, sending its requests to the app in this process: sorlo as the person behind the write,
// within what their roles let them do, which with no person only reads, and system as no one, for the site's own
// writes
export function connectHooks(hooks: SiteHooks, app: Pick<Hono<any>, 'request'>) {
  hooks.clients = (run) => ({
    sorlo: hookClient(app, run, {
      kind: 'internal',
      user: run.user,
      ...(run.user ? within(run.as ?? { allowed: internal }, internal) : { allowed: reading }),
    }),
    system: hookClient(app, run, { kind: 'internal', user: null, allowed: internal }),
  })
}

// A hook's client. A write goes in the hook's context and, for a before hook, its write's transaction, and is refused
// first: with no person behind it, for a content migration's before hooks, past maxDepth, which is likely a loop, and
// for the record whose own before hooks are running.
function hookClient(app: Pick<Hono<any>, 'request'>, run: Run, principal: Principal) {
  const context = run.context ?? {}
  const request = app.request.bind(app)
  return inProcess(
    {
      request: async (input, init, env) => {
        if ((init?.method ?? 'GET') === 'GET') return request(input, init, env)
        // Only sorlo with no person behind it reads alone, while a person's roles may not let them change entries
        if (principal.allowed === reading) {
          throw new Error(`No person is behind this ${run.source} write, so sorlo can only read. Write with system.`)
        }
        // Its versions would say they're from before the migration, which would then run on them again
        if (run.trx && run.source === 'migration') {
          throw new Error(
            "A content migration's before hooks can only read through sorlo while it runs. Write in afterSave, which runs once it commits.",
          )
        }
        if ((context[depthKey] ?? 0) >= maxDepth) {
          throw new Error(`Hooks wrote through sorlo ${maxDepth} deep, which is likely a loop. Use context to stop it.`)
        }
        const busy = [...((context[busyKey] as Set<string> | undefined) ?? [])].find((id) =>
          writes(input, init).includes(id),
        )
        if (busy) {
          throw new Error(
            `${busy} is being saved, and its own before hooks can't write it, since the save writes it after them. Return values from beforeSave, or write it in an after hook.`,
          )
        }
        context[depthKey] = (context[depthKey] ?? 0) + 1
        try {
          return await request(input, init, env)
        } finally {
          context[depthKey]--
        }
      },
    },
    { principal, db: run.trx, run: { ...run, context } },
    run.origin,
  )
}

// The ids of the records a write names: in its path, and in the body of one that acts on many, as ids or entries
function writes(input: RequestInfo | URL, init?: RequestInit) {
  const path = new URL(String(input), 'http://localhost').pathname.toLowerCase()
  const ids = path.split('/')
  try {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    for (const id of [...(body?.ids ?? []), ...(body?.entries ?? []).map((entry: any) => entry?.id)]) {
      if (typeof id === 'string') ids.push(id.toLowerCase())
    }
  } catch {}
  return ids
}
