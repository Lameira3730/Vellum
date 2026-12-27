# Architecture

## Current foundation

The desktop application uses Tauri 2 with a React/TypeScript frontend and a Rust host. The Tauri window is custom-decorated so the React shell can align macOS traffic-light controls with the Figma reference.

The frontend uses `src/App.tsx` as its primary composition root and semantic CSS tokens in `src/App.css`.
Persistent application data is accessed through typed Rust commands wrapped by domain repositories in `src/data/` (routing mutations through `src/data/persistenceInvoke.ts` so snapshot/backup preparation can coordinate writers).

Appearance preferences are stored independently at `appearance.global` in `app_preferences` and
restored before native appearance is applied. The Tauri window is transparent so native materials can
show content behind it. macOS uses discrete NSVisualEffect vibrancy materials; Windows uses Acrylic
or blur-behind through `window-vibrancy`. These are native material choices, not a continuous blur
intensity control. Native effects are applied on the UI thread, and structural HTML containers remain
transparent so they do not compound surface alpha. A single background-only layer spans the app shell
and owns opacity plus the future themeable background image token; foreground controls never inherit
its opacity. Unsupported platforms and failed effects return to a solid window.

- NavRow, PageHeader, ContentSection, and ListRow
- Modal/dialog and command palette foundations
- Persistent shell preferences: theme, sidebar visibility, and sidebar width

These are appropriate first extraction points when product modules become real screens.

## Persistence boundary

SQLite is stored in Tauri's platform-aware application-data directory. The repository creates sibling
`notes`, `documents`, and `cache` directories there; no user data is stored in the installation
directory. React keeps only loaded data and transient UI state. Theme, sidebar, dashboard, and view
choices are local interface preferences and must not be mixed into content records.

This is deliberately hybrid storage: SQLite is metadata rather than a proprietary data container. Future notes are real Markdown files, managed binary files remain original bytes, external documents are stored as references, portable settings/themes use JSON, and caches are disposable.

## Community themes and configuration schemes

Appearance is a presentation layer independent of dashboard layouts, sidebar settings, and view preferences. Themes can provide CSS, a manifest, preview, fonts, and approved local assets; user CSS overrides are layered above the selected theme. Keep semantic design tokens and stable, documented CSS classes and `data-*` selectors as a versioned compatibility surface. Theme CSS must never execute scripts, invoke Tauri commands, or expose private content or resource references.

Theme packages and optional configuration schemes are portable, versioned, and usable fully offline. A scheme can include dashboard layouts, sidebar settings, and view preferences without personal content. Import must support selecting appearance, assets, and configuration separately. Validate manifests and relative asset paths, reject unauthorized network or filesystem references, and keep installed packages isolated from application data. Theme preview and installation need a safe fallback and a way to restore the default appearance. Recovery controls must remain reachable outside theme-controlled styling.

Bundled themes are catalogued in `public/themes/catalog.json` (currently empty by default) and loaded
through `src/data/themes.ts`. User-installed themes are discovered from the application-data `themes`
directory. Theme manifests list local CSS and assets; the loader rejects imports, remote URLs,
traversal paths, and undeclared assets. Theme CSS remains presentation-only. The active theme ID and
user appearance overrides share the versioned `appearance.global` preference.

User CSS snippets are stored independently in the application-data `snippets` directory. Rust validates
UTF-8 CSS, rejects imports and resource URLs, and exposes only validated snippet contents. The frontend
layers enabled snippets after the active theme stylesheet; `appearance.css-snippets` stores each
snippet's enabled state and order. Snippets survive theme changes, and Appearance can refresh edited
files, open the managed folder, remove a snippet with confirmation, or disable all snippets for recovery.

Theme manifests may optionally define portable visual layout hints under `layout`: wallpaper position,
size and repeat, plus logo size, maximum height, fit, padding and offsets. The loader validates and
maps these values to the stable `--theme-wallpaper-*` and `--theme-logo-*` CSS variables. Missing or
invalid optional values use Vellum defaults; components do not branch on theme IDs.

