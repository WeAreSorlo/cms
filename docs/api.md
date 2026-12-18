# The API

Sorlo has one API, under `/v1`, for every client: a site's frontend, the admin, AI clients over [MCP](mcp.md), and the CMS's own assistant. What a request can do depends on the credential it sends, not on which routes it calls:

| Credential                              | Sent as                         | Acts as                | Can                                                                                                                                                                                                                                                |
| --------------------------------------- | ------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A session, from signing in to the admin | The `sorlo_session` cookie      | The person             | What their [roles](roles.md) let them                                                                                                                                                                                                              |
| A [personal token](mcp.md#tokens)       | `Authorization: Bearer <token>` | The person who made it | Within its maker's roles, read content, drafts included, and with its permissions save drafts, upload files and publish, files' details included. Never unpublish, archive, delete, reorder pages, name versions or manage keys, people and tokens |
| An [API key](#api-keys)                 | `Authorization: Bearer <key>`   | No one                 | Read live entries and media, and with its permissions drafts, the types and unlimited submissions                                                                                                                                                  |
| Nothing                                 |                                 | No one                 | Sign in, read a form and submit it                                                                                                                                                                                                                 |

A route a credential can't use replies 403 with a `{ message }` saying why, such as "Your roles don't let you publish Blog posts.", and one that needs a credential replies 401 without one. Personal tokens work while [`mcp`](mcp.md) is on.

Who made and changed things is for people: `createdBy` and `updatedBy` on entries, media, forms and automations, each as `{ id, name }`, or null for no one, and each entry's version history, which names who saved and published it, come to a session or a token, and never to an API key, a preview key included.

```bash
curl -H "Authorization: Bearer <key>" http://localhost:4100/v1/types/blog/entries
```

The [SDK](sdk.md) makes the same requests, typed with types pulled from the CMS. This page covers reading content, and [Editing through the API](admin-api.md) covers the rest of the routes.

## API keys

The API takes a key, sent as `Authorization: Bearer <key>`. Make one on the admin's API keys page, for people whose roles give it and who can read every type and every field, under `sorlo start` too, or with `sorlo make:api-key`. Every key reads live entries and media, and its permissions, which the API calls `scopes`, add to that:

| Permission | Flag        | What it adds                                                                                                               |
| ---------- | ----------- | -------------------------------------------------------------------------------------------------------------------------- |
| `preview`  | `--preview` | Reads drafts with `status=draft`, as [Previews](drafts-and-publishing.md#previews) describes. Other keys get a 403         |
| `types`    | `--types`   | `GET /v1/types.ts`, which `npx sorlo types pull` reads. Other keys get a 403                                               |
| `submit`   | `--submit`  | Posts to forms without the [rate limit](forms.md#submissions), for a site's own server. Other keys are limited like anyone |

Keep a key that can preview or submit on a server, out of a site's pages. Keys made before 30 October 2026 have `types` and `submit`, since every key could do both then.

The admin lists each key's permissions, who made it and when, and when it was last used, which is written at most once a minute. Keys from `make:api-key` say the CLI made them. A key shows once, when it's made, since only its hash is stored, so a lost key means making another. Editing a key changes its name and permissions and keeps the key itself. Revoking one deletes it, and from then on it gets 401s.

## Reading content

The entry routes serve the live copies of published entries, or with `status=draft`, drafts, which a [preview key](drafts-and-publishing.md#previews), a personal token or a session can read. They need a credential, as do media's.

Any site's JavaScript can read the API with a key or token, unless `delivery.origins` lists the sites that can, and the form routes allow `forms.origins`. A browser's preflight needs no key, and gets the methods and headers it may send, `Authorization` among them, and every reply can be read, a 401 or 400 included, so a page can show its message. A session's cookie never works from another site, so an allowed site gets nothing a visitor's session could give it. Media files, at `/media/:id/:name`, send no CORS headers, since images and video show without them.

| Route                                    | What it does                                                                                                                                                                                                                                     |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /v1/types/:type/entries`            | Lists entries. A singleton is a list of one                                                                                                                                                                                                      |
| `GET /v1/entries/:id`                    | Replies an entry by ID, which with `status=draft` can be archived, as its `archivedAt` says                                                                                                                                                      |
| `GET /v1/types/:type/entries/:id`        | Replies an entry by ID too, or a 404 when it isn't one of the type's, leaving archived entries out                                                                                                                                               |
| `GET /v1/types/:type/entries/slug/:slug` | Replies a top-level entry by slug                                                                                                                                                                                                                |
| `GET /v1/types/:type/entries/uri/*`      | Replies a hierarchical page by `uri`, as in `/v1/types/docs/entries/uri/install`                                                                                                                                                                 |
| `GET /v1/search?q=`                      | Lists entries of every type, or those in `types`, a comma-separated list, whose text holds `q`, 1 to 200 characters, in any field at any depth, ignoring case, the most recently edited first. It takes `status`, `values`, `page` and `perPage` |
| `GET /v1/media`                          | Lists media                                                                                                                                                                                                                                      |
| `GET /v1/media/:id`                      | Replies a media file by ID                                                                                                                                                                                                                       |
| `GET /v1/types.ts`                       | Replies the TypeScript types of these entries and of the forms' values, as text, for the SDK. It needs a key with the `types` permission                                                                                                         |

The form routes need no credential. `:form` is a form's ID or its name.

| Route                              | What it does                                                                                                                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/forms/:form`              | Replies `{ data: { id, name, label, version, fields, open, embed, createdAt, updatedAt } }`, with `createdBy` and `updatedBy` for a session or a token                       |
| `POST /v1/forms/:form/submissions` | Takes a submission, replying 201 with `{ data: { id, version, values, createdAt } }`, 422 with the validation report, or 403 while the form is closed. See [Forms](forms.md) |

Lists take these query parameters, with `where` and `order` in JSON:

| Parameter         | What it holds                                                                                                                                                                                                                                                                                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `where`           | Groups of conditions, where any group matches when all its conditions do: `[[{"field":"values.featured","op":"=","value":true}],[{"field":"values.title","op":"contains","value":"release","ignoreCase":true}]]`                                                                                                  |
| `order`           | Fields and their directions, in order: `{"values.published_at":"desc"}`. Without it, entries come in the order they were made                                                                                                                                                                                     |
| `page`, `perPage` | The page from 1, and from 1 to `delivery.maxPerPage` entries a page, 15 if not given                                                                                                                                                                                                                              |
| `status`          | `published`, the default, or `draft` to read drafts, with the editor's fields: `status`, `version`, `publishedVersion` and `archivedAt`, and for a session or a token, `createdBy` and `updatedBy`. `draft` needs a preview key, a token or a session, and replies 403 for other keys. Every entry route takes it |
| `values`          | `delivered`, the default, with fields such as rich text written out as the site gets them, or `stored`, as they're saved, for editing. `with` needs `delivered`                                                                                                                                                   |
| `archived`        | `true` lists the archive in place of the entries, with `status=draft`                                                                                                                                                                                                                                             |
| `with`            | Top-level fields whose links come resolved, a JSON list such as `["author","blocks"]`. Entry routes that reply one entry take it too                                                                                                                                                                              |
| `depth`           | How many levels of links `with` resolves, from 1 to `delivery.maxDepth`. `delivery.depth` if not given                                                                                                                                                                                                            |

- A field is `values.<name>` for a field of the type, `values.<group>.<name>` for one inside a group, at any depth, such as `values.seo.title`, or an entry property: `id`, `slug`, `uri`, `parentId`, `position`, `createdAt`, `updatedAt` or `publishedAt`. A draft's `publishedAt` is when its live copy was published, or null.
- Through a relationship field, a field names what it links to as a query of that type does, such as `values.author.slug` or `values.author.values.company.values.name`, and through a media field, a file's properties, such as `values.cover.mime`. It's the path `with` gives the value at, so `post.values.author.values.name` filters as it reads. A list of links matches when any of them does, so `[[{"field":"values.tags.slug","op":"=","value":"news"}]]` finds the posts tagged news. Links reach what the read can see: live copies, or for `status=draft`, drafts that aren't archived. A path goes through at most `delivery.maxDepth` links, and a sort only through links that hold one. Repeaters, flexible blocks and tables hold lists of items, which paths don't reach into.
- For media, a field is one of their properties: `id`, `name`, `mime`, `size`, `width`, `height`, `alt`, `caption`, `createdAt` or `updatedAt`. `[[{"field":"mime","op":"starts with","value":"image/"}]]` finds images.
- The operators are `=`, `!=`, `>`, `>=`, `<`, `<=`, `contains`, `not contains`, `starts with`, `ends with`, `in`, `not in`, `between`, `not between`, `exists`, `not exists`, `includes` and `not includes`.
- Field values compare as JSON, so `10` is more than `7`, and ISO dates compare as text. `contains` matches anywhere in the text, with `%` and `_` as themselves, and `starts with` and `ends with` at its start or end. Every comparison heeds case, unless a condition has `"ignoreCase": true`, which `=`, `!=`, `in`, `not in`, `contains`, `not contains`, `starts with` and `ends with` take on text, and anything else refuses with a 400. `in` takes a list, and `between` a list of two. `includes` finds one value in a list, such as an ID in a relationship's or a choice in a checkbox's, and a missing list includes nothing.
- `{"not":[[…]]}` in a group matches what its own groups don't, so `[[{"field":"values.featured","op":"=","value":true},{"not":[[{"field":"values.tags.slug","op":"=","value":"draft"}]]}]]` finds featured posts without the draft tag. An entry missing a field its conditions test doesn't match them, so it matches their `not`. A `not` nests 5 deep at most.
- `exists` means a value that isn't empty, as Sorlo Forms sees it: a missing field, null, empty text and an empty list don't count. A missing field never matches a comparison, `!=` included.
- A query with a field the type doesn't have, an unknown operator, or a value that doesn't suit it replies 400 with a `{ message }` saying what's wrong.
- A query takes as many conditions and sort fields as it needs, and `contains` values of any length, but many make it slow, so we advise against them, above all over large entries. Each condition and each sort field reads its field out of every entry again, and each link a path goes through looks up what it links to by its ID, and Postgres lowercases an `ignoreCase` pattern again for every entry it compares. Over 10,000 entries of about 20 KB each, 20 conditions took about 0.4 s and 164, about as many as fit in a URL, about 5 s, against 26 ms for 20 over small entries. Sorting by 30 fields took 1.3 s, and a 15,000-character `contains` ignoring case 0.6 s over small entries. The admin's lists and the MCP tools take the same queries, and the admin's filter makes two groups for each is not or does not contain rule, one for an empty field, so a filter group's conditions double with each such rule.

`with` names relationship, media and rich text fields, or fields that hold them. Naming a group, repeater or flexible field resolves every link inside it, and naming a rich text field delivered as JSON resolves the links in its text and its blocks. One delivered as HTML has its links written out with or without it, as [Rich text fields](content-types.md#rich-text-fields) describes.

- A linked entry comes back as the API returns entries, and a file as `/v1/media` does. A linked entry's own links come resolved too, down to `depth` levels, so at the default of 2 a post's author comes with the author's avatar. Past the depth, links stay IDs, and links that loop repeat until it runs out.
- What the API doesn't serve, such as an archived entry, is left out: null in a field that holds one item, and missing from a list.
- Each level takes one query for its entries and one for its files, whatever their types. Each level can also multiply the entries a reply holds, which is why `delivery.maxDepth` caps it.
- One reply holds at most 2,000 linked entries and files, counting each place it shows one, since an entry linked from several places is written out at each. Past that it replies 400, `This reply would hold more than 2,000 linked entries and files. Ask for fewer with perPage, depth or with.`, before loading the level that would pass it. The page's own entries don't count. `delivery.maxLinks` sets the number, and `Infinity` lifts it, which we advise against: anyone with a key can send `with`, and before this limit eight entries that link to each other made a 73 MB reply at depth 5, and ten made 360 MB with 1.9 GB of memory.

```ts
// sorlo.config.ts
export default defineConfig({
  // ...
  delivery: { depth: 2, maxDepth: 5, maxLinks: 2000, maxPerPage: 100, origins: ['https://example.com'] },
})
```

| Setting      | What it holds                                                                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `depth`      | The levels of links `with` resolves when a request doesn't send `depth`, 2 if not given                                                                         |
| `maxDepth`   | The most levels a request can ask for, and the most links a filter's path goes through, 5 if not given                                                          |
| `maxLinks`   | The most linked entries and files one reply can hold, 2,000 if not given. `Infinity` lifts it                                                                   |
| `maxPerPage` | The most entries, files, submissions or runs a page of a list holds, 100 if not given. `maxLinks` still caps a page with `with`, so big pages can't multiply it |
| `origins`    | The sites whose JavaScript can read the API with a key or token, through CORS. Any site can if not given                                                        |

## Replies

Row IDs are UUIDv7s. Records come back in `data`, and lists as `{ data, pagination: { page, perPage, total, lastPage } }`. A failed validation replies 422 with the validation report of [Sorlo Forms](https://github.com/WeAreSorlo/forms), whose `fields` hold each field's messages by its path, and every other error replies `{ message }`, as Laravel does.

An entry keeps its field values in `values`. `uri` is a hierarchical page's path, such as `docs/install/linux`, and `position` its place among its siblings. Both are null for the other structures. `publishedAt` is when it was last published, and the API's `updatedAt` is its live copy's, so saving a draft moves neither.

```json
{
  "id": "0192f0c4-…",
  "type": "blog",
  "slug": "hello-world",
  "uri": null,
  "parentId": null,
  "position": null,
  "values": { "title": "Hello world", "slug": "hello-world" },
  "createdAt": "2026-10-28T12:00:00.000Z",
  "updatedAt": "2026-10-28T12:00:00.000Z",
  "publishedAt": "2026-10-28T12:00:00.000Z"
}
```

A media file has the `url` that serves it, on [`url`](people.md)'s address, or where that isn't set, on the address the request came to, which is `https` behind a proxy that sends `X-Forwarded-Proto: https`. `width` and `height` are null for files that aren't images, and `alt` and `caption` are null until they're written.

```json
{
  "id": "0192f0c4-…",
  "name": "team-photo.jpg",
  "mime": "image/jpeg",
  "size": 482113,
  "width": 1600,
  "height": 1067,
  "alt": "Twelve people on a beach, waving",
  "caption": "The team at the offsite",
  "url": "http://localhost:4100/media/0192f0c4-…/team-photo.jpg",
  "createdAt": "2026-10-28T12:00:00.000Z",
  "updatedAt": "2026-10-28T12:00:00.000Z"
}
```
