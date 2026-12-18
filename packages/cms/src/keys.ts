import { type ApiEnv, keyActions } from './access'
import { inputs, pickValues, validateServerValues } from './core'
import { Database, isUuid, uuidv7 } from './db'
import { hashToken } from './passwords'
import { checkWithin } from './roles'
import { apiKeySchema, apiKeyScopes } from './schemas'
import type { ContentType } from './types'
import { maker } from './users'
import { Context, Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { Kysely } from 'kysely'
import { randomBytes } from 'node:crypto'

// A new API key, which reads what's live, and more with its scopes, such as drafts with preview. Only
// its hash is stored, so this is the one time it can be shown. Keys from the CLI have no user.
async function makeKey(db: Kysely<Database>, name: string, scopes: Array<string>, createdBy: string | null) {
  const token = `sorlo_${randomBytes(32).toString('base64url')}`
  const id = uuidv7()
  await db
    .insertInto('api_keys')
    .values({ id, name, token_hash: hashToken(token), scopes, created_by: createdBy })
    .execute()
  return { id, token }
}

export const createApiKey = async (db: Kysely<Database>, name: string, scopes: Array<string> = []) =>
  (await makeKey(db, name, scopes, null)).token

// The admin's API keys page, where people whose roles let them manage keys. A key's token is in the reply that makes it, and no
// other, since only its hash is stored. Revoking a key deletes it, so it's refused from then on.
export function keyRoutes(db: Kysely<Database>, types: Map<string, ContentType>) {
  const app = new Hono<ApiEnv>()

  // A key reads every type and every field, restricted ones too, so only someone who can read them all, and with
  // Preview their drafts, makes or changes one
  const checkKey = (c: Context<ApiEnv>, scopes: Array<string>) =>
    checkWithin(
      c,
      { allowed: keyActions(scopes) },
      types,
      "A key reads every type's entries, every field included, and files, and with Preview their drafts, so you can only make or change one that reads no more than you can.",
    )

  // Every key, or the one with an ID, as the routes reply them, with the user who made each, or null for the CLI
  const keys = async (id?: string) => {
    const rows = await db
      .selectFrom('api_keys')
      .leftJoin('users', 'users.id', 'api_keys.created_by')
      .select([
        'api_keys.id',
        'api_keys.name',
        'scopes',
        'api_keys.created_at',
        'last_used_at',
        'users.id as user_id',
        'users.name as user_name',
      ])
      .$if(id !== undefined, (qb) => qb.where('api_keys.id', '=', id!))
      .orderBy('api_keys.name')
      .orderBy('api_keys.id')
      .execute()
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      scopes: row.scopes,
      createdAt: row.created_at,
      createdBy: row.user_id ? { id: row.user_id, name: row.user_name } : null,
      lastUsedAt: row.last_used_at,
    }))
  }

  const find = async (id: string) => {
    const [key] = isUuid(id) ? await keys(id) : []
    if (!key) throw new HTTPException(404)
    return key
  }

  // A key's name and scopes from the request, the scopes in the checkbox's order, or core's report
  const read = async (c: Context) => {
    const values = pickValues(apiKeySchema, (await c.req.json().catch(() => null)) ?? {}, inputs)
    const report = await validateServerValues(apiKeySchema, values, inputs)
    if (!report.isValid) return { report }
    const scopes = apiKeyScopes.map(({ value }) => value).filter((scope) => values.scopes?.includes(scope))
    return { report, key: { name: values.name as string, scopes } }
  }

  // shortcut: every key, unpaged, page them when sites have hundreds
  app.get('/keys', async (c) => c.json({ data: await keys() }))

  app.post('/keys', async (c) => {
    const { report, key } = await read(c)
    if (!key) return c.json(report, 422)
    checkKey(c, key.scopes)
    // Keys outlive their maker's removal, but someone being removed can't make another meanwhile
    const made = await db
      .transaction()
      .execute(async (trx) => (await maker(trx, c.var.user.id)) && makeKey(trx, key.name, key.scopes, c.var.user.id))
    if (!made) return c.json({ message: 'Unauthenticated.' }, 401)
    return c.json({ data: { ...(await find(made.id)), token: made.token } }, 201)
  })

  app.put('/keys/:id', async (c) => {
    const { id, scopes } = await find(c.req.param('id'))
    checkKey(c, scopes)
    const { report, key } = await read(c)
    if (!key) return c.json(report, 422)
    checkKey(c, key.scopes)
    await db.updateTable('api_keys').set(key).where('id', '=', id).execute()
    return c.json({ data: await find(id) })
  })

  app.delete('/keys/:id', async (c) => {
    const { id } = await find(c.req.param('id'))
    await db.deleteFrom('api_keys').where('id', '=', id).execute()
    return c.body(null, 204)
  })

  return app
}
