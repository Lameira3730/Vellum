# Roadmap

## Milestone 1 — Application Foundation

- [x] Native desktop shell and custom window controls
- [x] Persistent collapsible/resizable sidebar
- [x] Global and Space navigation
- [x] Temporary Space creation and switching
- [x] Contextual Space Home navigation
- [x] Semantic grayscale themes and appearance foundation
- [x] Reusable primitives and command palette foundation
- [x] Replace temporary development data with local services

## Milestone 2 — Local Persistence

- [x] Platform-aware application data directory
- [x] Versioned SQLite migrations with foreign keys (`CURRENT_SCHEMA_VERSION = 13`)
- [x] Local Space creation, listing, rename/update, archive/restore/delete commands
- [x] Most-recent Space preference
- [x] Versioned workspace-layout and named workspaces persistence
- [x] Document storage-mode and content-hash schema and library services
- [x] Space folders, tags, favorites, and contextual management controls

## Implemented Core Milestones

- [x] Space browsers, real Markdown note files, note templates, and wiki-links/backlinks
- [x] Recursive split-pane workspace layout with pane-local tabs and history
- [x] PDF ingestion, integrated PDF.js reader, annotations, and Markdown/PDF references
- [x] Tasks, calendar with recurrence, reminders, native notifications, study tracking, and statistics
- [x] Managed/referenced document library with SHA-256 deduplication and recovery settings
- [x] `.vel` Space export/import, `.velbackup` backup/restore (restore currently macOS-only), `.veltheme` packages, `.velsnippet` snippets, and `.velscheme` configuration schemes

## Pre-Release (`v0.9.0` Beta) Remaining Items

- [ ] Upgrade `pdfjs-dist` to resolve `GHSA-hq66-cqwq-w95j`
- [ ] Configure explicit offline Content Security Policy in `src-tauri/tauri.conf.json`
- [ ] Windows validation and `restore_library_backup` parity (or document beta limitation)
- [ ] Add GitHub Actions CI for macOS and Windows
- [ ] Select project license and bump manifests to `0.9.0` at release time

## Milestone 3 workspace requirements

Implement the recursive workspace engine around pane-local tab collections. The active document picker
replaces only an active tab; new tab and split view remain separate commands. Persist tab order, active
tab, editor/PDF view state, and each Space's recursive layout. Closing a pane's last tab removes that
pane; when no panes remain, return to Space Home or a minimal empty workspace.

Each milestone must preserve offline operation, local ownership, keyboard support, and the content-first desktop visual language.
