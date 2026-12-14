// A typed client for the Sorlo CMS's API, for sites, the admin, AI clients and the CMS's own code. It must never import
// server code.
import type {
  Account,
  ApiKey,
  Automation,
  AutomationRun,
  BulkResult,
  ContentType,
  FieldLike,
  FormVersion,
  Invite,
  MigrationCheck,
  MigrationListing,
  MigrationRun,
  Person,
  PersonRef,
  PersonalToken,
  ReceivedSubmission,
  Role,
  RoleAction,
  Session,
  SharedGroup,
  SignedIn,
  TypeMigration,
  TypesReply,
  ValidationReport,
  Version,
  VersionValues,
  Written,
} from './records'

export type * from './records'

// A role's name, description and grants, as it's made and changed. Each action brings what it needs, so update brings
// read, and so do the areas, such as media.upload bringing media.read.
export interface RoleChanges {
  name: string
  description?: string
  types?: Array<{ type: string; actions: Array<RoleAction> }>
  areas?: Array<string>
}

// An entry as the API returns it. The file `npx sorlo types pull` writes narrows it for each content type.
export interface Entry {
  id: string
  type: string
  slug: string | null
  uri: string | null
  parentId: string | null
  position: number | null
  values: Record<string, unknown>
  createdAt: string
  updatedAt: string
  // When it was last published
  publishedAt: string
}

// A file in the media library, as the API returns it and with() resolves a media field. createdBy, who uploaded it,
// comes to those who can see people, with a session or a personal token.
export interface Media {
  id: string
  name: string
  mime: string
  size: number
  width: number | null
  height: number | null
  alt: string | null
  caption: string | null
  url: string
  createdAt: string
  updatedAt: string
  createdBy?: PersonRef | null
}

// Each content type's entry, by type name, filled in by the pulled file through module augmentation
export interface EntryTypes {}

// Each content type's fields that with() can name, typed as it returns them with links resolved Depth levels deep.
// The pulled file fills it in.
export interface ResolvedTypes<Depth extends number> {}

// The CMS's settings that types depend on, such as the depth with() resolves to when a query doesn't say. The pulled
// file fills it in.
export interface DeliverySettings {}

// Each form's values, by form name, filled in by the pulled file
export interface FormTypes {}

// Without pulled types, any type name works and values are unknown
type Registered = [keyof EntryTypes] extends [never] ? Record<string, Entry> : EntryTypes

// Without pulled types, any form name works and takes any values
type RegisteredForms = [keyof FormTypes] extends [never] ? Record<string, Record<string, unknown>> : FormTypes

// A form's values by its name, or values of any shape for a form found by its ID, such as a form field's value
type FormValues<F extends string> = F extends keyof RegisteredForms ? RegisteredForms[F] : Record<string, unknown>

// A form as the CMS serves it, for rendering with Sorlo Forms. It's named so it doesn't clash with Sorlo Forms' Form.
export interface SorloForm {
  id: string
  name: string
  label: string
  // The version of its fields that submissions are checked against
  version: number
  // Its fields, for the schema of a Sorlo Forms Form. The SDK doesn't depend on Sorlo Forms, so they're typed loosely,
  // in a way that Form's schema takes.
  fields: Array<FieldLike>
  // Whether it takes submissions. A closed form still serves its fields.
  open: boolean
  // HTML for pasting it into a page, which posts to it by its id
  embed: string
  createdAt: string
  updatedAt: string
  // Who made and last changed it, for those who can see people
  createdBy?: PersonRef | null
  updatedBy?: PersonRef | null
}

// A submission as the CMS stored it
export interface Submission<V> {
  id: string
  // The version of the form's fields that the values were checked against
  version: number
  values: V
  createdAt: string
}

type DefaultDepth = DeliverySettings extends { depth: infer D extends number } ? D : 2

// The depths a query can ask for, and each one's level less
// shortcut: typed to 10 levels, lengthen both when sites resolve deeper
export type Depth = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
type Less = [0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]

// The fields of an entry's values that with() resolves, Depth levels deep
type ResolvedOf<E extends Entry, D extends number> = E['type'] extends keyof ResolvedTypes<D>
  ? ResolvedTypes<D>[E['type']]
  : {}

// An entry with some of its values typed as R has them, or the entry itself when R has none
type Merge<E extends Entry, R> = [keyof R] extends [never]
  ? E
  : { [P in keyof E]: P extends 'values' ? { [F in keyof E[P]]: F extends keyof R ? R[F] : E[P][F] } : E[P] }

// An entry that a link resolved D levels deep holds, with every link of its own resolved a level less
export type Linked<E extends Entry, D extends number> = E extends Entry
  ? Less[D] extends 0
    ? E
    : Merge<E, ResolvedOf<E, Less[D]>>
  : never

// An entry with the fields K resolved, as with() returns them, D levels deep
export type With<E extends Entry, K extends PropertyKey, D extends number = DefaultDepth> = [K] extends [never]
  ? E
  : Merge<E, Pick<ResolvedOf<E, D>, K & keyof ResolvedOf<E, D>>>

