# Vellum — Comprehensive Pre-Release Audit (v0.9.0)

> **Scope:** Phase 1 Audit + Safe Pre-Release Cleanup Status.
> **Date:** 2026-12-27
> **Target release:** `v0.9.0` (beta)

---

## 0. Cleanup Pass Resolution Status

A local recoverable checkpoint commit (`47e254a`, branch `checkpoint/pre-cleanup`) was created prior to any deletions or edits. No project license was added, no versions were bumped, and nothing was pushed to GitHub.

| Audit Item | Status | Summary of Action Taken |
| --- | --- | --- |
| **C-3** Failing persistence boundary test | **Resolved** | Routed `plugin:notification\|notify` through `src/data/persistenceInvoke.ts` in `src/data/reminders.ts`. All **161/161** Node tests now pass. |
| **H-2** Broken theme catalog & Miffy artifact | **Resolved** | Cleared `public/themes/catalog.json` to `[]`, replaced the Miffy test with an original self-contained synthetic `.veltheme` fixture in `src-tauri/src/themes.rs`, and deleted `artifacts/miffy-strawberry-milk.veltheme`. |
| **H-5** Verbose production debug logging | **Resolved** | Removed noisy `eprintln!` traces (gating remaining discovery diagnostics behind `cfg!(debug_assertions)` without exposing paths) and gated frontend `console.info`/`console.warn` logs behind `import.meta.env?.DEV`. |
| **M-1** Misplaced `@layer community-theme` scrollbar rule | **Resolved** | Moved `.settings-content` scrollbar rules into `@layer vellum-default` in `src/App.css`. |
| **M-2** Rust Clippy warnings | **Mostly resolved** | Safe mechanical fixes reduced warnings from **86** (78 lib) to **15** (7 lib, 8 test-only) after also removing unused `mut` in `library_control.rs`. Remaining warnings (`too_many_arguments`, `possible_missing_else`, `if_same_then_else`, test-only `cloned_ref_to_slice_refs` / `option_map_unit_fn`) are intentionally left untouched to avoid risky logic changes. |
| **M-3** Stray files, template assets & `.gitignore` | **Resolved** | Removed `src/assets/react.svg`, `public/tauri.svg`, `public/vite.svg`, `vellum-snippet-test.css`, empty `src-tauri/src-tauri/`, and `.DS_Store` files. Preserved `vellum-icon.png` in `assets/branding/vellum-icon.png`, added `public/vellum-icon.png` favicon, updated `index.html` title to `Vellum`, and updated `.gitignore`. |
| **M-4** Outdated docs & starter README | **Resolved** | Rewrote `README.md` with features, commands, macOS/Windows status, and third-party licensing inventory; added `CONTRIBUTING.md` and `SECURITY.md`; updated `AGENTS.md`, `docs/ARCHITECTURE.md`, and `docs/ROADMAP.md`. |
| **L-4** Manual harnesses in `tests/` | **Resolved** | Moved `measureNoteImageSwitch.mjs` and `pdfViewerHarness.html` into `tests/manual/`. |
| **C-1** `pdfjs-dist` advisory (`GHSA-hq66-cqwq-w95j`) | **Resolved** | Upgraded `pdfjs-dist` to `^6.5.438` (`npm audit` now reports **0 vulnerabilities**), updated `src/PdfViewer.tsx` teardown to use `loadingTask.destroy()` + `cleanup(false)`, kept the worker bundled locally, and explicitly set `enableScripting: false`. PDF.js 6.x removes `eval`/`new Function` support entirely. |
| **C-2** `"csp": null` in `tauri.conf.json` | **Resolved** | Replaced `null` with an explicit restrictive production `csp` (no `unsafe-eval`, no remote scripts, no arbitrary `connect-src`, `object-src 'none'`, `frame-src 'none'`, `form-action 'none'`) and isolated dev-server origins in `devCsp`. Static `assetProtocol.scope` remains `[]` (dynamically scoped to the themes directory in Rust). Added `tests/securityHardening.test.mjs`. |
| **H-1** Windows `restore_library_backup` parity | **Remaining** | Documented accurately in `README.md` and `docs/ROADMAP.md` as a beta limitation. |
| **H-3** Project `LICENSE`, CI workflows, `Cargo.toml` metadata | **Remaining** | Pending maintainer license choice and GitHub Actions setup. |
| **H-4 / L-2** Release commit & version bump to `0.9.0` | **Remaining** | Deferred until maintainer cuts the `v0.9.0` beta tag. |
| **M-5** Oversized modules | **Remaining** | Deferred post-`v0.9.0` refactoring. |

