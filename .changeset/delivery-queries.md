---
'@sorlo/cms': minor
'@sorlo/sdk': minor
---

Filters and sorts reach further.

- **Paths.** They reach inside groups, as `values.seo.title`. Through relationship and media fields they reach what a field links to, as `values.author.values.name` or `values.cover.mime`. A list of links matches when any of them does. Links reach only what the read can see, and a path goes through at most `delivery.maxDepth` links.
- **`like` is now `contains`,** and `not like` is `not contains`, since they match text anywhere, with `%` and `_` as themselves.
- **Case.** Every comparison heeds case, `contains` included, which ignored it before. A condition with `"ignoreCase": true` ignores it, on `=`, `!=`, `in`, `not in`, `contains`, `not contains`, `starts with` and `ends with`, for text.
- **New operators.** `starts with` and `ends with` match text at its start or end. `includes` and `not includes` find one value in a list, such as an ID among a relationship's IDs or a checkbox's choice.
- **Negation.** A group can hold `{ "not": [[…]] }`, which matches what its own groups don't.
- **`publishedAt`** can be filtered and sorted by.
- **Page size.** The new `delivery.maxPerPage` setting, 100 by default, caps `perPage` on every list. Before, `perPage` was always capped at 100.
- **`affects` in event data.** Webhooks and automation conditions get `affects` on every entry and media event, which names the types whose replies can hold what changed.

The SDK types these paths inside groups and through one link, takes `{ ignoreCase: true }` after a text comparison's value, and adds `whereNot()` and `orWhereNot()`. `all()` now takes a page size. The admin's filter lists fields inside groups, sends Starts with, and finds a checkbox's choice exactly.
