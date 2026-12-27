# Vellum Configuration Scheme Format

`.velscheme` is a ZIP package with a small, portable configuration payload. It is separate from `.vel`, `.veltheme`, and `.velbackup` packages.

## Version 1

Required entries:

- `manifest.json`: `format` is `org.vellum.configuration-scheme`, `formatVersion` is `1`, and the manifest contains a stable lowercase ID, name, optional author, and optional description.
- `scheme.json`: a `categories` object containing only selected configuration categories.

Optional entry:

- `preview.png`: a PNG preview of at most 512 KiB. When present, `manifest.json` sets `preview` to `preview.png`.

The reader accepts no other entries, limits the package to 10 MiB and the configuration payload to 2 MiB, rejects duplicate or unsafe paths and symbolic links, and validates every category before showing the import preview.

Supported categories are global dashboard layout, reusable Space dashboard layouts, shortcut overrides, editor appearance, Tasks view, Calendar view, sidebar preferences, and optional global note templates. Reusable Space layouts contain no Space IDs. The importer asks which existing Spaces should receive a selected reusable layout.

Schemes never carry notes, documents, tasks, events, study history, or filesystem paths. Note templates with image or relative attachment links are excluded. Application preferences are stored through Vellum's preference table; installed scheme files are kept in the separate `configuration-schemes` library directory and are included in full library backups.
