import { Database, isUuid } from './db'
import { holdsOne, isLink } from './fields'
import type { ContentType } from './types'
import type { FieldSchema } from '@sorlo/forms'
import { HTTPException } from 'hono/http-exception'
import {
  ComparisonOperator,
  Expression,
  ExpressionBuilder,
  Kysely,
  RawBuilder,
  SelectQueryBuilder,
  Selectable,
  SqlBool,
  sql,
} from 'kysely'

// Filtering and sorting entries, media and submissions, with legacy's query model. Fields are read with Postgres's jsonb operators,
// so another database needs its own version of this module.

export type EntryRow = Selectable<Database['entries']>
export type PublishedRow = Selectable<Database['published_entries']>
export type MediaRow = Selectable<Database['media']>
export type SubmissionRow = Selectable<Database['submissions']>
export type RunRow = Selectable<Database['automation_runs']>

// The names of the people who made and changed a record, beside their ids, which replies give as { id, name }
export interface Named {
  created_by_name: string | null
}
export interface BothNamed extends Named {
  updated_by_name: string | null
}

// A person's name, by the id a record's column holds, as a column of its own beside it, such as created_by_name
export const nameOf = (column: 'created_by' | 'updated_by', table: string) => (eb: ExpressionBuilder<any, any>) =>
  eb
    .selectFrom('users as person')
    .select('person.name')
    .whereRef('person.id', '=', sql.ref(`${table}.${column}`) as any)
    .as(`${column}_name`)

// Who made or changed a record, as replies give them
export const personOf = (id: string | null, name: string | null) => (id ? { id, name: name ?? '' } : null)

// What an entry's status needs: when its live copy was published, the version that copy came from, and the entry's
// newest version, with the names of who made and last changed it
export type StatusRow = EntryRow &
  BothNamed & {
    published_at: Date | null
    published_version: number | null
    version: number | null
  }

// Every entry with what its status needs, as a table of its own named entries, so queries name its columns as they
// name entries'
export const withStatus = (db: Kysely<Database>) =>
  db.selectFrom((eb) =>
    eb
      .selectFrom('entries')
      .leftJoin('published_entries as live', 'live.id', 'entries.id')
      .selectAll('entries')
      .select(['live.published_at', 'live.version as published_version'])
      .select((eb) =>
        eb
          .selectFrom('entry_versions')
          .select((eb) => eb.fn.max('number').as('number'))
          .whereRef('entry_versions.entry_id', '=', 'entries.id')
          .as('version'),
      )
      .select([nameOf('created_by', 'entries'), nameOf('updated_by', 'entries')])
      .as('entries'),
  )

// The entries the delivery API reads: their live copies, or for a preview, the drafts of those that aren't archived
export const deliveredEntries = (db: Kysely<Database>, draft: boolean): SelectQueryBuilder<any, any, {}> =>
  draft ? withStatus(db).where('archived_at', 'is', null) : db.selectFrom('published_entries')

// What the delivery API returns of an entry, in its live copy or its draft with withStatus
export type Delivered = Pick<
  EntryRow,
  'id' | 'type' | 'slug' | 'uri' | 'parent_id' | 'position' | 'values' | 'created_at' | 'updated_at'
> & { published_at: Date | null }

// Values without some top-level fields, by name, such as those a request can't see
export const omitFields = <T extends Record<string, any>>(values: T, names: ReadonlyArray<string> = []): T =>
  names.length && values
    ? (Object.fromEntries(Object.entries(values).filter(([name]) => !names.includes(name))) as T)
    : values

// An entry as the delivery API returns it
export const toEntry = (row: Delivered) => ({
  id: row.id,
  type: row.type,
  slug: row.slug,
  uri: row.uri,
  parentId: row.parent_id,
  position: row.position,
  values: row.values,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  publishedAt: row.published_at,
})

// An entry as the admin API returns it. It's a draft until it's published, then published, or changed once a newer
// version is saved.
export const toAdminEntry = (row: StatusRow) => ({
  ...toEntry(row),
  archivedAt: row.archived_at,
  createdBy: personOf(row.created_by, row.created_by_name),
  updatedBy: personOf(row.updated_by, row.updated_by_name),
  status: !row.published_version
    ? ('draft' as const)
    : row.version! > row.published_version
      ? ('changed' as const)
      : ('published' as const),
  // Its newest version's number, null before its first save, which a publish through a token gives back
  version: row.version,
  publishedVersion: row.published_version,
})

