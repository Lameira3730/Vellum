import test from "node:test";
import assert from "node:assert/strict";
import { verifyLatestManifest } from "../scripts/release/verify-latest-manifest.mjs";

const tag = "v0.9.2";
const platformAssets = {
  "darwin-aarch64": "vellum_0.9.2_aarch64.app.tar.gz",
  "darwin-x86_64": "vellum_0.9.2_x86_64.app.tar.gz",
  "windows-x86_64": "vellum_0.9.2_x64-setup.nsis.zip",
  "windows-i686": "vellum_0.9.2_x86-setup.nsis.zip",
};
const packageAssets = [
  "Vellum_0.9.2_aarch64.dmg",
  "Vellum_0.9.2_x86_64.dmg",
  "Vellum_0.9.2_x64-setup.exe",
  "Vellum_0.9.2_x86-setup.exe",
  "Vellum-v0.9.2-windows-x64.zip",
  "Vellum-v0.9.2-windows-x86.zip",
];
const validManifest = () => ({
  version: "0.9.2",
  platforms: Object.fromEntries(Object.entries(platformAssets).map(([target, filename]) => [target, {
    signature: "valid-signature-placeholder",
    url: `https://github.com/Lameira3730/vellum/releases/download/${tag}/${filename}`,
  }])),
});

test("accepts case differences in only the GitHub owner and repository path", () => {
  const manifest = validManifest();
  for (const entry of Object.values(manifest.platforms)) {
    entry.url = entry.url.replace("Lameira3730/vellum", "lameira3730/VELLUM");
  }
  assert.deepEqual(verifyLatestManifest(manifest, tag, [...Object.values(platformAssets), ...packageAssets]), []);
});

test("rejects changed host, tag, filename, and empty signatures", () => {
  const manifest = validManifest();
  manifest.platforms["darwin-aarch64"].url = manifest.platforms["darwin-aarch64"].url.replace("github.com", "github.example");
  manifest.platforms["darwin-x86_64"].url = manifest.platforms["darwin-x86_64"].url.replace("v0.9.2", "V0.9.2");
  manifest.platforms["windows-x86_64"].url = manifest.platforms["windows-x86_64"].url.replace("x64-setup", "x64-renamed");
  manifest.platforms["windows-i686"].signature = "  ";
  const errors = verifyLatestManifest(manifest, tag, [...Object.values(platformAssets), ...packageAssets]);
  assert.ok(errors.some((error) => error.includes("host or transport")));
  assert.ok(errors.some((error) => error.includes("release URL path")));
  assert.ok(errors.some((error) => error.includes("missing from the GitHub Release")));
  assert.ok(errors.some((error) => error.includes("signature")));
});

test("requires all target updater assets and desktop package formats", () => {
  const assets = [...Object.values(platformAssets), ...packageAssets].filter((name) => !name.includes("x86_64") && !name.includes("x86-setup") && !name.includes("windows-x86.zip"));
  const errors = verifyLatestManifest(validManifest(), tag, assets);
  assert.ok(errors.some((error) => error.includes("macOS Intel DMG")));
  assert.ok(errors.some((error) => error.includes("windows-i686")));
  assert.ok(errors.some((error) => error.includes("Windows x86 NSIS installer")));
  assert.ok(errors.some((error) => error.includes("Windows x86 installer ZIP")));
});
