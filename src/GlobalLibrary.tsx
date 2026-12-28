import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { File, FileText, FileUp, FilePlus2, Filter, Search, Star, X } from "lucide-react";
import { notesRepository, type Note } from "./data/notes";
import { documentsRepository, type ManagedDocument } from "./data/documents";
import { documentFileExtensions } from "./data/importTypes";
import { FavoriteMark, ResourceActionsMenu, TagList, TagManagerDialog } from "./ResourceTags";
import { useLibraryMetadata } from "./useLibraryMetadata";
import type { PersistentSpace } from "./data/spaces";
import { NoteTemplateManagerDialog } from "./NoteTemplates";
import { formatLibraryModified, isNoteImageAttachment, noteImageAttachmentHashes } from "./data/libraryPresentation";

type LibraryItem = { kind: "note"; resource: Note; spaceIds: string[] } | { kind: "document"; resource: ManagedDocument; spaceIds: string[] };
type Filter = "all" | "notes" | "documents" | "favorites";

export default function GlobalLibrary({ spaces, openNote, openDocument }: { spaces: PersistentSpace[]; openNote: (note: Note) => void; openDocument: (document: ManagedDocument) => void }) {
  const [items, setItems] = useState<LibraryItem[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState(""), [filter, setFilter] = useState<Filter>("all"), [spaceFilter, setSpaceFilter] = useState("all"), [tagFilter, setTagFilter] = useState<string[]>([]), [sort, setSort] = useState<"modified" | "oldest" | "name">("modified");
  const [destination, setDestination] = useState(spaces[0]?.id ?? ""), [destinationDialog, setDestinationDialog] = useState<"note" | "document" | null>(null), [filterOpen, setFilterOpen] = useState(false), [creating, setCreating] = useState(false), [importing, setImporting] = useState(false), [renaming, setRenaming] = useState<string | null>(null), [managerOpen, setManagerOpen] = useState(false);
  const [templateSource, setTemplateSource] = useState<Note | null>(null);
  const metadata = useLibraryMetadata();
  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const catalogs = await Promise.all(spaces.map(async (space) => ({ spaceId: space.id, notes: await notesRepository.list(space.id), documents: await documentsRepository.list(space.id) })));
      const merged = new Map<string, LibraryItem>();
      for (const catalog of catalogs) {
        for (const note of catalog.notes) merged.set(`note:${note.id}`, { kind: "note", resource: note, spaceIds: [catalog.spaceId] });
        for (const document of catalog.documents) {
          const key = `document:${document.id}`, existing = merged.get(key);
          if (existing?.kind === "document") {
            if (!existing.spaceIds.includes(catalog.spaceId)) existing.spaceIds.push(catalog.spaceId);
            if (!existing.resource.available && document.available) existing.resource = document;
          } else merged.set(key, { kind: "document", resource: document, spaceIds: [catalog.spaceId] });
        }
      }
      const attachmentHashes = noteImageAttachmentHashes(catalogs.flatMap((catalog) => catalog.notes.map((note) => note.content)));
      setItems([...merged.values()].filter((item) => item.kind !== "document" || !isNoteImageAttachment(item.resource.contentHash, attachmentHashes)));
    } catch (reason) { setError(message(reason)); }
    finally { setLoading(false); }
  }, [spaces]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const changed = () => { void load(); };
    window.addEventListener("vellum:notes-reload", changed); window.addEventListener("vellum:note-saved", changed); window.addEventListener("vellum:search-resources-changed", changed); window.addEventListener("vellum:resource-deleted", changed);
    return () => { window.removeEventListener("vellum:notes-reload", changed); window.removeEventListener("vellum:note-saved", changed); window.removeEventListener("vellum:search-resources-changed", changed); window.removeEventListener("vellum:resource-deleted", changed); };
  }, [load]);
  useEffect(() => { if (!spaces.some((space) => space.id === destination)) setDestination(spaces[0]?.id ?? ""); }, [spaces, destination]);
  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return items.filter((item) => {
      const resource = item.resource, key = `${item.kind}:${resource.id}`;
      if (filter === "notes" && item.kind !== "note") return false;
      if (filter === "documents" && item.kind !== "document") return false;
      if (filter === "favorites" && !metadata.favoriteSet.has(key)) return false;
      if (spaceFilter !== "all" && !item.spaceIds.includes(spaceFilter)) return false;
      if (tagFilter.some((id) => !metadata.tagIds(item.kind, resource.id).includes(id))) return false;
      const details = item.kind === "document" ? item.resource.originalFilename : item.resource.content;
      return !needle || `${resource.title} ${details} ${item.spaceIds.map((id) => spaces.find((space) => space.id === id)?.name ?? "").join(" ")}`.toLocaleLowerCase().includes(needle);
    }).sort((a, b) => sort === "name" ? a.resource.title.localeCompare(b.resource.title, undefined, { sensitivity: "base" }) : sort === "oldest" ? a.resource.updatedAt - b.resource.updatedAt : b.resource.updatedAt - a.resource.updatedAt);
  }, [items, filter, spaceFilter, tagFilter, query, sort, metadata.favoriteSet, metadata.tagIds, spaces]);
  const createNote = async () => { if (!destination) return; setCreating(true); setError(null); try { openNote(await notesRepository.create(destination, "Untitled")); setDestinationDialog(null); await load(); } catch (reason) { setError(message(reason)); } finally { setCreating(false); } };
  const importDocuments = async () => { if (!destination) return; setImporting(true); setError(null); try { const selection = await open({ multiple: true, directory: false, filters: [{ name: "Supported documents", extensions: [...documentFileExtensions] }] }); if (selection) await documentsRepository.import(destination, Array.isArray(selection) ? selection : [selection]); setDestinationDialog(null); await load(); } catch (reason) { setError(message(reason)); } finally { setImporting(false); } };
  const rename = async (item: LibraryItem, title: string) => {
    try {
      if (item.kind === "note") await notesRepository.rename(item.resource.id, title.trim());
      else { const extension = `.${item.resource.fileType}`; const name = title.trim().toLowerCase().endsWith(extension.toLowerCase()) ? title.trim() : `${title.trim()}${extension}`; await documentsRepository.rename(item.resource.id, name); }
      setRenaming(null); await load();
    } catch (reason) { setError(message(reason)); }
  };
  const filterButtons: [Filter, string][] = [["all", "All"], ["notes", "Notes"], ["documents", "Documents"], ["favorites", "Favorites"]];
  return <section className="global-library-page" data-vellum="global-library">
    <header className="page-header global-library-page-header"><h1>Library</h1><div className="global-library-actions"><button className="text-action" onClick={() => setDestinationDialog("document")} disabled={!spaces.length || importing}><FileUp size={15} />{importing ? "Importing…" : "Import"}</button><button className="text-action" onClick={() => setDestinationDialog("note")} disabled={!spaces.length || creating}><FilePlus2 size={15} />{creating ? "Creating…" : "New Note"}</button></div></header>
    <div className="global-library-toolbar"><div className="tasks-filters global-library-tabs" role="tablist" aria-label="Library resource type">{filterButtons.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={filter === id} className={`tasks-filter-button${filter === id ? " is-active" : ""}`} onClick={() => setFilter(id)}>{id === "favorites" && <Star size={13} />}{label}</button>)}</div><div className="global-library-tools"><label className="tasks-search global-library-search"><Search size={14} aria-hidden="true" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search Library" aria-label="Search Library" /></label><div className="task-view-options-anchor"><button className="task-view-options-button" type="button" aria-expanded={filterOpen} onClick={() => setFilterOpen((value) => !value)}><Filter size={14} />Filter{(spaceFilter !== "all" || tagFilter.length > 0 || sort !== "modified") && <span className="tasks-filter-count">{(spaceFilter !== "all" ? 1 : 0) + tagFilter.length + (sort !== "modified" ? 1 : 0)}</span>}</button>{filterOpen && <div className="task-view-popover global-library-filter-popover"><label className="task-view-choice"><span>Space</span><select aria-label="Filter by Space" value={spaceFilter} onChange={(event) => setSpaceFilter(event.target.value)}><option value="all">All Spaces</option>{spaces.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}</select></label><label className="task-view-choice"><span>Tags</span><details className="library-tag-filter"><summary>{tagFilter.length ? `${tagFilter.length} selected` : "Any tag"}</summary><div>{metadata.tags.map((tag) => <label key={tag.id}><input type="checkbox" checked={tagFilter.includes(tag.id)} onChange={(event) => setTagFilter((current) => event.target.checked ? [...current, tag.id] : current.filter((value) => value !== tag.id))} /><span style={{ "--resource-tag-color": tag.color } as React.CSSProperties}>{tag.name}</span></label>)}{metadata.tags.length === 0 && <small>No tags yet</small>}</div></details></label><label className="task-view-choice"><span>Sort by</span><select aria-label="Sort Library" value={sort} onChange={(event) => setSort(event.target.value as typeof sort)}><option value="modified">Recently modified</option><option value="oldest">Least recent</option><option value="name">Name</option></select></label><div className="task-view-divider" /><button className="task-view-reset" onClick={() => setManagerOpen(true)}>Manage tags…</button>{(spaceFilter !== "all" || tagFilter.length > 0 || sort !== "modified") && <button className="task-view-reset" onClick={() => { setSpaceFilter("all"); setTagFilter([]); setSort("modified"); }}>Clear filters</button>}</div>}</div></div></div>
    <div className="global-library-columns" aria-hidden="true"><span>Name</span><span>Space</span><span>Modified</span><span /></div>
    {loading ? <p className="notes-status" role="status">Loading Library…</p> : error ? <div className="empty-state" role="alert"><p>Could not load Library: {error}</p><button className="button" onClick={() => void load()}>Try again</button></div> : visible.length ? <><div className="global-library-list">{visible.map((item) => <LibraryRow key={`${item.kind}:${item.resource.id}`} item={item} spaces={spaces} favorite={metadata.favoriteSet.has(`${item.kind}:${item.resource.id}`)} tagIds={metadata.tagIds(item.kind, item.resource.id)} tags={metadata.tags} showTags={metadata.view.showTags} showFavorites={metadata.view.showFavorites} editing={renaming === `${item.kind}:${item.resource.id}`} onRenameStart={() => setRenaming(`${item.kind}:${item.resource.id}`)} onRename={(title) => void rename(item, title)} onOpen={() => item.kind === "note" ? openNote(item.resource) : openDocument(item.resource)} onManageTags={() => setManagerOpen(true)} onSaveAsTemplate={() => item.kind === "note" && setTemplateSource(item.resource)} />)}</div><p className="global-library-count">{visible.length} {visible.length === 1 ? "resource" : "resources"}</p></> : <div className="empty-state"><p>{query || filter !== "all" || spaceFilter !== "all" || tagFilter.length ? "No resources match these filters." : spaces.length ? "Your Library is empty." : "Create a Space to start your Library."}</p>{spaces.length > 0 && <><button className="button" onClick={() => setDestinationDialog("note")} disabled={creating}>New Note</button><button className="text-action" onClick={() => setDestinationDialog("document")} disabled={importing}>Import</button></>}</div>}
    {managerOpen && <TagManagerDialog tags={metadata.tags} onClose={() => setManagerOpen(false)} onChanged={() => window.dispatchEvent(new Event("vellum:tags-changed"))} />}
    {templateSource && <NoteTemplateManagerDialog spaceId={templateSource.spaceId} spaceName={spaces.find((space) => space.id === templateSource.spaceId)?.name ?? "Space"} initialNote={{ title: templateSource.title, content: templateSource.content }} onClose={() => setTemplateSource(null)} />}
    {destinationDialog && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !creating && !importing) setDestinationDialog(null); }}><section className="dialog" role="dialog" aria-modal="true" aria-labelledby="library-destination-title"><header><h2 id="library-destination-title">{destinationDialog === "note" ? "Create note" : "Import documents"}</h2><button className="icon-button" onClick={() => setDestinationDialog(null)} aria-label="Close destination selector"><X size={16} /></button></header><div className="compact-form"><label htmlFor="library-destination-space">Destination Space</label><select id="library-destination-space" value={destination} onChange={(event) => setDestination(event.target.value)}>{spaces.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}</select><div className="dialog-actions"><button className="button quiet" onClick={() => setDestinationDialog(null)}>Cancel</button><button className="button" disabled={!destination || creating || importing} onClick={() => void (destinationDialog === "note" ? createNote() : importDocuments())}>{destinationDialog === "note" ? (creating ? "Creating…" : "Create note") : (importing ? "Importing…" : "Choose files…")}</button></div></div></section></div>}
  </section>;
}

