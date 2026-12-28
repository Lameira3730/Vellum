import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { containsImageFilePath, NativeExternalDragSession, shouldHandleExternalFileDrag, shouldShowExternalDropFeedback } from "../src/data/dragProtocol.ts";

const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
const noteEditor = readFileSync(new URL("../src/NoteEditor.tsx", import.meta.url), "utf8");

test("only native paths for supported note and document formats classify as external files", () => {
  assert.equal(shouldHandleExternalFileDrag(null, []), false); // Markdown and PDF text selections, plain text, HTML.
  assert.equal(shouldHandleExternalFileDrag(null, ["/tmp/notes.md"]), true);
  assert.equal(shouldHandleExternalFileDrag(null, ["C:\\Study\\paper.pdf"]), true);
  assert.equal(shouldHandleExternalFileDrag(null, ["/tmp/image.png"]), true);
  assert.equal(shouldHandleExternalFileDrag(null, ["/tmp/shortcut.url"]), false);
});

test("Space, folder, and workspace-tab drags never become external file imports", () => {
  for (const kind of ["space", "folder", "workspace-tab", "layout-resize"] as const) {
    assert.equal(shouldHandleExternalFileDrag(kind, ["/tmp/paper.pdf"]), false);
  }
});

test("native drag sessions clear on cancellation and consume a supported drop once", () => {
  const session = new NativeExternalDragSession();
  assert.equal(session.enter(null, []), false);
  assert.equal(session.isActive(null), false);
  assert.equal(session.enter(null, ["/tmp/paper.pdf"]), true);
  assert.equal(session.isActive(null), true);
  assert.deepEqual(session.paths, ["/tmp/paper.pdf"]);
  assert.deepEqual(session.consumeDrop(null, ["/tmp/paper.pdf"]), ["/tmp/paper.pdf"]);
  assert.equal(session.consumeDrop(null, ["/tmp/paper.pdf"]), null);
  assert.equal(session.isActive(null), false);
  session.enter(null, ["/tmp/notes.md"]);
  session.cancel();
  assert.equal(session.isActive(null), false);
  assert.equal(session.consumeDrop(null, ["/tmp/notes.md"]), null);
});

test("image paths can be routed to a note editor destination", () => {
  assert.equal(containsImageFilePath(["/tmp/diagram.PNG"]), true);
  assert.equal(containsImageFilePath(["/tmp/paper.pdf"]), false);
  const session = new NativeExternalDragSession();
  session.enter(null, ["/tmp/diagram.PNG"]);
  assert.equal(shouldShowExternalDropFeedback(session, null, true), false);
  assert.equal(shouldShowExternalDropFeedback(session, null, false), true);
  assert.equal(shouldShowExternalDropFeedback(session, "workspace-tab", false), false);
});

test("the native bridge owns Tauri image drops while browser fallback remains available", () => {
  assert.match(noteEditor, /if \(isTauri\(\)\) return true;/);
  assert.match(app, /nativeDragSession\.current\.consumeDrop/);
  assert.match(app, /vellum:note-image-drop/);
});
