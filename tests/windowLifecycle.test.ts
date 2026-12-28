import { test } from "node:test";
import { strict as assert } from "node:assert";
import { isMacApplicationQuitShortcut, isMacWindowCloseShortcut, nativeCloseAction } from "../src/data/windowLifecycle.ts";

test("macOS native close hides the window while Windows close quits", () => {
  assert.equal(nativeCloseAction("macos"), "hide");
  assert.equal(nativeCloseAction("windows"), "quit");
  assert.equal(nativeCloseAction("other"), "quit");
});

test("only unmodified macOS Command+W is the window hide shortcut", () => {
  assert.equal(isMacWindowCloseShortcut("macos", { key: "w", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }), true);
  assert.equal(isMacWindowCloseShortcut("windows", { key: "w", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }), false);
  assert.equal(isMacWindowCloseShortcut("macos", { key: "w", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }), false);
  assert.equal(isMacWindowCloseShortcut("macos", { key: "w", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }), false);
});

test("only unmodified macOS Command+Q is the application quit shortcut", () => {
  assert.equal(isMacApplicationQuitShortcut("macos", { key: "q", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }), true);
  assert.equal(isMacApplicationQuitShortcut("windows", { key: "q", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }), false);
  assert.equal(isMacApplicationQuitShortcut("macos", { key: "q", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }), false);
  assert.equal(isMacApplicationQuitShortcut("macos", { key: "q", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }), false);
});
