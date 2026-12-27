# Vellum.

## Product

Vellum is an offline-first desktop application for academic organization, personal knowledge management, and studying. Its purpose is to give a person a quiet, durable place for their material: Spaces, Markdown notes, documents, tasks, calendar events, and study records.

## Product principles

- Content first; the interface should recede when reading, writing, or organising.
- Local ownership: user data remains on-device and portable.
- Desktop-native interaction: keyboard access, persistent navigation, and workspace continuity.
- No accounts, cloud requirement, telemetry, gamification, or AI features.

## Data ownership and storage

Vellum is local-first and uses a hybrid, inspectable storage model rather than a single proprietary file. SQLite holds structured metadata; notes are real Markdown files; PDFs, images, and attachments retain original formats; JSON stores portable configuration/theme data; and cache is separate and disposable. Application storage is resolved through platform-aware macOS/Windows locations.

Documents are either **managed** (one imported original in the Vellum library) or **referenced** (an external file recorded without copying it). Content hashes detect duplicates. A managed document can belong to multiple Spaces without duplicate bytes. Removing a Space never deletes a document that remains associated with another Space, and Vellum never deletes an externally referenced original.

Future Storage settings will expose the data root, managed-library location and safe migrations, external volumes, usage, cache policies, missing-file recovery, and relinking.

## Portable archives

`.vel` is a versioned ZIP archive with a JSON manifest identifying archive type and format version, plus relative paths. Vellum supports a single-Space export and a complete application backup. Users choose complete exports, which include original files and are independent of the source filesystem, or lightweight exports, which retain metadata and external references. Archives can carry notes, documents, annotations, tasks, events, sessions, layouts/tabs/view state, themes, appearance settings, and shortcut preferences; complete backups also include all Spaces and global preferences.

Exports remain useful outside Vellum through Markdown, JSON, CSV, ICS, and original file formats. They never include credentials or secrets and never require an account or internet access.

## Milestone 2 scope

The application foundation now has persistent local Space management backed by SQLite. New installations
start empty; Spaces can be created and restored from the local database after an application restart.
The native shell, global navigation, contextual Space navigation, appearance preferences, reusable
interface primitives, and command-palette foundation remain intact.

Space metadata is local-only. Notes, documents, tasks, calendar events, sessions, and layouts have schema
preparation but are not yet surfaced as product features.

## Workspace contract

Each workspace pane will own its own tabs, active document, tab order, document state, scroll/cursor
position, and PDF page position. The active document name opens a current-Space content picker that
replaces only that pane's active tab. New tab, replace document, and split view remain distinct actions.
Compact tabs appear only when a pane has multiple documents.

## Deferred product capabilities

Markdown editing, PDF reading, the recursive workspace engine, task/calendar data entry, search, study
tracking, import/export, and document services remain future milestones.
