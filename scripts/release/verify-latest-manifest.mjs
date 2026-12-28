#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const repository = "Lameira3730/vellum";
const requiredTargets = ["darwin-aarch64", "darwin-x86_64", "windows-x86_64", "windows-i686"];

export function verifyLatestManifest(manifest, tagName, releaseAssetNames) {
  const expectedVersion = tagName.replace(/^v/, "");
  const releaseAssets = new Set(releaseAssetNames);
  const errors = [];
  if (manifest.version !== expectedVersion && manifest.version !== tagName) {
    errors.push(`manifest.version is "${manifest.version}", expected "${expectedVersion}".`);
  }

  for (const target of requiredTargets) {
    const entry = manifest.platforms?.[target];
    if (!entry) {
      errors.push(`Missing platform entry "${target}" in latest.json.`);
      continue;
    }
    if (typeof entry.signature !== "string" || entry.signature.trim().length === 0) {
      errors.push(`Missing or empty signature for "${target}".`);
    }
    if (typeof entry.url !== "string") {
      errors.push(`Invalid URL for "${target}": "${entry.url}".`);
      continue;
    }

    let url;
    try { url = new URL(entry.url); }
    catch {
      errors.push(`Invalid URL for "${target}": "${entry.url}".`);
      continue;
    }
    if (url.protocol !== "https:" || url.hostname !== "github.com" || url.port || url.username || url.password || url.search || url.hash) {
      errors.push(`Invalid URL host or transport for "${target}": "${entry.url}".`);
      continue;
    }

    const segments = url.pathname.split("/");
    const [, actualOwner, actualRepository, releases, download, actualTag, encodedAsset, ...extra] = segments;
    const [expectedOwner, expectedRepository] = repository.split("/");
    if (
      actualOwner?.toLowerCase() !== expectedOwner.toLowerCase()
      || actualRepository?.toLowerCase() !== expectedRepository.toLowerCase()
      || releases !== "releases"
      || download !== "download"
      || actualTag !== tagName
      || !encodedAsset
      || extra.length !== 0
    ) {
      errors.push(`Invalid release URL path for "${target}": "${entry.url}".`);
      continue;
    }

    let assetName;
    try { assetName = decodeURIComponent(encodedAsset); }
    catch {
      errors.push(`Invalid encoded asset filename for "${target}": "${entry.url}".`);
      continue;
    }
    if (!assetName || assetName === "." || assetName === ".." || /[\\/\0]/.test(assetName)) {
      errors.push(`Invalid asset filename for "${target}": "${assetName}".`);
      continue;
    }
    if (!releaseAssets.has(assetName)) {
      errors.push(`Asset "${assetName}" referenced by "${target}" is missing from the GitHub Release.`);
    }
  }

  const has = (pattern) => [...releaseAssets].some((name) => pattern.test(name));
  if (!has(/\.dmg$/i) || !has(/(?:aarch64|arm64).*\.dmg$/i)) errors.push("Missing macOS Apple Silicon DMG.");
  if (!has(/(?:x86_64|x64).*\.dmg$/i)) errors.push("Missing macOS Intel DMG.");
  if (!has(/(?:x64|x86_64|amd64).*\.exe$/i)) errors.push("Missing Windows x64 NSIS installer.");
  if (!has(/(?:^|[-_])(?:i686|x86(?!_64))(?:[-_.].*)?\.exe$/i)) errors.push("Missing Windows x86 NSIS installer.");
  if (!releaseAssets.has(`Vellum-${tagName}-windows-x64.zip`)) errors.push("Missing Windows x64 installer ZIP.");
  if (!releaseAssets.has(`Vellum-${tagName}-windows-x86.zip`)) errors.push("Missing Windows x86 installer ZIP.");
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [manifestPath, tagName, assetsJsonPath] = process.argv.slice(2);
  if (!manifestPath || !tagName || !assetsJsonPath) {
    console.error("Usage: verify-latest-manifest.mjs <latest.json> <vX.Y.Z> <release-assets.json>");
    process.exit(1);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const assets = JSON.parse(readFileSync(assetsJsonPath, "utf8")).map((item) => item.name);
  const errors = verifyLatestManifest(manifest, tagName, assets);
  if (errors.length > 0) {
    console.error("latest.json verification failed:");
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }
  console.log(`Verified latest.json and release packages for ${tagName}: ${requiredTargets.join(", ")}.`);
}