### Post-Security-Hardening Validation Results

| Check | Result |
| --- | --- |
| `npm run build` | **PASS** (exit 0; built in 328ms with `pdfjs-dist@6.5.438`) |
| Frontend unit tests (`node --experimental-strip-types --test ...`) | **PASS** — **164 passed, 0 failed** (includes 3 new tests in `tests/securityHardening.test.mjs`) |
| `npm audit` | **PASS** — **0 vulnerabilities** |
| `cargo check` | **PASS** (0 warnings) |
| `cargo test` | **PASS** — **156 passed, 0 failed, 1 ignored** |
| `git diff --check` | **PASS** (exit 0) |

---

## 1. Executive Summary

Vellum is a substantial, well-tested offline-first desktop application (~46,865 lines across TypeScript/React, CSS, and Rust) with 144 Tauri commands, SQLite schema v13, 156 passing Rust unit tests, and 160 passing Node tests. Its dependency footprint is remarkably lean—every declared npm dependency and Rust crate is actively used—and no secrets, API keys, or TODO/unimplemented stubs were found in source files.

However, several concrete blockers and hygiene gaps should be resolved before tagging `v0.9.0` or publishing the repository on GitHub:

- **Critical / Security & Build Blockers:**
  1. `pdfjs-dist` (`^5.7.284`) has a **High** severity vulnerability (`GHSA-hq66-cqwq-w95j`: arbitrary JavaScript execution via malicious PDF).
  2. `src-tauri/tauri.conf.json` sets `"csp": null` (no Content Security Policy).
  3. 1 failing automated test (`tests/snapshotPersistenceBoundary.test.mjs`): `src/data/reminders.ts` bypasses `persistenceInvoke.ts` and imports `invoke` directly from `@tauri-apps/api/core`.
  4. Almost the entire application sits untracked/uncommitted in Git (only 41 tracked files vs. ~120+ untracked source, doc, and test files).
- **High Priority Release Gaps:**
  5. `restore_library_backup` is explicitly restricted to macOS (`src-tauri/src/snapshot_commands.rs:721`), leaving Windows without backup restore.
  6. No `LICENSE`, `CONTRIBUTING.md`, `CHANGELOG.md`, `SECURITY.md`, or `.github/workflows/` CI configuration.
  7. Bundled theme catalog `public/themes/catalog.json` points to a missing `miffy-strawberry-milk/manifest.json`, while `artifacts/miffy-strawberry-milk.veltheme` (a 153 KB binary package with potential IP concerns) sits in the repo and is required by a Rust unit test.
  8. Verbose debug logging remains enabled in production Rust (`eprintln!` / `println!`) and frontend (`console.info` / `console.warn`).
- **Medium / Low Quality & Maintainability:**
  9. `cargo clippy --all-targets` emits **86 warnings** (78 in lib, 8 additional in tests).
  10. `src/App.css` places a default scrollbar rule inside `@layer community-theme` (line 3042) and contains 4 `!important` overrides.
  11. Several oversized files combine multiple responsibilities (`persistence.rs` 4,321 lines, `backup_records.rs` 3,414 lines, `App.css` 3,046 lines, `space_import.rs` 2,657 lines).
  12. Documentation (`README.md`, `AGENTS.md`, `ARCHITECTURE.md`, `ROADMAP.md`) contains outdated template text, stale milestone checklists, and minor contradictions (e.g., listing unused `zustand`).

### Validation Suite Results

| Check | Command | Result |
| --- | --- | --- |
| TypeScript check | `npx tsc --noEmit` | **PASS** (exit 0) |
| Node unit tests | `node --experimental-strip-types --test src/data/*.test.mjs tests/*.test.mjs tests/*.test.ts` | **FAIL** — 161 tests: 160 passed, **1 failed** (`application data commands use the coordinated invoke wrapper`) |
| Rust check | `cargo check --tests` | **PASS** (compiles cleanly; 5.40s) |
| Rust unit tests | `cargo test` | **PASS** — **156 passed**, 0 failed, **1 ignored** (`backup_records::tests::real_library_backup_round_trip`) |
| Rust Clippy | `cargo clippy --all-targets` | **WARN** — **86 warnings** (78 lib, 8 additional in tests) |
| npm security audit | `npm audit` | **HIGH** — 1 high-severity advisory (`pdfjs-dist` `GHSA-hq66-cqwq-w95j`) |

