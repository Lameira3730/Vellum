import { useEffect, useMemo, useRef, useState } from "react";
import { SHORTCUT_COMMANDS, effectiveShortcut, shortcutLabel, type ShortcutPreferences } from "./data/shortcuts";
import type { Platform } from "./platform";

export default function CommandPalette({ close, context, preferences, platform, execute }: { close: () => void; context: string; preferences: ShortcutPreferences; platform: Platform; execute: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const commands = useMemo(() => SHORTCUT_COMMANDS.filter((command) => command.contexts.includes(context as never) && command.id !== "palette.open" && `${command.name} ${command.category}`.toLowerCase().includes(query.toLowerCase())), [context, query]);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => { setSelected(0); }, [query]);
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") { event.preventDefault(); close(); }
    else if (event.key === "ArrowDown") { event.preventDefault(); setSelected((value) => Math.min(value + 1, commands.length - 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setSelected((value) => Math.max(0, value - 1)); }
    else if (event.key === "Enter" && commands[selected]) { event.preventDefault(); execute(commands[selected].id); close(); }
  };
  return <div className="global-search-backdrop command-palette-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}><section className="global-search command-palette" role="dialog" aria-modal="true" aria-label="Command palette" data-command-palette="true" onKeyDown={onKeyDown}><div className="global-search-input"><input ref={input} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search commands…" aria-label="Search commands" /><kbd>Esc</kbd></div><div className="global-search-results" role="listbox">{commands.map((command, index) => <button key={command.id} className={`global-search-result${index === selected ? " is-selected" : ""}`} role="option" aria-selected={index === selected} onMouseEnter={() => setSelected(index)} onClick={() => { execute(command.id); close(); }}><span className="global-search-result-copy"><strong>{command.name}</strong><small>{command.category}</small></span><kbd>{shortcutLabel(effectiveShortcut(command, preferences, platform), platform)}</kbd></button>)}{commands.length === 0 && <p className="global-search-message">No matching commands.</p>}</div><footer className="global-search-footer"><span>↑↓ Navigate</span><span>↵ Run</span><span>Esc Close</span></footer></section></div>;
}
