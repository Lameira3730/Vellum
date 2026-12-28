import { useEffect, useMemo, useState } from "react";
import { captureShortcut, defaultShortcut, effectiveShortcut, SHORTCUT_COMMANDS, shortcutConflicts, shortcutLabel, type Shortcut, type ShortcutPreferences } from "./data/shortcuts";
import type { Platform } from "./platform";
import { OverlayPortal } from "./OverlayPortal";

export default function ShortcutsSettings({ preferences, platform, save }: { preferences: ShortcutPreferences; platform: Platform; save: (value: ShortcutPreferences) => void }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [recording, setRecording] = useState<string | null>(null);
  const [pending, setPending] = useState<{ id: string; binding: Shortcut; conflicts: string[] } | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!pending) return;
    const closeConflict = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setPending(null);
    };
    window.addEventListener("keydown", closeConflict);
    return () => window.removeEventListener("keydown", closeConflict);
  }, [pending]);
  const categories = ["All", ...new Set(SHORTCUT_COMMANDS.map((command) => command.category))];
  const commands = useMemo(() => SHORTCUT_COMMANDS.filter((command) => (category === "All" || command.category === category) && `${command.name} ${command.category} ${command.id}`.toLowerCase().includes(query.toLowerCase())), [category, query]);
  const update = (id: string, value: Shortcut | null | "reset") => {
    const overrides = { ...preferences.overrides };
    if (value === "reset") delete overrides[id]; else overrides[id] = value;
    save({ version: 1, overrides });
  };
  const keyDown = (event: React.KeyboardEvent, id: string) => {
    if (!recording || recording !== id) return;
    event.preventDefault(); event.stopPropagation();
    if (event.key === "Escape") { setRecording(null); return; }
    const binding = captureShortcut(event.nativeEvent, platform);
    if (!binding) return;
    const reserved = isReserved(binding, platform);
    if (reserved) { setNotice(`${shortcutLabel(binding, platform)} is reserved by the operating system or standard text editing.`); return; }
    const command = SHORTCUT_COMMANDS.find((item) => item.id === id)!;
    const conflicts = shortcutConflicts(command, binding, preferences, platform).map((item) => item.id);
    setRecording(null);
    if (conflicts.length) setPending({ id, binding, conflicts }); else update(id, binding);
  };
  const confirmConflict = (resolution: "replace" | "keep") => {
    if (!pending) return;
    if (resolution === "replace") {
      const overrides = { ...preferences.overrides };
      for (const id of pending.conflicts) overrides[id] = null;
      overrides[pending.id] = pending.binding;
      save({ version: 1, overrides });
    }
    setPending(null);
  };
  return <section className="setting-group shortcuts-settings" data-settings-section="shortcuts">
    <div className="appearance-section-heading"><div><h2>Keyboard shortcuts</h2><p>Customize commands for this device. Shortcuts that conflict in the same context are resolved before saving.</p></div><button className="text-action" onClick={() => save({ version: 1, overrides: {} })}>Reset all</button></div>
    <div className="shortcuts-toolbar"><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search commands" placeholder="Search commands…" /><select aria-label="Shortcut category" value={category} onChange={(event) => setCategory(event.target.value)}>{categories.map((item) => <option key={item}>{item}</option>)}</select></div>
    {notice && <p className="appearance-note" role="status">{notice}</p>}
    <div className="shortcuts-list">{commands.map((command) => { const binding = effectiveShortcut(command, preferences, platform); const recordingThis = recording === command.id; return <div key={command.id} className="shortcut-row" data-shortcut-command={command.id} data-shortcut-category={command.category} onKeyDown={(event) => keyDown(event, command.id)}><div className="shortcut-command"><strong>{command.name}</strong><small>{command.category} · {command.contexts.join(", ")}</small></div><div className="shortcut-row-actions"><button className={`shortcut-record${recordingThis ? " is-recording" : ""}`} aria-label={`Record shortcut for ${command.name}`} aria-pressed={recordingThis} onClick={(event) => { setNotice(""); setRecording(recordingThis ? null : command.id); event.currentTarget.focus(); }}>{recordingThis ? "Press keys…" : shortcutLabel(binding, platform)}</button><button className="text-action shortcut-remove" disabled={!binding} onClick={() => update(command.id, null)} aria-label={`Remove shortcut for ${command.name}`}>Remove</button><button className="text-action shortcut-reset" disabled={JSON.stringify(binding) === JSON.stringify(defaultShortcut(command, platform))} onClick={() => update(command.id, "reset")}>Reset</button></div></div>; })}</div>
    {commands.length === 0 && <p className="empty-state">No matching commands.</p>}
    {pending && <OverlayPortal className="shortcuts-conflict-overlay" dismiss={() => setPending(null)}><div className="shortcuts-conflict" role="alertdialog" aria-modal="true" aria-label="Shortcut conflict"><strong>{shortcutLabel(pending.binding, platform)} is already assigned</strong><p>{pending.conflicts.map((id) => SHORTCUT_COMMANDS.find((item) => item.id === id)?.name).join(", ")}</p><div><button className="text-action" onClick={() => confirmConflict("keep")}>Keep existing</button><button className="button" onClick={() => confirmConflict("replace")}>Replace conflicting shortcuts</button></div></div></OverlayPortal>}
  </section>;
}

function isReserved(binding: Shortcut, platform: Platform): boolean {
  const key = binding.key.toLowerCase();
  const primary = !!binding.primary || (platform === "macos" ? !!binding.meta : !!binding.ctrl);
  if (!primary || binding.alt) return false;
  return (!binding.shift && ["c", "v", "x", "z", "a", "q", "h", "m", "tab", "w"].includes(key)) || (platform === "windows" && !binding.shift && ["r", "n", "t"].includes(key));
}
