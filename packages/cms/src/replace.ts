import { Database, isUuid } from './db'
import { StatusRow, mentions, withStatus } from './query'
import type { ContentType } from './types'
import { type Tree, mapText } from '@sorlo/field-lexical/validation'
import type { FieldSchema } from '@sorlo/forms'
import { HTTPException } from 'hono/http-exception'
import { Kysely, SqlBool, sql } from 'kysely'

// Find and replace across entries' drafts, which POST /v1/replace saves and the admin's assistant proposes

// The most entries one find and replace changes
export const maxReplaced = 100

const isObject = (value: unknown): value is Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// A copy of values with find replaced by replace in the text of every text, long text, Markdown and rich text field,
// at any depth, which counts each replacement, and keeps the other capitals it was found in, such as Private preview for
// private preview. Slugs, links, choices and the rest are left alone.
export function replacer(find: string, replace: string) {
  const anyCase = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
  const result = { count: 0, others: new Set<string>(), field }
  function text(value: string) {
    for (const found of value.match(anyCase) ?? []) if (found !== find) result.others.add(found)
    // Text that already reads as the replacement is left as it is, so replacing Acme with Acme Corp again can't make
    // Acme Corp Corp
    const kept = replace.includes(find) ? value.split(replace) : [value]
    const replaced = kept.map((part) => {
      const parts = part.split(find)
      result.count += parts.length - 1
      return parts.join(replace)
    })
    return replaced.join(replace)
  }
  function fields(schemas: Array<FieldSchema>, values: unknown) {
    if (!isObject(values)) return values
    const copy = { ...values }
    for (const schema of schemas)
      if (Object.hasOwn(values, schema.name)) copy[schema.name] = field(schema, values[schema.name])
    return copy
  }
  function field(schema: FieldSchema, value: unknown): unknown {
    const inside = schema.options?.fields ?? []
    if (schema.type === 'text' || schema.type === 'textarea' || schema.type === 'markdown') {
      return typeof value === 'string' ? text(value) : value
    }
    // Rich text's text nodes, and its blocks' fields
    if (schema.type === 'lexical') {
      const layouts: Array<{ name: string; fields?: Array<FieldSchema> }> = schema.options?.layouts ?? []
      // A value that isn't a tree comes back as it was
      const replaced = mapText(value, text) as Tree
      if (replaced === value) return value
      const children = replaced.root.children.map((node) => {
        const block = node.type === 'block' ? (node.block as Record<string, unknown>) : undefined
        const fieldsOf = layouts.find((layout) => layout.name === block?._layout)?.fields
        return block && fieldsOf ? { ...node, block: fields(fieldsOf, block) } : node
      })
      return { ...replaced, root: { ...replaced.root, children } }
    }
    if (schema.type === 'group') return fields(inside, value)
    if (!Array.isArray(value)) return value
    if (schema.type === 'repeater') return value.map((item) => fields(inside, item))
    if (schema.type === 'matrix') {
      return value.map((row) => (Array.isArray(row) ? row.map((cell) => fields(inside, cell)) : row))
    }
    if (schema.type === 'flexible') {
      const layouts: Array<{ name: string; fields?: Array<FieldSchema> }> = schema.options?.layouts ?? []
      return value.map((block) => fields(layouts.find((layout) => layout.name === block?._layout)?.fields ?? [], block))
    }
    return value
  }
  return result
}

export interface Replacing {
  find: string
  replace: string
  // The types whose entries change, which every id given must be an entry of, and those named that it leaves out, as
  // types without drafts are left out where a save would go live
  types: Array<ContentType>
  left?: Array<ContentType>
  // Only these entries
  ids?: Array<string>
  // Where the last call stopped, to go on with the entries after it
  after?: string
  // Each type's top-level fields it neither matches nor changes, and those it matches but doesn't change, by name, as
  // for fields the request can't see and those it can't edit
  hidden?: Record<string, Array<string>>
  locked?: Record<string, Array<string>>
}

// An entry's change: its changed top-level fields after and as they were before, and how many replacements made it
export interface Replaced {
  row: StatusRow
  type: ContentType
  after: { values: Record<string, any> }
  before: { values: Record<string, any> }
  count: number
}

// Goes through the drafts that mention find, past archived ones, in the order of their ids after where the last call
// stopped, so neither a save nor text that still mentions it once replaced can move an entry or bring it round again,
// handing each one's change to change, which says whether it took, until maxReplaced have. Refuses ids that aren't
// entries of the types. Gives where it stopped, how many more entries mention it, and the other capitals it's written in.
export async function replaceText(
  db: Kysely<Database>,
  { find, replace, types, left = [], ids, after, hidden, locked = {} }: Replacing,
  change: (replaced: Replaced) => Promise<boolean>,
) {
  if (find === replace)
    throw new HTTPException(400, { message: 'Nothing to change: the text and its replacement are the same.' })
  if (after !== undefined && !isUuid(after))
    throw new HTTPException(400, { message: 'after must be the id the last call stopped at.' })
  let from = withStatus(db)
    .where('archived_at', 'is', null)
    .where(sql<SqlBool>`${sql.ref('type')} = any(${types.map((type) => type.name)})`)

  // Each id given must be an entry it can change, or nothing changes
  if (ids) {
    const unique = [...new Set(ids.map((id) => id.toLowerCase()))]
    const rows = unique.some(isUuid)
      ? await db
          .selectFrom('entries')
          .select(['id', 'type', 'archived_at'])
          .where('id', 'in', unique.filter(isUuid))
          .execute()
      : []
    const wrong = unique.flatMap((id) => {
      const row = rows.find((row) => row.id === id)
      if (!row) return [`${id} isn't an entry`]
      if (row.archived_at) return [`${id} is archived`]
      if (left.some((type) => type.name === row.type))
        return [`${id} is an entry of the ${row.type} type, which has no drafts`]
      if (!types.some((type) => type.name === row.type))
        return [`${id} is an entry of the ${row.type} type, which isn't one of those named`]
      return []
    })
    if (wrong.length) throw new HTTPException(400, { message: `Nothing changed: ${wrong.join('; ')}.` })
    from = from.where('id', 'in', unique)
  }

  let changed = 0
  const others = new Set<string>()
  const matching = from.where(mentions(find, hidden))
  let last = after
  while (changed < maxReplaced) {
    const rows = (await matching
      .selectAll()
      .$if(last !== undefined, (qb) => qb.where('id', '>', last!))
      .orderBy('id')
      .limit(50)
      .execute()) as Array<StatusRow>
    for (const row of rows) {
      if (changed >= maxReplaced) break
      last = row.id
      const type = types.find((type) => type.name === row.type)!
      const replacing = replacer(find, replace)
      const after: Replaced['after'] = { values: {} }
      const before: Replaced['before'] = { values: {} }
      for (const field of type.fields) {
        if (!Object.hasOwn(row.values, field.name) || locked[type.name]?.includes(field.name)) continue
        const count = replacing.count
        const value = replacing.field(field, row.values[field.name])
        if (replacing.count === count) continue
        after.values[field.name] = value
        before.values[field.name] = row.values[field.name]
      }
      for (const other of replacing.others) others.add(other)
      if (replacing.count && (await change({ row, type, after, before, count: replacing.count }))) changed++
    }
    if (rows.length < 50) break
  }

  const more =
    last === undefined
      ? 0
      : Number(
          (
            await matching
              .where('id', '>', last)
              .select((eb) => eb.fn.countAll<string>().as('count'))
              .executeTakeFirstOrThrow()
          ).count,
        )
  return { after: more > 0 ? last! : null, more, others: [...others] }
}