export type AdminEntry = ReturnType<typeof toAdminEntry>

type Kind = 'uuid' | 'text' | 'integer' | 'timestamp'

// What filters and sorts through links need: every type, to know what a relationship links to, how many links one
// path can go through, delivery.maxDepth, and the most entries a page can hold, delivery.maxPerPage
export interface Queries {
  types: Map<string, ContentType>
  maxDepth: number
  maxPerPage: number
  // Whether the request may read a type's entries, live or drafts, which links reach only where it may, and a type's
  // top-level field, which filters and sorts name only where it can
  readable?: (type: string, draft: boolean) => boolean
  visible?: (type: string, field: string) => boolean
}

// What filters and sorts can name: properties, with their columns and the values they hold, and for entries, the
// fields of their types, which a relationship that takes several types makes more than one. Inside a link's subquery
// every column is named with its prefix, such as l1_values, so the names of the rows outside it stay in reach.
interface Subject {
  properties: Record<string, [column: string, kind: Kind]>
  types?: Array<ContentType>
  // Entries': whether the read reads drafts, whose links reach drafts too, and how links reach what they link to
  draft?: boolean
  queries?: Queries
  prefix?: string
  depth?: number
  // The path to the link, such as values.author., which messages name fields with
  via?: string
}

const entryProperties: Subject['properties'] = {
  id: ['id', 'uuid'],
  slug: ['slug', 'text'],
  uri: ['uri', 'text'],
  parentId: ['parent_id', 'uuid'],
  position: ['position', 'integer'],
  createdAt: ['created_at', 'timestamp'],
  updatedAt: ['updated_at', 'timestamp'],
  publishedAt: ['published_at', 'timestamp'],
}

const entrySubject = (type: ContentType, queries?: Queries, draft = false): Subject => ({
  types: [type],
  properties: entryProperties,
  queries,
  draft,
})

const mediaSubject: Subject = {
  properties: {
    id: ['id', 'uuid'],
    name: ['name', 'text'],
    mime: ['mime', 'text'],
    size: ['size', 'integer'],
    width: ['width', 'integer'],
    height: ['height', 'integer'],
    alt: ['alt', 'text'],
    caption: ['caption', 'text'],
    createdAt: ['created_at', 'timestamp'],
    updatedAt: ['updated_at', 'timestamp'],
  },
}

const submissionSubject: Subject = {
  properties: {
    id: ['id', 'uuid'],
    createdAt: ['created_at', 'timestamp'],
  },
}

const runSubject: Subject = {
  properties: {
    id: ['id', 'uuid'],
    createdAt: ['created_at', 'timestamp'],
  },
}

// Those that match text: anywhere in it, or at its start or end
const textOperators = ['contains', 'not contains', 'starts with', 'ends with']

// Those that compare text, which ignoreCase makes ignore case. Every comparison is case-sensitive without it.
const caseOperators = ['=', '!=', 'in', 'not in', ...textOperators]

export const operators = [
  ...['=', '!=', '>', '>=', '<', '<=', ...textOperators],
  ...['in', 'not in', 'between', 'not between', 'exists', 'not exists', 'includes', 'not includes'],
]

interface Condition {
  field: string
  op: string
  value?: any
  ignoreCase?: boolean
}

// A condition, or the conditions an entry must not match
type Clause = Condition | { not: Where }

// Groups joined by OR, each a list of conditions that must all match
type Where = Array<Array<Clause>>

export interface Query {
  where: Where
  order: Record<string, 'asc' | 'desc'>
  page: number
  perPage: number
  subject: Subject
}

// How deep not can nest, which keeps the checks' recursion and Postgres's expression depth in bounds
const maxNot = 5

const badRequest = (message: string) => new HTTPException(400, { message })

// What a filter or sort names: a property's column, a field's value inside its groups, or something a relationship or
// media field links to, which rest names as a query of what it links to would
type Target =
  | { column: string; kind: Kind }
  | { path: Array<string>; schema: FieldSchema }
  | { path: Array<string>; schema: FieldSchema; linked: Subject; rest: string }

// Repeaters, flexible blocks and tables hold lists of items, which paths don't reach into
// shortcut: no paths into items, add them, matching when any item does, as list links do, when a site needs them
const holdsItems = new Set(['repeater', 'flexible', 'matrix'])

