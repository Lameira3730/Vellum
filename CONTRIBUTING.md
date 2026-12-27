# Contributing to Vellum

Thank you for contributing to Vellum. Please read [AGENTS.md](AGENTS.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before making substantial changes.

## Design & Scope Principles

- **Offline-first:** Do not introduce runtime network requirements, accounts, telemetry, or cloud sync.
- **Cross-platform:** Keep business logic platform-independent and isolate OS-specific behavior for both macOS and Windows.
- **Content first:** Prefer semantic CSS custom properties inside `@layer vellum-default` and preserve compatibility with community themes, snippets, and documented `data-*` selectors.
- **Local ownership:** Never grant unrestricted filesystem access to the frontend, and never delete externally referenced user files.

## Development Workflow

1. Install dependencies with `npm install`.
2. Make focused changes following existing module boundaries (`src/`, `src/data/`, `src-tauri/src/`).
3. Keep database migrations append-only and never rewrite existing migration history.
4. Keep automated tests under `tests/` (or co-located `*.test.mjs` / Rust `#[cfg(test)]` modules). Place standalone manual benchmarks or browser harnesses under `tests/manual/`.

## Required Validation

Before opening a pull request or tagging a release, run:

```bash
npm run build
node --experimental-strip-types --test src/data/*.test.mjs tests/*.test.mjs tests/*.test.ts
cd src-tauri && cargo check --tests && cargo test && cargo clippy --all-targets
git diff --check
```

Note that `backup_records::tests::real_library_backup_round_trip` is intentionally marked `#[ignore]` because it reads a real local user library. Do not make automated CI tests depend on machine-specific files.

## Release & Licensing

Do not bump version numbers, change licensing metadata, or modify archive format contracts (`.vel`, `.velbackup`, `.veltheme`, `.velscheme`) without maintainer review.
