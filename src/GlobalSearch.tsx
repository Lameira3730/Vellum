import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, File, FilePenLine, Layers, Search, Target, X } from "lucide-react";
import { calendarRepository } from "./data/calendar";
import { documentsRepository } from "./data/documents";
import { buildSearchItems, readRecentSearchResources, searchItems, type SearchFilter, type SearchItem, type SearchKind } from "./data/globalSearch";
import { noteCatalog } from "./data/noteLinks";
import { pendingNotes, type Note } from "./data/notes";
import { spacesRepository } from "./data/spaces";
import { tasksRepository } from "./data/tasks";
import { tagsRepository } from "./data/tags";
import { workspaceRepository } from "./data/workspace";
import { currentPlatform } from "./platform";
import { useLibraryMetadata } from "./useLibraryMetadata";

const filters: Array<{ id: SearchFilter; label: string }> = [
  { id: "all", label: "All" }, { id: "space", label: "Spaces" }, { id: "note", label: "Notes" },
  { id: "document", label: "Documents" }, { id: "workspace", label: "Workspaces" },
  { id: "task", label: "Tasks" }, { id: "event", label: "Events" },
];
const icons: Record<SearchKind, typeof Layers> = { space: Layers, note: FilePenLine, document: File, workspace: Layers, task: Target, event: CalendarDays };
const labels: Record<SearchKind, string> = { space: "Space", note: "Note", document: "Document", workspace: "Workspace", task: "Task", event: "Event" };

