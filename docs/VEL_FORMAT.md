# Vellum Portable Archive Format (`.vel`)

Status: finalized interchange contract for format version 1. This document defines the portable model independently of Vellum's SQLite schema. A `.vel` file is a ZIP container whose contents remain readable with ordinary tools.

## Goals and boundaries

An archive represents one Space and the explicitly selected records that belong to it. Its paths are package-relative and it contains no database file, machine-specific absolute paths, credentials, application secrets, or unrelated personal data. Markdown and binary payloads retain their original bytes. Import validates and stages the complete package before adding records to Vellum.

The archive format is separate from application backup and appearance/configuration schemes. A future complete backup may contain multiple Space archives plus a separately versioned global-preferences payload. A configuration scheme may contain dashboard/layout/view preferences but no personal records or resource files. Neither changes the meaning of a Space archive.

## Package structure

All paths use `/` separators, are relative to the ZIP root, and are UTF-8. Directory entries are optional; files are authoritative.

```text
space.vel
├── manifest.json
├── space.json
├── records/
│   ├── notes.json
│   ├── documents.json
│   ├── workspaces.json
│   ├── note-templates.json
│   ├── tasks.json
│   ├── calendar-events.json
│   ├── reminders.json
│   ├── tags.json
│   ├── resource-tags.json
│   ├── favorites.json
│   ├── dashboard.json
│   ├── study-goals.json             # optional
│   └── activity/
│       ├── sessions.json            # optional
│       └── segments.json            # optional
└── resources/
    ├── notes/<resource-id>.md
    └── documents/sha256/<prefix>/<sha256>.<ext>
```

Only files named by the manifest's `files` list are part of the archive. Unknown files are rejected in format 1 (rather than silently ignored); this prevents ambiguous payload and hidden data. Each listed file has its uncompressed byte count and SHA-256 digest. `manifest.json` is the sole bootstrap file and is validated before any payload is trusted. Its own size is bounded and it lists digests for every other file, including `space.json`.

## Versioning and compatibility

`format` is the stable identifier `org.vellum.space-archive`; `formatVersion` is an integer major version. Version 1 readers must reject unknown major versions before extracting anything. `minimumReaderVersion` expresses the lowest reader version that can safely consume the archive. Optional additive fields within version 1 must be ignored only when their containing record explicitly permits extensions; required semantic fields may not be ignored. An implementation must not import an archive whose required feature flags it does not support.

Record payloads carry their own `schemaVersion`. This decouples portable records from SQLite migrations and permits future import/export transformations. A reader first validates the archive major version, then migrates supported record schema versions in memory, then validates the resulting records. Unsupported future record versions fail without changing user data. Future format majors may introduce a new manifest contract; migration code must never rewrite the source archive in place.

Timestamps are Unix seconds in UTC. Date-only values use ISO `YYYY-MM-DD` strings and are not converted through a time zone. Durations are non-negative integer seconds. Import/export must preserve calendar all-day flags and date strings exactly.

## Tags and favorites

The `tagsAndFavorites` feature flag marks `tags.json`, `resource-tags.json`, and `favorites.json`. The tag record lists portable tag IDs, names, six digit hex colors, and timestamps. The association record refers only to note or document IDs included in this Space. Favorites refer to included notes, documents, and workspaces. Import remaps resource IDs, merges an existing library tag with the same normalized name, and inserts each association once. Older archives without these records remain valid.

`noteTemplates` marks `records/note-templates.json`, an optional schema version 1 array of Space-scoped Markdown templates. Each item preserves `id`, `spaceId`, `title`, `content`, `favorite`, `useCount`, `lastUsedAt`, `createdAt`, and `updatedAt`. Import gives templates new IDs and scopes them to the imported Space. Template Markdown is treated as text; recognized placeholders are resolved by Vellum when applied and unknown placeholders remain literal. Global templates are not part of Space archives. Markdown attachment references stay as Markdown text and retain their existing resource references.

## Manifest

The manifest describes archive identity, export policy, included payloads, and compatibility. It does not duplicate record content.

