# @sorlo/cms

## 0.6.0

### Minor Changes

- 4f047c3: Field rules on roles. A role's row for a type can give each of its top-level fields Hidden, Read only or Edit, by field id, with `otherFields` for the rest, fields added later included. A field marked `"restricted": true` in its type file is hidden unless a row names it, and API keys still deliver it. A role's actions cap its fields, so a role without Create or Update gives read only at most, and someone with several roles gets the most any of them gives each field. A type's title field is never hidden.

  - Role rows gain `fields` and `otherFields`, and `GET /v1/session`'s `permissions` gains `fields`: by type name, the fields someone gets less of than their actions allow, by name.
  - People, and everything acting as them, keep to them: the admin, bulk editing, the assistant, MCP tokens and a hook's `sorlo`. Hidden fields are left out of every entry, version, linked entry and tool result. Filters, sorts and `with` on one reply 403, search and Used by leave them out, and find and replace changes only the fields someone can edit.
  - A save keeps every field someone can't edit as it's stored, so leaving one out keeps it, and a changed value replies 403, naming the field. `beforeSave` still writes any field.
  - Making a role or an invite, giving roles, removing someone and making a reset link compare fields too. Making or changing an API key, and saving an automation, now need seeing every field of every type.
  - The Roles page lists each type's fields with Same as other fields, Hidden, Read only or Edit for each, and flags restricted fields no role shows. The editor leaves hidden fields out and marks read only ones, and so do lists, bulk editing, the versions comparison, search and the assistant's view of a type. Restoring a version for someone who can't edit every field asks first, restores only the fields they can edit, and says so.
  - The type editor has a Restricted toggle on each top-level field.
  - The SDK's `Role` rows gain `fields` and `otherFields`, `FieldLevel` is new, and `Session`'s permissions gain `fields`.

- ab92f05: Publish works without Update. Someone whose roles let them publish a type but not update it can put its drafts live as they are, from the editor's Publish button or with a save that publishes and sends no changes, while a changed value, a moved page or a save that doesn't publish still needs Update. Bulk Archive's warning counts only links from types someone reads, held in fields they can see, as Used by does, and the admin no longer asks for migrations for someone without Migrations.

### Patch Changes

- Updated dependencies [4f047c3]
  - @sorlo/sdk@0.6.0

## 0.5.0

### Minor Changes

- 4a607cc: Roles. A role grants create, read, update, delete and publish on types, by a type's id or on every type, types added later included, the same on the media library, forms and submissions, and the admin's other areas, and someone can have several, which add up. Roles are data, made on the admin's new Roles page, which shows them as tables of types by actions, where each type follows Every type until one of its boxes changes. Admin is built in and can do everything, and Editor and Contributor are a start sites can change. The migration adding roles makes everyone there an Admin, along with the invites waiting.

  - Every route checks the person's roles on the type it acts on, and reads across types leave out the types someone can't read: search, Used by, `with`, which resolves such a link as it does an unpublished entry, and filters and sorts through links, which reply 403. Find and replace goes through only the types someone can edit.
  - MCP tokens, the assistant and its proposals, bulk editing and a hook's `sorlo` keep to the person's roles, someone else's chat behind a version opens only for those who can do as much as its person, and a token does what both its permissions and its maker's roles let it.
  - Nobody gives more than they can do: making or changing a role, giving roles, removing someone and making their reset link need everything it grants or the person can do, and an API key needs reading every type. The last Admin keeps Admin and can't be removed.
  - Invites take `roles`, `PUT /v1/users/:id/roles` replaces someone's, and people and invites reply their `roles`. `GET /v1/session` replies the person's `roles` and `permissions`, which the admin shows its nav and buttons by. `/v1/roles` lists, makes, changes and deletes roles.
  - The SDK gains `cms.roles`, `cms.people.setRoles()` and the `Role` and `Session` types, and `cms.invites.create()` takes `roles`.
  - `sorlo user:role <email> <role>…` sets someone's roles from the terminal, and `sorlo make:user` makes an Admin.

### Patch Changes

- Updated dependencies [4a607cc]
  - @sorlo/sdk@0.5.0

## 0.4.0

### Minor Changes

- 28b7dfc: Filters and sorts reach further.

  - **Paths.** They reach inside groups, as `values.seo.title`. Through relationship and media fields they reach what a field links to, as `values.author.values.name` or `values.cover.mime`. A list of links matches when any of them does. Links reach only what the read can see, and a path goes through at most `delivery.maxDepth` links.
  - **`like` is now `contains`,** and `not like` is `not contains`, since they match text anywhere, with `%` and `_` as themselves.
  - **Case.** Every comparison heeds case, `contains` included, which ignored it before. A condition with `"ignoreCase": true` ignores it, on `=`, `!=`, `in`, `not in`, `contains`, `not contains`, `starts with` and `ends with`, for text.
  - **New operators.** `starts with` and `ends with` match text at its start or end. `includes` and `not includes` find one value in a list, such as an ID among a relationship's IDs or a checkbox's choice.
  - **Negation.** A group can hold `{ "not": [[…]] }`, which matches what its own groups don't.
  - **`publishedAt`** can be filtered and sorted by.
  - **Page size.** The new `delivery.maxPerPage` setting, 100 by default, caps `perPage` on every list. Before, `perPage` was always capped at 100.
  - **`affects` in event data.** Webhooks and automation conditions get `affects` on every entry and media event, which names the types whose replies can hold what changed.

  The SDK types these paths inside groups and through one link, takes `{ ignoreCase: true }` after a text comparison's value, and adds `whereNot()` and `orWhereNot()`. `all()` now takes a page size. The admin's filter lists fields inside groups, sends Starts with, and finds a checkbox's choice exactly.

