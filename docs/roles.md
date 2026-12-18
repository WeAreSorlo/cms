# Roles

A role says what people can do: what they can do to each type's entries, and which of the admin's other areas they can use. Someone can have several roles, and can do whatever any of them lets them. Roles are data, made and changed on the admin's Roles page, under `sorlo start` too, since who can do what is an organisation's call and changes with its people. They never come from the site's files, so a deploy can't change or bring back anything a role grants.

## The roles a site starts with

| Role        | Lets people                                                                                                                         |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Admin       | Do everything, including whatever the CMS adds later. It's the CMS's own, so it can't be changed or deleted                         |
| Editor      | Create, read, update, delete and publish every type's entries, look after files, forms and their submissions, and use the assistant |
| Contributor | Create, read and update drafts of every type, for an editor to publish, upload files, see forms and use the assistant               |

Editor and Contributor are a start: change them, delete them or make others. The first account, made in the admin or with `sorlo make:user`, is an Admin. Upgrading a site from before roles made everyone in it an Admin, along with the invites waiting, since that's what everyone could do until then.

## What a role grants

A role's page shows what it grants as tables, with a box for each action. The first is types by actions, Every type first:

| Action  | Lets people                                                         | In the API |
| ------- | ------------------------------------------------------------------- | ---------- |
| Create  | Make entries, and open a singleton the first time                   | `create`   |
| Read    | Read entries, live copies, drafts, versions and the archive alike   | `read`     |
| Update  | Save changes to entries as drafts, bulk edit and move pages         | `update`   |
| Delete  | Archive, restore and delete archived entries for good               | `delete`   |
| Publish | Put entries live and take them off the site, with or without Update | `publish`  |

- **Each action brings Read,** so a role that changes things reads them too, and unticking Read unticks the rest. A type without drafts publishes every save, so updating it needs Publish as well. Publish doesn't need Update: someone who can publish but not update puts drafts live as others left them, changing no field and moving no page, as a role for sending things out does.
- **Every type covers types added later.** Its row covers each type the site has and each one the type editor adds, so a new type needs no change to the role.
- **Each type follows Every type** until one of its boxes changes, which gives it a row of its own that replaces Every type for it, within that role. The page shows a type that follows paler, and Reset gives one back. So Every type with Update, and Settings with only Read, lets people update every type but only read Settings.
- **Several roles add up.** Someone gets every action any of their roles gives, on each type. A role only grants, never takes away, so giving someone another role never stops them doing something.
- **Rows point at types by id,** the `id` in each type's file, so renaming a type keeps them. A row for a type that's been removed does nothing, and its role's page says so and drops it when it's saved.

The media library and forms take the same columns, with each action bringing its row's Read, and submissions bringing forms' too:

|             | Create         | Read               | Update                                     | Delete                                | Publish                                |
| ----------- | -------------- | ------------------ | ------------------------------------------ | ------------------------------------- | -------------------------------------- |
| Media       | `media.upload` | `media.read`       | `media.update`, which goes live at once    | `media.delete`                        |                                        |
| Forms       | `forms.create` | `forms.read`       | `forms.update`                             |                                       | `forms.open`, opening and closing them |
| Submissions |                | `submissions.read` | `submissions.update`, marking them as spam | `submissions.archive`, archiving them |                                        |

Media's Read is the library itself: listing and searching it. Anyone who reads entries looks up the files they use by id, as their fields show them, since an entry read with `with` gives them anyway and the files are public. Submissions can hold personal details. The rest of the admin is settings, each on or off:

| Setting       | In the API    | Lets people                                                                          |
| ------------- | ------------- | ------------------------------------------------------------------------------------ |
| People        | `people`      | The Users page, invites and reset links, within what they can do themselves          |
| Roles         | `roles`       | The Roles page, within what they can do themselves                                   |
| API keys      | `keys`        | The API keys page. A key reads every type, so it needs reading every type            |
| Automations   | `automations` | Automations, which run as no one and can send content and submissions out of the CMS |
| Content types | `typeEditor`  | The type editor and shared groups, in `sorlo dev`                                    |
| Migrations    | `migrations`  | The Migrations page, in `sorlo dev`                                                  |
| Assistant     | `chats`       | The assistant and its chats                                                          |

