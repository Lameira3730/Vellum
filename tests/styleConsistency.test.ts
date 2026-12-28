import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/App.css", import.meta.url), "utf8");
const themeKit = readFileSync(new URL("../theme-template/README.md", import.meta.url), "utf8");
const resourceMenu = readFileSync(new URL("../src/ResourceTags.tsx", import.meta.url), "utf8");

test("application typography inherits the theme font and semantic size tokens", () => {
  assert.match(css, /:root\s*\{\s*font-family:\s*var\(--font-ui\)/);
  assert.match(css, /body\s*\{[^}]*font-size:\s*var\(--text-ui\)/s);
  assert.match(css, /input,\s*select,\s*textarea\s*\{\s*font-family:\s*var\(--font-ui\)/);
});

test("shared native controls remove browser blue and use themeable select indicators", () => {
  assert.match(css, /input\[type="checkbox"\],\s*input\[type="radio"\]\s*\{\s*accent-color:\s*var\(--text-primary\)/);
  assert.match(css, /select:not\(\[multiple\]\)\s*\{[^}]*appearance:\s*none/s);
  assert.match(css, /background-image:\s*linear-gradient\(45deg, transparent 50%, currentColor 50%\)/);
});

test("resource menus and notification settings use compact shared typography", () => {
  assert.match(css, /\.resource-actions-menu\s*\{[^}]*font-size:\s*var\(--text-meta\)/s);
  assert.match(css, /\.resource-actions-menu > button[^}]*min-height:\s*29px/s);
  assert.match(css, /\.notification-setting-row, \.notification-defaults label\s*\{[^}]*font-size:\s*var\(--text-ui\)/s);
});

test("community theme layers still outrank the default controls and their tokens are documented", () => {
  assert.match(css, /@layer vellum-default, community-theme, user-css-snippets/);
  assert.match(themeKit, /`--font-ui`/);
  assert.match(themeKit, /`--control-height`/);
  assert.match(themeKit, /`\.button`/);
});

test("resource menu labels share an icon column and deletion stays last and unbolded", () => {
  assert.match(css, /\.resource-actions-menu > button[^}]*grid-template-columns:\s*16px minmax\(0, 1fr\)/s);
  assert.match(css, /\.resource-actions-menu > button\.is-destructive[^}]*color:\s*var\(--text-danger, var\(--text-primary\)\)/s);
  assert.doesNotMatch(css.match(/\.resource-actions-menu > button\.is-destructive\s*\{([^}]*)\}/)?.[1] ?? "", /font-weight/);
  assert.ok(resourceMenu.indexOf("className=\"is-destructive\"") > resourceMenu.indexOf("className=\"resource-tag-picker\""));
});

test("workspace note tabs constrain the pane so CodeMirror owns vertical scrolling", () => {
  assert.match(css, /\.pane-content:has\(> \.pane-note-tab-content:not\(\[hidden\]\)\)\s*\{[^}]*overflow:\s*hidden/s);
  assert.match(css, /\.pane-note-tab-content\s*\{[^}]*min-height:\s*0[^}]*height:\s*100%[^}]*overflow:\s*hidden/s);
  assert.match(css, /\.pane-note-tab-content > \.note-editor\s*\{[^}]*min-height:\s*0[^}]*height:\s*100%/s);
});
