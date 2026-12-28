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

## Completed v0.9.0 Release Prerequisites

- [x] Upgrade `pdfjs-dist` to resolve `GHSA-hq66-cqwq-w95j`
- [x] Configure explicit offline Content Security Policy in `src-tauri/tauri.conf.json`
- [x] Document Windows runtime validation and macOS-only `restore_library_backup` as beta limitations
- [x] Add GitHub Actions CI for macOS and Windows
- [x] Select the project license and synchronize the v0.9.0 release manifests

## Workspace requirements — implemented

The recursive workspace engine uses pane-local tab collections. The active document picker replaces only
the active tab; new tab and split view remain separate commands. Tab order, active tab, editor/PDF view
state, and each Space's recursive layout persist independently. Closing a pane's last tab removes that
pane; when no panes remain, Vellum shows an empty pane that can open content.

Each milestone must preserve offline operation, local ownership, keyboard support, and the content-first desktop visual language.