```json
{
  "format": "org.vellum.space-archive",
  "formatVersion": 1,
  "minimumReaderVersion": 1,
  "archiveId": "e9a1d840-54f8-41db-8f65-c5f85a9c2802",
  "archiveType": "space",
  "createdAt": "2026-12-21T11:30:00Z",
  "exportMode": "full",
  "features": ["markdown", "documents", "workspaces", "tasks", "calendar", "dashboard", "noteTemplates"],
  "spaceId": "d79fd377-d559-46e7-9e80-a7721f7cc692",
  "referenceRoots": [
    { "id": "ref-root-1", "label": "External reading files" }
  ],
  "files": [
    { "path": "space.json", "size": 116, "sha256": "<64 lowercase hex characters>" },
    { "path": "records/notes.json", "size": 211, "sha256": "<64 lowercase hex characters>" },
    { "path": "resources/notes/4e4b...md", "size": 37, "sha256": "<64 lowercase hex characters>" }
  ],
  "integrity": { "algorithm": "sha256", "scope": "all-listed-files" }
}
```

The example's sizes and digest strings are illustrative, not valid checksums. The manifest itself is not recursively listed. The ZIP central directory's uncompressed size must agree with the manifest, and each actual payload's SHA-256 must match before import.

## Space, resources, and paths

`space.json` contains the Space's portable identity and user-facing metadata: `id`, `name`, `archived`, `metadata`, `createdAt`, and `updatedAt`. It contains no local root path. The exported `id` is a source identity only; import normally assigns a new UUID.

Notes are UTF-8 Markdown files and are included as their original bytes, preserving line endings, front matter, and trailing newline. A note record maps a logical note ID to its resource path and includes its title and timestamps. Format 1 treats the Markdown file as authoritative content; it does not synthesize Markdown from database fields.

Document records describe `id`, `title`, original filename, media/type information, size, timestamps, storage mode, and integrity digest when known. A managed document is included byte-for-byte in a full export. Content-addressed package paths use the lowercase SHA-256 of those exact bytes; the extension is retained as a hint and is not part of identity. Equal digests identify one payload even if several Space associations or records refer to it. Import verifies the digest and may reuse an existing managed payload with the same digest, while creating the required record/Space associations.

Vellum's persistence model has `managed` and `referenced` document modes. A referenced document is never copied into Vellum or deleted by it. Export presents a per-document resolution choice: **embed original** (read and verify the source, then package its exact bytes as `included-copy`); **portable reference** (the user selects a reference root and the exporter stores only a validated relative path plus a generated root alias; import later asks the user to map that alias to a local directory); or **exclude** (retain an unresolved record only when needed by selected workspace/dashboard dependencies, otherwise omit it). A portable reference is meaningful only relative to the user-selected root and does not promise that the target exists after moving the archive. The root alias is package-local and contains no original directory name. Do not derive a path relative to the Vellum data root or export `external_path`.

If the source is missing, inaccessible, locked, or fails verification, embedding is unavailable. Offer portable reference only when the user can choose a valid reference root and confirm the relative locator; otherwise offer exclusion. Preserve an unresolved record when another selected record depends on it. If the source changes while being read, fail that resource export and report it; do not emit partial bytes. A record's portable locator is `{ "rootId": "ref-root-1", "relativePath": "papers/reading.pdf" }`; `rootId` must name a manifest `referenceRoots` entry. Root labels are user-facing aliases and must not contain a host path. Import asks the user to map each root alias to a directory; it does not resolve or open a target until the user confirms. Validate the relative path with the same portable rules used for archive entries. All paths in archives remain relative and no absolute local filesystem path is ever serialized. Lightweight export does not embed bytes and can include a portable reference only after the same explicit root-selection flow; otherwise it records `external-unresolved` without a locator. A safe basename may be retained as display metadata, never as an extraction destination.

Internal paths are canonical portable paths: no leading slash, drive prefix, backslash, empty component, `.` or `..`, NUL, or platform-reserved destination name. Exporters use generated resource paths, not source filesystem paths. ZIP symlink entries and special files are forbidden.

## Records and dependencies

Every record has a stable source `id` and `schemaVersion`; references use IDs inside this archive, not SQLite row numbers. IDs are UUID strings in current Vellum models. Import remaps them to new UUIDs and rewrites every included reference consistently.

Example records (selected fields abbreviated only where noted):