Everyone signed in reads the content types, sees who made and changed things, and manages their own account and [MCP tokens](mcp.md#tokens), whatever their roles. Someone with no roles can sign in and do nothing else.

## Field rules

A type's row can also say what people can do to each of its top-level fields: open the row's Fields, under its name, which lists each field with its access, and pick Hidden, Read only or Edit for a field, or Same as other fields, which shows what that gives and lets the field follow Other fields again. Other fields, the last row, covers the fields the row doesn't name, fields added later included. A field inside a group, a repeater, blocks or rich text is ruled as part of the top-level field that holds it.

```json
{
  "type": "typ_k3x9q2mz",
  "actions": ["read", "update"],
  "fields": { "fld_price": "read", "fld_cost": "hidden" },
  "otherFields": "edit"
}
```

- **Rules point at fields by id,** so renaming a field keeps them. A rule for a field that's been removed does nothing, and the role's page says so and drops it when it's saved.
- **Only rows for one type have them,** since types' fields differ. Every type gives every field but restricted ones. Changing a field gives a type that follows Every type a row of its own, as changing a box does.
- **A role's actions cap its fields.** A row without Create or Update gives Read only at most, and a row without Read gives nothing.
- **Roles add up field by field,** after each one's cap: someone gets the most any of their roles gives each field. So a role that only reads, whose fields are Edit unless it says, can't unlock a field another role keeps Read only.
- **Restricted fields,** marked `"restricted": true` in their [type's file](content-types.md#the-types-file), are hidden unless a row naming the type names the field too. Other fields and Every type never show one. The Roles page lists restricted fields no role shows yet.
- **A type's title field is never hidden,** since it names entries in every list, picker, search and Used by. It can be Read only.

What someone can't see is left out wherever entries are read: lists, entries by id, slug or uri, versions and their comparison, entries linked through `with` and rich text, by the linked type's rules, and the results of the assistant's and MCP's tools. A filter, sort or `with` on a hidden field replies 403, through links too. Search matches only fields someone can see, find and replace matches only those and changes only fields they can edit, and Used by leaves out links held in fields they can't see. The type files and the SDK's types stay whole, since field names aren't secret and the types describe what API keys get.

A save keeps every field someone can't edit as it's stored, or at its default on a new entry. Leaving one out keeps it, and a value sent that differs from what's stored is refused with 403, naming the field, such as "Your roles don't let you edit Price on Products." Bulk editing refuses that entry the same way. When a required field someone can't edit is empty, a publish says their roles keep it from them, for someone whose roles do. A [hook's](hooks.md) `beforeSave` still writes any field, since a field Read only for every role is how a site keeps a worked-out value from being edited.

The admin follows the rules: the editor leaves hidden fields out and opens Read only ones read only, and so do lists' columns, filters and sorts, bulk editing, search and Replace. Restoring a version for someone who can't edit every field of its type asks first, since restoring brings back only the fields they can edit, then puts the version's values for those in the form and keeps the rest as they are, saying so when it's saved.

`GET /v1/session`'s `permissions.fields` lists, by type name, the fields someone gets less of than their actions on the type allow, as `hidden` or `read` by field name, which the admin shows its forms by.

## Nobody gives more than they can do

Anyone who can manage people or roles can only act within what they can do themselves, on every type the site has and every type it may add. The server checks it, whatever the admin shows:

- **Making or changing a role** needs every action and area it would grant, and changing or deleting one needs every one it grants already.
- **Giving someone roles,** on their page or with an invite, needs every action and area those roles grant together, and changing someone's roles needs everything they can do now.
- **Removing someone or making their reset link,** which signs in as them, needs everything they can do.
- **Making or changing an API key** needs reading every type and every field, restricted ones included, since a key reads them all, and so does saving an [automation](automations.md), which sends content out of the CMS with no one behind it.
- **Fields count too:** each of these needs seeing and editing at least as much of each type's fields as what's given or what the other person can.

Admin can't be taken from the last person who has it, by changing their roles or by removing them, so someone can always manage the site, and two people taking it from each other at once leave one of them with it. For a site whose Admins are gone, `npx sorlo user:role <email> admin` gives someone Admin from the terminal, with whoever has the database deciding.

## Where roles hold

Every request asks what its person's roles let them do, so roles hold everywhere, not only in the admin:

- **Everything that acts as a person** keeps to their roles: the admin, bulk editing, the [assistant](assistant.md)'s proposals and Apply, a [hook](hooks.md)'s `sorlo`, and [MCP tokens](mcp.md#tokens), which do what both their own permissions and their maker's roles let them. The assistant offers its content type tools, and Apply writes a type, only for someone whose roles let them change content types.
- **A type someone can't read stays out of every read across types.** Search leaves it out, Used by lists leave its entries out, `with` resolves a link to one as it would an unpublished entry, and a filter or sort through a link to it replies 403. Find and replace goes through only the types they can edit.
- **Changes work from the next request.** Roles aren't cached, so taking a role away, deleting it or changing what it grants applies at once, to sessions and tokens alike.
- **The admin shows what roles allow.** Its nav lists the types whose drafts someone can read and the areas their roles give, an entry's buttons show only the actions they can take, an entry they can't change opens with every field read only and no Restore in its history, and so do a file's details, a form, the bulk editor and, for someone without Content types, the type editor and shared groups, while Upload, New form, Replace and the pickers' Choose show only where their roles allow, and the type editor and shared groups are read only, as under `sorlo start`, for someone whose roles don't let them change content types. The server refuses the rest anyway, naming what's missing, such as "Your roles don't let you publish Blog posts."
- **API keys have no person,** so roles don't change what they read, field rules included. Tokens and keys have no field rules of their own: a token keeps to its maker's.

## Left out

Rules on fields inside groups, repeaters and blocks, which can't keep a hidden value on the right item while someone adds, moves or removes items. Also left out: field rules of tokens' and keys' own, fields that never reach the site, rules on the fields of forms and media, groups of types, roles for single forms, viewing the admin as a role, roles for each language, an audit log beyond who gave each role, and roles in the site's files.