// A field as the request names it, with the path to the link it's reached through
const named = ({ via = '' }: Subject, field: unknown) => `${via}${field}`

// What a relationship or media field at a path links to, as a subject of its own one link further along
function linkedSubject(subject: Subject, schema: FieldSchema, path: string, field: string): Subject {
  const depth = (subject.depth ?? 0) + 1
  const { queries } = subject
  if (!queries || depth > queries.maxDepth) {
    throw badRequest(`${named(subject, field)} goes through more than ${queries?.maxDepth ?? 0} links.`)
  }
  const link = { prefix: `l${depth}_`, depth, via: `${named(subject, path)}.` }
  if (schema.type === 'media') return { ...mediaSubject, ...link }
  const ids: Array<string> = schema.options?.types ?? []
  const linkable = [...queries.types.values()].filter((type) => !ids.length || ids.includes(type.id))
  const { readable = () => true } = queries
  const types = linkable.filter((type) => readable(type.name, !!subject.draft))
  if (linkable.length && !types.length) {
    const labels = linkable.map((type) => type.label).join(' or ')
    throw new HTTPException(403, {
      message: `Your roles don't let you read ${labels}, which ${named(subject, path)} links to.`,
    })
  }
  return { properties: entryProperties, types, queries, draft: subject.draft, ...link }
}

// A field's value inside its groups, or what it links to, by the names after values., or undefined when the fields
// have none of the first name
function walk(
  subject: Subject,
  fields: Array<FieldSchema>,
  names: Array<string>,
  path: Array<string>,
  field: string,
): Target | undefined {
  const [name, ...rest] = names
  const schema = fields.find((item) => item.name === name)
  if (!schema) return undefined
  const at = [...path, name]
  if (!rest.length) return { path: at, schema }
  const here = `values.${at.join('.')}`
  const unknown = `Unknown field ${JSON.stringify(named(subject, field))}. ${named(subject, here)}`
  if (schema.type === 'group') {
    const found = walk(subject, schema.options?.fields ?? [], rest, at, field)
    if (found) return found
    const names = (schema.options?.fields ?? []).map((item: FieldSchema) => item.name).join(', ')
    throw badRequest(`${unknown} holds ${names}.`)
  }
  if (isLink(schema)) {
    return { path: at, schema, linked: linkedSubject(subject, schema, here, field), rest: rest.join('.') }
  }
  if (holdsItems.has(schema.type)) {
    throw badRequest(`${named(subject, here)} holds a list of items, which filters and sorts can't reach into.`)
  }
  throw badRequest(`${unknown} has no fields inside it.`)
}

// Field names cross a trust boundary, so each must be a property, or a field of the subject's types, inside groups
// or through links. Of several types, the first with the field decides what's inside it.
function target(subject: Subject, field: unknown): Target {
  const { properties, types, prefix = '' } = subject
  if (typeof field === 'string' && Object.hasOwn(properties, field)) {
    const [column, kind] = properties[field]
    return { column: prefix + column, kind }
  }

  const names = typeof field === 'string' && field.startsWith('values.') ? field.slice('values.'.length) : undefined
  for (const type of (names && types) || []) {
    const [top] = names!.split('.')
    const schema = type.fields.find((item) => item.name === top)
    if (schema && subject.queries?.visible && !subject.queries.visible(type.name, top)) {
      throw new HTTPException(403, {
        message: `Your roles don't let you read ${schema.label || top} on ${type.label}, which ${named(subject, field)} names.`,
      })
    }
    const found = walk(subject, type.fields, names!.split('.'), [], field as string)
    if (found) return found
  }

  const listed = Object.keys(properties).join(', ')
  const unknown = `Unknown field ${JSON.stringify(named(subject, field))}.`
  const of = types?.map((type) => `${type.name}'s`).join(' or ')
  throw badRequest(
    types
      ? `${unknown} Use ${subject.via ?? ''}values.<name> for one of ${of} fields, or one of ${listed}.`
      : `${unknown} Use one of ${listed}.`,
  )
}

// Whether a field holds a list of values, such as IDs or choices, which includes looks in
const holdsList = (schema: FieldSchema) =>
  isLink(schema)
    ? !holdsOne(schema)
    : schema.type === 'checkbox' || (schema.type === 'select' && !!schema.options?.multiple)

