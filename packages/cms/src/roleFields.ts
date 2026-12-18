import type { InputSchema, InputValidateValue } from '@sorlo/forms'

// What a role grants, as its page shows it: a table of types by actions, with a row for every type, a table of the
// media library and forms in the same columns, and the rest of the admin's areas as settings, each on or off. Nothing
// here loads core or server code, so the admin imports it too.

// The table's columns: what a role lets people do to a type's entries
export const columns = [
  { action: 'create', label: 'Create' },
  { action: 'read', label: 'Read' },
  { action: 'update', label: 'Update' },
  { action: 'delete', label: 'Delete' },
  { action: 'publish', label: 'Publish' },
] as const
export type RoleAction = (typeof columns)[number]['action']
export const roleActions: Array<RoleAction> = columns.map((column) => column.action)

// The media library and forms in the same columns, each cell the action it grants, and none where nothing applies
export const areaRows: Array<{
  name: string
  label: string
  note: string
  cells: Partial<Record<RoleAction, string>>
}> = [
  {
    name: 'media',
    label: 'Media',
    note: "A file's changed details go live at once",
    cells: { create: 'media.upload', read: 'media.read', update: 'media.update', delete: 'media.delete' },
  },
  {
    name: 'forms',
    label: 'Forms',
    note: 'Publish opens and closes them',
    cells: { create: 'forms.create', read: 'forms.read', update: 'forms.update', publish: 'forms.open' },
  },
  {
    name: 'submissions',
    label: 'Submissions',
    note: 'They can hold personal details. Update marks them as spam or not, and Delete archives them',
    cells: { read: 'submissions.read', update: 'submissions.update', delete: 'submissions.archive' },
  },
]

// The rest of the admin's areas, each on or off. Some give more than they look like, which their notes say.
export const settings = [
  {
    value: 'people',
    label: 'People',
    note: 'Invite and remove people, give roles and make reset links, which sign in as them',
  },
  { value: 'roles', label: 'Roles', note: 'Make and change roles' },
  { value: 'keys', label: 'API keys', note: 'A key reads every type, so making one needs reading every type' },
  {
    value: 'automations',
    label: 'Automations',
    note: 'They run as no one and can send content and submissions out of the CMS',
  },
  { value: 'typeEditor', label: 'Content types', note: 'Change content types and shared groups, in sorlo dev' },
  { value: 'migrations', label: 'Migrations', note: 'Run migrations, in sorlo dev' },
  { value: 'chats', label: 'Assistant', note: 'Use the assistant and its chats' },
]

// Every area a role can grant, in the order its page shows them
export const areaActions: Array<string> = [
  ...areaRows.flatMap((row) => roleActions.flatMap((action) => row.cells[action] ?? [])),
  ...settings.map((setting) => setting.value),
]

// What each action needs, so a role that changes things reads them too: on a type, Read, and in the media library and
// forms, their row's Read, with submissions needing forms too
const entryNeeds: Partial<Record<RoleAction, Array<RoleAction>>> = {
  create: ['read'],
  update: ['read'],
  delete: ['read'],
  publish: ['read'],
}
const areaNeeds: Record<string, Array<string>> = Object.fromEntries(
  areaRows.flatMap((row) =>
    Object.entries(row.cells)
      .filter(([action]) => action !== 'read')
      .map(([, area]) => [area, [row.cells.read!, ...(row.name === 'submissions' ? ['forms.read'] : [])]]),
  ),
)
areaNeeds['submissions.read'] = ['forms.read']

// Actions with what they need, in the columns' order
export const withNeeds = (actions: Array<string>) => {
  const all = new Set(actions.flatMap((action) => [action, ...(entryNeeds[action as RoleAction] ?? [])]))
  return roleActions.filter((action) => all.has(action))
}

// Areas with what they need, in the page's order
export const areasWithNeeds = (areas: Array<string>) => {
  const all = new Set(areas.flatMap((area) => [area, ...(areaNeeds[area] ?? [])]))
  return areaActions.filter((area) => all.has(area))
}

// What a change to one box takes away with it: the actions that need the one unticked
export const needing = (action: string) => [
  action,
  ...Object.entries({ ...entryNeeds, ...areaNeeds })
    .filter(([, needs]) => (needs as Array<string>).includes(action))
    .map(([other]) => other),
]

// What a role lets people do to one of a type's top-level fields: not see it, see it, or change it too
export const fieldLevels = ['hidden', 'read', 'edit'] as const
export type FieldLevel = (typeof fieldLevels)[number]
export const levelLabels: Record<FieldLevel, string> = { hidden: 'Hidden', read: 'Read only', edit: 'Edit' }

