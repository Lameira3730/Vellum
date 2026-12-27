import { test } from "node:test";
import { strict as assert } from "node:assert";
import { DEFAULT_EDITOR_PREFERENCES, normalizeEditorPreferences } from "../src/data/editorPreferences.ts";

test("editor preferences use theme defaults until explicitly overridden", () => {
  assert.deepEqual(normalizeEditorPreferences(null), DEFAULT_EDITOR_PREFERENCES);
  assert.deepEqual(normalizeEditorPreferences({ fontFamily: "Georgia", fontSize: 18, contentWidth: "full", defaultMode: "reading", showBacklinks: false }), {
    ...DEFAULT_EDITOR_PREFERENCES, fontFamily: "Georgia", fontSize: 18, contentWidth: "full", defaultMode: "reading", showBacklinks: false,
  });
});

test("invalid persisted editor values cannot escape supported ranges", () => {
  const value = normalizeEditorPreferences({ fontFamily: "bad; background:url(x)", fontSize: 999, lineHeight: -2, paragraphSpacing: -8, contentWidth: 5, defaultMode: "other" as "live" });
  assert.equal(value.fontFamily, null);
  assert.equal(value.fontSize, 32);
  assert.equal(value.lineHeight, 1.2);
  assert.equal(value.paragraphSpacing, 0);
  assert.equal(value.contentWidth, 360);
  assert.equal(value.defaultMode, "live");
});
