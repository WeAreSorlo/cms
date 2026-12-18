---
'@sorlo/cms': minor
'@sorlo/sdk': minor
---

Field rules on roles. A role's row for a type can give each of its top-level fields Hidden, Read only or Edit, by field id, with `otherFields` for the rest, fields added later included. A field marked `"restricted": true` in its type file is hidden unless a row names it, and API keys still deliver it. A role's actions cap its fields, so a role without Create or Update gives read only at most, and someone with several roles gets the most any of them gives each field. A type's title field is never hidden.

- Role rows gain `fields` and `otherFields`, and `GET /v1/session`'s `permissions` gains `fields`: by type name, the fields someone gets less of than their actions allow, by name.
- People, and everything acting as them, keep to them: the admin, bulk editing, the assistant, MCP tokens and a hook's `sorlo`. Hidden fields are left out of every entry, version, linked entry and tool result. Filters, sorts and `with` on one reply 403, search and Used by leave them out, and find and replace changes only the fields someone can edit.
- A save keeps every field someone can't edit as it's stored, so leaving one out keeps it, and a changed value replies 403, naming the field. `beforeSave` still writes any field.
- Making a role or an invite, giving roles, removing someone and making a reset link compare fields too. Making or changing an API key, and saving an automation, now need seeing every field of every type.
- The Roles page lists each type's fields with Same as other fields, Hidden, Read only or Edit for each, and flags restricted fields no role shows. The editor leaves hidden fields out and marks read only ones, and so do lists, bulk editing, the versions comparison, search and the assistant's view of a type. Restoring a version for someone who can't edit every field asks first, restores only the fields they can edit, and says so.
- The type editor has a Restricted toggle on each top-level field.
- The SDK's `Role` rows gain `fields` and `otherFields`, `FieldLevel` is new, and `Session`'s permissions gain `fields`.
