#!/usr/bin/env node
import { readFileSync } from "node:fs";

const [manifestPath, tagName, assetsJsonPath] = process.argv.slice(2);
if (!manifestPath || !tagName || !assetsJsonPath) {
  console.error("Usage: verify-latest-manifest.mjs <latest.json> <vX.Y.Z> <release-assets.json>");
  process.exit(1);
}

const expectedVersion = tagName.replace(/^v/, "");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const releaseAssets = new Set(JSON.parse(readFileSync(assetsJsonPath, "utf8")).map((item) => item.name));

const errors = [];
if (manifest.version !== expectedVersion && manifest.version !== tagName) {
  errors.push(`manifest.version is "${manifest.version}", expected "${expectedVersion}".`);
}

const requiredTargets = ["darwin-aarch64", "darwin-x86_64", "windows-x86_64", "windows-i686"];
const expectedPrefix = `https://github.com/Lameira3730/vellum/releases/download/${tagName}/`;

for (const target of requiredTargets) {
  const entry = manifest.platforms?.[target];
  if (!entry) {
    errors.push(`Missing platform entry "${target}" in latest.json.`);
    continue;
  }
  if (typeof entry.signature !== "string" || entry.signature.trim().length === 0) {
    errors.push(`Missing or empty signature for "${target}".`);
  }
  if (typeof entry.url !== "string" || !entry.url.startsWith(expectedPrefix)) {
    errors.push(`Invalid URL for "${target}": "${entry.url}" (expected prefix "${expectedPrefix}").`);
    continue;
  }
  const assetName = decodeURIComponent(entry.url.slice(expectedPrefix.length));
  if (!releaseAssets.has(assetName)) {
    errors.push(`Asset "${assetName}" referenced by "${target}" is missing from the GitHub Release.`);
  }
}

if (errors.length > 0) {
  console.error("latest.json verification failed:");
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log(`Verified latest.json for ${tagName}: ${requiredTargets.join(", ")}.`);
