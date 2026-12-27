import assert from "node:assert/strict";
import test from "node:test";
import {
  generateParameterOverrideCss,
  resolveEffectiveParameterValues,
  validateParameterValue,
  type ConfigurableManifest,
} from "../src/data/snippetConfig.ts";
import {
  applyUserCssSnippets,
  buildUserCssSnippetsStylesheet,
  normalizeUserCssSnippetsPreferences,
  type UserCssSnippet,
} from "../src/data/userCssSnippets.ts";

const sampleManifest: ConfigurableManifest = {
  formatVersion: 1,
  id: "workspace-polish",
  name: "Workspace Polish",
  author: "Vellum Community",
  version: "1.0.0",
  stylesheet: "snippet.css",
  parameters: [
    {
      id: "accent",
      type: "color",
      cssVar: "--aqua-accent",
      label: "Accent",
      default: "#216ac1",
    },
    {
      id: "radius",
      type: "range",
      cssVar: "--dashboard-widget-radius",
      label: "Radius",
      default: 7,
      min: 0,
      max: 20,
      step: 1,
      unit: "px",
    },
    {
      id: "compact",
      type: "boolean",
      cssVar: "--compact-mode",
      label: "Compact",
      default: false,
      trueValue: "1",
      falseValue: "0",
    },
    {
      id: "shadow",
      type: "select",
      cssVar: "--widget-shadow",
      label: "Shadow",
      default: "none",
      options: [
        { value: "none", label: "None" },
        { value: "0 2px 6px rgb(0 0 0 / 8%)", label: "Balanced" },
      ],
    },
    {
      id: "font",
      type: "text",
      cssVar: "--font-ui",
      label: "Font",
      default: "Inter",
      maxLength: 80,
    },
  ],
};

test("validateParameterValue rejects malicious CSS injections and out-of-range values", () => {
  assert.equal(validateParameterValue(sampleManifest.parameters[0], "#3a8").ok, true);
  assert.equal(validateParameterValue(sampleManifest.parameters[0], "#123; } body { color: red").ok, false);
  assert.equal(validateParameterValue(sampleManifest.parameters[1], 25).ok, false);
  assert.equal(validateParameterValue(sampleManifest.parameters[3], "0 0 0 red").ok, false);
  assert.equal(validateParameterValue(sampleManifest.parameters[4], "url(https://evil.test/x.png)").ok, false);
  assert.equal(validateParameterValue(sampleManifest.parameters[4], "Inter; @import url(a)").ok, false);
});

test("resolveEffectiveParameterValues preserves compatible overrides and drops removed or invalid ones", () => {
  const resolved = resolveEffectiveParameterValues(sampleManifest, {
    accent: "#ff5500",
    radius: 999, // invalid after schema update -> falls back to 7
    removedParam: "legacy",
  });
  assert.deepEqual(resolved, {
    accent: "#ff5500",
    radius: 7,
    compact: false,
    shadow: "none",
    font: "Inter",
  });
});

test("normalizeUserCssSnippetsPreferences persists valid values and strips unsafe values", () => {
  const normalized = normalizeUserCssSnippetsPreferences({
    version: 1,
    items: [
      {
        id: "workspace-polish.velsnippet",
        enabled: true,
        order: 0,
        values: {
          accent: "#336699",
          radius: 12,
          badInject: "x; } body { display: none",
        },
      },
    ],
  });
  assert.deepEqual(normalized.items[0]?.values, {
    accent: "#336699",
    radius: 12,
  });
});

