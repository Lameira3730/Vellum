import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { rewriteCssUrls, stripCssImportant, wrapInCascadeLayer } from "../src/data/cssCascade.ts";
import { generateParameterOverrideCss, type ConfigurableManifest } from "../src/data/snippetConfig.ts";
import { buildUserCssSnippetsStylesheet, normalizeUserCssSnippetsPreferences } from "../src/data/userCssSnippets.ts";

const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function runChromeAssertions(html: string): Record<string, unknown> {
  const output = execFileSync(
    CHROME_PATH,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--virtual-time-budget=1000",
      "--dump-dom",
      `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
    ],
    { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 },
  );
  const match = /<pre id="result">([\s\S]*?)<\/pre>/.exec(output);
  assert.ok(match, `Chrome did not produce #result in DOM:\n${output.slice(0, 500)}`);
  return JSON.parse(match[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"));
}

test("computed CSS cascade in headless Chrome enforces default < theme < snippet (even with theme !important and higher specificity)", { skip: !fs.existsSync(CHROME_PATH) }, () => {
  const appCss = fs.readFileSync(path.resolve("src/App.css"), "utf8");

  const themeCssRaw = `
    :root[data-theme="light"] { --surface-selected: #c1d9ee; }
    :root[data-theme="dark"] { --surface-selected: #304f70; }
    .sidebar .nav-row.is-active {
      background: rgb(255, 0, 0) !important;
      border-radius: 6px !important;
      padding-left: 14px !important;
    }
    .setting-group { padding: 24px !important; }
  `;
  const normalizedTheme = wrapInCascadeLayer(
    "community-theme",
    rewriteCssUrls(stripCssImportant(themeCssRaw), (p) => `asset://localhost/${p}`),
  );

  const aquaManifest: ConfigurableManifest = {
    formatVersion: 1,
    id: "aqua-customizer",
    name: "Aqua Customizer",
    author: "Test",
    version: "1.0.0",
    stylesheet: "snippet.css",
    parameters: [
      { id: "aqua-color", type: "color", cssVar: "--vc-aqua-color", label: "Color", default: "#216ac1" },
      { id: "aqua-radius", type: "range", cssVar: "--vc-aqua-radius", label: "Radius", default: 6, min: 0, max: 20, step: 1, unit: "px" },
    ],
  };

  const snippetA = `
    :root { --vc-aqua-color: #216ac1; --vc-aqua-radius: 6px; }
    .nav-row.is-active {
      background: var(--vc-aqua-color);
      border-radius: var(--vc-aqua-radius);
    }
  `;
  const snippetB = `
    .nav-row.is-active { padding-left: 22px; }
  `;

  const prefs = normalizeUserCssSnippetsPreferences({
    version: 1,
    items: [
      { id: "aqua.velsnippet", enabled: true, order: 0, values: { "aqua-color": "#00aa44", "aqua-radius": 15 } },
      { id: "spacing.css", enabled: true, order: 1 },
    ],
  });
  const snippetCss = buildUserCssSnippetsStylesheet(
    [
      { id: "aqua.velsnippet", fileName: "aqua.velsnippet", kind: "velsnippet", manifest: aquaManifest },
      { id: "spacing.css", fileName: "spacing.css", kind: "css" },
    ],
    prefs,
    new Map([
      ["aqua.velsnippet", snippetA],
      ["spacing.css", snippetB],
    ]),
  );

  const html = `<!doctype html>
  <html data-theme="light">
  <head>
    <style id="vellum-default-css">${appCss}</style>
    <style id="community-theme-stylesheet">${normalizedTheme}</style>
    <style id="vellum-user-css-snippets">${snippetCss}</style>
  </head>
  <body>
    <aside class="sidebar"><button class="nav-row is-active">Home</button></aside>
    <section class="setting-group appearance-color-mode"></section>
    <pre id="result"></pre>
    <script>
      const nav = document.querySelector(".nav-row.is-active");
      const setting = document.querySelector(".setting-group");
      const snap = (el) => {
        const cs = getComputedStyle(el);
        return {
          backgroundColor: cs.backgroundColor,
          borderTopLeftRadius: cs.borderTopLeftRadius,
          paddingLeft: cs.paddingLeft,
          paddingTop: cs.paddingTop,
        };
      };
      const lightNav = snap(nav);
      const lightSetting = snap(setting);
      const lightVar = getComputedStyle(document.documentElement).getPropertyValue("--vc-aqua-color").trim();

      document.documentElement.dataset.theme = "dark";
      const darkNav = snap(nav);
      const darkVar = getComputedStyle(document.documentElement).getPropertyValue("--vc-aqua-color").trim();

      // Switch theme while keeping snippets
      document.getElementById("community-theme-stylesheet").textContent = ${JSON.stringify(
        wrapInCascadeLayer("community-theme", stripCssImportant(".setting-group { padding: 30px !important; }"))
      )};
      const switchedSetting = snap(setting);
      const switchedNav = snap(nav);

      // Simulate Cancel restoring previous snippet overrides
      document.getElementById("vellum-user-css-snippets").textContent = ${JSON.stringify(
        buildUserCssSnippetsStylesheet(
          [{ id: "aqua.velsnippet", fileName: "aqua.velsnippet", kind: "velsnippet", manifest: aquaManifest }],
          normalizeUserCssSnippetsPreferences({
            version: 1,
            items: [{ id: "aqua.velsnippet", enabled: true, order: 0, values: { "aqua-color": "#112233", "aqua-radius": 9 } }],
          }),
          new Map([["aqua.velsnippet", snippetA]]),
        )
      )};
      const canceledNav = snap(nav);

      document.getElementById("result").textContent = JSON.stringify({
        lightBg: lightNav.backgroundColor,
        lightRadius: lightNav.borderTopLeftRadius,
        lightPaddingLeft: lightNav.paddingLeft,
        lightSettingPaddingTop: lightSetting.paddingTop,
        lightVar,
        darkBg: darkNav.backgroundColor,
        darkRadius: darkNav.borderTopLeftRadius,
        darkVar,
        switchedSettingPaddingTop: switchedSetting.paddingTop,
        switchedNavRadius: switchedNav.borderTopLeftRadius,
        canceledBg: canceledNav.backgroundColor,
        canceledRadius: canceledNav.borderTopLeftRadius,
      });
    </script>
  </body>
  </html>`;

  const result = runChromeAssertions(html);
  // Snippet (0,2,0) without !important beats theme .sidebar .nav-row.is-active (0,3,0) with stripped !important
  assert.equal(result.lightBg, "rgb(0, 170, 68)");
  assert.equal(result.lightRadius, "15px");
  // Snippet B (later in order) overrides theme padding-left: 14px !important
  assert.equal(result.lightPaddingLeft, "22px");
  // Theme overrides App.css .setting-group.appearance-color-mode (0,2,0) even with .setting-group (0,1,0)
  assert.equal(result.lightSettingPaddingTop, "24px");
  assert.equal(result.lightVar, "#00aa44");
  // Light -> Dark switch preserves snippet overrides
  assert.equal(result.darkBg, "rgb(0, 170, 68)");
  assert.equal(result.darkRadius, "15px");
  assert.equal(result.darkVar, "#00aa44");
  // Theme switch updates theme properties while preserving snippet overrides
  assert.equal(result.switchedSettingPaddingTop, "30px");
  assert.equal(result.switchedNavRadius, "15px");
  // Cancel / value update restores previous values
  assert.equal(result.canceledBg, "rgb(17, 34, 51)");
  assert.equal(result.canceledRadius, "9px");
});
