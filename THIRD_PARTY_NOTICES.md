# Third-Party Notices

Vellum's original source code is licensed under **GNU GPL-3.0-only** (see [LICENSE](LICENSE)).

Distributed builds and source repositories include or depend on third-party open-source software, fonts, and icons under their own licenses. All of the licenses below are compatible with GPL-3.0-only distribution.

Community themes (`.veltheme`), CSS snippets (`.velsnippet`), and configuration schemes (`.velscheme`) created by third parties retain their own independent licenses and are **not** claimed as original Vellum work.

## Frontend Runtime Dependencies (`package.json`)

| Package | License | Notes |
| --- | --- | --- |
| `react`, `react-dom` | MIT | UI runtime |
| `@codemirror/*`, `@lezer/markdown` | MIT | Markdown editor engine |
| `pdfjs-dist` | Apache-2.0 | Integrated PDF renderer (`>=6.5.438`) |
| `katex` | MIT (fonts: SIL OFL 1.1) | Math rendering and bundled KaTeX fonts |
| `lucide-react` | ISC | Interface iconography |
| `@tauri-apps/api`, `@tauri-apps/plugin-*` | MIT OR Apache-2.0 | Desktop runtime APIs and plugins |

## Rust Backend Runtime Dependencies (`src-tauri/Cargo.toml`)

| Crate | License | Notes |
| --- | --- | --- |
| `tauri`, `tauri-build`, `tauri-plugin-*` | MIT OR Apache-2.0 | Desktop framework and plugins |
| `rusqlite` (bundled SQLite) | MIT (SQLite: Public Domain) | Local metadata database |
| `serde`, `serde_json` | MIT OR Apache-2.0 | Serialization |
| `uuid` | MIT OR Apache-2.0 | Stable identifiers |
| `sha2` | MIT OR Apache-2.0 | SHA-256 integrity hashing |
| `zip` | MIT | `.vel`, `.velbackup`, `.veltheme`, `.velsnippet` archives |
| `fs2` | MIT OR Apache-2.0 | Filesystem lock and space utilities |
| `window-vibrancy` | MIT OR Apache-2.0 | Native macOS vibrancy / Windows Acrylic materials |
| `unicode-normalization` | MIT OR Apache-2.0 | Cross-platform Unicode path handling |
| `unicode-casefold` | MIT OR Apache-2.0 | Case-insensitive portable path checks |
| `libc` | MIT OR Apache-2.0 | Unix platform bindings (`#[cfg(unix)]`) |

> Before distributing signed installers, verify the exact upstream copyright and license texts shipped by the locked versions in `package-lock.json` and `src-tauri/Cargo.lock`.