- 9ba105e: Lifecycle hooks: `contentHooks`, `mediaHooks` and `formHooks` in `sorlo.config.ts`, and in plugins, run a site's own code around every write to entries, files and form submissions. `beforeSave` can change what's written, and Sorlo checks its values again before they're stored. Any before hook can refuse a write with a `ValidationError`, which replies 422 with the usual report, keyed by dotted path or `_entry` for the whole record. `warn()` adds warnings beside a successful write's `data`. After hooks run once the write commits. Hooks get a `sorlo` API that reads and writes as the person making the change. Imports run them unless `sorlo import --no-hooks` is given, and a content migration opts in with `export const hooks = true`. A plugin can now come with hooks alone, without `fields` or `admin`.
- e397d25: A new read-only tool, `list_form_field_types`, over MCP and in the assistant, lists the field types a form's fields can have, with each one's settings and options, such as the choices a select takes. `create_form` and `update_form` now run the form editor's checks on the fields they're sent, so a field with a setting or option its type doesn't take, or an option that isn't what it takes, is refused with a message saying what's wrong, where it was saved before.
- a7af5be: The `list_content_types` tool, over MCP and in the assistant, gives each type a `valuesType`: the TypeScript type of the values `create_entry` and `update_entry` take, so a client knows that media fields take ids, flexible blocks name their layout in `_layout`, and rich text is saved as its tree rather than the HTML it's delivered as.
- 3f2459c: Personal tokens with Save drafts upload files, and with Publish changes change files' details, which go live at once, through the API and MCP's new `upload_media` and `update_media`, while only a person deletes them. The `media` permission splits into `media.upload`, `media.update` and `media.delete`. `POST /v1/media` also takes `{ url, name }`, fetching the file from a network webhooks may reach, as `cms.media.uploadFrom()` does. `createdBy` and `updatedBy` on entries, media, forms, automations and versions are `{ id, name }`, so a token sees who made and changed things by name. MCP's `list_entries` makes a singleton's entry the first time it's listed, as opening it in the admin does, so AI can change one nobody has opened. The admin's nav has a search box, which opens a Search page across every type's drafts, with Replace in its panel.
- e1789dc: One API for every client. The admin API under `/api` and the delivery API merge into one set of routes under `/v1`, and what a request can do depends on its credential: a session acts as its person, a personal token as its maker within its permissions, and an API key reads only. Personal tokens now work on every route while `mcp` is on, and AI's limits hold on each one. Entry lists move to `/v1/types/:type/entries`, one entry to `/v1/entries/:id` or `/v1/types/:type/entries/:id`, and reads take `status=published|draft` and `values=delivered|stored`, with the editor's fields on drafts. Who made and changed things, people's ids on records and the version history, come only to sessions and tokens, never to API keys. Form submissions post to `/v1/forms/:form/submissions`, the types to pull are at `/v1/types.ts`, and sign-in is under `/v1/session`. A save can send `version` to be refused with a 409 once someone else has saved.

  The SDK covers the whole API: `drafts()`, `stored()`, `archived()`, `query()`, `ids()`, `find()`, `bySlug()` and `byUri()` on queries, writes on `cms.entries(type)` and `cms.entry(id)`, and `cms.media`, `cms.forms`, `cms.submissions`, `cms.types` and the admin's other areas. Writes, `submit()` included, resolve `{ data, warnings }`, and a `SorloError` on a 422 carries its `report`. The admin works through it.

  The server works through the SDK too, in its own process. MCP's tools read and write through the API as their token, the assistant reads through it and its Apply saves through it as the person, and hooks get `sorlo`, an SDK client acting as the person making the change, which only reads when there's no person, and `system`, which acts as no one for the site's own writes, in place of the `sorlo` API and its `skipPermissions`. A hook's writes still go in its write's transaction. New routes serve what the tools did on their own: `GET /v1/search` finds text across types, and `POST /v1/replace` replaces it in drafts, as `cms.search()` and `cms.replace()`. A new entry or form can bring its own id, bulk saves take a `version` for each entry, `PUT /v1/media/:id` changes only the details sent, and `cms.media.file()` reads a file.

### Patch Changes