// A linked entry as a preview reads it: its draft, which may never have been published, and whose fields can be empty
// at any level, since drafts can be saved unfinished. Its links are to drafts too.
export type LinkedDraft<E> = {
  [P in keyof E]: P extends 'values' ? Unfinished<E[P]> : P extends 'slug' | 'uri' | 'publishedAt' ? E[P] | null : E[P]
}

// What a draft adds for its editor
export interface Editing {
  // draft until it's published, then published, or changed once a newer version is saved
  status: 'draft' | 'published' | 'changed'
  // Its newest version's number, null before its first save, which a save can send to be refused if someone saved since
  version: number | null
  // The number of the version that's live
  publishedVersion: number | null
  archivedAt: string | null
  // Who made and last changed it, for those who can see people
  createdBy?: PersonRef | null
  updatedBy?: PersonRef | null
}

// An entry as a read with status=draft gives it: its draft, with the editor's fields
export type Draft<E> = LinkedDraft<E> & Editing

// An entry as writes reply it, its values as they're saved
export type EditedEntry = Draft<Entry>

// Values that can be missing anywhere, but for the _layout that names a flexible block's layout, with linked entries as
// drafts and media files as they are
type Unfinished<T> = T extends Entry
  ? LinkedDraft<T>
  : T extends Media
    ? T
    : T extends Array<infer I>
      ? Array<Unfinished<I>>
      : T extends object
        ? { [K in keyof T as K extends '_layout' ? K : never]: T[K] } & {
            [K in keyof T as K extends '_layout' ? never : K]?: Unfinished<T[K]>
          }
        : T

// What a query finds: entries with the fields K resolved, D levels deep, or for a preview, their drafts, and with S,
// their values as they're saved
type Result<
  E extends Entry,
  K extends PropertyKey,
  D extends number,
  P extends boolean,
  S extends boolean = false,
> = S extends true
  ? Omit<P extends true ? Draft<E> : E, 'values'> & { values: Record<string, unknown> }
  : P extends true
    ? Draft<With<E, K, D>>
    : With<E, K, D>

// The fields with() can name: those that hold links, or any without pulled types
type Linkable<E extends Entry> = [keyof ResolvedTypes<1>] extends [never] ? string : keyof ResolvedOf<E, 1> & string

export interface Paginated<E> {
  data: Array<E>
  pagination: { page: number; perPage: number; total: number; lastPage: number }
}

export type Operator =
  | '='
  | '!='
  | '>'
  | '>='
  | '<'
  | '<='
  | 'contains'
  | 'not contains'
  | 'starts with'
  | 'ends with'
  | 'in'
  | 'not in'
  | 'between'
  | 'not between'
  | 'exists'
  | 'not exists'
  | 'includes'
  | 'not includes'

// An entry's properties that a query can filter and sort by, with the values they hold. Sent as JSON, so a Date
// goes as its ISO timestamp.
type Properties = {
  id: string
  slug: string
  uri: string
  parentId: string
  position: number
  createdAt: string | Date
  updatedAt: string | Date
  publishedAt: string | Date
}

// A media file's, through a media field
type MediaProperties = {
  id: string
  name: string
  mime: string
  size: number
  width: number
  height: number
  alt: string
  caption: string
  createdAt: string | Date
  updatedAt: string | Date
}

// Each property's path, after P, with its value
type PropertyPairs<F, P extends string> = { [K in keyof F & string]: [`${P}${K}`, F[K]] }[keyof F & string]

// Each field's path in values V, after P, with the value a condition on it compares: inside groups, and with H, through
// a link to what it links to. A link's own path compares its ID or IDs, and rich text's tree has no paths inside it.
type Pairs<V, P extends string, H extends boolean> = {
  [K in keyof V & string]-?: Pair<NonNullable<V[K]>, `${P}${K}`, H>
}[keyof V & string]

type Pair<T, P extends string, H extends boolean> = T extends Entry | Media
  ? [P, string] | (H extends true ? Through<T, P> : never)
  : T extends Array<infer I extends Entry | Media>
    ? [P, Array<string>] | (H extends true ? Through<I, P> : never)
    : T extends { root: { type: 'root' } } | Array<unknown>
      ? [P, T]
      : T extends object
        ? [P, T] | Pairs<T, `${P}.`, H>
        : [P, T]

// What a link links to, by the names a query of it takes
type Through<T, P extends string> = T extends Media
  ? PropertyPairs<MediaProperties, `${P}.`>
  : T extends Entry
    ? EntryPairs<T, `${P}.`, false>
    : never

// An entry's paths: its properties, and its values', with H through one link, as with() resolves them one level deep
type EntryPairs<E extends Entry, P extends string, H extends boolean> =
  | PropertyPairs<Properties, P>
  | Pairs<H extends true ? Merge<E, ResolvedOf<E, 1>>['values'] : E['values'], `${P}values.`, H>

// What a query can filter and sort by, named as the API names them, such as values.seo.title or values.author.slug,
// with the value each holds. Paths through more than one link go through query().
type Fields<E extends Entry> = { [X in EntryPairs<E, '', true> as X[0]]: X[1] }
type FieldValue<E extends Entry, F> = Fields<E> extends infer M ? (F extends keyof M ? M[F] : never) : never

