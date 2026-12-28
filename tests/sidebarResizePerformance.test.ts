import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/App.css", import.meta.url), "utf8");
const pdf = readFileSync(new URL("../src/PdfViewer.tsx", import.meta.url), "utf8");

test("sidebar pointer movement updates the layout variable per frame and saves state at completion", () => {
  assert.match(app, /sidebarResizeFrame\.current = window\.requestAnimationFrame/);
  assert.match(app, /style\.setProperty\("--sidebar-width", sidebarOpen \? `\$\{sidebarPendingWidth\.current\}px`/);
  assert.match(app, /if \(committed\) setSidebarWidth\(finalWidth\)/);
  assert.match(app, /save_view_preferences[\s\S]*\}, \[sidebarOpen, sidebarWidth\]\)/);
  assert.match(css, /body\.is-resizing-sidebar \.sidebar\s*\{\s*transition:\s*none;/);
});

test("PDF resize observers defer canvas layout updates until the resize gesture ends", () => {
  assert.match(pdf, /if \(document\.body\.classList\.contains\("is-resizing-layout"\)\)\s*\{\s*viewportResizePending\.current = true;/);
  assert.match(pdf, /window\.addEventListener\("vellum:layout-resize-end", finishResize\)/);
});