// A row of a role's table: what it lets people do to every type, *, or to one, and on one, to each top-level field by
// id, with otherFields for those it doesn't name, edit if not given
export interface TypeGrant {
  type: string
  actions: Array<RoleAction>
  fields?: Record<string, FieldLevel>
  otherFields?: FieldLevel
}

// A type as a role's table offers it: its id, its label and its top-level fields, which rules name by id
export interface RoleType {
  id: string
  label: string
  fields: Array<{ id: string; name: string; label: string; restricted: boolean; title: boolean }>
}

// Whether a field in a type file is restricted, which only a role naming it, or Admin, lets people see
export const isRestricted = (field: object) => (field as { restricted?: unknown }).restricted === true

export const roleTypeOf = (type: {
  id: string
  label: string
  titleField?: string
  fields: Array<{ id?: string; name: string; label?: string }>
}): RoleType => ({
  id: type.id,
  label: type.label,
  fields: type.fields.map((field) => ({
    id: field.id ?? field.name,
    name: field.name,
    label: field.label || field.name,
    restricted: isRestricted(field),
    title: field.name === type.titleField,
  })),
})

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// The types a role's table offers, from its field's options
export const typesOf = (schema: InputSchema): Array<RoleType> => schema.options?.types ?? []

const isLevel = (level: unknown): level is FieldLevel => fieldLevels.includes(level as FieldLevel)

// A role's rows for types: * for every type, or one of the site's types, each once, with actions from the columns, and
// on a type's row, levels for its top-level fields by id, where its title field can't be hidden
export const roleTypes = {
  name: () => 'Role types',
  description: () => 'What a role lets people do to entries, on every type and on types that differ.',
  category: () => 'Roles',
  optionFields: () => [],
  validateValue: ((value, schema) => {
    const rows = value ?? []
    const types = new Map(typesOf(schema).map((type) => [type.id, type]))
    const fieldsSound = (row: Record<string, unknown>) => {
      if (row.fields === undefined && row.otherFields === undefined) return true
      const type = types.get(row.type as string)
      if (!type || (row.otherFields !== undefined && !isLevel(row.otherFields))) return false
      if (row.fields === undefined) return true
      const ids = new Set(type.fields.map((field) => field.id))
      return isObject(row.fields) && Object.entries(row.fields).every(([id, level]) => ids.has(id) && isLevel(level))
    }
    const sound =
      Array.isArray(rows) &&
      rows.every(
        (row) =>
          isObject(row) &&
          typeof row.type === 'string' &&
          (row.type === '*' || types.has(row.type)) &&
          Array.isArray(row.actions) &&
          row.actions.every((action) => roleActions.includes(action as RoleAction)) &&
          fieldsSound(row),
      )
    if (!sound) return { isValid: false, messages: ['Choose actions and fields from the table, for its types.'], value }
    if (new Set(rows.map((row: TypeGrant) => row.type)).size < rows.length) {
      return { isValid: false, messages: ['Each type can have one row.'], value }
    }
    const hiddenTitle = (rows as Array<TypeGrant>).find((row) =>
      types.get(row.type)?.fields.some((field) => field.title && row.fields?.[field.id] === 'hidden'),
    )
    if (hiddenTitle) {
      const type = types.get(hiddenTitle.type)!
      const title = type.fields.find((field) => field.title)!
      return {
        isValid: false,
        messages: [`${title.label} on ${type.label} can't be hidden, since it names its entries everywhere.`],
        value,
      }
    }
    return { isValid: true, messages: [], value: rows }
  }) as InputValidateValue,
  typeValue: () => {
    const level = fieldLevels.map((level) => `'${level}'`).join(' | ')
    const actions = roleActions.map((action) => `'${action}'`).join(' | ')
    return `Array<{ type: string; actions: Array<${actions}>; fields?: Record<string, ${level}>; otherFields?: ${level} }>`
  },
}

// A role's areas: the media library's and forms' cells, and the settings
export const roleAreas = {
  name: () => 'Role areas',
  description: () => 'What a role lets people do besides entries.',
  category: () => 'Roles',
  optionFields: () => [],
  validateValue: ((value) => {
    const areas = value ?? []
    if (!Array.isArray(areas) || !areas.every((area) => areaActions.includes(area))) {
      return { isValid: false, messages: ['Choose from the areas listed.'], value }
    }
    return { isValid: true, messages: [], value: areas }
  }) as InputValidateValue,
  typeValue: () => 'Array<string>',
}
