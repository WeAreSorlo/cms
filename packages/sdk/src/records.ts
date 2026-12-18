// The records the API replies besides entries, media and forms, as JSON has them, so dates are ISO strings. The CMS's
// tests check its replies against these, so they can't drift apart.

// Someone named in a record, such as who saved a version
export interface PersonRef {
  id: string
  name: string
}

// The assistant's chat or the MCP token a change came through, with the chat's title or the token's name
export interface Via {
  kind: 'chat' | 'token'
  id: string
  name: string | null
}

// What a site's hooks warned of beside a write that went ahead, nested by field as a validation report's messages are
export interface Warnings {
  fields: Record<string, unknown>
}

// What a write replies: the record as it left it, and any warnings the site's hooks added
export interface Written<T> {
  data: T
  warnings?: Warnings
}

// One of an entry's versions, newest first in a list. Only people's saves and publishes name someone.
export interface Version {
  number: number
  name: string | null
  createdBy: PersonRef | null
  createdAt: string
  publishedAt: string | null
  publishedBy: PersonRef | null
  via: Via | null
  publishedVia: Via | null
}

// A version's values, brought up to date by the content migrations that ran since it was saved
export interface VersionValues {
  number: number
  values: Record<string, unknown>
  parentId: string | null
  createdBy: PersonRef | null
  createdAt: string
}

// Each of a bulk action's entries, in the order sent: the entry as it left it, why it was refused, or a 404
export type BulkResult<E> =
  | { id: string; status: 200; data: E; warnings?: Warnings }
  | { id: string; status: 422; report: ValidationReport }
  | { id: string; status: number; message: string }

// A validation report from Sorlo Forms, which a 422 carries, by field path
export interface ValidationReport {
  isValid: boolean
  fields: Record<string, any>
}

// A field of a content type, a shared group or a form, as Sorlo Forms schemas have them. The SDK doesn't depend on
// Sorlo Forms, so they're typed loosely, in a way its schemas take.
export interface FieldLike {
  name: string
  type: string
  [setting: string]: any
}

// A content type as its file has it, with its uses of shared groups expanded
export interface ContentType {
  id: string
  name: string
  label: string
  structure: 'collection' | 'hierarchical' | 'singleton'
  fields: Array<FieldLike>
  [setting: string]: any
}

// A shared group as its file has it
export interface SharedGroup {
  id: string
  name: string
  label: string
  fields: Array<FieldLike>
  [setting: string]: any
}

// The content types, the shared groups, and what's on for the admin
export interface TypesReply {
  data: Array<ContentType>
  groups: Array<SharedGroup>
  // Whether the type editor is on, as in sorlo dev
  editable: boolean
  mcp: false | { publish: boolean }
  ai: boolean
  mail: boolean
  // The types whose editor has a Preview button
  previews: Array<string>
}

// What a change to a content type or shared group wrote: its content migration's file, or null when nothing needed
// one, and what it flags
export interface TypeMigration {
  file: string | null
  notes: Array<string>
}

// A form's fields as one of its versions had them
export interface FormVersion {
  number: number
  fields: Array<FieldLike>
  createdBy?: PersonRef | null
  createdAt: string
}

// A submission as its form's inbox lists it
export interface ReceivedSubmission {
  id: string
  formId: string
  version: number
  values: Record<string, unknown>
  spam: boolean
  ip: string | null
  userAgent: string | null
  referer: string | null
  createdAt: string
  archivedAt: string | null
}

export interface Automation {
  id: string
  name: string
  triggers: Array<string>
  conditions: unknown
  actions: Array<Record<string, unknown>>
  createdBy: PersonRef | null
  updatedBy: PersonRef | null
  createdAt: string
  updatedAt: string
}

// One try of one of an automation's actions, with the event that started it
export interface AutomationRun {
  id: string
  event: { id: string; name?: string; createdAt?: string }
  action: number
  attempt: number
  status: 'pending' | 'succeeded' | 'failed'
  runAt: string
  finishedAt: string | null
  response: string | null
  error: string | null
}

// An API key. Only the reply that makes it holds its token, since only its hash is kept.
export interface ApiKey {
  id: string
  name: string
  scopes: Array<string>
  createdAt: string
  // Who made it, or null for sorlo make:api-key
  createdBy: PersonRef | null
  lastUsedAt: string | null
  token?: string
}