// How a condition compares text: every comparison heeds case unless ignoreCase is true
export interface CompareOptions {
  ignoreCase?: boolean
}

// The options a comparison takes, which only text has
type Compared<V> = [options?: [V] extends [string] ? CompareOptions : never]

// The value an operator takes, then its options. Those on text match text, which the other entry properties aren't,
// and includes takes one of a list's values.
type Value<F, V, O extends Operator> = O extends 'exists' | 'not exists'
  ? []
  : O extends 'in' | 'not in'
    ? [value: Array<V>, ...Compared<V>]
    : O extends 'between' | 'not between'
      ? [value: [V, V]]
      : O extends 'contains' | 'not contains' | 'starts with' | 'ends with'
        ? [value: F extends 'slug' | 'uri' | `values.${string}` ? string : never, options?: CompareOptions]
        : O extends 'includes' | 'not includes'
          ? [value: V extends Array<infer I> ? I : never]
          : O extends '=' | '!='
            ? [value: V, ...Compared<V>]
            : [value: V]

// A request the CMS refused or couldn't answer, with its HTTP status and the API's { message }, or on a 422, its
// validation report, for a Sorlo Forms form's applyReport
export class SorloError extends Error {
  name = 'SorloError'
  status: number
  body: unknown

  constructor(message: string, status: number, body?: unknown) {
    super(message)
    this.status = status
    this.body = body
  }

  get report(): ValidationReport | undefined {
    return this.status === 422 ? (this.body as ValidationReport) : undefined
  }
}

// A filter's condition, as the API takes them in groups: an entry matches when every condition in any one group does
export interface Condition {
  field: string
  op: Operator
  value?: unknown
  ignoreCase?: boolean
}

// Groups joined by OR, each of conditions that must all match, among them nots, which match what their groups don't
export type Where<C = Condition> = Array<Array<C | { not: Where<C> }>>

// Where as a list's filters or an AI client send it, which the CMS checks
type LooseWhere = Where<{ field: string; op: string; value?: unknown; ignoreCase?: boolean }>

// How a request reaches the CMS: a method, a path under its address, and JSON or FormData
type Request = (method: string, path: string, body?: unknown) => Promise<any>

// A query's parameters as the API takes them, objects and lists in JSON
const queryOf = (params: Record<string, unknown>) => {
  const query = new URLSearchParams()
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined || value === false) continue
    query.set(name, typeof value === 'object' ? JSON.stringify(value) : String(value))
  }
  const text = query.toString()
  return text ? `?${text}` : ''
}

// What a list takes besides its filters: its sorting, page and page size
export interface ListQuery {
  where?: LooseWhere
  order?: Record<string, 'asc' | 'desc'>
  page?: number
  perPage?: number
}

// How a write saves an entry: its values, for a page its parent, whether it publishes, and the newest version it was
// made from, which refuses the save with a 409 once someone has saved since
export interface EntrySave {
  values?: Record<string, unknown>
  parentId?: string | null
  publish?: boolean
  version?: number | null
}

// What a find and replace takes: the text exactly as written and its replacement, and only these types' entries, or
// only these entries, going on after where the last call stopped
export interface Replacing {
  find: string
  replace: string
  types?: Array<string>
  ids?: Array<string>
  after?: string
}

// How a search reads: which types, which page, and drafts or values as stored, as a read of one entry takes them
export interface Searching {
  types?: Array<string>
  page?: number
  perPage?: number
  drafts?: boolean
  stored?: boolean
}

// A lookup's entry, or null for a 404
const orNull = <T>(found: Promise<T>) =>
  found.catch((error) => {
    if (error instanceof SorloError && error.status === 404) return null
    throw error
  })

// Conditions on a type's entries, in groups joined by OR, as where() and its kin build them
class Conditions<E extends Entry> {
  protected clauses: Where = []

  // A condition the entries must also match
  where<F extends keyof Fields<E> & string, O extends Operator>(
    field: F,
    op: O,
    ...[value, options]: Value<F, FieldValue<E, F>, O>
  ) {
    return this.#also({ field, op, value, ...options })
  }

  // A condition that starts another group, so entries can match it instead of the groups before
  orWhere<F extends keyof Fields<E> & string, O extends Operator>(
    field: F,
    op: O,
    ...[value, options]: Value<F, FieldValue<E, F>, O>
  ) {
    this.clauses.push([{ field, op, value, ...options }])
    return this
  }

  // Conditions the entries must also not match, which build() adds, in groups of their own. An entry missing a field
  // they test doesn't match them, so it matches their not.
  whereNot(build: (conditions: Conditions<E>) => Conditions<E>) {
    return this.#also({ not: build(new Conditions<E>()).clauses })
  }

  // Conditions an entry can not match instead of the groups before
  orWhereNot(build: (conditions: Conditions<E>) => Conditions<E>) {
    this.clauses.push([{ not: build(new Conditions<E>()).clauses }])
    return this
  }