- 9450092: The admin's account menu has Density beside Theme: Default, Compact or Comfortable, where Default is compact with a mouse and comfortable on touch screens, as the admin was, and Comfortable has 40px controls and rows and more room between fields. Each browser remembers it, as it does the theme. Pages now fill the room between the nav and the panel, so forms are no longer held to a 48rem column, nor lists to 80rem.
- 4bbbc30: The admin takes Sorlo Forms' list patterns for its own pieces. Relationship, media and icon fields list what they hold as compact rows, a linked entry with its type, with Remove on hover, and Choose in a dashed area that's also what an empty field shows. Their dialogs focus their search, whose placeholder stands in for its label, and an entry search over several types, and Media, filter by type with chips rather than a select. A page's Move up and Move down, an invite's actions and a version's Restore, now an icon button, show when their row is hovered or focused, icon buttons show an edge and a shadow on hover, empty states share the add areas' dashed edge, and an automation's Then adds its actions from Add action. Buttons sit on the surface with a light edge and a soft shadow, as the lists' controls do, and inputs and other controls have a light edge too, rather than one that contrasts 3:1 with the page.
- e2eea9d: The admin's theme sets Sorlo Forms' tokens for its compact lists, icon buttons, badges and quiet buttons, so the schema builder, repeaters, flexible fields and matrices look like the rest of the admin once it runs on a Sorlo Forms release that has them, and a matrix's row and column numbers are muted.
- 7f5e4e5: The CMS runs on Sorlo Forms 0.2, so the schema builder lists fields as compact rows with an Add field picker, and repeaters, flexible fields and matrices show their items as cards, in the admin's theme. The Markdown and rich text fields take Sorlo Forms 0.1 or 0.2.
- Updated dependencies [28b7dfc]
- Updated dependencies [7f5e4e5]
- Updated dependencies [3f2459c]
- Updated dependencies [e1789dc]
  - @sorlo/sdk@0.4.0
  - @sorlo/field-lexical@0.1.1
  - @sorlo/field-markdown@0.1.1

## 0.3.0

### Minor Changes

- 0180450: A rich text field, `lexical`, for content types and shared groups, on Lexical. It stores Lexical's JSON, with links to entries and files by ID, which Used by lists. Its `output` option says how the delivery API returns it: as HTML, by default, or as JSON, which can hold blocks, whose kinds are its `layouts`, as a flexible field's are, and whose links `with` resolves. The CMS includes it from the new `@sorlo/field-lexical`, so it needs no setup, and a site lists `lexical({ entryLinks })` in `plugins` to say where links to its entries go. Plugin fields can say what their values link to and how they're delivered, with `links`, `resolve`, `deliver` and `deliveredType`, and content migrations reach blocks in rich text as they do a flexible field's.

  <!-- Release note: @sorlo/field-lexical 0.1.0 is new, so publish it by hand, as CONTRIBUTING's "A new package" says, and check it's live on npm before the Version Packages pull request merges. Otherwise the publish job fails on it and skips @sorlo/cms, which depends on it. -->

### Patch Changes

- @sorlo/sdk@0.3.0

## 0.2.0

### Minor Changes

- ac2a7eb: `ai` in `sorlo.config.ts` takes a provider rather than options, so a site brings its own: `ai: anthropic()` from the new `@sorlo/ai-anthropic`, which holds what the CMS did for Anthropic, or any object with a `name` and a `reply` method, typed `AiProvider`. The CMS no longer depends on `@anthropic-ai/sdk`. Messages are made of the CMS's own parts, which a migration converts stored chats to, and `@sorlo/cms` exports their types and `AiError`. A config that still has `{ provider: 'anthropic' }` stops `sorlo` with what to change.
- 0269020: `sorlo make:plugin <name>` makes a field package in the site's `plugins` folder, `sorlo-field-<name>`, with its three entries built by tsup and a field that starts as Sorlo Forms' text field. It adds the package to `package.json` as a `file:` dependency and to `sorlo.config.ts`'s `plugins`, then installs and builds it and installs the site, or with `--no-install` prints those steps.
- 9ef942b: A Markdown field, `markdown`, for content types and shared groups: a textarea with format buttons and a preview, whose value is the Markdown as written. The CMS includes it from the new `@sorlo/field-markdown`, so it needs no setup.
- 72db3fd: Plugins, and a build step for the admin. `plugins` in `sorlo.config.ts` adds field types for content types and shared groups, from packages or from the site's own folder, as `{ name, fields, admin }`, whose type `@sorlo/cms` exports as `Plugin`. A field type that's built in or that another plugin has stops every command with a list.

  This is a breaking change: `sorlo start` now serves the admin that the new `sorlo build` writes into `.sorlo/admin`, with the site's plugins, and stops with "Run npx sorlo build" when there's none, or it was built for another version or other plugins. Add `RUN node_modules/.bin/sorlo build` after `COPY . .` in the site's Dockerfile, and `.sorlo` to its `.dockerignore`, as Deploying shows. `sorlo dev` needs no build. `@sorlo/cms/admin` is the admin as a library, which only the build's generated entry uses, and Vite and `@vitejs/plugin-react` are now dependencies of `@sorlo/cms`.

### Patch Changes

- @sorlo/sdk@0.2.0

## 0.1.1

### Patch Changes

- 4fdad90: The docs that come with the CMS install it from npm rather than from packed tarballs, and lead with the [starter](https://github.com/WeAreSorlo/starter) template.
- @sorlo/sdk@0.1.1
