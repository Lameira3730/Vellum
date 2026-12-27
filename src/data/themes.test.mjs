import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  activateTheme,
  buildUserInstalledTheme,
  isDuplicateThemeError,
  isSafeThemeCss,
  listInstalledThemes,
} from "./themes.ts";

function makeRecord(id, name, version = "1.0.0") {
  return {
    manifest: {
      formatVersion: 1,
      id,
      name,
      author: "Community Author",
      themeVersion: version,
      compatibleThemeApiVersion: "1",
      description: `${name} description`,
      stylesheet: "theme.css",
      preview: "preview.png",
      assets: ["assets/logo.png"],
      branding: { logo: "assets/logo.png", logoAlt: name },
    },
    directory: `/Users/tester/Library/Application Support/com.vellum.desktop/themes/${id}`,
    hasScheme: false,
    previewRevision: "abc123",
    stylesheetRevision: "cssrev123",
  };
}

test("listInstalledThemes discovers user themes without fetching asset:// CSS and preserves multiple IDs", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("Unexpected network/asset fetch during user theme discovery");
  };

  try {
    const themes = await listInstalledThemes({
      loadBundledThemes: async () => [],
      loadUserThemes: async () => [
        makeRecord("brushed-metal-classic", "Brushed Metal Classic", "1.0.0"),
        makeRecord("nordic-paper", "Nordic Paper", "1.2.0"),
      ],
      toAssetUrl: (path) => `asset://localhost/${encodeURIComponent(path)}`,
    });

    assert.deepEqual(
      themes.map((item) => item.id),
      ["brushed-metal-classic", "nordic-paper"],
    );
    assert.equal(themes[0]?.installed, true);
    assert.equal(themes[0]?.version, "1.0.0");
    assert.match(themes[0]?.previewUrl ?? "", /\?rev=abc123$/);
    assert.match(themes[0]?.stylesheetUrl ?? "", /\?rev=cssrev123$/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("buildUserInstalledTheme normalizes Windows paths and omits missing optional assets", () => {
  const record = makeRecord("win-theme", "Windows Theme");
  record.directory = "C:\\Users\\tester\\AppData\\Roaming\\vellum\\themes\\win-theme";
  record.manifest.preview = undefined;
  record.previewRevision = null;

  const built = buildUserInstalledTheme(record, (path) => `http://asset.localhost/${path}`);
  assert.ok(built);
  assert.equal(
    built.stylesheetUrl,
    "http://asset.localhost/C:/Users/tester/AppData/Roaming/vellum/themes/win-theme/theme.css?rev=cssrev123",
  );
  assert.equal(
    built.previewUrl,
    "http://asset.localhost/C:/Users/tester/AppData/Roaming/vellum/themes/win-theme/assets/logo.png",
  );
});

test("isSafeThemeCss ignores comments while blocking unsafe directives", () => {
  assert.equal(
    isSafeThemeCss("/* Inspired by https://example.com and @import */\n:root { --bg: #fff; }", []),
    true,
  );
  assert.equal(isSafeThemeCss("@import url(https://example.com/a.css);", []), false);
  assert.equal(isSafeThemeCss(".x { background: url(assets/undeclared.png); }", []), false);
});

test("isDuplicateThemeError recognizes backend duplicate theme ID errors", () => {
  assert.equal(
    isDuplicateThemeError("A theme with this ID is already installed. Confirm replacement first."),
    true,
  );
  assert.equal(isDuplicateThemeError(new Error("Theme package is invalid.")), false);
});

test("App.css is wrapped in @layer vellum-default so community themes override default selectors", () => {
  const appCss = fs.readFileSync(path.resolve("src/App.css"), "utf8");
  assert.match(appCss, /^@layer vellum-default,\s*community-theme,\s*user-css-snippets;\s*\n@layer vellum-default\s*\{/);
  assert.match(appCss, /\}\s*$/);
});

test("activateTheme keeps user CSS snippets after the active community theme stylesheet", async () => {
  const headChildren = [];
  const styleValues = new Map();
  const root = {
    style: {
      setProperty: (key, value) => styleValues.set(key, value),
      removeProperty: (key) => styleValues.delete(key),
    },
    dataset: {},
  };
  const snippetsEl = {
    id: "vellum-user-css-snippets",
    remove() {
      const idx = headChildren.indexOf(this);
      if (idx >= 0) headChildren.splice(idx, 1);
    },
  };
  headChildren.push(snippetsEl);

  const originalDocument = globalThis.document;
  globalThis.document = {
    baseURI: "http://localhost/",
    documentElement: root,
    getElementById: (id) => headChildren.find((el) => el.id === id) ?? null,
    createElement: () => ({
      id: "",
      rel: "",
      href: "",
      onload: null,
      onerror: null,
      remove() {
        const idx = headChildren.indexOf(this);
        if (idx >= 0) headChildren.splice(idx, 1);
      },
    }),
    head: {
      append: (el) => {
        const idx = headChildren.indexOf(el);
        if (idx >= 0) headChildren.splice(idx, 1);
        headChildren.push(el);
        if (typeof el.onload === "function") queueMicrotask(() => el.onload());
      },
    },
  };

  try {
    const theme = buildUserInstalledTheme(
      makeRecord("brushed-metal-classic", "Brushed Metal Classic", "2.5.0"),
      (p) => `asset://localhost/${p}`,
    );
    assert.ok(theme);
    await activateTheme(theme);
    assert.deepEqual(
      headChildren.map((el) => el.id),
      ["community-theme-stylesheet", "vellum-user-css-snippets"],
    );
    assert.equal(root.dataset.communityTheme, "brushed-metal-classic");
  } finally {
    globalThis.document = originalDocument;
  }
});
