#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";

const rawTag = process.argv[2] ?? "";
const match = /^v(\d+\.\d+\.\d+)$/.exec(rawTag);
if (!match) {
  console.error(`Invalid release tag "${rawTag}". Expected format vX.Y.Z (SemVer).`);
  process.exit(1);
}
const expected = match[1];
const root = process.cwd();

const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
const tauriConf = JSON.parse(readFileSync(path.join(root, "src-tauri/tauri.conf.json"), "utf8"));
const cargoToml = readFileSync(path.join(root, "src-tauri/Cargo.toml"), "utf8");
const cargoLock = readFileSync(path.join(root, "src-tauri/Cargo.lock"), "utf8");

const cargoVersionMatch = /^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m.exec(cargoToml);
const cargoLockMatch = /^\[\[package\]\]\s*\nname\s*=\s*"vellum"\s*\nversion\s*=\s*"([^"]+)"/m.exec(cargoLock);

const checks = [
  ["package.json", pkg.version],
  ["package-lock.json (version)", lock.version],
  ["package-lock.json (packages[''])", lock.packages?.[""]?.version],
  ["src-tauri/Cargo.toml", cargoVersionMatch?.[1]],
  ["src-tauri/Cargo.lock (vellum)", cargoLockMatch?.[1]],
  ["src-tauri/tauri.conf.json", tauriConf.version],
];

const mismatches = checks.filter(([, actual]) => actual !== expected);
if (mismatches.length > 0) {
  console.error(`Version mismatch for tag ${rawTag} (expected ${expected}):`);
  for (const [label, actual] of mismatches) {
    console.error(`  - ${label}: found "${actual ?? "<missing>"}"`);
  }
  process.exit(1);
}

console.log(`All version metadata matches release tag ${rawTag} (${expected}).`);
