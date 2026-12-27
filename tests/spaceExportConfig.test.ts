import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_EXPORT_CATEGORIES, categoriesForPreset, defaultSpaceExportFilename, destinationError, makeSpaceExportRequest, modeForPreset } from "../src/data/spaceExportConfig.ts";

test("Full and Lightweight presets map to engine modes and preserve category defaults", () => {
  assert.equal(modeForPreset("full"), "full");
  assert.equal(modeForPreset("lightweight"), "lightweight");
  assert.equal(modeForPreset("custom"), "selective");
  assert.deepEqual(categoriesForPreset("full"), DEFAULT_EXPORT_CATEGORIES);
  assert.deepEqual(categoriesForPreset("lightweight").activity, false);
});

test("study activity stays opted out and category selection uses engine omission semantics", () => {
  const categories = { ...DEFAULT_EXPORT_CATEGORIES, notes: false, activity: false };
  const request = makeSpaceExportRequest("space", "export", "custom", categories, {});
  assert.deepEqual(request.selection.noteIds, []);
  assert.equal(request.selection.includeActivityHistory, false);
  assert.equal(request.selection.includeTasks, true);
});

test("destination filename is portable and preserves a useful Space name", () => {
  assert.equal(defaultSpaceExportFilename("Research: Lab?"), "Research- Lab-.vel");
  assert.equal(defaultSpaceExportFilename("CON"), "Space.vel");
});

test("unsupported destination errors offer an actionable local filesystem recovery", () => {
  assert.match(destinationError("unsupported filesystem operation"), /local folder/);
  assert.match(destinationError("destination exists"), /destination exists/);
});