// Whether a value suits a property, or any JSON value for a field
function suits(kind: Kind | undefined, value: unknown) {
  if (kind === 'uuid') return isUuid(value)
  if (kind === 'text') return typeof value === 'string'
  if (kind === 'integer') return Number.isInteger(value)
  if (kind === 'timestamp') return typeof value === 'string' && !isNaN(Date.parse(value))
  return value !== undefined
}

const isNot = (clause: any): clause is { not: Where } =>
  typeof clause === 'object' && clause !== null && !Array.isArray(clause) && Object.hasOwn(clause, 'not')

function checkCondition(subject: Subject, condition: any, nesting: number, example: string) {
  if (isNot(condition)) {
    if (nesting >= maxNot) throw badRequest(`not nests ${maxNot} deep at most.`)
    return checkWhere(subject, condition.not, nesting + 1, example)
  }

  const { op, value, ignoreCase } = condition ?? {}
  const found = target(subject, condition?.field)
  const field = named(subject, condition?.field)
  if (!operators.includes(op))
    throw badRequest(`Unknown operator ${JSON.stringify(op)}. Use one of ${operators.join(', ')}.`)
  if ('linked' in found) return checkCondition(found.linked, { ...condition, field: found.rest }, nesting, example)

  const kind = 'kind' in found ? found.kind : undefined
  if (ignoreCase !== undefined && typeof ignoreCase !== 'boolean') {
    throw badRequest(`${field} ${op} needs ignoreCase true or false.`)
  }
  if (ignoreCase && (!caseOperators.includes(op) || (kind ?? 'text') !== 'text')) {
    throw badRequest(`${field} ${op} can't ignore case.`)
  }
  if (op.endsWith('exists')) return

  const list = op === 'in' || op === 'not in'
  const range = op === 'between' || op === 'not between'
  const text = textOperators.includes(op)
  if (op.endsWith('includes') && !('schema' in found && holdsList(found.schema))) {
    throw badRequest(`${field} isn't a list, so it can't use ${op}.`)
  }
  if (list && !(Array.isArray(value) && value.length > 0)) throw badRequest(`${field} ${op} needs a list of values.`)
  if (ignoreCase && !(list ? value : [value]).every((item: unknown) => typeof item === 'string')) {
    throw badRequest(`${field} ${op} needs text to ignore case.`)
  }
  if (range && !(Array.isArray(value) && value.length === 2))
    throw badRequest(`${field} ${op} needs a list of two values.`)
  if (text && (kind ?? 'text') !== 'text') throw badRequest(`${field} can't use ${op}.`)
  if (text && typeof value !== 'string') throw badRequest(`${field} ${op} needs text.`)
  if (!(list || range ? value : [value]).every((item: unknown) => suits(kind, item))) {
    throw badRequest(`${field} ${op} needs ${kind ? `a ${kind}` : 'a JSON value'}.`)
  }
}

function checkWhere(subject: Subject, where: unknown, nesting: number, example: string) {
  if (!Array.isArray(where) || !where.every((group) => Array.isArray(group) && group.length > 0)) {
    throw badRequest(`where must be a list of condition groups, such as ${example}.`)
  }
  for (const condition of where.flat()) checkCondition(subject, condition, nesting, example)
}

// A sort's field, which can go through a link only where the field holds one
function checkSort(subject: Subject, field: string) {
  const found = target(subject, field)
  if (!('linked' in found)) return
  if (!holdsOne(found.schema)) {
    const list = named(subject, `values.${found.path.join('.')}`)
    throw badRequest(`Sort by ${named(subject, field)} can't, since ${list} holds a list.`)
  }
  checkSort(found.linked, found.rest)
}

// Read where, order, page and perPage from a query string, checking every field. How many conditions and sort fields
// there are, and how long a like is, are the site's call: the README says what many cost.
function parse(subject: Subject, params: Record<string, string>, maxPerPage: number): Query {
  const json = (name: string, example: string) => {
    const invalid = badRequest(`${name} must be JSON, such as ${example}.`)
    if (params[name] === undefined) return undefined
    try {
      return JSON.parse(params[name])
    } catch {
      throw invalid
    }
  }

  const whereExample = subject.types
    ? '[[{"field":"values.title","op":"=","value":"Hello"}]]'
    : '[[{"field":"name","op":"contains","value":"logo"}]]'
  const where = json('where', whereExample) ?? []
  checkWhere(subject, where, 0, whereExample)

  const order = json('order', '{"createdAt":"desc"}') ?? {}
  if (typeof order !== 'object' || order === null || Array.isArray(order)) {
    throw badRequest('order must map fields to directions, such as {"createdAt":"desc"}.')
  }
  for (const [field, direction] of Object.entries(order)) {
    checkSort(subject, field)
    if (direction !== 'asc' && direction !== 'desc') throw badRequest(`Sort ${field} asc or desc.`)
  }

  return { where, order, ...pageOf(params, maxPerPage), subject }
}

