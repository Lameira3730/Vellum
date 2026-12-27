# Vellum

**A space for thought.**

Vellum is a lightweight, offline-first, deeply customizable desktop application for studying, academic organization, document management, and personal knowledge. It is built with **Rust**, **Tauri 2**, **React**, **TypeScript**, **Vite**, and **SQLite** — with no accounts, no cloud sync, no telemetry, and no external network services required at runtime.

> **Status:** Pre-release (`v0.9.0` beta preparation). Package manifests remain at `0.1.0` until the beta release tag is cut.

## Features

- **Global Home & Independent Spaces:** Persistent sidebar with Home, Calendar, Tasks, Library, Statistics, and user-created Spaces organized in folders.
- **Recursive Split-Pane Workspaces:** Pane-local tabs, nested splits, draggable tabs, resizing, maximize/restore, and per-Space persisted layouts.
- **Markdown Notes:** Real Markdown files on disk powered by CodeMirror 6 with Source, Live Preview, and Reading modes, wiki-links, backlinks, KaTeX math, syntax-highlighted code blocks, tables, checklists, templates, and image attachments.
- **Integrated PDF Reader:** PDF.js viewer with page-relative annotations and portable PDF page references.
- **Hybrid Local Storage:** SQLite metadata (`CURRENT_SCHEMA_VERSION = 13`), real Markdown note files, managed (SHA-256 deduplicated) and externally referenced documents, JSON preferences/themes, and disposable cache.
- **Calendar, Tasks & Reminders:** Recurring events, deadlines, scheduled tasks, local reminders, and native desktop notifications.
- **Study Tracking & Statistics:** Automatic per-Space study sessions with pause/resume, idle detection, and study goals.
- **Portability:** Versioned `.vel` Space archives, `.velbackup` full-library backups, `.veltheme` packages, `.velsnippet` CSS snippets, and `.velscheme` configuration schemes.
- **Appearance Customization:** Neutral grayscale light/dark themes, native macOS vibrancy / Windows Acrylic materials, declarative community CSS themes, user CSS snippets, and customizable keyboard shortcuts.

## Platform Support

| Platform | Status | Notes |
| --- | --- | --- |
| **macOS** (Apple Silicon & Intel) | Primary target | Native vibrancy materials, full `.velbackup` backup & restore, notifications, and file dialogs. |
| **Windows 10 / 11** (x64) | Supported target (beta caveats) | Shared Rust/React codebase with Acrylic material support. **`restore_library_backup` is currently macOS-only** (`src-tauri/src/snapshot_commands.rs`); full Windows CI validation is pending. |

## Development

### Prerequisites

- Node.js (with `--experimental-strip-types` support for the Node test runner)
- Rust toolchain (`rustup`, stable)
- Platform prerequisites for [Tauri 2](https://v2.tauri.app/start/prerequisites/)

### Commands

```bash
# Install frontend dependencies
npm install

# Run the Vite dev server
npm run dev

# Launch the Tauri desktop app in development mode
npm run tauri dev

# Type-check and build the frontend
npm run build

# Build the desktop bundle
npm run tauri build
```

### Testing & Validation

```bash
# TypeScript check
npx tsc --noEmit

# Frontend unit tests
node --experimental-strip-types --test src/data/*.test.mjs tests/*.test.mjs tests/*.test.ts

# Rust check, tests, and lints
cd src-tauri
cargo check --tests
cargo test
cargo clippy --all-targets
```

Manual benchmarks and standalone browser harnesses live under `tests/manual/` (`measureNoteImageSwitch.mjs`, `pdfViewerHarness.html`) and are not part of the automated test suite.

One Rust test (`backup_records::tests::real_library_backup_round_trip`) is marked `#[ignore]` because it inspects a real local user library; run it explicitly only when verifying against local data.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — System architecture and storage boundaries
- [docs/PRODUCT.md](docs/PRODUCT.md) — Product scope and design goals
- [docs/DESIGN.md](docs/DESIGN.md) — Visual language and theme architecture
- [docs/ROADMAP.md](docs/ROADMAP.md) — Implementation status and upcoming milestones
- [docs/VEL_FORMAT.md](docs/VEL_FORMAT.md) — Portable Space archive specification (`.vel`)
- [docs/BACKUP_FORMAT.md](docs/BACKUP_FORMAT.md) — Full-library backup specification (`.velbackup`)
- [docs/VELSNIPPET_FORMAT.md](docs/VELSNIPPET_FORMAT.md) — CSS snippet package specification (`.velsnippet`)
- [docs/VELSCHEME_FORMAT.md](docs/VELSCHEME_FORMAT.md) — Configuration scheme specification (`.velscheme`)
- [CONTRIBUTING.md](CONTRIBUTING.md) — Contribution workflow and validation expectations
- [SECURITY.md](SECURITY.md) — Offline security model and vulnerability reporting

## Licensing

> **Project License:** *Pending explicit selection by the project maintainer.* No `LICENSE` file has been added yet.

### Third-Party Dependency Inventory

Key runtime dependencies and their ecosystem licenses (verify exact license texts from each package's upstream metadata before distributing installers):

- **Frontend (`package.json`):** React & React DOM (MIT), CodeMirror 6 & Lezer Markdown (MIT), PDF.js / `pdfjs-dist` (Apache-2.0), KaTeX (MIT, includes bundled KaTeX fonts under SIL OFL 1.1), Lucide icons (`lucide-react`, ISC), Tauri JS APIs & plugins (MIT / Apache-2.0).
- **Backend (`src-tauri/Cargo.toml`):** Tauri 2 & plugins (MIT / Apache-2.0), `rusqlite` with bundled SQLite (MIT; SQLite is public domain), `serde` / `serde_json` (MIT / Apache-2.0), `uuid` (MIT / Apache-2.0), `sha2` (MIT / Apache-2.0), `zip` (MIT), `fs2` (MIT / Apache-2.0), `window-vibrancy` (MIT / Apache-2.0), `unicode-normalization` (MIT / Apache-2.0), `unicode-casefold` (MIT / Apache-2.0), `libc` (MIT / Apache-2.0).
