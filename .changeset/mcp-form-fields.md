---
'@sorlo/cms': minor
---

A new read-only tool, `list_form_field_types`, over MCP and in the assistant, lists the field types a form's fields can have, with each one's settings and options, such as the choices a select takes. `create_form` and `update_form` now run the form editor's checks on the fields they're sent, so a field with a setting or option its type doesn't take, or an option that isn't what it takes, is refused with a message saying what's wrong, where it was saved before.
