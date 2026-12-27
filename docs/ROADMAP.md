# Roadmap

## Milestone 1 — Application Foundation

- [x] Native desktop shell and custom window controls
- [x] Persistent collapsible/resizable sidebar
- [x] Global and Space navigation
- [x] Temporary Space creation and switching
- [x] Contextual Space Home navigation
- [x] Semantic grayscale themes and appearance foundation
- [x] Reusable primitives and command palette foundation
- [ ] Replace temporary development data with local services

## Milestone 2 — Local Persistence

- [x] Platform-aware application data directory
- [x] Versioned SQLite migration foundation with foreign keys
- [x] Local Space creation, listing, rename/update, archive/restore/delete commands
- [x] Most-recent Space preference
- [x] Versioned workspace-layout schema preparation
- [x] Document storage-mode and content-hash schema preparation
- [ ] Space-management contextual controls and archive browser

## Next milestones

1. Space browser data, Markdown files, and notes management.
2. Recursive workspace layout and pane lifecycle.
3. PDF ingestion/reader and Markdown/PDF references.
4. Tasks, calendar, study tracking, statistics, and portability.

## Future portability milestone

- [ ] Managed and referenced document-library services with SHA-256 duplicate detection
- [ ] Storage location, migration, usage, cache, and missing-file recovery settings
- [ ] Versioned ZIP-based `.vel` Space export and complete backup
- [ ] Validated staged import with conflict handling and recovery
- [ ] Open-format Markdown, JSON, CSV, ICS, and original-file export

## Milestone 3 workspace requirements

Implement the recursive workspace engine around pane-local tab collections. The active document picker
replaces only an active tab; new tab and split view remain separate commands. Persist tab order, active
tab, editor/PDF view state, and each Space's recursive layout. Closing a pane's last tab removes that
pane; when no panes remain, return to Space Home or a minimal empty workspace.

Each milestone must preserve offline operation, local ownership, keyboard support, and the content-first desktop visual language.