```json
// records/notes.json
{
  "schemaVersion": 1,
  "items": [{
    "id": "4e4b1968-c68b-4c73-88f5-cc084abc48ac",
    "title": "Reading notes",
    "resourcePath": "resources/notes/4e4b1968-c68b-4c73-88f5-cc084abc48ac.md",
    "createdAt": 1797852600,
    "updatedAt": 1797852900
  }]
}
```

```json
// records/documents.json
{
  "schemaVersion": 1,
  "items": [{
    "id": "58d655b3-b686-4f2e-bd22-d995364e5b6d",
    "title": "Paper",
    "originalFilename": "paper.pdf",
    "mediaType": "application/pdf",
    "size": 482190,
    "sourceMode": "managed",
    "availability": "included",
    "resourcePath": "resources/documents/sha256/ab/ab...91.pdf",
    "sha256": "<64 lowercase hex characters>",
    "createdAt": 1797852600,
    "updatedAt": 1797852900
  }]
}
```

The `sha256` abbreviation above is illustrative; real records and manifest file entries always contain all 64 hexadecimal characters. For a reference-only resource, `availability` is `external-unresolved`, `resourcePath` and machine path are absent, and the optional `sha256` is only a verified known digest.

PDF document records may contain an `annotations` array. Each entry has a UUID `id`, the source `documentId`, positive `pageNumber`, `kind` (`highlight` or `underline`), `color` (`yellow`, `green`, `blue`, or `pink`), `selectedText`, `comment`, normalized page-relative `rects` (`[x, y, width, height]` values from 0 to 1), and `createdAt`/`updatedAt` timestamps. Import remaps document and annotation IDs while keeping page geometry and text. Older archives without this field import with no annotations. Note links to PDF pages use `[label](vellum-pdf/<document-uuid>#page=<number>)`; imported notes must remap document UUIDs when their target document is included.

```json
// records/workspaces.json
{
  "schemaVersion": 1,
  "items": [{
    "id": "2ce175a1-f23c-43ab-97de-65f8205f8c13",
    "name": "Seminar",
    "layoutVersion": 1,
    "layout": {
      "version": 1,
      "root": { "kind": "pane", "id": "pane-source-id", "tabs": [
        { "id": "tab-source-id", "resourceKind": "note", "resourceId": "4e4b1968-c68b-4c73-88f5-cc084abc48ac", "title": "Reading notes", "viewState": { "scrollTop": 0 } }
      ], "activeTabId": "tab-source-id" },
      "recentlyClosed": []
    },
    "createdAt": 1797852600,
    "updatedAt": 1797852900,
    "lastOpenedAt": 1797852900
  }]
}
```

### Canonical workspace resource kinds and references

Format 1 uses the exact workspace-state vocabulary already present in `WorkspaceTab.resourceKind`: `note`, `pdf`, and `document`. `note` targets a note record. `pdf` and `document` both target a document record; `pdf` additionally requires PDF media/type metadata. These are semantic kinds, not filename extensions or database `kind` values. Future kinds require a format feature/version declaration and must not be inferred from a title or extension.

All resource references are typed pairs `{ "resourceKind": "...", "resourceId": "UUID" }`. Before import, validate UUID syntax, uniqueness within each ID namespace, target existence, target kind, Space membership, and required payload/media type. Reject duplicate IDs with conflicting records, references crossing into another Space, type mismatches, and references to records not declared by this archive. A reference intentionally omitted by the export selection must be represented as an unresolved dependency, never as an ordinary dangling UUID. Build the complete source-to-new-ID map first, then rewrite resource IDs, workspace IDs, pane/tab IDs, and all other declared references in a second pass. UUIDs in free text or Markdown are not identity references and are not rewritten.

Workspace layout trees preserve split orientation, ratios, pane/tab ordering, active tabs, and supported per-tab view state. A selected workspace depends on its typed tab resources. If export policy omits a dependency, the tab carries an explicit unresolved marker with its original kind and display title. Import retains it as unavailable content and never silently redirects it to another resource.

The portable unresolved tab form is `{ "resourceKind": "pdf", "resourceId": null, "unresolved": { "sourceId": "<source UUID>", "reason": "external-unavailable" }, "title": "Paper.pdf", "viewState": { "scrollTop": 0 } }`. Exactly one of a resolved `resourceId` or an `unresolved` object is permitted. `sourceId` is diagnostic archive identity, not a local lookup key, and is never remapped to an unrelated record.