---

## 2. Repository Structure Assessment

- **Frontend (`src/`):** Cleanly separates React views/components (`src/*.tsx`), data repositories/services (`src/data/*.ts`), and dashboard helpers (`src/dashboard/*.ts`). However, several top-level components exceed 1,000 lines (`NoteEditor.tsx`, `App.tsx`, `CalendarView.tsx`, `Workspace.tsx`).
- **Backend (`src-tauri/src/`):** Well-modularized by domain (backup, snapshot, space export/import, themes, snippets, planning, statistics, storage, tags, note templates). However, `persistence.rs` (4,321 lines), `backup_records.rs` (3,414 lines), `space_import.rs` (2,657 lines), `backup_inspection.rs` (2,214 lines), `backup_restore.rs` (2,133 lines), `themes.rs` (1,901 lines), and `space_export.rs` (1,765 lines) are very large and contain inline test modules alongside production logic.
- **Stray / Unexpected Directories & Root Files:**
  - `src-tauri/src-tauri/` — empty stray directory.
  - `vellum-icon.png` (43.9 KB) and `vellum-snippet-test.css` (293 B) at repository root.
  - `artifacts/miffy-strawberry-milk.veltheme` (153.5 KB).
  - Seven `.DS_Store` files across root, `dist/`, `public/`, and `examples/`.
- **Git Hygiene:** Only 41 files are currently tracked at `HEAD` (`fc816b2`). Nearly the entire feature set (new Rust modules, React views, `src/data/`, `docs/`, `tests/`, `AGENTS.md`, `theme-template/`, `examples/`) is untracked or modified.

---

## 3. Confirmed Findings

### Severity: Critical

#### C-1. High-severity security advisory in `pdfjs-dist`
- **Location:** `package.json`, `package-lock.json`
- **Evidence:** `npm audit` reports `pdfjs-dist >=5.6.83 <6.2.108` (`GHSA-hq66-cqwq-w95j`): *Arbitrary JavaScript execution upon opening a malicious PDF*. Current version constraint is `"pdfjs-dist": "^5.7.284"`. Fix requires upgrading to `pdfjs-dist@6.5.438` (breaking major version change).
- **Recommended action:** Upgrade `pdfjs-dist` to `>=6.2.108` (latest `6.x` compatible with Vite/TS) and thoroughly re-verify `src/PdfViewer.tsx` and `tests/pdfAnnotationGeometry.test.ts` plus `tests/pdfViewerHarness.html`.
- **Expected benefit:** Eliminates known arbitrary JS execution risk when users open untrusted PDFs.
- **Regression risk:** Medium-High (major version bump may alter PDF.js worker loading or API signatures).

#### C-2. Missing Content Security Policy (`"csp": null`)
- **Location:** `src-tauri/tauri.conf.json:25`
- **Evidence:** `"security": { "csp": null, "assetProtocol": { "enable": true, "scope": [] } }`.
- **Recommended action:** Define an explicit, minimal offline CSP allowing only `'self'`, `asset:`, `http://asset.localhost`, `'unsafe-inline'` for theme/snippet `<style>` elements (if required), and `data:`/`blob:` only where needed by PDF.js/KaTeX. Keep `connect-src 'none'` or strictly local where compatible with WebKit and WebView2.
- **Expected benefit:** Hardens the desktop WebView against script injection from malformed Markdown, PDFs, or imported assets.
- **Regression risk:** Medium (must be verified on both macOS WebKit and Windows WebView2 so KaTeX, PDF.js worker, and theme assets continue working).

#### C-3. Failing snapshot boundary test (`src/data/reminders.ts`)
- **Location:** `src/data/reminders.ts` (caught by `tests/snapshotPersistenceBoundary.test.mjs`)
- **Evidence:** `node --experimental-strip-types --test` fails on `application data commands use the coordinated invoke wrapper`. `src/data/reminders.ts` directly imports `invoke` from `@tauri-apps/api/core` instead of routing application data commands through `src/data/persistenceInvoke.ts`.
- **Recommended action:** Route `remindersRepository` (`list_reminders`, `replace_reminders`, `due_reminders`, `mark_reminder_delivered`, `reschedule_task_relative_reminders`) through `persistenceInvoke.ts`.
- **Expected benefit:** Restores 100% passing Node test suite and ensures reminder mutations respect the backup/snapshot writer gate.
- **Regression risk:** Low.

