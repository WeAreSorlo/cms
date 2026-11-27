---
'@sorlo/cms': minor
---

The `list_content_types` tool, over MCP and in the assistant, gives each type a `valuesType`: the TypeScript type of the values `create_entry` and `update_entry` take, so a client knows that media fields take ids, flexible blocks name their layout in `_layout`, and rich text is saved as its tree rather than the HTML it's delivered as.
