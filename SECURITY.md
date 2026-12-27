# Security Policy

Vellum is an offline-first desktop application. User data remains on the local device, and no accounts, telemetry, or external network services are required at runtime.

## Security Boundaries

- **Frontend / Rust boundary:** Application data mutations route through `src/data/persistenceInvoke.ts` and typed Tauri commands in Rust. Window and webview creation are explicitly denied in `src-tauri/capabilities/default.json`, and no broad `fs:*` or `shell:*` permissions are granted.
- **Content Security Policy (`src-tauri/tauri.conf.json`):**
  - Production `csp`: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' asset: http://asset.localhost; img-src 'self' asset: http://asset.localhost blob: data:; font-src 'self' asset: http://asset.localhost data:; worker-src 'self' blob:; connect-src 'self' ipc: http://ipc.localhost asset: http://asset.localhost; object-src 'none'; frame-src 'none'; base-uri 'self'; form-action 'none'`
  - Development `devCsp` isolates `http://localhost:1420` / `ws://localhost:1420` HMR origins and `'unsafe-inline'` scripts strictly to development builds.
  - No `'unsafe-eval'`, no remote script origins, and no arbitrary network `connect-src` destinations are allowed in production.
- **Asset protocol scope:** Static `assetProtocol.scope` in `tauri.conf.json` is empty (`[]`). At runtime, Rust scopes asset access strictly to the resolved themes directory via `library_root.configure_theme_asset_scope(...)`.
- **PDF.js hardening (`src/PdfViewer.tsx`):** Upgraded to `pdfjs-dist@6.5.438` (resolving `GHSA-hq66-cqwq-w95j`), with the worker bundled locally (`pdf.worker.min.mjs?url`) and `enableScripting: false`. PDF.js 6.x removes `eval`/`new Function` support entirely.
- **Native updater (`src/data/updater.ts`, `src-tauri/tauri.conf.json`):** Uses the official Tauri 2 updater plugin (`tauri-plugin-updater`) and process plugin (`tauri-plugin-process`) with minimal capabilities (`updater:default`, `process:allow-restart`). Updates are restricted to HTTPS (`https://github.com/Lameira3730/vellum/releases/latest/download/latest.json`) and verified against the embedded minisign public key. Downgrades are rejected, release notes are rendered as plain text (never injected HTML), and updates never install without explicit user approval after `snapshotPreparation` flushes pending data.
- **Updater signatures vs. OS code signing:** Tauri updater signatures authenticate update payloads against Vellum's updater public key; they are distinct from macOS code signing/notarization and Windows Authenticode signing, which verify publisher identity at the OS level.
- **Theme & snippet safety:** Community `.veltheme` and `.velsnippet` CSS packages are declarative only. Rust and frontend loaders reject imports, external URLs, path traversal, and undeclared assets.
- **Archive safety:** `.vel` and `.velbackup` imports validate manifests, relative paths, digests, and archive structure before writing to final library locations.

## Verification Distinction

- **Automated checks:** `npm audit` (0 vulnerabilities), `tests/securityHardening.test.mjs`, full frontend test suite (164/164 passing), `cargo check`, `cargo test` (156 passed, 0 failed, 1 ignored), and `git diff --check`.
- **Manual native runtime checks still recommended before public release:** Visually verify rendered PDF scrolling/zoom/selection/annotations, KaTeX equations, CodeMirror, managed note images, community themes/snippets, and notifications inside the built macOS `.app` (WebKit) and Windows build (WebView2) under the production CSP.

## Reporting a Vulnerability

Please do **not** open a public GitHub issue for security vulnerabilities.

Once the repository is public, use GitHub's **Private Vulnerability Reporting** under the repository's **Security** tab (`https://github.com/Lameira3730/vellum/security/advisories/new`). If Private Vulnerability Reporting is not yet enabled, contact the maintainer privately and avoid sharing proof-of-concept payloads targeting real user libraries.