  #also(clause: Where[number][number]) {
    if (!this.clauses.length) this.clauses.push([])
    this.clauses[this.clauses.length - 1].push(clause)
    return this
  }
}

// A chainable query for one content type's entries, returning them with the fields K resolved, D levels deep, or their
// drafts when P is true, and with S their values as saved. It also makes and acts on the type's entries.
class EntriesQuery<
  E extends Entry,
  K extends PropertyKey = never,
  D extends number = DefaultDepth,
  P extends boolean = false,
  S extends boolean = false,
> extends Conditions<E> {
  #request: Request
  #type: string
  #order: Record<string, 'asc' | 'desc'> = {}
  #with = new Set<string>()
  #depth?: number
  #drafts: boolean
  #stored = false
  #archived = false

  constructor(request: Request, type: string, drafts: boolean) {
    super()
    this.#request = request
    this.#type = type
    this.#drafts = drafts
  }

  get #path() {
    return `/v1/types/${encodeURIComponent(this.#type)}/entries`
  }

  // How the reads read: which copy, and how its values come
  get #read() {
    return { status: this.#drafts ? 'draft' : undefined, values: this.#stored ? 'stored' : undefined }
  }

  orderBy(field: keyof Fields<E> & string, direction: 'asc' | 'desc' = 'asc') {
    this.#order[field] = direction
    return this
  }

  // Filters and sorting as the API takes them, such as from a list's filters or an AI client, in place of where() and
  // orderBy(). The CMS checks them, since they're typed loosely.
  query({ where, order }: { where?: LooseWhere; order?: Record<string, 'asc' | 'desc'> }) {
    if (where) this.clauses = where.map((group) => [...group]) as Where
    if (order) this.#order = { ...order }
    return this
  }

  // Relationship and media fields, or fields that hold them, to come with what they link to rather than IDs. The
  // entries they link to come with their own links too, down to the depth.
  with<F extends Linkable<E> = never>(...fields: Array<F>) {
    for (const field of fields) this.#with.add(field)
    return this as unknown as EntriesQuery<E, K | F, D, P, S>
  }

  // How many levels of links with() resolves, the CMS's delivery.depth if not given
  depth<N extends Depth>(depth: N) {
    this.#depth = depth
    return this as unknown as EntriesQuery<E, K, N, P, S>
  }

  // Drafts in place of what's live, with the editor's fields, which a preview key, a token or a session reads
  drafts() {
    this.#drafts = true
    return this as unknown as EntriesQuery<E, K, D, true, S>
  }

  // Values as they're saved, such as rich text as its tree, for editing them. with() needs them as delivered.
  stored() {
    this.#stored = true
    return this as unknown as EntriesQuery<E, never, D, P, true>
  }

  // The archive in place of the entries, which needs drafts()
  archived() {
    this.#archived = true
    return this
  }

  #params() {
    return {
      ...this.#read,
      archived: this.#archived,
      where: this.clauses.length ? this.clauses : undefined,
      order: Object.keys(this.#order).length ? this.#order : undefined,
    }
  }

  // One page of entries, with { data, pagination }
  paginate(perPage = 15, page = 1): Promise<Paginated<Result<E, K, D, P, S>>> {
    const links = { with: this.#with.size ? [...this.#with] : undefined, depth: this.#depth }
    return this.#request('GET', `${this.#path}${queryOf({ ...this.#params(), ...links, page, perPage })}`)
  }

  // The first matching entry, or null
  async first(): Promise<Result<E, K, D, P, S> | null> {
    return (await this.paginate(1)).data[0] ?? null
  }

  // Every matching entry, fetching the pages in turn, up to the CMS's delivery.maxPerPage a page
  async all(perPage = 100) {
    const entries: Array<Result<E, K, D, P, S>> = []
    for (let page = 1, lastPage = 1; page <= lastPage; page++) {
      const { data, pagination } = await this.paginate(perPage, page)
      entries.push(...data)
      lastPage = pagination.lastPage
    }
    return entries
  }

  // The ids of every entry the query finds, in its order, up to 10,000, such as for selecting them all
  async ids(): Promise<Array<string>> {
    return (await this.#request('GET', `${this.#path}/ids${queryOf(this.#params())}`)).data
  }

  // One entry of the type, or null
  #one(path: string): Promise<Result<E, K, D, P, S> | null> {
    const links = { with: this.#with.size ? [...this.#with] : undefined, depth: this.#depth }
    return orNull(
      this.#request('GET', `${this.#path}${path}${queryOf({ ...this.#read, ...links })}`).then((r) => r.data),
    )
  }

  find(id: string) {
    return this.#one(`/${encodeURIComponent(id)}`)
  }

  // A top-level entry by its slug
  bySlug(slug: string) {
    return this.#one(`/slug/${encodeURIComponent(slug)}`)
  }

  // A page by its uri, such as guide/install
  byUri(uri: string) {
    return this.#one(`/uri/${uri.split('/').map(encodeURIComponent).join('/')}`)
  }

  // Makes an entry, as a draft unless it publishes, with its own id if it brings one, a UUID, which is refused with a 409
  // once it's taken
  create(entry: EntrySave & { id?: string }): Promise<Written<EditedEntry>> {
    return this.#request('POST', this.#path, entry)
  }

  // Saves the changed fields of 1 to 100 entries, each on its own, with one publish for them all. One that names the
  // version it was made from gets a 409 once someone has saved it since.
  update(
    entries: Array<{ id: string; values: Record<string, unknown>; version?: number | null }>,
    { publish = false } = {},
  ): Promise<{ data: Array<BulkResult<EditedEntry>> }> {
    return this.#request('PATCH', this.#path, { entries, publish })
  }

  // Archives 1 to 100 entries, each with the pages under it
  archive(ids: Array<string>): Promise<{ data: Array<BulkResult<EditedEntry>> }> {
    return this.#request('POST', `${this.#path}/archive`, { ids })
  }

  // Restores 1 to 100 entries, parents first
  restore(ids: Array<string>): Promise<{ data: Array<BulkResult<EditedEntry>> }> {
    return this.#request('POST', `${this.#path}/restore`, { ids })
  }

  // How many of the entries, counting the pages under them, other entries link to
  async usedBy(ids: Array<string>): Promise<number> {
    return (await this.#request('POST', `${this.#path}/used-by`, { ids })).data.count
  }

  // A singleton's one entry, made the first time it's asked for
  async singleton(): Promise<EditedEntry> {
    return (await this.#request('GET', `/v1/types/${encodeURIComponent(this.#type)}/singleton`)).data
  }
}

// How a read of one entry reads it
export interface ReadOptions {
  drafts?: boolean
  stored?: boolean
  with?: Array<string>
  depth?: number
}

export interface ClientOptions<Preview extends boolean = boolean> {
  // The CMS's address, such as https://cms.example.com, or '' for the CMS this page came from, as the admin does
  url: string
  // An API key from `sorlo make:api-key`, or a personal token, which acts as its maker. Without one, a browser on the
  // CMS's own address sends its session. Forms take submissions without one, so browsers can send them, but a site's
  // own server sends a key from `sorlo make:api-key --submit`, so it isn't rate limited as one visitor.
  token?: string
  // Reads drafts in place of what's live, for a site's preview, typing their values as unfinished. Every query sends
  // status=draft, which needs a key from `sorlo make:api-key --preview`, so keep the client on a server.
  preview?: Preview
  // In place of the global fetch, e.g. to add caching
  fetch?: typeof globalThis.fetch
}

// Entries of any type, with any values, for a client such as the admin that serves every type: createClient<false,
// AnyTypes>()
export type AnyTypes = Record<string, Entry>

export function createClient<Preview extends boolean = false, Types extends object = Registered>({
  url,
  token,
  preview,
  fetch = globalThis.fetch,
}: ClientOptions<Preview>) {
  const base = url.replace(/\/+$/, '')

  // The CMS's reply, or for a reply that isn't JSON, such as a stream, the response itself
  const send = async (method: string, path: string, body?: unknown, signal?: AbortSignal) => {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (token) headers.authorization = `Bearer ${token}`
    const form = typeof FormData !== 'undefined' && body instanceof FormData
    if (body !== undefined && !form) headers['content-type'] = 'application/json'
    // fetch is called on its own, since browsers refuse it as a method of another object
    const response = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : form ? (body as FormData) : JSON.stringify(body),
      signal,
    })
    if (response.ok) return response
    const reply = await response.json().catch(() => undefined)
    const failed =
      response.status === 422 ? "The values don't pass their checks." : `The CMS replied ${response.status}.`
    throw new SorloError(reply?.message ?? failed, response.status, reply)
  }

  // The reply's JSON, null for a 204
  const request: Request = async (method, path, body) => {
    const response = await send(method, path, body)
    if (response.status === 204) return null
    const reply = await response.json().catch(() => undefined)
    if (reply === undefined) throw new SorloError("The CMS's reply isn't JSON.", response.status)
    return reply
  }

  // A reply's data
  const data = async (method: string, path: string, body?: unknown) => (await request(method, path, body)).data
  const id = encodeURIComponent

  return {
    // Any route, for those a plugin adds, replying its JSON
    request,

    // A query for a content type's entries, such as cms.entries('blog'), which also makes and acts on them. Its type is
    // written out so the SDK's built types keep Types[T], which a site's pulled types fill in, rather than what it was
    // when the SDK was built.
    entries: <T extends keyof Types & string>(
      type: T,
    ): EntriesQuery<Extract<Types[T], Entry>, never, DefaultDepth, Preview> =>
      new EntriesQuery(request, type, !!preview),

    // The entries with a text value that holds the text, in any field at any depth, ignoring case, across every type or
    // those named, the most recently edited first: live copies, or with drafts their drafts
    search: <O extends Searching = {}>(
      text: string,
      { drafts = preview, stored, types, ...options }: O = {} as O,
    ): Promise<
      Paginated<
        O extends { drafts: false }
          ? Entry
          : O extends { drafts: true }
            ? EditedEntry
            : Preview extends true
              ? EditedEntry
              : Entry
      >
    > => {
      const read = { status: drafts ? 'draft' : undefined, values: stored ? 'stored' : undefined }
      return request('GET', `/v1/search${queryOf({ q: text, ...read, types: types?.join(','), ...options })}`)
    },

    // Replaces text exactly as written in the text fields of entries' drafts, saving up to 100 changed entries a call,
    // each with how many replacements it made. after says where to go on from, more how many entries still mention it,
    // others the other capitals it's written in, and left the types without drafts it left out, whose saves go live.
    replace: (
      change: Replacing,
    ): Promise<{
      data: Array<BulkResult<EditedEntry> & { replaced?: number }>
      after: string | null
      more: number
      others: Array<string>
      left: Array<string>
    }> => request('POST', '/v1/replace', change),

    // One entry by its id, of any type, such as one a relationship field holds
    entry: (entry: string) => {
      const path = `/v1/entries/${id(entry)}`
      const versions = `${path}/versions`
      return {
        // Its live copy, or with drafts its draft, archived or not
        get: <O extends ReadOptions = {}>(
          options?: O,
        ): Promise<
          O extends { drafts: false }
            ? Entry
            : O extends { drafts: true }
              ? EditedEntry
              : Preview extends true
                ? EditedEntry
                : Entry
        > => {
          const { drafts = preview, stored, ...links } = options ?? {}
          const read = { status: drafts ? 'draft' : undefined, values: stored ? 'stored' : undefined, ...links }
          return data('GET', `${path}${queryOf(read)}`)
        },
        save: (save: EntrySave): Promise<Written<EditedEntry>> => request('PUT', path, save),
        // Takes it off the live site, with the live pages under it, keeping its draft
        unpublish: (): Promise<Written<EditedEntry>> => request('POST', `${path}/unpublish`),
        archive: (): Promise<Written<EditedEntry>> => request('POST', `${path}/archive`),
        restore: (): Promise<Written<EditedEntry>> => request('POST', `${path}/restore`),
        // Deletes an archived entry for good, with the pages under it and its versions
        delete: async () => void (await request('DELETE', path)),
        // Moves a page among its siblings, counting from 0
        move: (position: number): Promise<{ data: EditedEntry }> => request('PUT', `${path}/position`, { position }),
        // The entries that link to it, archived ones included
        usedBy: (): Promise<Array<EditedEntry>> => data('GET', `${path}/used-by`),
        // The address of its Preview, which redirects to the site's page for its draft
        previewUrl: `${base}${path}/preview`,
        versions: {
          list: (): Promise<Array<Version>> => data('GET', versions),
          get: (number: number): Promise<VersionValues> => data('GET', `${versions}/${number}`),
          // Names a version, or clears its name with an empty one
          name: (number: number, name: string): Promise<Version> => data('PUT', `${versions}/${number}`, { name }),
          delete: async (number: number) => void (await request('DELETE', `${versions}/${number}`)),
        },
      }
    },

    media: {
      list: (query: ListQuery = {}): Promise<Paginated<Media>> => request('GET', `/v1/media${queryOf({ ...query })}`),
      get: (media: string): Promise<Media> => data('GET', `/v1/media/${id(media)}`),
      // One file, checked by its content
      upload: (file: Blob, name?: string): Promise<Written<Media>> => {
        const body = new FormData()
        body.append('file', file, name)
        return request('POST', '/v1/media', body)
      },
      // One file the CMS fetches from a URL, checked by its content, named as the URL ends unless named
      uploadFrom: (url: string, name?: string): Promise<Written<Media>> => request('POST', '/v1/media', { url, name }),
      // Changes the details given, keeping the others
      update: (
        media: string,
        details: { name?: string; alt?: string | null; caption?: string | null },
      ): Promise<Written<Media>> => request('PUT', `/v1/media/${id(media)}`, details),
      delete: async (media: string) => void (await request('DELETE', `/v1/media/${id(media)}`)),
      usedBy: (media: string): Promise<Array<EditedEntry>> => data('GET', `/v1/media/${id(media)}/used-by`),
      // The file itself, as its URL serves it
      file: async (media: string): Promise<Blob> => (await send('GET', `/media/${id(media)}/file`)).blob(),
    },

    // A form by its name, such as cms.form('contact'), or by its ID, as a form field holds it. A name the pulled
    // types don't know is still an error, since a literal must be a known name, while an ID is any string
    form: <F extends (keyof RegisteredForms & string) | (string & {})>(
      form: F & (string extends F ? unknown : keyof RegisteredForms),
    ) => ({
      // Its label, its fields for Sorlo Forms' Form, and whether it's open
      get: (): Promise<SorloForm> => data('GET', `/v1/forms/${id(form)}`),

      // Sends the values, resolving the submission as it was stored. Values that don't pass throw a SorloError with
      // status 422, whose report is core's, for a core form's applyReport.
      submit: (values: FormValues<F>): Promise<Written<Submission<FormValues<F>>>> =>
        request('POST', `/v1/forms/${id(form)}/submissions`, values),
    }),

    forms: {
      list: (): Promise<Array<SorloForm>> => data('GET', '/v1/forms'),
      // With its own id if it brings one, a UUID, which is refused with a 409 once it's taken, and closed with open
      // false
      create: (form: {
        id?: string
        label: string
        name: string
        fields: Array<FieldLike>
        open?: boolean
      }): Promise<SorloForm> => data('POST', '/v1/forms', form),
      update: (form: string, changes: { label: string; name: string; fields: Array<FieldLike> }): Promise<SorloForm> =>
        data('PUT', `/v1/forms/${id(form)}`, changes),
      open: (form: string): Promise<SorloForm> => data('POST', `/v1/forms/${id(form)}/open`),
      close: (form: string): Promise<SorloForm> => data('POST', `/v1/forms/${id(form)}/close`),
      version: (form: string, number: number): Promise<FormVersion> =>
        data('GET', `/v1/forms/${id(form)}/versions/${number}`),
      // Its inbox, or its archive or spam
      submissions: (
        form: string,
        query: Omit<ListQuery, 'where'> & { archived?: boolean; spam?: boolean } = {},
      ): Promise<Paginated<ReceivedSubmission>> => request('GET', `/v1/forms/${id(form)}/submissions${queryOf(query)}`),
    },

    submissions: {
      archive: (submission: string): Promise<Written<ReceivedSubmission>> =>
        request('POST', `/v1/submissions/${id(submission)}/archive`),
      restore: (submission: string): Promise<Written<ReceivedSubmission>> =>
        request('POST', `/v1/submissions/${id(submission)}/restore`),
      spam: (submission: string): Promise<Written<ReceivedSubmission>> =>
        request('POST', `/v1/submissions/${id(submission)}/spam`),
      notSpam: (submission: string): Promise<Written<ReceivedSubmission>> =>
        request('POST', `/v1/submissions/${id(submission)}/not-spam`),
    },

    // The content types, and in sorlo dev, the type editor's changes, each writing its content migration
    types: {
      list: (): Promise<TypesReply> => request('GET', '/v1/types'),
      create: (type: Partial<ContentType>): Promise<{ data: ContentType; migration: TypeMigration }> =>
        request('POST', '/v1/types', type),
      update: (name: string, type: Partial<ContentType>): Promise<{ data: ContentType; migration: TypeMigration }> =>
        request('PUT', `/v1/types/${id(name)}`, type),
      delete: (name: string): Promise<{ migration: TypeMigration }> => request('DELETE', `/v1/types/${id(name)}`),
      // The TypeScript types of the entries and forms, as `npx sorlo types pull` writes them
      pull: async () => (await send('GET', '/v1/types.ts')).text(),
    },

    groups: {
      create: (group: Partial<SharedGroup>): Promise<{ data: SharedGroup; migration: TypeMigration }> =>
        request('POST', '/v1/groups', group),
      update: (name: string, group: Partial<SharedGroup>): Promise<{ data: SharedGroup; migration: TypeMigration }> =>
        request('PUT', `/v1/groups/${id(name)}`, group),
      delete: (name: string): Promise<{ migration?: TypeMigration }> => request('DELETE', `/v1/groups/${id(name)}`),
    },

    migrations: {
      list: (): Promise<MigrationListing> => request('GET', '/v1/migrations'),
      // Runs what waits, given the listing's waiting, so it runs only what was listed
      run: (waiting: string | null): Promise<MigrationRun> => data('POST', '/v1/migrations/run', { waiting }),
      check: (): Promise<MigrationCheck> => data('GET', '/v1/migrations/check'),
    },

    automations: {
      // Every automation, or those a form's submissions can run
      list: (query: { form?: string } = {}): Promise<Array<Automation>> =>
        data('GET', `/v1/automations${queryOf(query)}`),
      get: (automation: string): Promise<Automation> => data('GET', `/v1/automations/${id(automation)}`),
      create: (automation: Partial<Automation>): Promise<Automation> => data('POST', '/v1/automations', automation),
      update: (automation: string, changes: Partial<Automation>): Promise<Automation> =>
        data('PUT', `/v1/automations/${id(automation)}`, changes),
      delete: async (automation: string) => void (await request('DELETE', `/v1/automations/${id(automation)}`)),
      runs: (automation: string, query: Omit<ListQuery, 'where'> = {}): Promise<Paginated<AutomationRun>> =>
        request('GET', `/v1/automations/${id(automation)}/runs${queryOf(query)}`),
    },

    keys: {
      list: (): Promise<Array<ApiKey>> => data('GET', '/v1/keys'),
      // Its token is in this reply alone
      create: (key: { name: string; scopes?: Array<string> }): Promise<ApiKey> => data('POST', '/v1/keys', key),
      update: (key: string, changes: { name: string; scopes?: Array<string> }): Promise<ApiKey> =>
        data('PUT', `/v1/keys/${id(key)}`, changes),
      delete: async (key: string) => void (await request('DELETE', `/v1/keys/${id(key)}`)),
    },

    people: {
      list: (query: { removed?: boolean } = {}): Promise<Array<Person>> => data('GET', `/v1/users${queryOf(query)}`),
      get: (person: string): Promise<Person> => data('GET', `/v1/users/${id(person)}`),
      remove: (person: string): Promise<Person> => data('POST', `/v1/users/${id(person)}/remove`),
      // A reset link to pass on, which works once
      reset: (person: string): Promise<{ link: string; expiresAt: string }> =>
        data('POST', `/v1/users/${id(person)}/reset`),
      // Replaces their roles with these, by id
      setRoles: (person: string, roles: Array<string>): Promise<Person> =>
        data('PUT', `/v1/users/${id(person)}/roles`, { roles }),
    },

    roles: {
      list: (): Promise<Array<Role>> => data('GET', '/v1/roles'),
      get: (role: string): Promise<Role> => data('GET', `/v1/roles/${id(role)}`),
      create: (role: RoleChanges): Promise<Role> => data('POST', '/v1/roles', role),
      update: (role: string, changes: RoleChanges): Promise<Role> => data('PUT', `/v1/roles/${id(role)}`, changes),
      // Takes it from everyone who has it
      delete: async (role: string) => void (await request('DELETE', `/v1/roles/${id(role)}`)),
    },

    invites: {
      list: (): Promise<Array<Invite>> => data('GET', '/v1/invites'),
      // Its link is in this reply alone
      create: (invite: { email: string; roles: Array<string> }): Promise<Invite> => data('POST', '/v1/invites', invite),
      delete: async (invite: string) => void (await request('DELETE', `/v1/invites/${id(invite)}`)),
    },

    // The signed-in person's own account
    account: {
      get: (): Promise<Account> => data('GET', '/v1/account'),
      update: (changes: Record<string, unknown>): Promise<Account> => data('PUT', '/v1/account', changes),
      // Signs out every other session
      signOutElsewhere: async () => void (await request('DELETE', '/v1/account/sessions')),
    },

    // The signed-in person's personal tokens, for AI clients
    tokens: {
      list: (): Promise<Array<PersonalToken>> => data('GET', '/v1/tokens'),
      // Its token is in this reply alone
      create: (made: { name: string; scopes?: Array<string> }): Promise<PersonalToken> =>
        data('POST', '/v1/tokens', made),
      update: (token: string, changes: { scopes: Array<string> }): Promise<PersonalToken> =>
        data('PUT', `/v1/tokens/${id(token)}`, changes),
      delete: async (token: string) => void (await request('DELETE', `/v1/tokens/${id(token)}`)),
    },

    // The admin's assistant: the signed-in person's chats, typed by the admin, which knows their parts
    chats: {
      list: <T = unknown>(query: { page?: number } = {}): Promise<T> => request('GET', `/v1/chats${queryOf(query)}`),
      create: <T = unknown>(chat: Record<string, unknown> = {}): Promise<T> => data('POST', '/v1/chats', chat),
      get: <T = unknown>(chat: string): Promise<T> => data('GET', `/v1/chats/${id(chat)}`),
      update: <T = unknown>(chat: string, changes: Record<string, unknown>): Promise<T> =>
        data('PUT', `/v1/chats/${id(chat)}`, changes),
      delete: async (chat: string) => void (await request('DELETE', `/v1/chats/${id(chat)}`)),
      // Sends a message, replying the stream of the assistant's reply, which the signal stops
      send: (chat: string, message: Record<string, unknown>, { signal }: { signal?: AbortSignal } = {}) =>
        send('POST', `/v1/chats/${id(chat)}/messages`, message, signal),
      apply: <T = unknown>(chat: string, proposals: { ids: Array<string>; publish?: boolean }): Promise<T> =>
        data('POST', `/v1/chats/${id(chat)}/proposals/apply`, proposals),
      skip: <T = unknown>(chat: string, proposals: { ids: Array<string> }): Promise<T> =>
        data('POST', `/v1/chats/${id(chat)}/proposals/skip`, proposals),
    },

    // Signing in to the admin, in a browser on the CMS's address, whose session is a cookie
    session: {
      get: (): Promise<Session> => data('GET', '/v1/session'),
      signIn: (credentials: { email: string; password: string }): Promise<SignedIn> =>
        data('POST', '/v1/session', credentials),
      signOut: async () => void (await request('DELETE', '/v1/session')),
      // Whether the first account can be made, and making it with the code the server printed
      setup: (): Promise<{ open: boolean }> => data('GET', '/v1/session/setup'),
      makeFirst: (account: { name: string; email: string; password: string; code: string }): Promise<SignedIn> =>
        data('POST', '/v1/session/setup', account),
      // Joining with an invite's link
      join: (invite: { token: string; name: string; password: string }): Promise<SignedIn> =>
        data('POST', '/v1/session/invite', invite),
      forgot: (person: { email: string }): Promise<{ message: string }> =>
        request('POST', '/v1/session/forgot', person),
      reset: (reset: { token: string; password: string }): Promise<SignedIn> =>
        data('POST', '/v1/session/reset', reset),
    },
  }
}

export type Client = ReturnType<typeof createClient>