---

### Severity: High

#### H-1. Backup restore is disabled on Windows
- **Location:** `src-tauri/src/snapshot_commands.rs:721`
- **Evidence:**
  ```rust
  if !cfg!(target_os = "macos") {
      return Err("Backup restore is currently supported on macOS only.".into());
  }
  ```
  Additionally, `src-tauri/src/managed_snapshot.rs`, `src-tauri/src/library_control.rs`, and `src-tauri/src/snapshot_commands.rs` rely heavily on `#[cfg(unix)]` blocks.
- **Recommended action:** Either implement and verify atomic staged restore on Windows before v0.9.0, or explicitly document Windows backup restore as a known beta limitation in release notes and `docs/BACKUP_FORMAT.md` / `README.md`.
- **Expected benefit:** Aligns implementation and release communication with `AGENTS.md` cross-platform standards.
- **Regression risk:** High if implementing Windows atomic directory swap without a real Windows CI runner; Low if documented accurately for beta.

#### H-2. Broken bundled theme catalog & `miffy` artifact dependency
- **Location:** `public/themes/catalog.json:3`, `artifacts/miffy-strawberry-milk.veltheme`, `src-tauri/src/themes.rs:1633-1639`
- **Evidence:**
  - `public/themes/catalog.json` lists `"themes": ["miffy-strawberry-milk/manifest.json"]`, which does not exist in `public/themes/`.
  - `artifacts/miffy-strawberry-milk.veltheme` (153.5 KB binary) contains `assets/miffy-logo.png` and `assets/miffy-wallpaper.png` (third-party character branding) and is directly read by the Rust unit test `generated_miffy_package_is_installable_and_contains_the_real_assets`.
- **Recommended action:** Clean `public/themes/catalog.json` to an empty list `[]` (or bundle only original neutral themes), replace the test fixture in `themes.rs` with a minimal synthetic/original theme fixture, and remove `artifacts/miffy-strawberry-milk.veltheme` before publishing on GitHub.
- **Expected benefit:** Eliminates broken runtime fetch on startup, removes unnecessary binary artifact, and avoids potential trademark/copyright issues in a public GitHub repo.
- **Regression risk:** Low (update the single test fixture).

#### H-3. Repository lacks open-source/release essentials and CI
- **Location:** Repository root (missing files)
- **Evidence:** No `LICENSE`, `CONTRIBUTING.md`, `CHANGELOG.md`, `SECURITY.md`, or `.github/workflows/` CI files exist. `README.md` is still the 7-line Tauri + React + TypeScript starter template. `src-tauri/Cargo.toml` has `description = "A Tauri App"` and `authors = ["you"]`.
- **Recommended action:** Add `LICENSE` (plus font/third-party notices for KaTeX, Lucide, PDF.js, CodeMirror), rewrite `README.md` with accurate build/dev/test instructions and macOS/Windows status, fill in `Cargo.toml` metadata, and add a basic GitHub Actions workflow running `tsc`, Node tests, `cargo test`, and `cargo clippy` on macOS and Windows.
- **Expected benefit:** Makes the repository publishable on GitHub and catches cross-platform regressions automatically.
- **Regression risk:** None.

#### H-4. Uncommitted working tree (41 tracked files vs. ~120+ untracked)
- **Location:** Git repository state (`git status`)
- **Evidence:** `git ls-files | wc -l` returns `41`. Nearly all current functionality (`src-tauri/src/*.rs`, `src/*.tsx`, `src/data/*`, `docs/*`, `tests/*`) is untracked or modified relative to `fc816b2`.
- **Recommended action:** After completing cleanup, review and commit changes in logical groups (core app, docs, tests, examples) before tagging `v0.9.0`. Ensure no local/private data or `.DS_Store` files are staged.
- **Expected benefit:** Establishes a clean, auditable Git history for the public release.
- **Regression risk:** None.

#### H-5. Verbose debug logging in production code
- **Location:**
  - `src-tauri/src/themes.rs`: 18 `eprintln!` calls (lines 747, 749, 774, 784, 792, 802, 810, 827, 861, 1149, 1151, 1154, 1178, 1180, 1184, 1195, 1236, 1239)
  - `src-tauri/src/backup_records.rs:1239`: 1 `println!` call (in test code, verify)
  - `src/App.tsx`: 14 `console.info` / `console.warn` / `console.error` calls for `[theme-catalog]` and `[theme-import]`
  - `src/data/themes.ts`: 9 `console.info` / `console.warn` / `console.error` calls for `[theme-catalog]` and `[theme-discovery]`
  - `src/data/userCssSnippets.ts:132`: `console.info("[css-snippets] applied", ...)`