// Which page a query string asks for, and how many a page, up to delivery.maxPerPage
export function pageOf(params: Record<string, string | undefined>, maxPerPage = 100) {
  const page = Number(params.page ?? 1)
  if (!Number.isInteger(page) || page < 1) throw badRequest('page must be a whole number from 1.')
  const perPage = Number(params.perPage ?? 15)
  if (!Number.isInteger(perPage) || perPage < 1 || perPage > maxPerPage) {
    throw badRequest(`perPage must be a whole number from 1 to ${maxPerPage}.`)
  }
  return { page, perPage }
}

// A query for a type's entries, checking every field against the type, and through links, against what they link
// to: drafts when the read reads drafts, else live copies
export const parseQuery = (type: ContentType, params: Record<string, string>, queries: Queries, draft: boolean) =>
  parse(entrySubject(type, queries, draft), params, queries.maxPerPage)

export const parseMediaQuery = (params: Record<string, string>, maxPerPage: number) =>
  parse(mediaSubject, params, maxPerPage)

export const parseSubmissionQuery = (params: Record<string, string>, maxPerPage: number) =>
  parse(submissionSubject, params, maxPerPage)

export const parseRunQuery = (params: Record<string, string>, maxPerPage: number) =>
  parse(runSubject, params, maxPerPage)

// A field's value inside its groups, as jsonb, or as text with text
const valueAt = ({ prefix = '' }: Subject, path: Array<string>, text = false) =>
  sql`${sql.ref(`${prefix}values`)} ${sql.raw(text ? '#>>' : '#>')} ${path}::text[]`

// The rows a link can reach, as the read sees them, with every column named with the subject's prefix: media, live
// copies, or drafts that aren't archived, with when their live copies were published
function linkedRows({ prefix = '', types, draft }: Subject) {
  const columns = (table: string, names: Array<string>) =>
    sql.join(names.map((name) => sql`${sql.ref(`${table}.${name}`)} as ${sql.ref(prefix + name)}`))
  if (!types) {
    const names = ['id', 'name', 'mime', 'size', 'width', 'height', 'alt', 'caption', 'created_at', 'updated_at']
    return sql`(select ${columns('media', names)} from media) as ${sql.ref(prefix.slice(0, -1))}`
  }
  const names = ['id', 'slug', 'uri', 'parent_id', 'position', 'values', 'created_at', 'updated_at']
  // Only the types the link takes that the request may read
  const of = (table: string) => sql`${sql.ref(`${table}.type`)} = any(${types.map((type) => type.name)}::text[])`
  return draft
    ? sql`(select ${columns('entries', names)}, ${columns('live', ['published_at'])} from entries
        left join published_entries as live on live.id = entries.id
        where entries.archived_at is null and ${of('entries')}) as ${sql.ref(prefix.slice(0, -1))}`
    : sql`(select ${columns('published_entries', [...names, 'published_at'])} from published_entries
        where ${of('published_entries')}) as ${sql.ref(prefix.slice(0, -1))}`
}

// What a sort or a condition reads: a column, a field's jsonb value, or through a link that holds one, what the linked
// record holds
function read(subject: Subject, field: string): RawBuilder<unknown> {
  const found = target(subject, field)
  if ('linked' in found) {
    const id = sql.ref(`${found.linked.prefix}id`)
    return sql`(select ${read(found.linked, found.rest)} from ${linkedRows(found.linked)}
      where ${id}::text = ${valueAt(subject, found.path, true)})`
  }
  return 'path' in found ? valueAt(subject, found.path) : sql.ref(found.column)
}

// A like pattern for some text, with % and _ matching themselves: anywhere in the text, or at its start or end
const pattern = (text: string, op: string) => {
  const escaped = text.replace(/[\\%_]/g, '\\$&')
  if (op === 'starts with') return `${escaped}%`
  if (op === 'ends with') return `%${escaped}`
  return `%${escaped}%`
}
const anywhere = (text: string) => pattern(text, 'contains')

