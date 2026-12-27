import assert from "node:assert/strict";
import test from "node:test";

// A minimal DOM exercises activation, rather than duplicating its CSS decisions.
const values = new Map<string, string>();
const elements: Array<any> = [];
const style = { setProperty: (key: string, value: string) => values.set(key, value), removeProperty: (key: string) => values.delete(key) };
const root = { style, dataset: {} as Record<string, string> };
(globalThis as any).document = {
  baseURI: "http://localhost/",
  documentElement: root,
  getElementById: (id: string) => elements.find((element) => element.id === id) ?? null,
  createElement: () => ({ id: "", rel: "", href: "", onload: null as (() => void) | null, onerror: null, remove() { const index = elements.indexOf(this); if (index >= 0) elements.splice(index, 1); } }),
  head: { append: (element: any) => { elements.push(element); queueMicrotask(() => element.onload?.()); } },
};
const { activateTheme } = await import("../src/data/themes.ts");
const theme = (image: string | null, layout = {}) => ({ id: "test", name: "Test", version: "1", description: "", previewUrl: "", logoUrl: null, backgroundImageUrl: image, logoAlt: "", appearanceDefaults: {}, stylesheetUrl: "asset://localhost/theme.css", installed: true, hasScheme: false, colorModes: ["light"] as Array<"light" | "dark" | "system">, layout });

test("manifest wallpaper and layout are applied and cleared on theme switch", async () => {
  await activateTheme(theme("asset://localhost/theme%20folder/wall.png", { wallpaper: { positionX: 100, positionY: 57, size: "contain", repeat: "no-repeat" } }));
  assert.equal(values.get("--app-background-image"), 'url("asset://localhost/theme%20folder/wall.png")');
  assert.equal(values.get("--theme-wallpaper-position-x"), "100%");
  assert.equal(values.get("--theme-wallpaper-size"), "contain");
  await activateTheme(theme(null));
  assert.equal(values.has("--app-background-image"), false);
  assert.equal(values.has("--theme-wallpaper-size"), false);
  await activateTheme(null);
  assert.equal(root.dataset.communityTheme, undefined);
});