Tasks preserve title, description, status, priority, date-only `dueDate`, optional scheduled start/end UTC seconds, completion time, timestamps, and their Space scope. Calendar events preserve title, description, start/end UTC seconds, all-day flag, timestamps, scope, and an optional versioned recurrence rule (`frequency`, positive `interval`, selected weekday numbers for weekly rules, and optional local `endDate`). Old records without a recurrence field remain valid. `records/reminders.json` carries item kind and ID, trigger UTC seconds, optional relative offset seconds, and delivery state. Reminder records are omitted when their item category is excluded by a selective export. Records scoped to the exported Space are included. Global tasks/events (`spaceId: null`) are not included in a Space export because they are unrelated personal data.

Space dashboard configuration is exported as validated portable widget JSON and grid positions, not as the `app_preferences` row that currently stores it. A Space dashboard is `dashboard.space.<source-space-id>` internally; the archive carries only its selected Space layout. Widget instance IDs are remapped. Global dashboard configuration is excluded.

### Extensible widget reference declarations

The archive engine does not maintain a per-widget-type switch. A widget implementation may declare a portable reference contract alongside its widget type/version. The declaration is data, not executable code: it lists JSON Pointer locations in `configuration`, target namespace (`space`, `note`, `document`, `task`, `event`, `goal`, or widget-defined opaque identifier namespace), whether each reference is required or optional, and fallback policy (`unresolved` or `omit-widget`). Arrays may use an explicit wildcard segment. Declarations must be versioned and validated for bounded size, valid pointers, supported namespaces, and duplicate/overlapping declarations. The generic archive engine resolves and remaps only declared references; widget code remains responsible for validating its own configuration schema.

Known Vellum widgets must publish declarations for fields such as `spaceId` and `goalId`. Community widgets use the same contract without archive-engine changes. A widget with no installed/declared contract is treated as unknown: by default export its type, position, and instance identity only with configuration omitted and an explicit `configurationOmitted: "unknown-widget-contract"` marker. On import it remains an inert unresolved placeholder and is not executed. An advanced explicit “preserve opaque configuration” option may retain bounded JSON only after generic rejection of absolute paths, filesystem URLs, credential-like keys, and unsupported values; it is not interpreted or remapped, and remains inert until a compatible widget declaration is installed and validates it. Unknown or unresolved required dependencies never become active silently. Optional unresolved references remain tagged at their declared pointer and the widget can render its own missing-data state.

Example declaration (carried by a widget package/registration, not executable archive code):

```json
{
  "widgetType": "community-reading-list",
  "widgetVersion": 2,
  "referenceContractVersion": 1,
  "references": [
    { "pointer": "/items/*/noteId", "target": "note", "required": false, "onMissing": "unresolved" },
    { "pointer": "/goalId", "target": "goal", "required": false, "onMissing": "omit-widget" }
  ]
}
```

Study goals are optional and Space-scoped. Preserve name, daily/weekly period, target seconds, enabled state, and timestamps; do not export denormalized display names as identity. Global goals (`spaceId: null`) are excluded from a Space archive.

Study sessions and activity segments are optional personal activity history. They are excluded by default from every share-oriented Space export. If the user explicitly selects activity history, export only records scoped to the Space, plus segment rows belonging to those sessions. Preserve source, start/end seconds, active/paused duration seconds, and segment checkpoint fields. Remap session and segment IDs and references. Open/interrupted automatic sessions must be closed at the last persisted checkpoint during export or rejected; never infer active time after the last checkpoint. Global sessions are excluded.

### Dependency closure

An export selection must state whether dependencies are included, omitted, or unresolved. Space metadata is mandatory. A selected workspace depends on its referenced notes/documents; selecting a resource pulls the resource record and bytes when the mode allows them. A selected task/event has no resource dependency in the current model. A selected goal depends on its Space. Activity segments depend on their session, which depends on its Space and optionally its workspace. Dashboard widget references are optional; they do not pull private content implicitly. Export must not silently broaden selection to unrelated records. Unselected dependencies become explicit unresolved references in the export plan or cause the exporter to report that the selected mode cannot produce a self-contained package.