// Whether rows match a where: any of its groups, each of whose conditions all match
const whereSql = (eb: ExpressionBuilder<any, any>, subject: Subject, where: Where): Expression<SqlBool> =>
  eb.or(where.map((group) => eb.and(group.map((clause) => clauseSql(eb, subject, clause)))))

function clauseSql(eb: ExpressionBuilder<any, any>, subject: Subject, clause: Clause): Expression<SqlBool> {
  // A row the conditions can't tell about, such as one missing a field, doesn't match them, so it matches their not
  if (isNot(clause)) return eb.not(sql<SqlBool>`coalesce(${whereSql(eb, subject, clause.not)}, false)`)

  const { field, op, value, ignoreCase } = clause
  const found = target(subject, field)

  // Through a link: whether the ID it holds, or any in its list, is one of a record that matches
  if ('linked' in found) {
    const { linked } = found
    const matching = sql`select ${sql.ref(`${linked.prefix}id`)}::text from ${linkedRows(linked)}
      where ${clauseSql(eb, linked, { ...clause, field: found.rest })}`
    return sql<SqlBool>`coalesce(${valueAt(subject, found.path)} ?| array(${matching}), false)`
  }

  const lhs = read(subject, field)
  // Fields compare as jsonb, so numbers, text and booleans each compare as themselves
  const operand = (item: any) =>
    'path' in found ? sql`${JSON.stringify(item)}::jsonb` : found.kind === 'timestamp' ? new Date(item) : item

  const text = 'path' in found ? valueAt(subject, found.path, true) : lhs
  if (textOperators.includes(op)) {
    const like = ignoreCase ? 'ilike' : 'like'
    return eb(text, (op === 'not contains' ? `not ${like}` : like) as ComparisonOperator, pattern(String(value), op))
  }
  // Text ignoring case compares as text, each side lowercased
  if (ignoreCase) {
    const lower = (item: unknown) => sql`lower((${item})::text)`
    return eb(lower(text), op as ComparisonOperator, op === 'in' || op === 'not in' ? value.map(lower) : lower(value))
  }
  switch (op) {
    case 'includes':
    case 'not includes': {
      // A missing list includes nothing
      const includes = sql<SqlBool>`coalesce(${lhs} @> ${JSON.stringify([value])}::jsonb, false)`
      return op === 'includes' ? includes : eb.not(includes)
    }
    case 'in':
    case 'not in':
      return eb(lhs, op, value.map(operand))
    case 'between':
      return eb.between(lhs, operand(value[0]), operand(value[1]))
    case 'not between':
      return eb.not(eb.between(lhs, operand(value[0]), operand(value[1])))
    case 'exists':
    case 'not exists': {
      // Empty as core's isEmptyValue sees it: missing, null, empty text or an empty list
      const empty =
        'path' in found ? sql<SqlBool>`coalesce(${lhs}, 'null') in ('null', '""', '[]')` : sql<SqlBool>`${lhs} is null`
      return op === 'exists' ? eb.not(empty) : empty
    }
    default:
      return eb(lhs, op as ComparisonOperator, operand(value))
  }
}

// Whether an entry has been saved, which every save records with a version. Opening a singleton creates its entry
// without one, and until it's saved its required fields can be empty, so migrate --check skips it.
export const isSaved = (eb: ExpressionBuilder<Database, 'entries'>) =>
  eb.exists(eb.selectFrom('entry_versions').select('entry_id').whereRef('entry_versions.entry_id', '=', 'entries.id'))

// The entries whose relationship or media fields link to an entry or media file, archived ones included, each with the
// ids of the fields that hold its links to it
// shortcut: every one of them, page it when sites link one file from thousands of entries
export const usedBy = (db: Kysely<Database>, id: string) =>
  withStatus(db)
    .selectAll()
    .select(
      sql<
        Array<string>
      >`array(select field_id from entry_relations link where link.entry_id = entries.id and link.target_id = ${id})`.as(
        'link_fields',
      ),
    )
    .where('id', 'in', db.selectFrom('entry_relations').select('entry_id').where('target_id', '=', id))
    .orderBy('updated_at', 'desc')
    .execute()