test("buildUserCssSnippetsStylesheet omits disabled snippets and orders enabled snippets predictably", () => {
  const snippets: UserCssSnippet[] = [
    { id: "base.css", fileName: "base.css", kind: "css" },
    { id: "workspace-polish.velsnippet", fileName: "workspace-polish.velsnippet", kind: "velsnippet", manifest: sampleManifest },
  ];
  const contents = new Map<string, string>([
    ["base.css", ".a { color: red; }"],
    ["workspace-polish.velsnippet", ".dashboard-widget { border-radius: var(--dashboard-widget-radius); }"],
  ]);

  const disabledPrefs = normalizeUserCssSnippetsPreferences({
    version: 1,
    items: [
      { id: "base.css", enabled: true, order: 0 },
      { id: "workspace-polish.velsnippet", enabled: false, order: 1, values: { radius: 16 } },
    ],
  });
  const disabledCss = buildUserCssSnippetsStylesheet(snippets, disabledPrefs, contents);
  assert.ok(disabledCss.includes(".a { color: red; }"));
  assert.ok(!disabledCss.includes("--dashboard-widget-radius"));

  const enabledPrefs = normalizeUserCssSnippetsPreferences({
    version: 1,
    items: [
      { id: "base.css", enabled: true, order: 0 },
      { id: "workspace-polish.velsnippet", enabled: true, order: 1, values: { radius: 16, accent: "#ABC" } },
    ],
  });
  const enabledCss = buildUserCssSnippetsStylesheet(snippets, enabledPrefs, contents);
  assert.ok(enabledCss.includes(".a { color: red; }"));
  assert.ok(enabledCss.includes("--dashboard-widget-radius: 16px;"));
  assert.ok(enabledCss.includes("--aqua-accent: #aabbcc;"));
  assert.ok(
    enabledCss.indexOf(".dashboard-widget") < enabledCss.indexOf("--dashboard-widget-radius: 16px;"),
  );
});

test("applyUserCssSnippets updates the DOM style element without rewriting files", async () => {
  const elements: Array<{ id: string; textContent: string; dataset: Record<string, string> }> = [];
  const originalDocument = globalThis.document;
  globalThis.document = {
    getElementById: (id: string) => elements.find((el) => el.id === id) ?? null,
    createElement: () => ({ id: "", textContent: "", dataset: {} }),
    head: {
      append: (el: { id: string; textContent: string; dataset: Record<string, string> }) => {
        if (!elements.includes(el)) elements.push(el);
      },
    },
  } as unknown as Document;

  try {
    const snippets: UserCssSnippet[] = [
      { id: "workspace-polish.velsnippet", fileName: "workspace-polish.velsnippet", kind: "velsnippet", manifest: sampleManifest },
    ];
    const prefs = normalizeUserCssSnippetsPreferences({
      version: 1,
      items: [{ id: "workspace-polish.velsnippet", enabled: true, order: 0, values: { radius: 14 } }],
    });
    await applyUserCssSnippets(snippets, prefs, async () => ".dashboard-widget { border-radius: var(--dashboard-widget-radius); }");
    assert.equal(elements.length, 1);
    assert.ok(elements[0].textContent.includes(":root, :root[data-theme] {"));
    assert.ok(elements[0].textContent.includes("--dashboard-widget-radius: 14px;"));
    assert.ok(generateParameterOverrideCss(sampleManifest, { radius: 14 }).includes("14px"));

    // Updating values immediately updates the active <style> element.
    const updatedPrefs = normalizeUserCssSnippetsPreferences({
      version: 1,
      items: [{ id: "workspace-polish.velsnippet", enabled: true, order: 0, values: { radius: 4, accent: "#123456" } }],
    });
    await applyUserCssSnippets(snippets, updatedPrefs, async () => ".dashboard-widget { border-radius: var(--dashboard-widget-radius); }");
    assert.ok(elements[0].textContent.includes("--dashboard-widget-radius: 4px;"));
    assert.ok(elements[0].textContent.includes("--aqua-accent: #123456;"));

    // Disabling the snippet removes both its CSS and its parameter overrides.
    const disabledPrefs = normalizeUserCssSnippetsPreferences({
      version: 1,
      items: [{ id: "workspace-polish.velsnippet", enabled: false, order: 0, values: { radius: 4 } }],
    });
    await applyUserCssSnippets(snippets, disabledPrefs, async () => ".dashboard-widget { border-radius: var(--dashboard-widget-radius); }");
    assert.equal(elements[0].textContent, "");
  } finally {
    globalThis.document = originalDocument;
  }
});
