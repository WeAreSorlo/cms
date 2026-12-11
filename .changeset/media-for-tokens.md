---
'@sorlo/cms': minor
'@sorlo/sdk': minor
---

Personal tokens with Save drafts upload files, and with Publish changes change files' details, which go live at once, through the API and MCP's new `upload_media` and `update_media`, while only a person deletes them. The `media` permission splits into `media.upload`, `media.update` and `media.delete`. `POST /v1/media` also takes `{ url, name }`, fetching the file from a network webhooks may reach, as `cms.media.uploadFrom()` does. `createdBy` and `updatedBy` on entries, media, forms, automations and versions are `{ id, name }`, so a token sees who made and changed things by name. MCP's `list_entries` makes a singleton's entry the first time it's listed, as opening it in the admin does, so AI can change one nobody has opened. The admin's nav has a search box, which opens a Search page across every type's drafts, with Replace in its panel.
