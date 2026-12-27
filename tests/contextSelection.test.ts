import { test } from "node:test";
import { strict as assert } from "node:assert";
import { captureContextSelection, contextMenuSelection } from "../src/data/contextSelection.ts";
import { inlineFormatEdit } from "../src/data/editorFormatting.ts";

test("right-click inside a reversed selection keeps its pre-click range through formatting", () => {
  const content = "before selected after";
  const captured = captureContextSelection(15, 7, 10);
  assert.equal(captured.inside, true);
  // The WebView may move its cursor after pointerdown; the menu still uses this snapshot.
  assert.deepEqual(contextMenuSelection(captured, 10), { anchor: 15, head: 7 });
  for (const format of ["bold", "italic", "underline", "highlight", "color:blue", "small", "large"] as const) {
    const edit = inlineFormatEdit(content, captured.anchor, captured.head, format);
    assert.equal(edit.insert.includes("selected"), true);
    assert.equal(edit.anchor - edit.head, 8);
  }
});

test("right-click outside a selection moves to the clicked cursor position", () => {
  const captured = captureContextSelection(7, 15, 18);
  assert.equal(captured.inside, false);
  assert.deepEqual(contextMenuSelection(captured, 18), { anchor: 18, head: 18 });
});

test("keyboard context menu retains the existing selection", () => {
  const captured = captureContextSelection(7, 15, null);
  assert.deepEqual(contextMenuSelection(captured, null), { anchor: 7, head: 15 });
});
