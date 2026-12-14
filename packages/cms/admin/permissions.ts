import type { FieldSchema } from '@sorlo/forms'
import type { RoleAction, Session } from '@sorlo/sdk'
import { createContext, useContext } from 'react'

// What the signed-in person's roles let them do, which the admin shows its pages and buttons by. The server refuses
// what they don't allow whatever the admin shows.
export type Permissions = Session['permissions']

// Everything, until the session says otherwise, such as on the design system's reference page
export const PermissionsContext = createContext<Permissions>({ admin: true, areas: [], types: {} })

export function usePermissions() {
  const permissions = useContext(PermissionsContext)
  return {
    // An area, such as media.read or people
    has: (area: string) => permissions.admin || permissions.areas.includes(area),
    // An action on a type's entries, by the type's name
    on: (type: string, action: RoleAction) => permissions.admin || !!permissions.types[type]?.includes(action),
  }
}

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