- **Recommended action:** Remove noisy `eprintln!` and `console.info` trace logs or gate them behind `cfg!(debug_assertions)` / `import.meta.env.DEV`. Keep genuine error logging for real failures.
- **Expected benefit:** Cleaner production stdout/stderr and WebView console output.
- **Regression risk:** Low.

---

### Severity: Medium

#### M-1. Default CSS rule placed inside `@layer community-theme`
- **Location:** `src/App.css:3042-3046`
- **Evidence:**
  ```css
  @layer community-theme {
    .settings-content::-webkit-scrollbar { width: 5px; height: 5px; }
    .settings-content::-webkit-scrollbar-track { background: transparent; }
    .settings-content::-webkit-scrollbar-thumb { border: 0; border-radius: 99px; background: color-mix(in srgb, var(--text-tertiary) 45%, transparent); }
  }
  ```
  `App.css` also has three separate `@layer vellum-default` blocks (lines 2, 2840, 2949) and 4 `!important` declarations (lines 639, 1135, 2532, 2604).
- **Recommended action:** Move the `.settings-content` scrollbar rules into `@layer vellum-default` so community themes can override them cleanly as documented. Consolidate the split `@layer vellum-default` blocks where convenient, and review the 4 `!important` usages (keep only `.is-resizing-workspace * { user-select: none !important; }` if genuinely needed).
- **Expected benefit:** Preserves the documented CSS cascade contract for community themes and snippets.
- **Regression risk:** Low.

#### M-2. 86 Clippy warnings in Rust workspace
- **Location:** Across 19 Rust files (top contributors: `space_import.rs` 16, `snippet_config.rs` 9, `space_export.rs` 8, `themes.rs` 7, `storage.rs` 7, `persistence.rs` 5, `configuration_schemes.rs` 4)
- **Evidence:** `cargo clippy --all-targets` reports 78 warnings in `vellum` lib and 8 additional warnings in tests. Mostly collapsible `if` statements, `len() == 0`, needless `return`, redundant closures, and `too_many_arguments` (`backup_manifest.rs:123`, `space_import.rs:753`).
- **Recommended action:** Run safe `cargo clippy --fix` for mechanical lints and manually address remaining warnings (or explicitly `#[allow]` only where justified). Do not refactor complex logic during safe cleanup.
- **Expected benefit:** Clean CI signal with zero warnings for v0.9.0.
- **Regression risk:** Low.

#### M-3. Stray files, template assets, and `.gitignore` gaps
- **Location:**
  - `src-tauri/src-tauri/` (empty directory)
  - `vellum-icon.png` (root, 43.9 KB)
  - `vellum-snippet-test.css` (root, 293 B)
  - `src/assets/react.svg` (unused Vite template asset)
  - `public/tauri.svg` (unused Tauri template asset)
  - `public/vite.svg` (still referenced as favicon in `index.html:5`)
  - `.DS_Store` files (7 found in repo tree)
  - `.gitignore` (root does not list `artifacts/` or `*.velbackup` / `*.veltheme` scratch outputs; note `src-tauri/.gitignore` *does* properly ignore `/target/` and `/gen/schemas`)
- **Recommended action:** Remove unused template assets and stray root files; replace `/vite.svg` favicon in `index.html` with a Vellum icon; delete empty `src-tauri/src-tauri/` and `.DS_Store` files.
- **Expected benefit:** Professional, clutter-free repository ready for GitHub.
- **Regression risk:** Low.

