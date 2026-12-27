# Security Policy

Vellum is an offline-first desktop application. User data remains on the local device, and no accounts, telemetry, or external network services are required at runtime.

## Security Boundaries

- **Frontend / Rust boundary:** Application data mutations route through `src/data/persistenceInvoke.ts` and typed Tauri commands in Rust. Window and webview creation are explicitly denied in `src-tauri/capabilities/default.json`.
- **Theme & snippet safety:** Community `.veltheme` and `.velsnippet` CSS packages are declarative only. Rust and frontend loaders reject imports, external URLs, path traversal, and undeclared assets.
- **Archive safety:** `.vel` and `.velbackup` imports validate manifests, relative paths, digests, and archive structure before writing to final library locations.

## Known Pre-Release Security Items (`v0.9.0` Tracking)

- **`pdfjs-dist` advisory (`GHSA-hq66-cqwq-w95j`):** `npm audit` currently flags `pdfjs-dist <6.2.108` for arbitrary JavaScript execution via malicious PDFs. Upgrading to `pdfjs-dist@6.x` is tracked as a pre-release requirement in [docs/PRE_RELEASE_AUDIT.md](docs/PRE_RELEASE_AUDIT.md).
- **Content Security Policy:** `src-tauri/tauri.conf.json` currently sets `"csp": null`. Configuring a strict offline CSP (and validating it on both macOS WebKit and Windows WebView2) is tracked in [docs/PRE_RELEASE_AUDIT.md](docs/PRE_RELEASE_AUDIT.md).

## Reporting a Vulnerability

Until the public GitHub repository and maintainer security contact are finalized, report suspected vulnerabilities directly to the project maintainer and avoid publishing proof-of-concept payloads targeting real user libraries.
