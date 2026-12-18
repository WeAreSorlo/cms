import { type ApiEnv, type Grants, adminRole, can, covers, grantsOf, may, userId } from './access'
import { inputs, pickValues, validateServerValues } from './core'
import { Database } from './db'
import { type TypeGrant, areasWithNeeds, roleAreas, roleTypeOf, roleTypes, withNeeds } from './roleFields'
import { roleSchema } from './schemas'
import { createId } from './typeEditor'
import type { ContentType } from './types'
import { Context, Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { Kysely, sql } from 'kysely'

// Roles, which grant people what they can do: on types, and on the CMS's other areas. Admin is the CMS's own and can do
// everything. People only make, change and give roles within what they can do themselves.

// A role's grants from its form's values, each action and area with what it needs, in the order its page lists them,
// and a type's field rules where it has any
export const grantsFrom = (values: { types?: Array<TypeGrant>; areas?: Array<string> }) => ({
  types: (values.types ?? []).map(({ type, actions, fields, otherFields }) => ({
    type,
    actions: withNeeds(actions) as Array<string>,
    ...(fields && Object.keys(fields).length && { fields }),
    ...(otherFields && otherFields !== 'edit' && { otherFields }),
  })),
  areas: areasWithNeeds(values.areas ?? []),
})

// Refuses unless the request's person can already do everything theirs can, which is how far anyone gives roles and
// acts on other people
export function checkWithin(c: Context<ApiEnv>, theirs: Grants, types: Map<string, ContentType>, message: string) {
  if (!covers(c.var.principal, theirs, types)) throw new HTTPException(403, { message })
}

// What some roles grant together, by their ids, those that exist
export async function grantsOfRoles(db: Kysely<Database>, ids: Array<string>, types: Map<string, ContentType>) {
  const rows = ids.length
    ? await db.selectFrom('roles').select(['id', 'types', 'areas']).where('id', 'in', ids).execute()
    : []
  return grantsOf(rows, types)
}

// Serialises changes to who has which roles, so two people can't each take Admin from the other at once
export const lockRoles = (trx: Kysely<Database>) =>
  sql`select pg_advisory_xact_lock(hashtext('sorlo roles'))`.execute(trx)

// Whether anyone but the person has Admin, who can't be removed
export async function otherAdmins(trx: Kysely<Database>, id: string) {
  return !!(await trx
    .selectFrom('user_roles')
    .innerJoin('users', 'users.id', 'user_roles.user_id')
    .select('users.id')
    .where('user_roles.role_id', '=', adminRole)
    .where('users.removed_at', 'is', null)
    .where('users.id', '!=', id)
    .executeTakeFirst())
}

export function roleRoutes(db: Kysely<Database>, types: Map<string, ContentType>) {
  const app = new Hono<ApiEnv>()

  // Made for each request, since the type editor can change the types
  const schema = () => roleSchema([...types.values()].map(roleTypeOf))

  // Every role, or the one with an id, Admin first, then by name, with the people who have each
  const roles = async (id?: string) => {
    const rows = await db
      .selectFrom('roles')
      .selectAll()
      .$if(id !== undefined, (qb) => qb.where('id', '=', id!))
      .orderBy(sql`id = ${adminRole}`, 'desc')
      .orderBy(sql`lower(name)`)
      .execute()
    const people = rows.length
      ? await db
          .selectFrom('user_roles')
          .innerJoin('users', 'users.id', 'user_roles.user_id')
          .select(['user_roles.role_id', 'users.id', 'users.name'])
          .where(
            'user_roles.role_id',
            'in',
            rows.map((row) => row.id),
          )
          .where('users.removed_at', 'is', null)
          .orderBy('users.name')
          .execute()
      : []
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      builtIn: row.id === adminRole,
      types: row.types,
      areas: row.areas,
      people: people.filter((person) => person.role_id === row.id).map(({ id, name }) => ({ id, name })),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }

  const find = async (id: string) => {
    const [role] = await roles(id)
    if (!role) throw new HTTPException(404)
    return role
  }

  // The role's form checks its rows for types and its areas with the inputs its page shows them with
  const roleInputs = {
    ...inputs,
    roleTypes: { ...roleTypes, default: () => null },
    roleAreas: { ...roleAreas, default: () => null },
  }

  // A role's name, description and grants from the request, or core's report
  const read = async (c: Context<ApiEnv>) => {
    const fields = schema()
    const values = pickValues(fields, (await c.req.json().catch(() => null)) ?? {}, roleInputs)
    const report = await validateServerValues(fields, values, roleInputs)
    if (!report.isValid) return { report }
    const grants = grantsFrom(values)
    return { report, role: { name: values.name.trim() as string, description: values.description ?? '', ...grants } }
  }

  // The report a name another role has gets
  const nameTaken = (report: Awaited<ReturnType<typeof read>>['report']) => ({
    isValid: false,
    fields: { ...report.fields, name: { isValid: false, messages: ['Another role has this name.'] } },
  })
  const unique = (error: unknown) => (error as { code?: string }).code === '23505'

  // Anyone who gives roles or makes them sees them
  app.get('/roles', async (c) => {
    if (!may(c.var.principal, 'people')) can(c, 'roles')
    return c.json({ data: await roles() })
  })

  app.get('/roles/:id', async (c) => {
    if (!may(c.var.principal, 'people')) can(c, 'roles')
    return c.json({ data: await find(c.req.param('id')) })
  })

  app.post('/roles', async (c) => {
    can(c, 'roles')
    const { report, role } = await read(c)
    if (!role) return c.json(report, 422)
    checkWithin(c, grantsOf([{ id: '', ...role }], types), types, 'You can only make a role that does what you can do.')
    const id = createId('rol')
    try {
      await db
        .insertInto('roles')
        .values({ id, ...role, types: JSON.stringify(role.types), created_by: userId(c), updated_by: userId(c) })
        .execute()
    } catch (error) {
      if (unique(error)) return c.json(nameTaken(report), 422)
      throw error
    }
    return c.json({ data: await find(id) }, 201)
  })

  app.put('/roles/:id', async (c) => {
    can(c, 'roles')
    const existing = await find(c.req.param('id'))
    if (existing.builtIn) throw new HTTPException(409, { message: "Admin can do everything, so it can't be changed." })
    checkWithin(c, grantsOf([existing], types), types, 'You can only change a role that does no more than you can.')
    const { report, role } = await read(c)
    if (!role) return c.json(report, 422)
    checkWithin(c, grantsOf([{ id: '', ...role }], types), types, 'You can only give a role what you can do.')
    try {
      await db
        .updateTable('roles')
        .set({ ...role, types: JSON.stringify(role.types), updated_by: userId(c), updated_at: new Date() })
        .where('id', '=', existing.id)
        .execute()
    } catch (error) {
      if (unique(error)) return c.json(nameTaken(report), 422)
      throw error
    }
    return c.json({ data: await find(existing.id) })
  })

  // Takes the role from everyone who has it
  app.delete('/roles/:id', async (c) => {
    can(c, 'roles')
    const existing = await find(c.req.param('id'))
    if (existing.builtIn)
      throw new HTTPException(409, { message: "Admin is the CMS's own role, so it can't be deleted." })
    checkWithin(c, grantsOf([existing], types), types, 'You can only delete a role that does no more than you can.')
    await db.deleteFrom('roles').where('id', '=', existing.id).execute()
    return c.body(null, 204)
  })

  return app
}
