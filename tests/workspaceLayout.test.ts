import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { workspaceSplitChildFlex } from "../src/workspaceHistory.ts";

const css = readFileSync(new URL("../src/App.css", import.meta.url), "utf8");
const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
}

function mediaBlock(query: string): string {
  const start = css.indexOf(query);
  assert.notEqual(start, -1, `Missing ${query}`);
  const open = css.indexOf("{", start);
  let depth = 1;
  for (let index = open + 1; index < css.length; index += 1) {
    if (css[index] === "{") depth += 1;
    if (css[index] === "}" && --depth === 0) return css.slice(open + 1, index);
  }
  assert.fail(`Unclosed ${query}`);
}

test("expanded and collapsed sidebar widths stay in the shell flex layout at every window width", () => {
  assert.match(css, /\.app-shell\s*\{[^}]*display:\s*flex/s);
  assert.match(css, /\.sidebar\s*\{[^}]*flex:\s*0 0 var\(--sidebar-width\)/s);
  assert.match(css, /\.main-workspace\s*\{[^}]*flex:\s*1[^}]*min-width:\s*0/s);
  assert.match(app, /--sidebar-width"\s*:\s*sidebarOpen\s*\?\s*sidebarWidth\s*\+\s*"px"\s*:\s*"0px"/);

  const narrowWidthRules = mediaBlock("@media (max-width: 760px)");
  assert.doesNotMatch(narrowWidthRules, /\.sidebar\s*\{/);
});

test("workspace and viewer descendants can shrink inside the sidebar-bounded content area", () => {
  assert.match(rule(".content-area"), /min-width:\s*0/);
  assert.match(rule(".workspace-page"), /min-width:\s*0/);
  assert.match(rule(".workspace-split"), /min-width:\s*0/);
  assert.match(rule(".workspace-split-child"), /min-width:\s*0/);
  assert.match(rule(".workspace-pane"), /min-width:\s*0/);
  assert.match(rule(".pane-content"), /min-width:\s*0/);
  assert.match(rule(".pdf-viewer"), /min-width:\s*0/);
});

test("maximized split paths fill each ancestor while preserving the original ratios for restore", () => {
  assert.equal(workspaceSplitChildFlex(0.35, true, true), "1 1 0");
  assert.equal(workspaceSplitChildFlex(0.65, false, true), "0.65 1 0");
  assert.equal(workspaceSplitChildFlex(0.35, true, false), "0.35 1 0");
  assert.equal(workspaceSplitChildFlex(0.65, true, false), "0.65 1 0");
  assert.match(readFileSync(new URL("../src/Workspace.tsx", import.meta.url), "utf8"), /workspaceSplitChildFlex\(ratio, firstVisible, Boolean\(maximizedPaneId\)\)/);
  assert.match(readFileSync(new URL("../src/Workspace.tsx", import.meta.url), "utf8"), /workspaceSplitChildFlex\(1 - ratio, secondVisible, Boolean\(maximizedPaneId\)\)/);
  assert.match(css, /\.workspace-split-child\.is-hidden,[\s\S]*?\.workspace-divider\.is-hidden\s*\{\s*display:\s*none;/);
});
