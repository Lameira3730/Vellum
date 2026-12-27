import assert from "node:assert/strict";
import test from "node:test";
import {
  captureShortcut, defaultShortcut, effectiveShortcut, normalizeShortcutPreferences,
  resolveShortcut, SHORTCUT_COMMANDS, shortcutConflicts, shortcutLabel,
  runRegisteredCommand,
} from "./shortcuts.ts";

const event = (key, patch = {}) => ({ key, code: `Key${key.toUpperCase()}`, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...patch });

test("platform defaults retain search bindings and use portable primary modifier", () => {
  const search = SHORTCUT_COMMANDS.find((item) => item.id === "search.open");
  assert.equal(defaultShortcut(search, "macos").primary, true);
  assert.equal(defaultShortcut(search, "windows").primary, true);
  assert.equal(shortcutLabel(defaultShortcut(search, "macos"), "macos"), "⌘P");
  assert.equal(shortcutLabel(defaultShortcut(search, "windows"), "windows"), "Ctrl+P");
  const rename = SHORTCUT_COMMANDS.find((item) => item.id === "resource.rename");
  assert.equal(defaultShortcut(rename, "macos").key, "F2");
  assert.equal(defaultShortcut(rename, "windows").key, "F2");
  assert.equal(defaultShortcut(SHORTCUT_COMMANDS.find((item) => item.id === "workspace.new-tab"), "macos").primary, true);
  assert.equal(defaultShortcut(SHORTCUT_COMMANDS.find((item) => item.id === "workspace.close-tab"), "windows").primary, true);
  assert.equal(defaultShortcut(SHORTCUT_COMMANDS.find((item) => item.id === "workspace.next-tab"), "windows").ctrl, true);
});

test("layout-aware resolution routes only in active contexts and honors disabled overrides", () => {
  const preferences = { version: 1, overrides: {} };
  const mac = event("p", { metaKey: true });
  assert.equal(resolveShortcut(mac, "global", preferences, "macos").id, "search.open");
  assert.equal(resolveShortcut(mac, "workspace", preferences, "macos").id, "search.open");
  assert.equal(resolveShortcut(mac, "calendar", preferences, "windows"), null);
  const disabled = normalizeShortcutPreferences({ version: 1, overrides: { "search.open": null } });
  assert.equal(resolveShortcut(mac, "global", disabled, "macos"), null);
  const shifted = event("p", { ctrlKey: true, shiftKey: true });
  assert.equal(resolveShortcut(shifted, "editor", preferences, "windows").id, "palette.open");
  assert.equal(resolveShortcut(event("F2", { code: "F2" }), "global", preferences, "macos").id, "resource.rename");
  assert.equal(resolveShortcut(event("F2", { code: "F2" }), "workspace", preferences, "windows").id, "resource.rename");
});

test("Cmd/Ctrl+K remains CodeMirror link insertion in editors and Global Search elsewhere", () => {
  const preferences = { version: 1, overrides: {} };
  assert.equal(resolveShortcut(event("k", { metaKey: true }), "editor", preferences, "macos"), null);
  assert.equal(resolveShortcut(event("k", { ctrlKey: true }), "editor", preferences, "windows"), null);
  assert.equal(resolveShortcut(event("k", { metaKey: true }), "global", preferences, "macos").id, "search.quick");
  assert.equal(resolveShortcut(event("k", { ctrlKey: true }), "global", preferences, "windows").id, "search.quick");
});

test("recording normalizes a command key to the portable primary modifier", () => {
  const recorded = captureShortcut(event("j", { metaKey: true, shiftKey: true }), "macos");
  assert.deepEqual(recorded, { key: "j", primary: true, meta: false, ctrl: false, shift: true, alt: false });
  const command = SHORTCUT_COMMANDS.find((item) => item.id === "search.open");
  const conflict = shortcutConflicts(command, recorded, { version: 1, overrides: {} }, "macos");
  assert.equal(conflict.length, 0);
});

test("normalization drops unknown commands and preserves reset/disabled preferences", () => {
  const preferences = normalizeShortcutPreferences({ version: 1, overrides: { "search.open": null, "navigation.tasks": { key: "g", primary: true }, unknown: { key: "x" } } });
  assert.equal(effectiveShortcut(SHORTCUT_COMMANDS.find((item) => item.id === "search.open"), preferences, "macos"), null);
  assert.equal(effectiveShortcut(SHORTCUT_COMMANDS.find((item) => item.id === "navigation.tasks"), preferences, "windows").key, "g");
  assert.equal(Object.hasOwn(preferences.overrides, "unknown"), false);
});

test("conflicts are reported only when contexts overlap", () => {
  const target = SHORTCUT_COMMANDS.find((item) => item.id === "workspace.reopen-tab");
  const binding = { key: "p", primary: true };
  assert.ok(shortcutConflicts(target, binding, { version: 1, overrides: {} }, "macos").some((item) => item.id === "search.open"));
});

test("registered command execution invokes only the selected registered action", () => {
  let invoked = "";
  const actions = { "navigation.settings": () => { invoked = "settings"; }, "navigation.home": () => { invoked = "home"; } };
  assert.equal(runRegisteredCommand("navigation.settings", actions), true);
  assert.equal(invoked, "settings");
  assert.equal(runRegisteredCommand("unknown", actions), false);
});