// The rows a select finds that match the query's where
const filter = (from: SelectQueryBuilder<any, any, {}>, { where, subject }: Query) =>
  from.$if(where.length > 0, (qb) => qb.where((eb) => whereSql(eb, subject, where)))

// Rows in the query's order, then by id, so rows that tie keep their places from page to page
function sort<Row>(rows: SelectQueryBuilder<any, any, Row>, { order, subject }: Query) {
  for (const [field, direction] of Object.entries(order)) rows = rows.orderBy(read(subject, field), direction)
  return rows.orderBy('id')
}

// One page of the rows a select finds, filtered and sorted by the query
async function paginate<Row>(from: SelectQueryBuilder<any, any, {}>, query: Query) {
  const filtered = filter(from, query)
  const { total } = await filtered.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow()

  const { page, perPage } = query
  const data = await sort(filtered.selectAll(), query)
    .limit(perPage)
    .offset((page - 1) * perPage)
    .execute()

  return {
    data: data as Array<Row>,
    pagination: { page, perPage, total: Number(total), lastPage: Math.max(1, Math.ceil(Number(total) / perPage)) },
  }
}

// One page of a type's entries, from where they're read, such as their live copies
export const listEntries = <Row>(from: SelectQueryBuilder<any, any, {}>, type: ContentType, query: Query) =>
  paginate<Row>(from.where('type', '=', type.name), query)

// The ids of every one of a type's entries that the query finds, in its order as the list pages them, or null when
// more than max do. Its page and perPage don't count.
export async function entryIds(from: SelectQueryBuilder<any, any, {}>, type: ContentType, query: Query, max: number) {
  const rows = await sort(filter(from.where('type', '=', type.name), query).select('id'), query)
    .limit(max + 1)
    .execute()
  return rows.length > max ? null : rows.map((row: { id: string }) => row.id)
}

// Whether an entry has a text value that holds some text, case-insensitive, in any field at any depth, leaving out the
// top-level fields named for its type in skip, such as those the request can't see. jsonb_path_query walks every value
// once, arrays included.
// shortcut: reads every entry's values, add a search index when sites have thousands of entries
export const mentions = (text: string, skip: Record<string, Array<string>> = {}) => {
  const skipping = Object.entries(skip).filter(([, names]) => names.length)
  const values = skipping.length
    ? sql`case ${sql.join(
        skipping.map(
          ([type, names]) => sql`when ${sql.ref('type')} = ${type} then ${sql.ref('values')} - ${names}::text[]`,
        ),
        sql` `,
      )} else ${sql.ref('values')} end`
    : sql.ref('values')
  return sql<SqlBool>`exists (
    select 1 from jsonb_path_query(${values}, 'strict $.**') as found (value)
    where jsonb_typeof(value) = 'string' and value #>> '{}' ilike ${anywhere(text)}
  )`
}

// One page of the entries that mention some text, outside the fields skip names, the most recently edited first
export const searchEntries = <Row>(
  from: SelectQueryBuilder<any, any, {}>,
  text: string,
  page: number,
  perPage: number,
  skip?: Record<string, Array<string>>,
) =>
  paginate<Row>(from.where(mentions(text, skip)), {
    where: [],
    order: { updatedAt: 'desc' },
    page,
    perPage,
    subject: { properties: { updatedAt: ['updated_at', 'timestamp'] } },
  })

// Every file with the name of who uploaded it, as a table of its own named media
export const mediaFiles = (db: Kysely<Database>) =>
  db.selectFrom((eb) => eb.selectFrom('media').selectAll('media').select(nameOf('created_by', 'media')).as('media'))

export const listMedia = (db: Kysely<Database>, query: Query) => paginate<MediaRow & Named>(mediaFiles(db), query)

// One page of a form's submissions: those in its inbox, its archive, or its spam, archived or not
export const listSubmissions = (
  db: Kysely<Database>,
  formId: string,
  query: Query,
  { archived = false, spam = false } = {},
) =>
  paginate<SubmissionRow>(
    db
      .selectFrom('submissions')
      .where('form_id', '=', formId)
      .where('spam', '=', spam)
      .$if(!spam, (qb) => qb.where('archived_at', archived ? 'is not' : 'is', null)),
    query,
  )

// One page of an automation's runs, each a try of one of its actions
export const listRuns = (db: Kysely<Database>, automationId: string, query: Query) =>
  paginate<RunRow>(db.selectFrom('automation_runs').where('automation_id', '=', automationId), query)