#### M-4. Documentation contradictions and stale checklists
- **Location:** `AGENTS.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, `README.md`
- **Evidence:**
  - `AGENTS.md` lists `Zustand` in the technology stack, but `zustand` is neither installed in `package.json` nor imported anywhere in `src/`.
  - `docs/ROADMAP.md` still has unchecked items from Milestone 1/2 (`Replace temporary development data with local services`, `Space-management contextual controls`) and lists `.vel` export/import as "future" even though they are implemented.
  - `docs/ARCHITECTURE.md:8` states persistent data is accessed through `src/data/spaces.ts`, omitting the 20+ specialized repositories now in `src/data/`.
  - `docs/ARCHITECTURE.md:45` references `public/themes/catalog.json` as loading the bundled proof-of-concept theme, which is currently broken (H-2).
  - `docs/ARCHITECTURE.md:80` refers to migration v2 as the latest migration, while `src-tauri/src/persistence.rs:17` is at `CURRENT_SCHEMA_VERSION = 13`.
- **Recommended action:** Update `README.md`, `docs/ARCHITECTURE.md`, and `docs/ROADMAP.md` to reflect the actual v0.9.0 implementation; align `AGENTS.md` regarding `Zustand`.
- **Expected benefit:** Accurate onboarding and architecture docs for contributors and users.
- **Regression risk:** None.

#### M-5. Oversized files with mixed responsibilities (Architectural — Defer past safe cleanup)
- **Location:**
  - `src-tauri/src/persistence.rs` (4,321 lines)
  - `src-tauri/src/backup_records.rs` (3,414 lines)
  - `src/App.css` (3,046 lines)
  - `src-tauri/src/space_import.rs` (2,657 lines)
  - `src-tauri/src/backup_inspection.rs` (2,214 lines)
  - `src-tauri/src/backup_restore.rs` (2,133 lines)
  - `src-tauri/src/themes.rs` (1,901 lines)
  - `src-tauri/src/space_export.rs` (1,765 lines)
  - `src/NoteEditor.tsx` (1,408 lines)
  - `src/App.tsx` (1,314 lines)
  - `src/CalendarView.tsx` (1,246 lines)
  - `src/Workspace.tsx` (1,070 lines)
- **Recommended action:** Do **not** split these in a risky pre-release sweep for v0.9.0. Track incremental extraction (starting with `persistence.rs` tests/migrations and `App.tsx` modals/sidebar) as post-v0.9.0 refactoring.
- **Expected benefit:** Keeps v0.9.0 low-risk while documenting maintainability hotspots.
- **Regression risk:** High if attempted before v0.9.0.

---

### Severity: Low

#### L-1. Hardcoded hex colors in a few TS/TSX defaults
- **Location:**
  - `src/data/tags.ts:12` (`color = "#858585"`)
  - `src/ResourceTags.tsx:9` (`light ? "#202020" : "#ffffff"`), `:35` (`"#858585"`)
  - `src/SnippetConfigModal.tsx:246` (`"#000000"`), `:261` (`placeholder="#216ac1"`)
- **Evidence:** All other 46 hex colors in `src/App.css` are properly defined inside token declarations (`:root`, dark theme, `.pdf-viewer`, `.mode-preview-*`, `--note-color-*`).
- **Recommended action:** Leave placeholder/default data values as-is or move tag ink colors to CSS custom properties in a future polish pass.
- **Expected benefit:** Minor consistency improvement.
- **Regression risk:** Low.

#### L-2. Package metadata still at `0.1.0`
- **Location:** `package.json:4`, `src-tauri/Cargo.toml:3`, `src-tauri/tauri.conf.json:4`
- **Evidence:** All three manifests are at `"0.1.0"`. `src-tauri/Cargo.toml` also has `description = "A Tauri App"` and `authors = ["you"]`.
- **Recommended action:** Bump all three together to `0.9.0` only when actually cutting the release tag (after audit fixes are verified).
- **Expected benefit:** Consistent versioning across app bundles, npm, and Cargo.
- **Regression risk:** None.

#### L-3. Ignored real-library test in Rust
- **Location:** `src-tauri/src/backup_records.rs:1038`
- **Evidence:** `#[ignore = "reads the current user library; run explicitly for real-library verification"]` on `real_library_backup_round_trip`.
- **Recommended action:** Keep as `#[ignore]` (it is intentionally opt-in and does not fail CI), and document it in `CONTRIBUTING.md`.
- **Expected benefit:** Preserves useful manual verification without coupling CI to machine-specific data.
- **Regression risk:** None.

#### L-4. Manual test harnesses inside `tests/`
- **Location:** `tests/measureNoteImageSwitch.mjs`, `tests/pdfViewerHarness.html`
- **Evidence:** Neither is executed by `node --test`. They appear to be standalone manual benchmark/browser harnesses.
- **Recommended action:** Keep them if still used for manual verification, or move them to `scripts/` / `tests/manual/` and document usage.
- **Expected benefit:** Clearer distinction between automated test suite and manual utilities.
- **Regression risk:** None.

---

