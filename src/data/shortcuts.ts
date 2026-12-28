import { currentPlatform, type Platform } from "../platform.ts";
import { viewPreferencesRepository } from "./viewPreferences.ts";

export type ShortcutContext = "global" | "workspace" | "editor" | "pdf" | "calendar";
export type Shortcut = { key: string; primary?: boolean; meta?: boolean; ctrl?: boolean; shift?: boolean; alt?: boolean };
export type ShortcutCommand = { id: string; name: string; category: string; contexts: ShortcutContext[]; macos: Shortcut | null; windows: Shortcut | null; other: Shortcut | null; typing?: boolean; reserved?: boolean };
export type ShortcutCommandId = ShortcutCommand["id"];
export type ShortcutPreferences = { version: 1; overrides: Record<string, Shortcut | null> };
export const DEFAULT_SHORTCUT_PREFERENCES: ShortcutPreferences = { version: 1, overrides: {} };
let currentPreferences = DEFAULT_SHORTCUT_PREFERENCES;
export function setShortcutPreferencesSnapshot(value: ShortcutPreferences): void { currentPreferences = normalizeShortcutPreferences(value); }
export function commandShortcutLabel(id: string, platform: Platform = currentPlatform()): string {
  const command = SHORTCUT_COMMANDS.find((item) => item.id === id);
  return command ? shortcutLabel(effectiveShortcut(command, currentPreferences, platform), platform) : "Disabled";
}

const primary = (key: string, shift = false): Shortcut => ({ key, primary: true, shift });
export const SHORTCUT_COMMANDS: ShortcutCommand[] = [
  { id: "search.open", name: "Global Search", category: "Navigation", contexts: ["global", "workspace", "editor", "pdf", "calendar"], macos: primary("p"), windows: primary("p"), other: primary("p") },
  { id: "search.quick", name: "Quick Search", category: "Navigation", contexts: ["global", "workspace", "pdf", "calendar"], macos: primary("k"), windows: primary("k"), other: primary("k") },
  { id: "palette.open", name: "Open Command Palette", category: "Navigation", contexts: ["global", "workspace", "editor", "pdf", "calendar"], macos: primary("p", true), windows: primary("p", true), other: primary("p", true) },
  { id: "navigation.home", name: "Go to Home", category: "Navigation", contexts: ["global"], macos: null, windows: null, other: null },
  { id: "navigation.calendar", name: "Go to Calendar", category: "Navigation", contexts: ["global", "calendar"], macos: null, windows: null, other: null },
  { id: "navigation.tasks", name: "Go to Tasks", category: "Navigation", contexts: ["global"], macos: null, windows: null, other: null },
  { id: "navigation.library", name: "Go to Library", category: "Navigation", contexts: ["global"], macos: null, windows: null, other: null },
  { id: "navigation.settings", name: "Open Settings", category: "Navigation", contexts: ["global"], macos: null, windows: null, other: null },
  { id: "task.create", name: "Create Task", category: "Tasks", contexts: ["global"], macos: null, windows: null, other: null },
  { id: "calendar.create", name: "Create Calendar Event", category: "Calendar", contexts: ["calendar"], macos: null, windows: null, other: null },
  { id: "note-template.new", name: "New Note from Template", category: "Notes", contexts: ["global", "workspace", "editor"], macos: null, windows: null, other: null },
  { id: "note-template.insert", name: "Insert Note Template", category: "Notes", contexts: ["editor"], macos: null, windows: null, other: null },
  { id: "editor.insert-equation", name: "Insert Equation", category: "Editor", contexts: ["editor"], macos: null, windows: null, other: null },
  { id: "editor.insert-inline-equation", name: "Insert Inline Equation", category: "Editor", contexts: ["editor"], macos: null, windows: null, other: null },
  { id: "editor.insert-code-block", name: "Insert Code Block", category: "Editor", contexts: ["editor"], macos: null, windows: null, other: null },
  { id: "resource.rename", name: "Rename Selected Resource", category: "Workspace", contexts: ["global", "workspace"], macos: { key: "F2" }, windows: { key: "F2" }, other: { key: "F2" } },
  { id: "workspace.replace", name: "Replace Active Tab", category: "Workspace", contexts: ["workspace"], macos: primary("o"), windows: primary("o"), other: primary("o") },
  { id: "workspace.new-tab", name: "New Tab", category: "Workspace", contexts: ["workspace"], macos: primary("t"), windows: primary("t"), other: primary("t") },
  { id: "workspace.close-tab", name: "Close Tab", category: "Workspace", contexts: ["workspace"], macos: primary("Backspace"), windows: primary("w"), other: primary("w") },
  { id: "workspace.next-tab", name: "Next Tab", category: "Workspace", contexts: ["workspace"], macos: { key: "Tab", ctrl: true }, windows: { key: "Tab", ctrl: true }, other: { key: "Tab", ctrl: true } },
  { id: "workspace.previous-tab", name: "Previous Tab", category: "Workspace", contexts: ["workspace"], macos: { key: "Tab", ctrl: true, shift: true }, windows: { key: "Tab", ctrl: true, shift: true }, other: { key: "Tab", ctrl: true, shift: true } },
  { id: "workspace.split-right", name: "Split Pane Right", category: "Workspace", contexts: ["workspace"], macos: null, windows: null, other: null },
  { id: "workspace.split-below", name: "Split Pane Below", category: "Workspace", contexts: ["workspace"], macos: null, windows: null, other: null },
  { id: "workspace.focus-next-pane", name: "Focus Adjacent Pane", category: "Workspace", contexts: ["workspace"], macos: null, windows: null, other: null },
  { id: "workspace.maximize-pane", name: "Maximize or Restore Pane", category: "Workspace", contexts: ["workspace"], macos: null, windows: null, other: null },
  { id: "workspace.reopen-tab", name: "Reopen Closed Tab", category: "Workspace", contexts: ["workspace"], macos: primary("t", true), windows: primary("t", true), other: primary("t", true) },
  { id: "workspace.reopen-pane", name: "Reopen Closed Pane", category: "Workspace", contexts: ["workspace"], macos: primary("w", true), windows: primary("w", true), other: primary("w", true) },
];

