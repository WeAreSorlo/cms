import type { FieldSchema } from '@sorlo/forms'
import type { RoleAction, Session } from '@sorlo/sdk'
import { createContext, useContext } from 'react'

// What the signed-in person's roles let them do, which the admin shows its pages and buttons by. The server refuses
// what they don't allow whatever the admin shows.
export type Permissions = Session['permissions']

// Everything, until the session says otherwise, such as on the design system's reference page
export const PermissionsContext = createContext<Permissions>({ admin: true, areas: [], types: {}, fields: {} })

export function usePermissions() {
  const permissions = useContext(PermissionsContext)
  // A type's top-level fields its person gets less of than their actions on it allow, by name
  const below = (type: string, levels: Array<string>) =>
    Object.entries(permissions.fields[type] ?? {}).flatMap(([name, level]) => (levels.includes(level) ? [name] : []))
  return {
    // An area, such as media.read or people
    has: (area: string) => permissions.admin || permissions.areas.includes(area),
    // An action on a type's entries, by the type's name
    on: (type: string, action: RoleAction) => permissions.admin || !!permissions.types[type]?.includes(action),
    // The names of a type's top-level fields they can't see, and those they can't change, hidden ones included
    hidden: (type: string) => below(type, ['hidden']),
    locked: (type: string) => below(type, ['hidden', 'read']),
  }
}

// A type's fields as someone sees them: without those hidden from them, and those they can't change read only
export const ruledFields = (fields: Array<FieldSchema>, hidden: Array<string>, locked: Array<string>) =>
  fields
    .filter((field) => !hidden.includes(field.name))
    .map((field) => (locked.includes(field.name) ? { ...field, readonly: true } : field))

// Values without some top-level fields, such as those a save leaves as they're stored
export const without = <T extends Record<string, unknown>>(values: T, names: Array<string>) =>
  names.length ? (Object.fromEntries(Object.entries(values).filter(([name]) => !names.includes(name))) as T) : values

// Why content types and shared groups can't be changed here, if they can't: outside sorlo dev, as devOnly says, or
// without the role for it
export function useSchemaLock(editable: boolean, devOnly: string) {
  const { has } = usePermissions()
  if (!editable) return devOnly
  if (!has('typeEditor')) return "Your roles don't let you change content types and shared groups."
}

// A form's fields as read only, for someone whose roles don't let them change what it shows. Core makes the fields
// inside them read only too.
export const readOnly = (fields: Array<FieldSchema>, locked: boolean) =>
  locked ? fields.map((field) => ({ ...field, readonly: true })) : fields
