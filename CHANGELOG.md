# Changelog

All notable changes to Vellum will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and Vellum follows [Semantic Versioning](https://semver.org/).

## [0.9.2] — 2026-12-28

Vellum 0.9.2 fixes native window closing and makes shutdown behavior consistent with each platform.

### Fixed
- On macOS, the close button and `Command+W` hide the main window without quitting Vellum. Dock activation restores the existing window and workspace; `Command+Q` quits after coordinated persistence completes.
- Pause study tracking while the macOS window is hidden while keeping reminders and notifications available.
- On Windows, the close button and `Alt+F4` complete coordinated persistence before terminating the application.
- Prevented pending note edits, workspace layouts, and document reading state from being lost during close and quit.

### Platform compatibility
- Release packages target macOS Apple Silicon and Intel, and Windows x64 and x86. Windows x86 packages are compatibility builds; Vellum's supported Windows target remains x64.
- macOS release packages use ad-hoc signing and are not notarized. Windows installers are not Authenticode-signed. Gatekeeper or SmartScreen warnings may appear.

### Installation and updates
- Install the macOS DMG or Windows NSIS installer from the [GitHub release](https://github.com/Lameira3730/vellum/releases). Windows ZIP downloads contain the corresponding installer and are not portable applications.
- Existing installations can check under **Settings → About → Check for updates**. Core Vellum features remain available offline; update checks require an internet connection.

### Known beta limitations
- Full-library backup and restore remain macOS-only.
- Operating-system signing and notarization are not configured. Tauri updater artifacts use the existing minisign signing setup.
- The frontend bundle still exceeds Vite's 500 kB chunk warning threshold.

## [0.9.1] — 2026-12-28 (Beta)

Vellum 0.9.1 is an incremental update focused on safer library actions, reliable workspace state, and more consistent editing across macOS and Windows.

### Improved
- Made note and document removal safer. Removing a Space association preserves shared managed files, and deleting referenced documents never removes their external originals.
- Improved typography and control consistency across settings, dialogs, resource menus, and the workspace.
- Kept the sidebar in the shared application layout at desktop widths and improved split and sidebar resizing behavior, including on Windows.
- Added nested modal layer management and focus handling so dialogs remain usable when opened over other dialogs.
- Preserved independent state for multiple instances of the same note or PDF, including PDF page and zoom, note cursor and selection, scroll position, editor mode, and PDF reading mode.
- Improved drag classification so internal workspace drags and native file drops are handled by the correct path.
- Improved Markdown list indentation and rich-text list paste. Live Preview now hides heading and presentation syntax until its element is active for editing, including all six heading levels.
- Fixed maximized workspace panes to fill the available workspace area while preserving nested splits and the original layout for restoration.

### Fixed
- Prevented pending note writes and shared document associations from being lost during deletion.
- Corrected list wrapping, pane scroll restoration, PDF resize behavior, and editor state restoration across tab changes.
- Prevented repeated image insertion when a desktop file drop is delivered through both native and WebView event paths.
- Corrected modal stacking and hidden-pane hit testing.

### Platform compatibility
- Release packages are built for macOS Apple Silicon and Intel, and Windows x64 and x86. Windows x86 packages are compatibility builds; Vellum's supported Windows target remains x64.
- macOS release packages use ad-hoc signing and are not notarized. Windows installers are not Authenticode-signed. Gatekeeper or SmartScreen warnings may appear.

### Installation and updates
- Install from the platform package attached to the [GitHub release](https://github.com/Lameira3730/vellum/releases): a macOS DMG or Windows NSIS installer. Windows ZIP downloads contain the corresponding installer and are not portable applications.
- Existing installations can check under **Settings → About → Check for updates**. Automatic startup checks are enabled by default and can be changed in About settings. Core Vellum features remain available offline; update checks require an internet connection.

### Known beta limitations
- Windows installer and interactive runtime verification still require the Windows release runner and Windows 10/11 hosts.
- Full-library backup and restore remain macOS-only.
- Operating-system signing and notarization are not configured. Tauri updater artifacts use the existing minisign signing setup.
- The frontend bundle still exceeds Vite's 500 kB chunk warning threshold.

## [0.9.0] — 2026-12-27 (Beta)

Initial public beta release of Vellum.

### Added
- **Global Library:** Browse notes and deduplicated documents across Spaces with search, filters, favorites, tags, destination selection, and existing resource actions.
- **Local-first Spaces & workspaces:** Independent Spaces organized in folders, recursive split-pane workspaces, pane-local tabs, tab history, drag-and-drop reordering, and per-Space persisted layouts.
- **Markdown editor & note linking:** Plain Markdown files on disk powered by CodeMirror 6 with Source, Live Preview, and Reading modes, wiki-links, backlinks, KaTeX math, syntax-highlighted code blocks, tables, checklists, note templates, and local image attachments.
- **PDF viewer & annotations:** Integrated PDF.js (`^6.5.438`) reader with locally bundled worker, scripting disabled, page-relative highlights/underlines/comments, persistent reading state, and portable PDF page references.
- **Tasks & calendar:** Global and Space-scoped tasks, recurring calendar events, deadlines, scheduled blocks, local reminders, and native desktop notifications.
- **Study tracking & statistics:** Automatic per-Space study session tracking with pause/resume, idle detection, study goals, and period statistics.
- **Custom themes & configuration schemes:** Neutral grayscale light/dark default themes, native macOS vibrancy / Windows Acrylic materials, declarative `.veltheme` packages, configurable `.velsnippet` CSS snippets, and `.velscheme` layout/view sharing.
- **Local storage & portability:** Hybrid SQLite (`CURRENT_SCHEMA_VERSION = 13`) + real Markdown + original binary storage with SHA-256 deduplicated managed/referenced documents, missing-file recovery, `.vel` Space export/import, and `.velbackup` full-library backups.
- **Native automatic updates:** Official Tauri 2 updater and process plugins (`tauri-plugin-updater`, `tauri-plugin-process`) with signed HTTPS update checks against GitHub Releases, shared state machine, Update modal, Settings > About integration, and safe persistence flushing before installation.
- **Open-source & CI/release foundation:** GNU GPL-3.0-only `LICENSE`, `THIRD_PARTY_NOTICES.md`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/RELEASING.md`, GitHub issue/PR templates, and pinned GitHub Actions CI and tag-based draft release workflows.

### Changed
- Restored each Space's last-opened workspace when switching back to that Space, with a safe fallback to its Overview when the workspace is unavailable.
- Replaced Vite/Tauri starter assets with Vellum branding and moved the canonical icon source to `assets/branding/vellum-icon.png`.
- Cleared the broken bundled theme catalog entry and replaced the third-party `miffy-strawberry-milk.veltheme` test artifact with an original synthetic `.veltheme` fixture.
- Gated verbose debug traces behind `cfg!(debug_assertions)` / `import.meta.env?.DEV`.
- Moved `.settings-content` scrollbar defaults from `@layer community-theme` to `@layer vellum-default`.
- Routed reminder notification invocations through `src/data/persistenceInvoke.ts`.
- Reduced Rust Clippy warnings from 86 to 15 via safe mechanical fixes.
- Synchronized application version metadata to `0.9.0`.

### Security
- Upgraded `pdfjs-dist` to `^6.5.438`, resolving `GHSA-hq66-cqwq-w95j`, with local worker bundling and `enableScripting: false`.
- Replaced `"csp": null` in `src-tauri/tauri.conf.json` with an explicit offline production Content Security Policy and separate `devCsp`.
- Preserved empty static `assetProtocol.scope` (dynamically scoped to the themes directory at runtime).
- Added security regression tests (`tests/securityHardening.test.mjs`) and updater unit tests (`tests/updater.test.ts`).

### Known Beta Limitations
- **Windows runtime verification pending:** Full interactive runtime testing and NSIS installer verification on Windows 10/11 remain to be validated via GitHub Actions and a Windows host.
- **Full-library backup/restore platform restriction:** `restore_library_backup` (and the Settings backup/restore UI) are currently macOS-only.
- **OS code signing & notarization:** No Apple Developer ID or Windows Authenticode certificates are configured yet. macOS release builds use ad-hoc signing (`"signingIdentity": "-"`) and Windows installers are unsigned, so Gatekeeper/SmartScreen warnings may appear on first launch. (Tauri updater minisign signatures are configured separately and active.)
- **Performance optimization opportunities:** The frontend main JS bundle currently exceeds Vite's 500 kB chunk warning (`index`), and several oversized source modules are deferred for post-v0.9.0 incremental refactoring.