Portable `.veltheme` packages are ZIP archives with `manifest.json`, `theme.css`, declared `assets/`,
and optional `preview.png` and `scheme.json`. Rust validates and stages packages before writing them to
the platform-resolved application-data `themes` directory. The asset protocol is scoped to that
directory. A selected `scheme.json` is copied into a separate configuration-schemes directory and is
never applied over existing view preferences or dashboard layouts during theme installation.

The database uses transactional, append-only versioned migrations currently at
`CURRENT_SCHEMA_VERSION = 13` (see `src-tauri/src/persistence.rs`). Early migrations established:

- `spaces` and optional `space_collections`
- document metadata (`storage_mode` `managed`/`referenced`, `content_hash`, `source_metadata_json`) plus Space associations
- tasks, calendar events (including recurrence), reminders, and study sessions/goals
- versioned `workspace_layouts` and named workspaces
- tags, favorites, PDF annotations, note templates, and application preferences

Later migrations evolved study tracking, workspace management, planning/reminders, tags, templates, and
backup/snapshot metadata without rewriting historical migration steps.

Every connection enables SQLite foreign keys and related writes use transactions. IDs are UUIDs, stored
paths are relative where Vellum manages content, and external paths remain references rather than copies.
The document association table is the ownership boundary: deleting a Space cascades only its associations, not shared managed bytes or external originals.

## Portability and recovery design

The official Space archive contract is documented in [VEL_FORMAT.md](VEL_FORMAT.md). A `.vel` is a versioned ZIP interchange package, independent of SQLite migrations, with a manifest, portable relative paths, per-file SHA-256 integrity, and full, lightweight, or selective export modes. Markdown and included binaries retain their original bytes; managed and referenced documents have distinct export behavior. Shared Space exports exclude activity history by default. Global preferences, application backups, themes, and configuration schemes are separate package responsibilities.

Future archive services must validate the central directory, manifest, paths, sizes, digests, records, dependencies, and UUID references before extraction. Workspace resource kinds are the current `note`, `pdf`, and `document` values; typed references are checked against the archive's resource index before remapping. Widget configurations declare portable references through versioned JSON Pointer metadata, allowing community widget types without archive-engine switches. Unknown undeclared widgets remain inert and omit configuration by default.

Rust stages files outside the final data root and coordinates installation with transactional metadata writes and a persistent journal. Recovery uses a SQLite commit marker plus digest-checked ownership records; it only removes files created by the interrupted import. Use no-replace destination moves on macOS and Windows, with bounded Windows lock retries and journal-preserving failure. Preflight configured size budgets and free staging-volume capacity before extraction. Imports remap IDs and declared references, deduplicate identical binary content by verified SHA-256 without merging semantic records, preserve unresolved references, and require explicit conflict handling instead of silently replacing a Space. Archive-controlled paths never reach unrestricted frontend filesystem access.

The format contract defines configurable import budgets with academic-library defaults, structural entry/path limits, bounded streaming reads, and disk-space preflight. Compression ratio is an anomaly signal rather than the primary ZIP-bomb defense; absolute streamed and aggregate byte budgets remain authoritative. Format readers reject traversal, normalized duplicate paths, symlinks, special files, unsupported versions, and invalid payloads without changing existing library data.

The forthcoming storage service owns managed-library migration, external-volume availability checks, cache limits/clearing, usage reporting, and missing-file relinking. Those operations remain Rust-only and use `Path`/`PathBuf` abstractions for macOS/Windows compatibility.

## Full application backup design