// A personal token for AI clients. Only the reply that makes it holds the token itself.
export interface PersonalToken {
  id: string
  name: string
  scopes: Array<string>
  createdAt: string
  lastUsedAt: string | null
  token?: string
}

// Who's signed in, as sign-in replies them
export interface SignedIn {
  id: string
  email: string
  name: string
}

export interface RoleRef {
  id: string
  name: string
}

// What a role lets people do to a type's entries: read covers live copies and drafts, and delete archives, restores
// and deletes for good
export type RoleAction = 'create' | 'read' | 'update' | 'delete' | 'publish'

// What a role lets people do to one of a type's top-level fields
export type FieldLevel = 'hidden' | 'read' | 'edit'

// What a role grants: actions on types, by a type's id or * for every type, including those added later, where a row
// for one type replaces * for it, and the CMS's other areas. Admin is the CMS's own and can do everything. A row for
// one type can give its top-level fields levels by field id, with otherFields, edit if not given, for the rest, except
// restricted fields, which only a row naming them shows.
export interface Role {
  id: string
  name: string
  description: string
  builtIn: boolean
  types: Array<{
    type: string
    actions: Array<RoleAction>
    fields?: Record<string, FieldLevel>
    otherFields?: FieldLevel
  }>
  areas: Array<string>
  // Who has it, those not removed
  people: Array<PersonRef>
  createdAt: string
  updatedAt: string
}

// The signed-in person, with their roles and what those let them do together, as the admin shows its pages by
export interface Session extends SignedIn {
  roles: Array<RoleRef>
  permissions: {
    admin: boolean
    areas: Array<string>
    // By each type's name
    types: Record<string, Array<RoleAction>>
    // The top-level fields of the types they read that they get less of than their actions allow, by type name, then
    // field name
    fields: Record<string, Record<string, Exclude<FieldLevel, 'edit'>>>
  }
}

export interface Person {
  id: string
  name: string
  email: string
  createdAt: string
  lastActiveAt: string | null
  invitedBy: PersonRef | null
  removedAt: string | null
  removedBy: PersonRef | null
  roles: Array<RoleRef>
}

// An invite. Only the reply that makes it holds its link, since only its hash is kept.
export interface Invite {
  id: string
  email: string
  invitedBy: PersonRef | null
  createdAt: string
  expiresAt: string
  // The person removed whom accepting brings back
  restores: { id: string; name: string; removedAt: string } | null
  // The roles accepting it gives
  roles: Array<RoleRef>
  link?: string
  emailed?: boolean
}

// The signed-in person's own account
export interface Account {
  id: string
  name: string
  email: string
  createdAt: string
  otherSessions: number
}

// A migration, in the order sorlo migrate runs them
export interface Migration {
  name: string
  kind: 'cms' | 'content'
  status: 'waiting' | 'ran'
  batch: number | null
  ranAt: string | null
  // A waiting content migration's helper calls, its flags and TODOs, or why it doesn't load
  steps?: Array<{ helper: string; type?: string; path?: string; from?: string; to?: string; value?: unknown }>
  notes?: Array<{ kind: 'flag' | 'todo'; line: number; text: string }>
  problem?: string | null
}

// A run of the migrations, which the server keeps in memory until it restarts
export interface MigrationRun {
  status: 'running' | 'done' | 'failed'
  migrations: Array<string>
  ran: Array<string>
  step: { kind: 'migration' | 'links'; name: string | null; done: number | null; total: number | null } | null
  failed: { name: string | null; message: string } | null
  startedBy: PersonRef
  startedAt: string
  finishedAt: string | null
}

export interface MigrationListing {
  data: Array<Migration>
  // A hash of what waits, which run() sends back, so it runs only what was listed
  waiting: string | null
  run: MigrationRun | null
}

// What sorlo migrate --check lists, up to 100 of them, and how many entries don't pass in all
export interface MigrationCheck {
  entries: number
  failures: Array<{
    entry: { id: string; type: string; title: string | null; archived: boolean }
    copy: 'draft' | 'live'
    messages: Record<string, Array<string>>
  }>
}