const KEY = "shortcuts.global";
export function normalizeShortcutPreferences(value: unknown): ShortcutPreferences {
  if (!value || typeof value !== "object") return DEFAULT_SHORTCUT_PREFERENCES;
  const raw = value as Partial<ShortcutPreferences>;
  const overrides: ShortcutPreferences["overrides"] = {};
  if (raw.version === 1 && raw.overrides && typeof raw.overrides === "object") for (const [id, shortcut] of Object.entries(raw.overrides)) {
    if (!SHORTCUT_COMMANDS.some((command) => command.id === id)) continue;
    if (shortcut === null) { overrides[id] = null; continue; }
    if (shortcut && typeof shortcut.key === "string" && shortcut.key.length <= 24) overrides[id] = { key: shortcut.key, primary: !!shortcut.primary, meta: !!shortcut.meta, ctrl: !!shortcut.ctrl, shift: !!shortcut.shift, alt: !!shortcut.alt };
  }
  return { version: 1, overrides };
}
export function defaultShortcut(command: ShortcutCommand, platform: Platform = currentPlatform()): Shortcut | null { return platform === "macos" ? command.macos : platform === "windows" ? command.windows : command.other; }
export function effectiveShortcut(command: ShortcutCommand, preferences: ShortcutPreferences, platform: Platform = currentPlatform()): Shortcut | null {
  return Object.prototype.hasOwnProperty.call(preferences.overrides, command.id) ? preferences.overrides[command.id] ?? null : defaultShortcut(command, platform);
}
export function shortcutMatches(event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">, value: Shortcut, platform: Platform): boolean {
  if (Boolean(event.metaKey) !== (platform === "macos" ? !!value.primary || !!value.meta : !!value.meta) || Boolean(event.ctrlKey) !== (platform === "macos" ? !!value.ctrl : !!value.primary || !!value.ctrl) || Boolean(event.shiftKey) !== Boolean(value.shift) || Boolean(event.altKey) !== Boolean(value.alt)) return false;
  return event.key.toLocaleLowerCase() === value.key.toLocaleLowerCase() || event.code === `Key${value.key.toUpperCase()}`;
}
export function resolveShortcut(event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">, context: ShortcutContext, preferences: ShortcutPreferences, platform: Platform): ShortcutCommand | null {
  return SHORTCUT_COMMANDS.find((command) => command.contexts.includes(context) && effectiveShortcut(command, preferences, platform) && shortcutMatches(event, effectiveShortcut(command, preferences, platform)!, platform)) ?? null;
}
export function runRegisteredCommand(id: string, actions: Partial<Record<ShortcutCommandId, () => void>>): boolean {
  if (!SHORTCUT_COMMANDS.some((command) => command.id === id)) return false;
  const action = actions[id as ShortcutCommandId];
  if (!action) return false;
  action();
  return true;
}
export function shortcutLabel(value: Shortcut | null, platform: Platform = currentPlatform()): string {
  if (!value) return "Disabled";
  const parts: string[] = [];
  if (value.primary) parts.push(platform === "macos" ? "⌘" : "Ctrl");
  if (value.meta) parts.push("⌘");
  if (value.ctrl && platform === "macos") parts.push("Ctrl");
  if (value.alt) parts.push(platform === "macos" ? "⌥" : "Alt");
  if (value.shift) parts.push(platform === "macos" ? "⇧" : "Shift");
  parts.push(value.key.length === 1 ? value.key.toUpperCase() : value.key);
  return parts.join(platform === "macos" ? "" : "+");
}
export function shortcutConflicts(command: ShortcutCommand, binding: Shortcut, preferences: ShortcutPreferences, platform: Platform): ShortcutCommand[] {
  return SHORTCUT_COMMANDS.filter((other) => other.id !== command.id && other.contexts.some((context) => command.contexts.includes(context)) && sameShortcut(effectiveShortcut(other, preferences, platform), binding));
}
function sameShortcut(a: Shortcut | null, b: Shortcut): boolean { return !!a && a.key.toLowerCase() === b.key.toLowerCase() && !!a.primary === !!b.primary && !!a.meta === !!b.meta && !!a.ctrl === !!b.ctrl && !!a.shift === !!b.shift && !!a.alt === !!b.alt; }
export function captureShortcut(event: KeyboardEvent, platform: Platform): Shortcut | null {
  if (event.isComposing || event.key === "Process" || event.key === "Dead" || ["Shift", "Control", "Alt", "Meta"].includes(event.key)) return null;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  return { key, primary: platform === "macos" ? event.metaKey : event.ctrlKey, meta: platform === "macos" ? false : event.metaKey, ctrl: platform === "macos" ? event.ctrlKey : false, shift: event.shiftKey, alt: event.altKey };
}
export const shortcutPreferencesRepository = {
  write: Promise.resolve() as Promise<void>,
  async load(): Promise<ShortcutPreferences> {
    currentPreferences = normalizeShortcutPreferences(await viewPreferencesRepository.get(KEY));
    return currentPreferences;
  },
  async save(value: ShortcutPreferences): Promise<void> {
    currentPreferences = normalizeShortcutPreferences(value);
    const snapshot = currentPreferences;
    this.write = this.write.catch(() => undefined).then(() => viewPreferencesRepository.save(KEY, snapshot));
    await this.write;
  },
};