[BACKUP_FORMAT.md](BACKUP_FORMAT.md) defines the version 1 `.velbackup` ZIP contract for a complete application snapshot. The Rust backup engine creates and verifies archives using portable structured records and a shared content-addressed resource index. The read-only inspection engine reports archive metadata and can validate every payload and record without extracting files. External files are references unless individually selected for embedding. This package is independent of `.vel` Space interchange, `.veltheme` appearance packages and separately versioned configuration schemes. Whole-library restore remains unimplemented; Windows backup creation remains disabled until its private staging requirements are met.

The version 1 design uses SQLite's online backup API and a Rust-owned writer barrier to flush every editor and persistent writer before capturing managed files. Under that gate, the snapshot is consistent with participating Vellum writers; external programs are not locked out. The backup contract specifies handle-based file identity, metadata and repeated digest checks, safe failure when a change is detected, and the explicit limitation that ABA changes, races and uncooperative writers may evade detection. APFS snapshots, VSS, administrator privileges and mandatory OS-level exclusive locks are not prerequisites. Selected external documents use the same checks after explicit consent, but cannot be claimed atomic with the SQLite snapshot.

Private staging requires verified owner-only access, including an explicit protected DACL on Windows, and journaled cleanup of owned files only. The existing `managed_snapshot.rs` requires a writer-gate snapshot permit and currently lacks Windows ACL support; the writer gate is not integrated with all writers. Current per-Space flush hooks and WebView sidebar preferences also require coordinated participants and generation-scoped preference migration. These are implementation blockers, not completed functionality. The explicit portable allowlist is documented in the backup contract; global and per-Space dashboards are records, and future shortcuts and configuration schemes are excluded from version 1.

Staged reconstruction retains a portable sidebar value under `app_preferences.sidebar.global`. The running shell currently reads `vellum.sidebar.open` and `vellum.sidebar.width` from WebView `localStorage`, so it does not hydrate that staged value. A future restore integration must migrate the shell to generation-scoped preferences before activation; recording the value in SQLite alone does not apply it to the UI.

Whole-library restore requires explicit confirmation and uses a separate local control SQLite database, opened under a single-instance lock before the library database. Its transactional active-generation row selects a complete generation across all locally approved volumes. Each new root is separately staged and verified; startup recovery rolls back an activated but unverified generation before enabling writes. The old generation remains intact until verification succeeds and is retained afterwards until explicit, journaled cleanup. This is a coordinated protocol, not an atomic multi-volume filesystem transaction. The current single-root `Repository::initialize` must be adapted safely, with the old library preserved during first-time migration, before any restore engine can use this design.

The existing Space exporter currently publishes archives using a hard link, which is unsupported on some filesystems. The backup design selects `renamex_np` with `RENAME_EXCL` on macOS and same-volume `MoveFileExW` without replace/copy flags on Windows, subject to supported-volume checks and fault testing. Platform documentation establishes the APIs, not a universal crash-durability guarantee. Unsupported volumes and unverified Windows directory-metadata durability must fail closed; no hard link or unsafe overwrite fallback is permitted. These platform tests, writer coordination and generation activation remain implementation blockers, not completed features.

## Workspace preparation

## Space content and Workspace separation

The Space Notes browser opens Markdown notes in a standalone editor. Creating or opening a note does not create or alter workspace tabs or layout. Workspace mode is entered explicitly and keeps its own persisted pane tree; its resource pickers open existing notes into pane-local tabs.

Recursive split panes are intentionally not implemented. Each `workspace_layouts.state_json` value will
use a versioned discriminated tree: a split has axis, ratio, and child nodes; a pane has its own tab list
and active tab ID. Tabs retain per-document view state. This supports nested splits, pane-local document
replacement, moves, edge-drop splits, close/reopen, maximize/restore, and independent restoration per
Space without coupling the shell to a fixed layout.

## Dependency decision

lucide-react supplies bundled, local UI icons. Milestone 2 adds `rusqlite` with bundled SQLite for
reliable offline builds on macOS and Windows, and `uuid` for stable local identifiers. No runtime
network dependency was added.
