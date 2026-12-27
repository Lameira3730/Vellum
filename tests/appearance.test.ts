import test from "node:test";
import assert from "node:assert/strict";
import { maximumWallpaperBlurLevel, nativeBackdropBlurLevel, normalizeAppearance } from "../src/data/appearance.ts";

test("appearance settings clamp opacity and wallpaper blur to the supported range", () => {
  const mac = normalizeAppearance({ material: "translucent", blurLevel: 5, opacity: 1.4 }, "macos");
  assert.equal(mac.material, "translucent");
  assert.equal(mac.blurLevel, 5);
  assert.equal(mac.opacity, 1);
  const windows = normalizeAppearance({ blurLevel: 3, opacity: -1 }, "windows");
  assert.equal(windows.blurLevel, 3);
  assert.equal(windows.opacity, 0);
  assert.equal(normalizeAppearance({ blurLevel: 99 }, "macos").blurLevel, 20);
  assert.equal(normalizeAppearance({ blurLevel: -2 }, "windows").blurLevel, 0);
});

test("wallpaper blur remains independent from native material presets and unsupported platforms", () => {
  assert.equal(maximumWallpaperBlurLevel("macos"), 20);
  assert.equal(maximumWallpaperBlurLevel("windows"), 20);
  assert.equal(maximumWallpaperBlurLevel("other"), 20);
  assert.equal(nativeBackdropBlurLevel(5), 1);
  assert.equal(nativeBackdropBlurLevel(10), 7);
  assert.equal(nativeBackdropBlurLevel(20), 14);
  assert.equal(normalizeAppearance({ nativeMaterial: "hud" }, "macos").blurLevel, 3);
  const unsupported = normalizeAppearance({ material: "translucent", blurLevel: 1 }, "other");
  assert.equal(unsupported.material, "solid");
  assert.equal(unsupported.blurLevel, 1);
});
