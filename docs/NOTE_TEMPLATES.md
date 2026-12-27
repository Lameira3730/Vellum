# Note templates

Templates are plain Markdown records in SQLite. They may be global (`space_id` is null) or scoped to one Space. Their content is copied into a new note or inserted into an open editor; later template edits or deletion do not change created notes.

Template variables are literal placeholders resolved at apply time: `{{title}}`, `{{date}}`, `{{time}}`, `{{space}}`, and `{{cursor}}`. Unknown placeholders remain unchanged. Vellum does not evaluate expressions or scripts.

Markdown import and export preserve template text, including attachment references. Space archives carry Space-scoped templates and remap their IDs. Full library backups preserve all templates. Global templates are not included in Space exports.

Stable UI selectors:

- `[data-vellum="note-template-picker"]`
- `[data-vellum="note-template-manager"]`
- `.note-template-list`
- `.note-template-preview`
- `.note-template-editor`
- `.note-template-manager-list`

These selectors are a community CSS compatibility surface. Theme styling should use the existing semantic tokens.
