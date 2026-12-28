# Vellum

**A space for thought.**

Vellum is a free, open-source, offline-first desktop application for studying, academic organization, document management, and personal knowledge. Built with **Rust**, **Tauri 2**, **React**, **TypeScript**, **Vite**, and **SQLite**, Vellum keeps all user data on your device with no accounts, no cloud sync, no telemetry, and no external network services required at runtime.

> **Current release:** `v0.9.1` beta. Download the macOS DMG or Windows installer from [GitHub Releases](https://github.com/Lameira3730/vellum/releases) when the release is published. Windows x86 packages are also provided for compatibility; Windows runtime validation remains in progress.

## Features

- **Global Home & Independent Spaces:** Persistent collapsible/resizable sidebar with Home, Calendar, Tasks, Library, Statistics, and user-created Spaces organized in folders.
- **Recursive Split-Pane Workspaces:** Pane-local tabs, nested splits, draggable tabs, resizing, maximize/restore, and per-Space persisted layouts.
- **Markdown Notes:** Real Markdown files on disk powered by CodeMirror 6 with Source, Live Preview, and Reading modes, wiki-links, backlinks, KaTeX math, syntax-highlighted code blocks, tables, checklists, templates, and local image attachments.
- **Integrated PDF Reader:** Hardened PDF.js (`>=6.5.438`) viewer with a locally bundled worker, scripting disabled, page-relative annotations, and portable PDF page references.
- **Calendar, Tasks & Reminders:** Recurring events, deadlines, scheduled tasks, local reminders, and native desktop notifications.
- **Study Tracking & Statistics:** Automatic per-Space study sessions with pause/resume, idle detection, and study goals.
- **Portable Formats:**
  - `.vel` — versioned Space export/import archives
  - `.velbackup` — full-library backup and restore archives
  - `.veltheme` — offline, declarative community theme packages
  - `.velsnippet` — configurable CSS snippet packages
  - `.velscheme` — portable layout and configuration schemes

## Local-First Architecture & Privacy

Vellum uses hybrid local storage resolved through Tauri's platform-aware application-data APIs—never a single proprietary monolithic file:

- **SQLite** stores structured metadata (Spaces, tasks, calendar events, reminders, tags, favorites, document associations, study sessions, workspaces, and preferences).
- **Notes** remain plain Markdown files on disk.
- **Documents** are either **managed** (stored once with SHA-256 deduplication inside Vellum's library) or **referenced** (external path recorded without copying or taking ownership). Deleting a Space never deletes externally referenced files or shared managed documents still associated elsewhere.
- **Preferences, themes, and archive manifests** use JSON and declarative CSS.
- **Cache** is separate and disposable.

Vellum enforces an explicit offline production Content Security Policy (`src-tauri/tauri.conf.json`) with no `'unsafe-eval'`, no remote script origins, and no arbitrary network connections.

## Community Themes & Configuration Sharing

Vellum separates appearance from content and layout:

- **Themes (`.veltheme`):** Declarative CSS, manifest, optional preview, fonts, and approved local assets validated before installation. See [theme-template/README.md](theme-template/README.md) to get started.
- **Snippets (`.velsnippet`):** Layer customizable CSS rules above the active theme. See [docs/VELSNIPPET_FORMAT.md](docs/VELSNIPPET_FORMAT.md).
- **Configuration schemes (`.velscheme`):** Share dashboard layouts, sidebar settings, and view preferences without personal content. See [docs/VELSCHEME_FORMAT.md](docs/VELSCHEME_FORMAT.md).

Community-created themes, snippets, and schemes retain their own independent licenses.

## Platform Support

| Platform | Status | Notes |
| --- | --- | --- |
| **macOS** (Apple Silicon & Intel) | Supported | Native vibrancy materials, `.velbackup` backup & restore, notifications, and file dialogs. Builds use ad-hoc signing and are not notarized. |
| **Windows 10 / 11** (x64) | Supported beta target | Shared Rust/React codebase with Acrylic material support. Windows x64 and x86 installer packages are built; interactive runtime and installer verification on Windows remain pending. `restore_library_backup` is currently macOS-only. |

## Installation & Updates

Install Vellum from the platform package attached to the [GitHub release](https://github.com/Lameira3730/vellum/releases): a DMG for macOS or an NSIS installer for Windows. The Windows ZIP contains the matching NSIS installer and is not a portable application.

To update an existing installation, open **Settings → About → Check for updates**. Automatic startup checks are enabled by default and can be changed there. Update checks require an internet connection; Vellum's core library and study features continue to work offline. Keep the existing application data folder in place so the update can reuse the current library.

## Development

### Prerequisites

- Node.js (with `--experimental-strip-types` support for the frontend test runner)
- Rust toolchain (`rustup`, stable)
- Platform prerequisites for [Tauri 2](https://v2.tauri.app/start/prerequisites/)

### Build & Run

```bash
npm install
npm run dev          # Vite dev server
npm run tauri dev    # Desktop app in development mode
npm run build        # Type-check and build frontend
npm run tauri build  # Build native desktop bundle
```

### Tests & Validation

```bash
npx tsc --noEmit
node --experimental-strip-types --test src/data/*.test.mjs tests/*.test.mjs tests/*.test.ts
cd src-tauri && cargo check --tests && cargo test && cargo clippy --all-targets
git diff --check
```

Standalone manual benchmarks and browser harnesses live under `tests/manual/`. One Rust test (`backup_records::tests::real_library_backup_round_trip`) is marked `#[ignore]` because it reads a real local user library.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — System architecture and storage boundaries
- [docs/PRODUCT.md](docs/PRODUCT.md) — Product vision and scope
- [docs/DESIGN.md](docs/DESIGN.md) — Visual system and theme tokens
- [docs/ROADMAP.md](docs/ROADMAP.md) — Implementation status and roadmap
- [docs/RELEASING.md](docs/RELEASING.md) — Future release and distribution checklist
- [docs/VEL_FORMAT.md](docs/VEL_FORMAT.md) — `.vel` Space archive specification
- [docs/BACKUP_FORMAT.md](docs/BACKUP_FORMAT.md) — `.velbackup` full-library backup specification
- [docs/VELSNIPPET_FORMAT.md](docs/VELSNIPPET_FORMAT.md) — `.velsnippet` package specification
- [docs/VELSCHEME_FORMAT.md](docs/VELSCHEME_FORMAT.md) — `.velscheme` scheme specification
- [CONTRIBUTING.md](CONTRIBUTING.md) — How to contribute
- [SECURITY.md](SECURITY.md) — Security architecture and private reporting
- [CHANGELOG.md](CHANGELOG.md) — Change history

## License

Vellum's original source code is licensed under **GNU GPL-3.0-only**. See [LICENSE](LICENSE) for the full license text and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party dependency, font, and icon notices.