export default function GlobalSearch({ close, open, currentWorkspaceSpaceId }: { close: () => void; open: (item: SearchItem, newTab: boolean) => Promise<void>; currentWorkspaceSpaceId: string | null }) {
  const libraryMetadata = useLibraryMetadata();
  const [query, setQuery] = useState("");
  const [settledQuery, setSettledQuery] = useState("");
  const [filter, setFilter] = useState<SearchFilter>("all");
  const [items, setItems] = useState<SearchItem[]>([]);
  const [recent] = useState(readRecentSearchResources);
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLElement>(null);
  const version = useRef(0);
  const previousFocus = useRef<HTMLElement | null>(null);

  const load = useCallback(async () => {
    const request = ++version.current;
    setLoading(true);
    setError(null);
    try {
      const spaces = await spacesRepository.list();
      const [catalog, documentsBySpace, workspacesBySpace, tasks, events, tags, assignments, favorites] = await Promise.all([
        noteCatalog(),
        Promise.all(spaces.map((space) => documentsRepository.list(space.id))),
        Promise.all(spaces.map((space) => workspaceRepository.listWorkspaces(space.id))),
        tasksRepository.list(),
        calendarRepository.listEvents(),
        tagsRepository.list(), tagsRepository.assignments(), tagsRepository.favorites(),
      ]);
      if (request !== version.current) return;
      const notes = catalog.notes.map((note): Note => {
        const pending = pendingNotes.get(note.id);
        return pending ? { ...note, content: pending.content } : note;
      });
      setItems(buildSearchItems({ spaces, notes, documents: documentsBySpace.flat(), workspaces: workspacesBySpace.flat(), tasks, events, tags, assignments, favorites }));
    } catch (reason) {
      if (request === version.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally { if (request === version.current) setLoading(false); }
  }, []);

  useEffect(() => {
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    input.current?.focus();
    void load();
    return () => { version.current++; previousFocus.current?.focus(); };
  }, [load]);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettledQuery(query), 90);
    return () => window.clearTimeout(timer);
  }, [query]);
  useEffect(() => { setSelected(0); }, [settledQuery, filter, items]);
  useEffect(() => {
    let timer: number | null = null;
    const changed = () => { if (timer !== null) window.clearTimeout(timer); timer = window.setTimeout(() => void load(), 120); };
    const saved = (event: Event) => {
      const note = (event as CustomEvent<Note>).detail;
      setItems((current) => {
        const content = pendingNotes.get(note.id)?.content ?? note.content;
        if (current.some((item) => item.kind === "note" && item.id === note.id)) return current.map((item) => item.kind === "note" && item.id === note.id ? { ...item, title: note.title, content, updatedAt: note.updatedAt, source: note } : item);
        const space = current.find((item) => item.kind === "space" && item.id === note.spaceId);
        return space ? [...current, { kind: "note", id: note.id, title: note.title, spaceId: note.spaceId, spaceName: space.title, updatedAt: note.updatedAt, content, source: note }] : current;
      });
    };
    window.addEventListener("vellum:search-resources-changed", changed);
    window.addEventListener("vellum:tags-changed", changed);
    window.addEventListener("vellum:favorites-changed", changed);
    window.addEventListener("vellum:notes-reload", changed);
    window.addEventListener("vellum:note-saved", saved);
    return () => { if (timer !== null) window.clearTimeout(timer); window.removeEventListener("vellum:search-resources-changed", changed); window.removeEventListener("vellum:tags-changed", changed); window.removeEventListener("vellum:favorites-changed", changed); window.removeEventListener("vellum:notes-reload", changed); window.removeEventListener("vellum:note-saved", saved); };
  }, [load]);

  const matches = useMemo(() => searchItems(items, settledQuery, filter, recent), [items, settledQuery, filter, recent]);
  useEffect(() => { document.getElementById(`global-search-result-${selected}`)?.scrollIntoView({ block: "nearest" }); }, [selected, matches]);
  const choose = async (item: SearchItem, newTab: boolean) => {
    if (opening) return;
    setOpening(true);
    setError(null);
    try { await open(item, newTab); close(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); setOpening(false); input.current?.focus(); }
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key === "Tab") {
      const controls = [...(dialog.current?.querySelectorAll<HTMLElement>("input, button") ?? [])];
      const last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); controls[0]?.focus(); }
      return;
    }
    if (event.key === "ArrowDown") { event.preventDefault(); setSelected((value) => Math.min(value + 1, Math.max(0, matches.length - 1))); return; }
    if (event.key === "ArrowUp") { event.preventDefault(); setSelected((value) => Math.max(0, value - 1)); return; }
    if (event.key === "Home") { event.preventDefault(); setSelected(0); return; }
    if (event.key === "End") { event.preventDefault(); setSelected(Math.max(0, matches.length - 1)); return; }
    if (event.key === "Enter" && event.target === input.current) {
      const currentMatches = query === settledQuery ? matches : searchItems(items, query, filter, recent);
      const chosen = currentMatches[query === settledQuery ? selected : 0];
      if (!chosen) return;
      event.preventDefault();
      const item = chosen.item;
      void choose(item, (currentPlatform() === "macos" ? event.metaKey : event.ctrlKey) && (item.kind === "note" || item.kind === "document") && currentWorkspaceSpaceId === item.spaceId);
    }
  };

  return <div className="global-search-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <section ref={dialog} className="global-search" role="dialog" aria-modal="true" aria-label="Global search" onKeyDown={onKeyDown}>
      <div className="global-search-input-row"><Search size={17} aria-hidden="true" /><input ref={input} className="global-search-input" role="combobox" aria-autocomplete="list" aria-controls="global-search-results" aria-expanded="true" aria-activedescendant={matches[selected] ? `global-search-result-${selected}` : undefined} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search Vellum…" aria-label="Search Spaces, notes, documents, workspaces, tasks, and events" /><button type="button" className="global-search-close" onClick={close} aria-label="Close search"><X size={15} /></button></div>
      <div className="global-search-filters" role="group" aria-label="Search category">{filters.map(({ id, label }) => <button key={id} type="button" className={filter === id ? "is-active" : ""} aria-pressed={filter === id} onClick={() => { setFilter(id); input.current?.focus(); }}>{label}</button>)}</div>
      <div id="global-search-results" className="global-search-results" role="listbox" aria-label={settledQuery ? "Search results" : "Favorites and recently opened resources"}>
        {loading ? <p className="global-search-message" role="status">Searching local library…</p> : error ? <p className="global-search-message" role="alert">{error}</p> : matches.length ? matches.map(({ item, excerpt }, index) => {
          const Icon = icons[item.kind];
          return <button id={`global-search-result-${index}`} key={`${item.kind}:${item.id}:${item.spaceId ?? ""}`} type="button" role="option" aria-selected={selected === index} className={`global-search-result ${selected === index ? "is-active" : ""}`} data-search-kind={item.kind} onMouseEnter={() => setSelected(index)} onClick={() => void choose(item, false)}><Icon size={16} aria-hidden="true" /><span className="global-search-result-body"><strong>{item.title}{libraryMetadata.view.showFavorites && "favorite" in item && item.favorite && <span className="global-search-favorite" aria-label="Favorite"> ★</span>}</strong><small>{labels[item.kind]}{item.kind !== "space" ? ` · ${item.spaceName}` : ""}{item.kind === "document" && item.filename !== item.title ? ` · ${item.filename}` : ""}{libraryMetadata.view.showTags && (item.kind === "note" || item.kind === "document") ? (item.tags?.length ? ` · ${item.tags.map((tag) => `#${tag.name}`).join(" ")}` : "") : ""}</small>{excerpt && <em>{excerpt}</em>}</span></button>;
        }) : <p className="global-search-message">{settledQuery ? "No matching resources." : "No recently opened resources."}</p>}
      </div>
      <footer className="global-search-footer"><span>↑↓ Navigate</span><span>↵ Open</span>{currentWorkspaceSpaceId && <span>⌘/Ctrl↵ New tab</span>}<span>Esc Close</span></footer>
    </section>
  </div>;
}
