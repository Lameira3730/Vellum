import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/OverlayPortal.tsx", import.meta.url), "utf8");
const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/App.css", import.meta.url), "utf8");

test("Settings and secondary dialogs share body portals and a topmost-only stack", () => {
  assert.match(source, /createPortal\([\s\S]*document\.body/);
  assert.match(source, /overlayStack\[overlayStack\.length - 1\]/);
  assert.match(source, /event\.stopImmediatePropagation\(\)/);
  assert.match(source, /previousFocus\.current\.focus\(\)/);
  assert.match(app, /function SettingsModal[\s\S]*?<OverlayPortal className="settings-overlay-backdrop"/);
  assert.match(app, /function Modal\([\s\S]*?<OverlayPortal className="modal-backdrop"/);
});

test("modal layers use semantic theme surfaces and no per-dialog z-index escalation", () => {
  assert.match(css, /\.modal-backdrop\s*\{[^}]*z-index:\s*var\(--vellum-overlay-layer, 70\)/s);
  assert.match(css, /\.settings-overlay-backdrop\s*\{[^}]*z-index:\s*var\(--vellum-overlay-layer, 60\)/s);
  assert.doesNotMatch(css, /\.modal-backdrop:has\(\.dialog\)/);
  assert.match(css, /\.settings-overlay-backdrop\s*\{[^}]*background:\s*var\(--settings-backdrop\)/s);
});
