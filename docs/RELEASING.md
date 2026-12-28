# Releasing Vellum

Vellum uses this repository (`Lameira3730/vellum`) for source code, community contributions, GitHub Actions CI, GitHub Releases, and native signed updates. Do **not** create a separate distribution repository.

## Required GitHub Repository Settings & Secrets

- **Repository permissions:** GitHub Actions uses `contents: read` for CI (`.github/workflows/ci.yml`). The tag-triggered release pipeline uses `contents: write` to create the draft and publish assets; its draft-verification job also requires `contents: write` so it can download unpublished release assets.
- **Required secrets (names only — never commit or print values):**
  - `TAURI_SIGNING_PRIVATE_KEY`
  - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
- **Public key:** Embedded in `src-tauri/tauri.conf.json` under `plugins.updater.pubkey`.
- **Private Vulnerability Reporting:** Enable under repository **Settings → Code security**.

## Updater Signatures vs. OS Code Signing

- **Tauri updater signatures (minisign):** Generated automatically during release builds using `src-tauri/tauri.release.conf.json` (`bundle.createUpdaterArtifacts: true`) and verified by Vellum's updater against the embedded public key.
- **Operating-system signing & notarization:** No Apple Developer ID certificate or Windows Authenticode certificate is configured yet.
  - **macOS:** Release builds use ad-hoc signing (`"signingIdentity": "-"`). They are **not** Apple-notarized and may trigger Gatekeeper warnings on first launch.
  - **Windows:** NSIS installers are unsigned and may trigger SmartScreen warnings on first launch.
- Do not claim builds are notarized or Gatekeeper/SmartScreen-trusted until certificates are configured.

## Local Development & Unsigned Builds

Base `src-tauri/tauri.conf.json` keeps `"createUpdaterArtifacts": false`, so ordinary local development and CI builds never require private signing keys:

```bash
npm ci
npm run build
npm run tauri dev
npm run tauri build -- --bundles app   # Unsigned local bundle (no signing key needed)
```

## Cutting a Release

1. **Prepare versions (release commit only)**
   Keep versions strictly synchronized across (v0.9.2):
   - `package.json` (`version`)
   - `package-lock.json` (`version` and `packages[""].version`)
   - `src-tauri/Cargo.toml` (`version`)
   - `src-tauri/Cargo.lock` (`vellum` package `version`)
   - `src-tauri/tauri.conf.json` (`version`)
   Move entries in `CHANGELOG.md` from `[Unreleased]` into the release heading.
   Verify locally:
   ```bash
   node scripts/release/verify-version.mjs vX.Y.Z
   ```
2. **Create and push the release tag**
   ```bash
   git tag vX.Y.Z
   git push origin main vX.Y.Z
   ```
   Pushing a `vX.Y.Z` tag triggers `.github/workflows/release.yml`, which:
   - Validates the SemVer tag against all version manifests (`validate-version`).
   - Builds `aarch64-apple-darwin` and `x86_64-apple-darwin` (DMG + signed updater artifacts), plus `x86_64-pc-windows-msvc` and `i686-pc-windows-msvc` (NSIS + signed updater artifacts), using `tauri-apps/tauri-action` pinned to an immutable commit SHA.
   - Packages a matching Windows x64 and x86 ZIP, each containing its NSIS installer.
   - Uploads artifacts, `.sig` files, and the merged `latest.json` into a **draft** GitHub Release (`prerelease: false` so `releases/latest/download/latest.json` resolves correctly).
   - Downloads `latest.json` and verifies version, all four updater targets (`darwin-aarch64`, `darwin-x86_64`, `windows-x86_64`, and `windows-i686`), case-insensitive GitHub owner/repository path matching, exact HTTPS host/tag/asset names, non-empty signatures, both macOS DMGs, Windows x64/x86 installers, and both Windows installer ZIPs (`verify-release-manifest`).
3. **Inspect workflow results & verify the draft release**
   - Confirm all four matrix jobs and `verify-release-manifest` succeeded in GitHub Actions.
   - Inspect the draft release assets: both macOS DMGs, Windows x64 and x86 NSIS installers and ZIPs, updater archives, `.sig` files, and `latest.json`.
   - Confirm `LICENSE` (GPL-3.0-only) and `THIRD_PARTY_NOTICES.md` remain accurate.
4. **Publish manually**
   - Once verified, edit the draft release notes on GitHub and click **Publish release**.
   - **Immutability rule:** Never silently replace already-published release assets or `latest.json` with different bytes. If a published release has a bug, publish a new patch version (e.g., `vX.Y.(Z+1)`).

## Testing an Update Between Two Versions

1. Install an older signed build (e.g., `v0.9.0`) on an isolated test profile/library.
2. Publish a newer signed release (e.g., `v0.9.1`) matching the embedded public key.
3. Open **Settings → About → Check for updates** (or relaunch with auto-check enabled).
4. Verify the update modal shows both versions and release notes, click **Update now**, and confirm notes, workspaces, PDF reading state, themes, and preferences remain intact after relaunch.

## Recovery for Failed Builds

- Because `release.yml` creates a **draft** release and uses non-canceling `concurrency` per tag, a failed build leaves no public release live.
- Fix the issue, delete the draft release on GitHub if needed, move/re-tag only if the tag was never published as a public release, and re-run the workflow.