function LibraryRow({ item, spaces, favorite, tagIds, tags, showTags, showFavorites, editing, onRenameStart, onRename, onOpen, onManageTags, onSaveAsTemplate }: { item: LibraryItem; spaces: PersistentSpace[]; favorite: boolean; tagIds: string[]; tags: ReturnType<typeof useLibraryMetadata>["tags"]; showTags: boolean; showFavorites: boolean; editing: boolean; onRenameStart: () => void; onRename: (title: string) => void; onOpen: () => void; onManageTags: () => void; onSaveAsTemplate: () => void }) {
  const resource = item.resource, input = useRef<HTMLInputElement>(null), [draft, setDraft] = useState(resource.title);
  useEffect(() => { if (editing) { setDraft(resource.title); requestAnimationFrame(() => input.current?.select()); } }, [editing, resource.title]);
  const spaceNames = item.spaceIds.map((id) => spaces.find((space) => space.id === id)?.name).filter(Boolean).join(", ");
  const Icon = item.kind === "note" || (item.kind === "document" && item.resource.fileType === "pdf") ? FileText : File;
  return <div className="list-row global-library-row" data-vellum="library-resource-row" data-resource-kind={item.kind} onContextMenu={(event) => { event.preventDefault(); onRenameStart(); }}>
    <div className="global-library-name"><Icon size={15} aria-hidden="true" /><div className="global-library-name-content">{editing ? <input ref={input} className="inline-rename-input" aria-label={`Rename ${resource.title}`} value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={() => draft.trim() && onRename(draft)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); input.current?.blur(); } if (event.key === "Escape") { setDraft(resource.title); onRenameStart(); } }} /> : <button className="document-row-label" onClick={onOpen}><strong title={resource.title}>{resource.title}</strong></button>}<span className="global-library-name-metadata"><FavoriteMark favorite={favorite} visible={showFavorites} /><TagList tags={tags} ids={tagIds} visible={showTags} /></span></div></div>
    <span className="global-library-spaces" title={spaceNames}>{spaceNames || "No Space"}</span><time className="global-library-date" dateTime={new Date(resource.updatedAt * 1000).toISOString()} title={new Date(resource.updatedAt * 1000).toLocaleString()}>{formatLibraryModified(resource.updatedAt)}</time><ResourceActionsMenu kind={item.kind} resourceId={resource.id} resourceTitle={resource.title} spaceIds={item.spaceIds} spaceNames={item.spaceIds.map((id) => spaces.find((space) => space.id === id)?.name ?? "Space")} assignedTagIds={tagIds} tags={tags} favorite={favorite} showTags={showTags} showFavorites onFavorite={() => window.dispatchEvent(new Event("vellum:favorites-changed"))} onTagsChanged={() => window.dispatchEvent(new Event("vellum:tags-changed"))} onRename={onRenameStart} onManageTags={onManageTags} onSaveAsTemplate={item.kind === "note" ? onSaveAsTemplate : undefined} onRemoveFromSpace={async (id) => { if (item.kind === "note") await notesRepository.removeFromSpace(resource.id, id); else await documentsRepository.removeFromSpace(resource.id, id); }} onDeleteFromLibrary={async () => { if (item.kind === "note") await notesRepository.deleteFromLibrary(resource.id); else await documentsRepository.deleteFromLibrary(resource.id); }} />
  </div>;
}
function message(value: unknown) { return value instanceof Error ? value.message : String(value); }