## Export modes

- **Full Space:** Space metadata, all selected Space records and workspace layouts, all notes as Markdown, and original bytes for managed documents. Referenced documents remain unresolved unless explicitly resolved by the user. Activity history remains excluded unless separately selected.
- **Lightweight Space:** Space metadata, selected structured records, layouts, and all notes as Markdown; omit binary bytes. Include document metadata and explicit `included-omitted`/`external-unresolved` status and verified hashes where available. Never embed a local absolute path.
- **Selective Space:** The user chooses record categories/resources. Apply dependency closure rules above. Explicitly show omitted binary content and unresolved references in the export result. Activity history requires a separate explicit opt-in.

The manifest `exportMode` is one of `full`, `lightweight`, or `selective`; `features` and record files describe exactly what is present. `full` does not mean complete application backup.

## Missing resource behavior

Missing files remain first-class unresolved resources. An archive can carry the resource's source ID, type, title, original filename as display text, known size/digest, and reason (`external-not-included`, `source-missing`, or `omitted-by-selection`) without a host path. Import creates or retains a recoverable missing reference and preserves workspace tabs that point to it. A later relink must verify the chosen file's content when a digest exists. No importer may substitute a same-named file automatically.

## Import identity, conflicts, and transaction

Space import defaults to creating a new Space with a new UUID. If the name conflicts, the importer must present a choice (rename imported Space, choose another name, or cancel); never overwrite, merge, or replace an existing Space silently. A future explicit merge operation requires a separate conflict-resolution contract.

Build an old-ID to new-ID map for every entity type before inserting records. Rewrite all references, including Space, workspace, pane, tab, resource, dashboard widget, goal, session, and segment references. IDs that are package-local (pane/tab/widget) are also regenerated to prevent collisions. Content deduplication by SHA-256 may reuse an existing managed binary payload, but does not collapse semantically distinct document records or their Space associations. Notes are not deduplicated by title or content in format 1.

Import is a journaled state machine. A persistent journal lives under the platform-resolved application data directory and records an import UUID, archive digest, state, staged relative paths, intended destinations under managed roots, per-file hashes, created-versus-reused ownership, and the transaction's import UUID. It never stores archive-controlled absolute destinations. States are `validating`, `staging`, `staged`, `installing`, `database-committed`, `cleanup`, `complete`, and `rollback-required`; state changes and journal contents are flushed before the corresponding irreversible step. A small database import marker written in the same SQLite transaction distinguishes a committed import from a crash before commit.

The sequence is: validate ZIP and records without extraction; preflight conflicts and free disk space; create a private staging directory; stream files into staging while checking sizes, CRC, and hashes; flush staged files; write `staged`; create records and import marker in a SQLite transaction; install files to generated relative destinations using no-replace semantics; flush file and parent directory metadata where supported; commit SQLite; write `database-committed`; then clean staging and journal and write `complete`. Any pre-commit error rolls back SQLite and removes only files recorded as newly installed by this import. Reused hash-matching files are never removed. Destination files are never overwritten.

At startup, recovery scans incomplete journals before exposing imported records. If the SQLite marker exists, finish cleanup and mark complete. If it does not, roll back the transaction's records (SQLite has already rolled back any interrupted transaction), then remove only owned destination files whose current digest still matches the journal and which no committed record references. If the digest differs or ownership is uncertain, leave the file untouched and report recovery required. Re-staging or cleanup is idempotent. A damaged/missing journal never authorizes broad deletion.

On macOS, rename can replace an existing destination; use an exclusive no-replace native move or an equivalent Rust platform adapter, never bare replacement semantics. On Windows, destination locks, antivirus scanners, and open handles can make moves fail; use bounded retry with backoff, then preserve the staged journal and report a retryable failure without partial database visibility. Staging and final managed files must be on the same volume for atomic moves. If that cannot be guaranteed, use a journaled create-new/copy/flush/verify/install sequence that does not expose a database reference before verification. Never hold a SQLite transaction open while waiting indefinitely for a filesystem lock. A name conflict requires an explicit rename/choose/cancel decision; there is no overwrite or implicit merge.

## Security and resource limits

Import treats ZIP input as hostile. Before extraction:

