---
'@sorlo/cms': minor
'@sorlo/sdk': minor
---

Roles. A role grants create, read, update, delete and publish on types, by a type's id or on every type, types added later included, the same on the media library, forms and submissions, and the admin's other areas, and someone can have several, which add up. Roles are data, made on the admin's new Roles page, which shows them as tables of types by actions, where each type follows Every type until one of its boxes changes. Admin is built in and can do everything, and Editor and Contributor are a start sites can change. The migration adding roles makes everyone there an Admin, along with the invites waiting.

- Every route checks the person's roles on the type it acts on, and reads across types leave out the types someone can't read: search, Used by, `with`, which resolves such a link as it does an unpublished entry, and filters and sorts through links, which reply 403. Find and replace goes through only the types someone can edit.
- MCP tokens, the assistant and its proposals, bulk editing and a hook's `sorlo` keep to the person's roles, someone else's chat behind a version opens only for those who can do as much as its person, and a token does what both its permissions and its maker's roles let it.
- Nobody gives more than they can do: making or changing a role, giving roles, removing someone and making their reset link need everything it grants or the person can do, and an API key needs reading every type. The last Admin keeps Admin and can't be removed.
- Invites take `roles`, `PUT /v1/users/:id/roles` replaces someone's, and people and invites reply their `roles`. `GET /v1/session` replies the person's `roles` and `permissions`, which the admin shows its nav and buttons by. `/v1/roles` lists, makes, changes and deletes roles.
- The SDK gains `cms.roles`, `cms.people.setRoles()` and the `Role` and `Session` types, and `cms.invites.create()` takes `roles`.
- `sorlo user:role <email> <role>…` sets someone's roles from the terminal, and `sorlo make:user` makes an Admin.