## 4. Dependencies & Assets Summary

- **npm dependencies (`package.json`):** All 15 runtime dependencies are actively referenced in `src/` (no unused packages found). `npm audit` reports **1 high-severity issue** (`pdfjs-dist`, see C-1).
- **Rust dependencies (`src-tauri/Cargo.toml`):** All 14 crates are actively used in `src-tauri/src/` (no unused crates found).
- **Secrets & Personal Paths:** No private keys, API tokens, or real developer paths (`/Users/goncalo`) were found in source files. Matches for `/Users/` are synthetic strings inside unit tests verifying that absolute/private paths are rejected or normalized.
- **Persistence & Migrations:** SQLite uses `CURRENT_SCHEMA_VERSION = 13` with foreign keys enabled and transactional migrations; no migration history rewrites are needed or recommended. `.vel`, `.velbackup`, `.veltheme`, and `.velscheme` all have active implementations and test coverage (except Windows backup restore — see H-1).

---

## 5. Files Proposed for Removal (Not Deleted Yet)

| Path | Reason | Risk |
| --- | --- | --- |
| `src-tauri/src-tauri/` | Empty stray directory | None |
| `vellum-snippet-test.css` | Temporary manual CSS snippet test file at repo root | None |
| `vellum-icon.png` | Duplicate/source icon at repo root (Tauri icons already exist in `src-tauri/icons/`) | Verify before removing |
| `artifacts/miffy-strawberry-milk.veltheme` | Binary artifact with third-party character branding (update test in `themes.rs:1633` first) | Low |
| `src/assets/react.svg` | Unused Vite starter asset | None |
| `public/tauri.svg` | Unused Tauri starter asset | None |
| `public/vite.svg` | Starter favicon (replace `index.html:5` reference first) | Low |
| `.DS_Store` (7 files) | macOS Finder metadata | None |

---

## 6. Prioritized Implementation Plan

### Phase A — Safe Cleanup & Release Blockers (Recommended before v0.9.0)
1. Fix `src/data/reminders.ts` to use `persistenceInvoke.ts` so all 161 Node tests pass (**C-3**).
2. Remove stray files, unused starter assets, `.DS_Store`, empty `src-tauri/src-tauri/`, and replace `/vite.svg` favicon (**M-3**).
3. Clean `public/themes/catalog.json`, replace the `miffy` test fixture in `src-tauri/src/themes.rs`, and remove `artifacts/miffy-strawberry-milk.veltheme` (**H-2**).
4. Move `.settings-content` scrollbar rules from `@layer community-theme` to `@layer vellum-default` in `src/App.css` (**M-1**).
5. Gate or remove noisy `eprintln!` and `console.info` debug logs in `themes.rs`, `App.tsx`, `themes.ts`, and `userCssSnippets.ts` (**H-5**).
6. Resolve safe `cargo clippy` warnings (**M-2**).
7. Add `LICENSE`, rewrite `README.md`, add `CONTRIBUTING.md`/`CHANGELOG.md`, update `Cargo.toml` metadata, update stale docs (`ARCHITECTURE.md`, `ROADMAP.md`, `AGENTS.md`), and add basic `.github/workflows/` CI (**H-3**, **M-4**).

### Phase B — Security & Cross-Platform Decisions (Verify before tagging v0.9.0)
8. Upgrade `pdfjs-dist` to resolve `GHSA-hq66-cqwq-w95j` and re-test PDF rendering & annotations (**C-1**).
9. Configure an explicit offline Content Security Policy in `src-tauri/tauri.conf.json` and verify on macOS and Windows (**C-2**).
10. Decide on Windows `restore_library_backup`: implement + verify on Windows, or explicitly scope it as macOS-only in v0.9.0 beta documentation (**H-1**).
11. Commit the working tree cleanly in logical commits and bump versions to `0.9.0` at release time (**H-4**, **L-2**).

### Phase C — Risky Architectural Refactoring (Defer to post-v0.9.0)
12. Gradually split oversized Rust modules (`persistence.rs`, `backup_records.rs`, `space_import.rs`) and frontend components (`NoteEditor.tsx`, `App.tsx`, `CalendarView.tsx`, `Workspace.tsx`) (**M-5**).
13. Consolidate `src/App.css` into domain-organized stylesheets while preserving `@layer` and community selector compatibility.
14. Review remaining minor hex defaults in `ResourceTags.tsx` / `tags.ts` (**L-1**).