- Reject absolute, drive-qualified, UNC, backslash, traversal, empty-component, NUL, reserved-name, trailing-dot/space, alternate-stream, and overlong paths; canonicalize according to portable `/` rules, normalize Unicode, and reject case-folded destination collisions so a package behaves consistently on case-sensitive macOS volumes and case-insensitive Windows volumes. Then validate destination paths with platform-native path APIs.
- Reject duplicate normalized paths, duplicate manifest entries, ZIP symlinks, hard links, devices, encrypted entries, unsupported compression methods, and entries not listed in the manifest.
- Enforce limits on central-directory entry count, manifest size, individual compressed/uncompressed size, total compressed/uncompressed size, and expansion ratio before allocating or writing payloads. Stream decompression and hash calculation with bounded buffers.
- Compare declared and actual lengths; reject integer overflow, truncated streams, CRC errors, digest mismatches, malformed UTF-8/JSON, invalid IDs, invalid ranges, and invalid cross-record references.
- Resolve extraction targets under a newly created private staging directory and reject symlink components; never let archive content select an arbitrary filesystem destination.
- Never pass archive-controlled paths to unrestricted frontend filesystem APIs. Rust owns archive parsing, hashing, staging, and installation.
- Do not read or export unrelated app preferences, global dashboards, global tasks/events/goals/sessions, cache, logs, credentials, or arbitrary neighboring files.

Limits are policy, not archive-format semantics. A default resource profile should support large academic libraries: 100,000 entries, 4 MiB manifest, 16 GiB per file, and 100 GiB total uncompressed payload. Users may raise per-file and total limits in an advanced import setting up to available platform/filesystem capacity; the importer must show the chosen limits and require explicit confirmation for unusually large requests. No finite global format ceiling is imposed on total archive size. Implementations must reject integer overflow and sizes unsupported by the current platform/filesystem. Keep path limits at 1,024 UTF-8 bytes and 32 components, and a 100,000 entry default; these are structural protections rather than an archive content ceiling.

Before staging, calculate required additional space (staged bytes plus any non-reused final payloads, temporary overhead, and a safety reserve) and query free space on the actual staging volume. If free space cannot be determined, fail closed with a clear error or require an explicit user-confirmed alternate location. Reject before extraction if the configured budget or available capacity is insufficient. Dedup candidates do not reduce the preflight requirement until their existing files have been verified by hash.

Protect against ZIP bombs primarily with declared and streamed uncompressed byte limits, aggregate limits, bounded buffers, entry count limits, and disk preflight. Compression ratio is a configurable anomaly threshold, not an unconditional validity rule: highly compressible Markdown/JSON can legitimately exceed 100:1. Above the threshold, stream under the same hard byte budgets and require explicit confirmation or reject under strict policy; never allocate based on the declared size. Reject archive formats/methods that cannot be bounded safely.

SHA-256 detects corruption and supports content-addressed deduplication; it does not authenticate the publisher. Format 1 has no signatures or trust claims. Import must not execute scripts, theme CSS, macros, or embedded active content.

## Implementation readiness and remaining uncertainties

The format-level decisions above are resolved. Existing code provides the canonical workspace kinds (`note`, `pdf`, `document`), UUID-based workspace and resource IDs, JSON dashboard layouts, managed document hashes, and a Rust persistence boundary suitable for generic reference and journal handling. No export/import engine or referenced-document UI currently exists.

Before shipping an engine, validate the configurable defaults against representative large research libraries and each target filesystem, select the existing or minimal platform API for free-space queries and exclusive no-replace moves, and test Windows lock/retry recovery plus macOS crash recovery. These are implementation verification tasks; they do not change the format contract. Widget declarations must be added to widget registrations as each built-in/community widget is supported. Referenced documents remain exportable through the explicit resolution flow even though the current frontend repository exposes managed-document operations primarily.
# Note links

Vellum stores stable internal note links in Markdown as `[[Readable title]]{#note-uuid}` or `[[Readable title|Custom label]]{#note-uuid}`. The readable title is for portable inspection; the UUID suffix is the identity. Handwritten links without a suffix resolve only when their title is unambiguous. During Space import, UUIDs of included notes are remapped in Markdown. Links to excluded notes receive an unresolved UUID and never attach to an unrelated local note. Backlinks are derived from note files and are not archive records.

