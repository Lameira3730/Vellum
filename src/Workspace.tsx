import { useCallback, useEffect, useRef, useState, type DragEvent as ReactDragEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { ArrowLeft, ArrowRightLeft, Check, ChevronDown, File, FilePenLine, FilePlus2, FileText, FileUp, MoreHorizontal, Pencil, Plus, Search, X } from "lucide-react";
import NoteEditor from "./NoteEditor";
import PdfViewer, { type PdfReadingState } from "./PdfViewer";
import WorkspacePaneHeader from "./WorkspacePaneHeader";
import type { Note } from "./data/notes";
import { notesRepository, pendingNotes } from "./data/notes";
import { documentsRepository, type ManagedDocument } from "./data/documents";
import { classifyImportPaths } from "./data/importTypes";
import type { PersistentSpace } from "./data/spaces";
import { createEmptyWorkspaceState, createEmptyWorkspaceStateJson, workspaceRepository, type WorkspaceRecord } from "./data/workspace";
import {
  MAX_RECENTLY_CLOSED,
  closePaneInState,
  closeTabInState,
  createEmptyPane,
  ensureWorkspaceState,
  findPane,
  hasPane,
  isClosedPane,
  isClosedTab,
  isPaneEligible,
  mapPane,
  paneIds,
  reopenClosedItem,
  reopenClosedPane,
  type ClosedItem,
  type WorkspaceNode,
  type WorkspacePane,
  type WorkspaceSplit,
  type WorkspaceTab,
  type WorkspaceTabViewState,
} from "./workspaceHistory";
import { currentPlatform, type Platform } from "./platform";
import { recordRecentSearchResource, type SearchItem } from "./data/globalSearch";
import { commandShortcutLabel } from "./data/shortcuts";

export type Tab = WorkspaceTab;
type Pane = WorkspacePane;
type Split = WorkspaceSplit;
type Node = WorkspaceNode;
type WorkspaceState = { version: 1; root: Node | null; recentlyClosed: ClosedItem[] };
type PickerCategory = "notes" | "documents";
type Picker = { paneId: string; mode: "new" | "replace"; category: PickerCategory };
type DraggingTab = { paneId: string; tabId: string; destinationPaneId: string; insertionIndex: number };
type ResizingSplit = { id: string; ratio: number };
type SplitPosition = "left" | "right" | "above" | "below";
type SaveStatus = "saving" | "saved" | "failed";
type NoteDocument = Note & { revision: number; status: SaveStatus };
type Documents = Record<string, NoteDocument>;
type WorkspaceResource = { resourceId: string; title: string; resourceKind: Tab["resourceKind"] };
type ExternalDropTarget = { paneId: string; kind: "empty" | "center" | "tab" | "edge"; position?: SplitPosition };
type PendingExternalDrop = { target: ExternalDropTarget; paths: string[] };
type NativeWorkspaceDrop = { type: "enter" | "over" | "drop" | "leave"; paths?: string[]; position?: { x: number; y: number } };
type PendingTabPointer = { pointerId: number; paneId: string; tabId: string; title: string; insertionIndex: number; startX: number; startY: number; offsetX: number; offsetY: number; width: number; height: number };
type TabEdgeDrop = { paneId: string; position: SplitPosition };
type TabDragPreview = { title: string; left: number; top: number; width: number; height: number };
const MAX_RETAINED_INACTIVE_PDF_VIEWERS = 2;
const MAX_RETAINED_INACTIVE_NOTE_EDITORS = 2;

export default function Workspace({ workspaceId, space, leave, switchWorkspace, manageWorkspaces, platform, noteToOpen, onNoteOpened }: { workspaceId: string; space: PersistentSpace; leave: () => void; switchWorkspace: (workspaceId: string) => Promise<void>; manageWorkspaces: () => void; platform: Platform; noteToOpen: { note: Note; editTitle: boolean } | null; onNoteOpened: () => void }) {
  const [workspace, setWorkspace] = useState<WorkspaceState>(empty);
  const [loaded, setLoaded] = useState(false);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [lastPickerCategory, setLastPickerCategory] = useState<PickerCategory>("notes");
  const [draggingTab, setDraggingTab] = useState<DraggingTab | null>(null);
  const [tabDragPreview, setTabDragPreview] = useState<TabDragPreview | null>(null);
  const [resizingSplit, setResizingSplit] = useState<ResizingSplit | null>(null);
  const [maximizedPaneId, setMaximizedPaneId] = useState<string | null>(null);
  const [noteTitleToEdit, setNoteTitleToEdit] = useState<string | null>(null);
  const [splitMenu, setSplitMenu] = useState<string | null>(null);
  const [focusedPaneId, setFocusedPaneId] = useState<string | null>(null);
  const [documents, setDocuments] = useState<Documents>({});
  const [managedDocuments, setManagedDocuments] = useState<ManagedDocument[]>([]);
  const [notesLoading, setNotesLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingExternalDrop, setPendingExternalDrop] = useState<PendingExternalDrop | null>(null);
  const [externalImporting, setExternalImporting] = useState(false);
  const [workspaceName, setWorkspaceName] = useState("Workspace");
  const documentsRef = useRef<Documents>({});
  const workspaceRef = useRef<WorkspaceState>(workspace);
  const activeWorkspaceIdRef = useRef<string | null>(null);
  const loadedRef = useRef(false);
  const saveTimers = useRef(new Map<string, number>());
  const savingRevisions = useRef(new Map<string, number>());
  const pickerRef = useRef<HTMLElement | null>(null);
  const suppressTabClick = useRef<string | null>(null);
  const internalTabDragActive = useRef(false);
  const pendingTabPointer = useRef<PendingTabPointer | null>(null);
  const activeTabPointerDrag = useRef<DraggingTab | null>(null);
  const tabEdgeDrop = useRef<TabEdgeDrop | null>(null);
  const tabAutoScrollFrame = useRef<number | null>(null);
  const tabAutoScrollTarget = useRef<{ element: HTMLElement; direction: -1 | 1 } | null>(null);
  const tabPreviewFrame = useRef<number | null>(null);
  const tabPointerCleanup = useRef<(() => void) | null>(null);
  const externalDropProcessing = useRef(false);
  const externalDropActionTaken = useRef(false);

  const updateDocuments = useCallback((transform: (current: Documents) => Documents) => {
    const next = transform(documentsRef.current);
    documentsRef.current = next;
    setDocuments(next);
  }, []);

  const saveDocument = useCallback(async (id: string, revision: number) => {
    const document = documentsRef.current[id];
    if (!document || document.revision !== revision || savingRevisions.current.get(id) === revision) return;
    savingRevisions.current.set(id, revision);
    try {
      const saved = await pendingNotes.save(id);
      if (!saved) return;
      if (documentsRef.current[id]?.revision === revision) updateDocuments((current) => ({ ...current, [id]: { ...current[id], content: saved.content, updatedAt: saved.updatedAt, revision, status: "saved" } }));
    } catch {
      if (documentsRef.current[id]?.revision === revision) updateDocuments((current) => ({ ...current, [id]: { ...current[id], status: "failed" } }));
    } finally {
      if (savingRevisions.current.get(id) === revision) savingRevisions.current.delete(id);
    }
  }, [updateDocuments]);

  const scheduleSave = useCallback((id: string, revision: number) => {
    const existing = saveTimers.current.get(id);
    if (existing) window.clearTimeout(existing);
    saveTimers.current.set(id, window.setTimeout(() => {
      saveTimers.current.delete(id);
      void saveDocument(id, revision);
    }, 500));
  }, [saveDocument]);

  const flushPendingSaves = useCallback(() => {
    for (const timer of saveTimers.current.values()) window.clearTimeout(timer);
    saveTimers.current.clear();
    Object.values(documentsRef.current).filter((document) => document.status !== "saved").forEach((document) => void saveDocument(document.id, document.revision));
  }, [saveDocument]);

  useEffect(() => { workspaceRef.current = workspace; }, [workspace]);
  useEffect(() => { loadedRef.current = loaded; }, [loaded]);
  useEffect(() => () => { tabPointerCleanup.current?.(); }, []);
  const persistWorkspace = useCallback(async (id: string, state: WorkspaceState, permit?: import("./data/snapshotPreparation").FlushPermit) => {
    await workspaceRepository.saveWorkspaceState(id, { version: 1, stateJson: JSON.stringify(ensureWorkspaceState(state)) }, permit);
  }, []);
  useEffect(() => {
    const flushForExport = (event: Event) => {
      if (!(event instanceof CustomEvent) || (!event.detail?.allSpaces && event.detail?.spaceId !== space.id) || typeof event.detail.waitUntil !== "function") return;
      event.detail.waitUntil((async () => {
        for (const timer of saveTimers.current.values()) window.clearTimeout(timer);
        saveTimers.current.clear();
        for (let attempt = 0; attempt < 8; attempt += 1) {
          const dirty = Object.values(documentsRef.current).filter((document) => document.status !== "saved");
          if (!dirty.length) break;
          await Promise.all(dirty.map(async (document) => {
            const current = documentsRef.current[document.id];
            if (!current) return;
            const revision = current.revision;
            const saved = await pendingNotes.save(current.id, event.detail.permit);
            if (!saved && pendingNotes.get(current.id)) throw new Error("Unable to flush note.");
            if (documentsRef.current[current.id]?.revision === revision) updateDocuments((items) => items[current.id] ? { ...items, [current.id]: { ...items[current.id], status: "saved", updatedAt: saved?.updatedAt ?? items[current.id].updatedAt } } : items);
          }));
        }
        if (Object.values(documentsRef.current).some((document) => document.status !== "saved")) throw new Error("A note kept changing while export was preparing. Try again after editing stops.");
        window.dispatchEvent(new Event("vellum:flush-pdf-reading-state"));
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const id = activeWorkspaceIdRef.current;
        if (loadedRef.current && id) await persistWorkspace(id, workspaceRef.current, event.detail.permit);
      })());
    };
    window.addEventListener("vellum:flush-space-export", flushForExport);
    return () => window.removeEventListener("vellum:flush-space-export", flushForExport);
  }, [persistWorkspace, space.id, updateDocuments]);
  const flushWorkspaceLayout = useCallback(() => {
    const id = activeWorkspaceIdRef.current;
    if (!loadedRef.current || !id) return;
    window.dispatchEvent(new Event("vellum:flush-pdf-reading-state"));
    void persistWorkspace(id, workspaceRef.current).catch((reason) => setError(message(reason)));
  }, [persistWorkspace]);
  const switchToWorkspace = useCallback(async (id: string) => {
    if (id === workspaceId || !loadedRef.current) return;
    flushPendingSaves();
    window.dispatchEvent(new Event("vellum:flush-pdf-reading-state"));
    await persistWorkspace(workspaceId, workspaceRef.current);
    await switchWorkspace(id);
  }, [flushPendingSaves, persistWorkspace, switchWorkspace, workspaceId]);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const outgoingId = activeWorkspaceIdRef.current;
      if (loadedRef.current && outgoingId) {
        flushPendingSaves();
        window.dispatchEvent(new Event("vellum:flush-pdf-reading-state"));
        try { await persistWorkspace(outgoingId, workspaceRef.current); }
        catch (reason) { if (alive) setError(message(reason)); }
      }
      if (!alive) return;
      activeWorkspaceIdRef.current = null;
      loadedRef.current = false;
      setLoaded(false);
      tabPointerCleanup.current?.();
      setPicker(null); setPickerQuery(""); setDraggingTab(null); setResizingSplit(null); setMaximizedPaneId(null); setNoteTitleToEdit(null); setSplitMenu(null); setFocusedPaneId(null); setPendingExternalDrop(null); setExternalImporting(false); suppressTabClick.current = null;
      internalTabDragActive.current = false;
      externalDropProcessing.current = false;
      externalDropActionTaken.current = false;
      const initial = empty();
      workspaceRef.current = initial;
      setWorkspace(initial);
      try {
        const record = await workspaceRepository.getWorkspace(workspaceId);
        if (!alive) return;
        if (!record) throw new Error("Workspace not found.");
        if (record.spaceId !== space.id) throw new Error("Workspace does not belong to this Space.");
        await workspaceRepository.setLastOpenedWorkspace(space.id, record.id);
        if (!alive) return;
        const { state: restored, repaired } = parseWithRepair(record.stateJson);
        if (repaired) {
          try { await persistWorkspace(record.id, restored); }
          catch (reason) { if (alive) setError(message(reason)); }
          if (!alive) return;
        }
        activeWorkspaceIdRef.current = record.id;
        setWorkspaceName(record.name);
        workspaceRef.current = restored;
        setWorkspace(restored);
      } catch (reason) {
        if (alive) setError(message(reason));
      } finally {
        if (alive && activeWorkspaceIdRef.current === workspaceId) { loadedRef.current = true; setLoaded(true); }
      }
    };
    void load();
    return () => { alive = false; flushPendingSaves(); flushWorkspaceLayout(); };
  }, [flushPendingSaves, flushWorkspaceLayout, persistWorkspace, space.id, workspaceId]);

  useEffect(() => {
    let alive = true;
    setNotesLoading(true);
    notesRepository.list(space.id).then((items) => {
      if (!alive) return;
      updateDocuments((current) => Object.fromEntries(items.map((note) => {
        const existing = current[note.id];
        return [note.id, existing && existing.status !== "saved" ? existing : documentFrom(note)];
      })));
    }).catch((reason) => alive && setError(message(reason))).finally(() => alive && setNotesLoading(false));
    return () => { alive = false; };
  }, [space.id, updateDocuments]);

  useEffect(() => {
    let alive = true;
    documentsRepository.list(space.id).then((items) => {
      if (alive) setManagedDocuments(items);
    }).catch((reason) => alive && setError(message(reason)));
    return () => { alive = false; };
  }, [space.id]);

  useEffect(() => {
    if (!loaded || !noteToOpen) return;
    updateDocuments((current) => ({ ...current, [noteToOpen.note.id]: current[noteToOpen.note.id] ?? documentFrom(noteToOpen.note) }));
    setWorkspace((state) => openNote(state, noteToOpen.note));
    if (noteToOpen.editTitle) setNoteTitleToEdit(noteToOpen.note.id);
    onNoteOpened();
  }, [loaded, noteToOpen, onNoteOpened, updateDocuments]);

  useEffect(() => {
    if (!loaded) return;
    const timer = window.setTimeout(() => void persistWorkspace(workspaceId, workspace).catch((reason) => setError(message(reason))), 300);
    return () => window.clearTimeout(timer);
  }, [workspace, loaded, persistWorkspace, workspaceId]);

  useEffect(() => {
    window.addEventListener("pagehide", flushPendingSaves);
    window.addEventListener("beforeunload", flushPendingSaves);
    window.addEventListener("pagehide", flushWorkspaceLayout);
    window.addEventListener("beforeunload", flushWorkspaceLayout);
    return () => {
      window.removeEventListener("pagehide", flushPendingSaves);
      window.removeEventListener("beforeunload", flushPendingSaves);
      window.removeEventListener("pagehide", flushWorkspaceLayout);
      window.removeEventListener("beforeunload", flushWorkspaceLayout);
      flushPendingSaves();
      flushWorkspaceLayout();
    };
  }, [flushPendingSaves, flushWorkspaceLayout]);

  useEffect(() => {
    if (!picker) return;
    const dismissOnEscape = (event: KeyboardEvent) => { if (!event.isComposing && event.key !== "Process" && event.key !== "Dead" && event.key === "Escape") setPicker(null); };
    const dismissOnOutsidePress = (event: PointerEvent) => { if (!pickerRef.current?.contains(event.target as HTMLElement)) setPicker(null); };
    window.addEventListener("keydown", dismissOnEscape);
    window.addEventListener("pointerdown", dismissOnOutsidePress);
    return () => { window.removeEventListener("keydown", dismissOnEscape); window.removeEventListener("pointerdown", dismissOnOutsidePress); };
  }, [picker]);

  useEffect(() => { const focus = (event: Event) => { const pane = (event.target as HTMLElement).closest<HTMLElement>(".workspace-pane"); if (!pane) return; const id = paneIds(workspace.root)[[...document.querySelectorAll(".workspace-pane")].indexOf(pane)]; if (id) setFocusedPaneId(id); }; window.addEventListener("pointerdown", focus); window.addEventListener("focusin", focus); return () => { window.removeEventListener("pointerdown", focus); window.removeEventListener("focusin", focus); }; }, [workspace.root]);
  useEffect(() => { if (!focusedPaneId || !findPane(workspace.root, focusedPaneId)) setFocusedPaneId(paneIds(workspace.root)[0] ?? null); }, [workspace.root, focusedPaneId]);
  const update = useCallback((fn: (value: WorkspaceState) => WorkspaceState) => {
    setWorkspace((current) => {
      const next = fn(current);
      workspaceRef.current = next;
      return next;
    });
  }, []);
  useEffect(() => {
    const follow = (event: Event) => {
      const detail = (event as CustomEvent<{ targetId: string; targetSpaceId: string; sourceId?: string; paneId?: string; mode: "replace" | "new"; handled: boolean }>).detail;
      if (detail.targetSpaceId !== space.id || !detail.paneId || !findPane(workspaceRef.current.root, detail.paneId)) return;
      detail.handled = true;
      void (async () => {
        if (detail.sourceId) await pendingNotes.save(detail.sourceId);
        const note = documentsRef.current[detail.targetId] ?? (await notesRepository.list(space.id)).find((item) => item.id === detail.targetId);
        if (!note) throw new Error("Linked note is unavailable.");
        updateDocuments((current) => current[note.id] ? current : { ...current, [note.id]: documentFrom(note) });
        update((state) => openInPane(state, detail.paneId!, detail.mode, note));
      })().catch((reason) => setError(message(reason)));
    };
    window.addEventListener("vellum:open-note-link", follow);
    return () => window.removeEventListener("vellum:open-note-link", follow);
  }, [space.id, update, updateDocuments]);
  useEffect(() => {
    const deleted = (event: Event) => {
      const detail = (event as CustomEvent<{ kind: "note" | "document"; id: string; spaceId?: string }>).detail;
      if (!detail || (detail.spaceId && detail.spaceId !== space.id)) return;
      for (const timer of saveTimers.current.values()) window.clearTimeout(timer);
      saveTimers.current.delete(detail.id);
      updateDocuments((current) => { if (!current[detail.id]) return current; const next = { ...current }; delete next[detail.id]; return next; });
      update((current) => removeResourceFromWorkspace(current, detail.id, detail.kind));
    };
    window.addEventListener("vellum:resource-deleted", deleted);
    return () => window.removeEventListener("vellum:resource-deleted", deleted);
  }, [space.id, update, updateDocuments]);
  const updateTabReadingState = useCallback((tabId: string, readingState: Partial<WorkspaceTabViewState>) => {
    const next = updateTabViewState(workspaceRef.current, tabId, readingState);
    workspaceRef.current = next;
    setWorkspace(next);
  }, []);
  const changeNote = (id: string, content: string) => {
    const document = documentsRef.current[id];
    if (!document) return;
    const revision = pendingNotes.stage(id, content).revision;
    updateDocuments((current) => ({ ...current, [id]: { ...current[id], content, revision, status: "saving" } }));
    scheduleSave(id, revision);
  };
  const renameNote = async (id: string, title: string) => {
    const renamed = await notesRepository.rename(id, title);
    updateDocuments((current) => current[id] ? { ...current, [id]: { ...current[id], title: renamed.title, updatedAt: renamed.updatedAt } } : current);
    setWorkspace((state) => ({ ...state, root: renameResource(state.root, id, "note", renamed.title) }));
  };
  const createNoteResource = async (): Promise<WorkspaceResource> => {
    const created = await notesRepository.create(space.id, "Untitled");
    const note = documentFrom(created);
    updateDocuments((current) => ({ ...current, [created.id]: note }));
    return { resourceId: created.id, title: created.title, resourceKind: "note" };
  };
  const updateRenamedResource = (resourceId: string, resourceKind: Tab["resourceKind"], title: string) => {
    if (resourceKind === "note") updateDocuments((current) => current[resourceId] ? { ...current, [resourceId]: { ...current[resourceId], title } } : current);
    else setManagedDocuments((current) => current.map((document) => document.id === resourceId ? { ...document, title } : document));
    setWorkspace((state) => ({ ...state, root: renameResource(state.root, resourceId, resourceKind, title) }));
  };
  useEffect(() => {
    const applyRename = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const { resourceId, resourceKind, title } = event.detail as { resourceId: string; resourceKind: Tab["resourceKind"]; title: string };
      updateRenamedResource(resourceId, resourceKind, title);
    };
    window.addEventListener("vellum:workspace-resource-renamed", applyRename);
    return () => window.removeEventListener("vellum:workspace-resource-renamed", applyRename);
  }, [updateRenamedResource]);
  const importExternalResources = useCallback(async (target: ExternalDropTarget, paths: string[], action: "replace" | "new" | "import") => {
    const { notes, documents: documentPaths, unsupported } = classifyImportPaths(paths);
    if (!notes.length && !documentPaths.length) {
      setError("No supported note or document files were dropped.");
      externalDropProcessing.current = false;
      externalDropActionTaken.current = false;
      return;
    }
    setExternalImporting(true);
    setError(null);
    try {
      const [noteResult, documentResult] = await Promise.allSettled([
        notes.length ? notesRepository.import(space.id, notes) : Promise.resolve([]),
        documentPaths.length ? documentsRepository.import(space.id, documentPaths) : Promise.resolve([]),
      ]);
      const importedNotes = noteResult.status === "fulfilled" ? noteResult.value : [];
      const importedDocuments = documentResult.status === "fulfilled" ? documentResult.value : [];
      updateDocuments((current) => ({ ...current, ...Object.fromEntries(importedNotes.map((note) => [note.id, documentFrom(note)])) }));
      if (importedDocuments.length) setManagedDocuments((current) => mergeManagedDocuments(current, importedDocuments));
      if (action !== "import") {
        const resources: WorkspaceResource[] = [
          ...importedNotes.map((note) => ({ resourceId: note.id, title: note.title, resourceKind: "note" as const })),
          ...importedDocuments.map(documentResource),
        ];
        flushPendingSaves();
        setWorkspace((state) => applyExternalResources(state, target, action, resources));
      }
      const parts = [importedNotes.length ? importedNotes.length + " note" + (importedNotes.length === 1 ? "" : "s") : "", importedDocuments.length ? importedDocuments.length + " document" + (importedDocuments.length === 1 ? "" : "s") : ""].filter(Boolean);
      const failed = [noteResult, documentResult].find((result): result is PromiseRejectedResult => result.status === "rejected");
      if (failed) setError((parts.length ? "Imported " + parts.join(" and ") + ". " : "") + "Some files could not be imported: " + message(failed.reason));
      else setError("Imported " + parts.join(" and ") + "." + (unsupported.length ? " Skipped " + unsupported.length + " unsupported file" + (unsupported.length === 1 ? "." : "s.") : ""));
    } catch (reason) {
      setError(message(reason));
    } finally {
      setExternalImporting(false);
      externalDropProcessing.current = false;
      externalDropActionTaken.current = false;
    }
  }, [flushPendingSaves, space.id, updateDocuments]);
  useEffect(() => {
    const clearPreview = () => {
      document.querySelectorAll<HTMLElement>(".workspace-pane[data-external-drop]").forEach((pane) => {
        delete pane.dataset.externalDrop;
        delete pane.dataset.dropEdge;
      });
    };
    const targetAt = (position: { x: number; y: number }): ExternalDropTarget | null => {
      const scale = window.devicePixelRatio || 1;
      const element = document.elementFromPoint(position.x / scale, position.y / scale) as HTMLElement | null;
      const paneElement = element?.closest<HTMLElement>(".workspace-pane");
      const paneId = paneElement ? paneIds(workspace.root)[[...document.querySelectorAll<HTMLElement>(".workspace-pane")].indexOf(paneElement)] : undefined;
      const pane = paneId ? findPane(workspace.root, paneId) : null;
      if (!paneElement || !paneId || !pane) return null;
      const edge = externalDropEdge(paneElement, position.x / scale, position.y / scale);
      if (edge) return { paneId, kind: "edge", position: edge };
      if (element?.closest(".pane-tabs")) return { paneId, kind: "tab" };
      return { paneId, kind: pane.tabs.length ? "center" : "empty" };
    };
    const showPreview = (target: ExternalDropTarget | null) => {
      clearPreview();
      if (!target) return;
      const pane = [...document.querySelectorAll<HTMLElement>(".workspace-pane")][paneIds(workspace.root).indexOf(target.paneId)];
      if (!pane) return;
      pane.dataset.externalDrop = target.kind;
      if (target.kind === "edge" && target.position) pane.dataset.dropEdge = target.position;
    };
    const nativeDrop = (event: Event) => {
      const payload = (event as CustomEvent<NativeWorkspaceDrop>).detail;
      if (internalTabDragActive.current || draggingTab) {
        clearPreview();
        return;
      }
      if (payload.type === "leave") { clearPreview(); return; }
      if (payload.type === "enter" || payload.type === "over") {
        if (payload.position) showPreview(targetAt(payload.position));
        return;
      }
      if (payload.type !== "drop" || !payload.position || !payload.paths) return;
      if (externalDropProcessing.current) return;
      const classified = classifyImportPaths(payload.paths);
      if (!classified.notes.length && !classified.documents.length) {
        clearPreview();
        setError("No supported note or document files were dropped.");
        return;
      }
      const target = targetAt(payload.position);
      clearPreview();
      if (!target) { setError("Drop files onto a workspace pane to import them."); return; }
      externalDropProcessing.current = true;
      externalDropActionTaken.current = false;
      if (target.kind === "center") { setPendingExternalDrop({ target, paths: payload.paths }); return; }
      void importExternalResources(target, payload.paths, "new");
    };
    window.addEventListener("vellum:external-workspace-drop", nativeDrop);
    return () => { window.removeEventListener("vellum:external-workspace-drop", nativeDrop); clearPreview(); };
  }, [draggingTab, importExternalResources, workspace.root]);
  const openPicker = (paneId: string, mode: Picker["mode"], category?: PickerCategory) => {
    if (category) {
      setLastPickerCategory(category);
      setPicker((current) => current ? { ...current, category } : current);
      return;
    }
    const activeTab = findPane(workspace.root, paneId)?.tabs.find((tab) => tab.id === findPane(workspace.root, paneId)?.activeTabId);
    const defaultCategory = mode === "replace" && activeTab ? activeTab.resourceKind === "note" ? "notes" : "documents" : lastPickerCategory;
    setPickerQuery("");
    setPicker({ paneId, mode, category: defaultCategory });
  };
  const splitPane = (paneId: string, position: SplitPosition, anchor: HTMLElement) => {
    const bounds = anchor.closest(".workspace-pane")?.getBoundingClientRect();
    const horizontal = position === "left" || position === "right";
    if (!bounds || (horizontal ? bounds.width < 343 : bounds.height < 231)) return;
    const newPaneId = crypto.randomUUID();
    setWorkspace((state) => splitAt(state, paneId, position, newPaneId));
    setPickerQuery("");
    setPicker({ paneId: newPaneId, mode: "new", category: lastPickerCategory });
    setSplitMenu(null);
  };
  const resizeSplit = (event: ReactPointerEvent<HTMLDivElement>, id: string, axis: Split["axis"], initialRatio: number) => {
    event.preventDefault();
    event.stopPropagation();
    const divider = event.currentTarget;
    const pointerId = event.pointerId;
    const container = divider.parentElement;
    if (!container) return;
    divider.setPointerCapture(pointerId);
    document.body.classList.add("is-resizing-workspace");
    const bounds = container.getBoundingClientRect();
    const length = axis === "horizontal" ? bounds.width : bounds.height;
    const origin = axis === "horizontal" ? bounds.left : bounds.top;
    const minimum = Math.min(.5, (axis === "horizontal" ? 168 : 112) / Math.max(length, 1));
    const ratioAt = (pointer: PointerEvent) => Math.max(minimum, Math.min(1 - minimum, ((axis === "horizontal" ? pointer.clientX : pointer.clientY) - origin) / length));
    const cleanup = () => { document.body.classList.remove("is-resizing-workspace"); window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", finish); window.removeEventListener("pointercancel", cancel); divider.removeEventListener("lostpointercapture", cancel); if (divider.hasPointerCapture(pointerId)) divider.releasePointerCapture(pointerId); };
    const move = (pointer: PointerEvent) => { if (pointer.pointerId === pointerId) setResizingSplit({ id, ratio: ratioAt(pointer) }); };
    const finish = (pointer: PointerEvent) => { if (pointer.pointerId !== pointerId) return; update((state) => setSplitRatio(state, id, ratioAt(pointer))); setResizingSplit(null); cleanup(); };
    const cancel = () => { setResizingSplit(null); cleanup(); };
    setResizingSplit({ id, ratio: initialRatio });
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    divider.addEventListener("lostpointercapture", cancel);
  };
  const activeMaximizedPaneId = maximizedPaneId && findPane(workspace.root, maximizedPaneId) ? maximizedPaneId : null;
  const clearTabDropPreview = () => document.querySelectorAll<HTMLElement>(".workspace-pane[data-tab-drop-edge]").forEach((pane) => delete pane.dataset.tabDropEdge);
  const updateTabPreview = (pointer: PointerEvent, pending: PendingTabPointer) => {
    if (tabPreviewFrame.current !== null) return;
    tabPreviewFrame.current = window.requestAnimationFrame(() => {
      tabPreviewFrame.current = null;
      setTabDragPreview({ title: pending.title, left: pointer.clientX - pending.offsetX, top: pointer.clientY - pending.offsetY, width: pending.width, height: pending.height });
    });
  };
  const stopTabAutoScroll = () => {
    if (tabAutoScrollFrame.current !== null) window.cancelAnimationFrame(tabAutoScrollFrame.current);
    tabAutoScrollFrame.current = null;
    tabAutoScrollTarget.current = null;
  };
  const updateTabAutoScroll = (element: HTMLElement | null, clientX: number) => {
    if (!element) return stopTabAutoScroll();
    const bounds = element.getBoundingClientRect();
    const edge = 28;
    const direction = clientX < bounds.left + edge ? -1 : clientX > bounds.right - edge ? 1 : null;
    if (!direction || element.scrollWidth <= element.clientWidth) return stopTabAutoScroll();
    tabAutoScrollTarget.current = { element, direction };
    if (tabAutoScrollFrame.current !== null) return;
    const scroll = () => {
      const target = tabAutoScrollTarget.current;
      if (!target) { tabAutoScrollFrame.current = null; return; }
      target.element.scrollLeft += target.direction * 10;
      tabAutoScrollFrame.current = window.requestAnimationFrame(scroll);
    };
    tabAutoScrollFrame.current = window.requestAnimationFrame(scroll);
  };
  const startTabDrag = (event: ReactPointerEvent<HTMLElement>, paneId: string, tabId: string, insertionIndex: number) => {
    if (event.button !== 0 || !event.isPrimary || (event.target as HTMLElement).closest(".pane-tab-close")) return;
    tabPointerCleanup.current?.();
    const source = event.currentTarget;
    const sourceBounds = source.getBoundingClientRect();
    const sourceTab = findPane(workspaceRef.current.root, paneId)?.tabs.find((tab) => tab.id === tabId);
    if (!sourceTab) return;
    pendingTabPointer.current = { pointerId: event.pointerId, paneId, tabId, title: sourceTab.title, insertionIndex, startX: event.clientX, startY: event.clientY, offsetX: event.clientX - sourceBounds.left, offsetY: event.clientY - sourceBounds.top, width: sourceBounds.width, height: sourceBounds.height };
    tabEdgeDrop.current = null;
    const finish = (commit: boolean) => {
      const drag = activeTabPointerDrag.current;
      const edgeDrop = tabEdgeDrop.current;
      pendingTabPointer.current = null;
      activeTabPointerDrag.current = null;
      tabEdgeDrop.current = null;
      internalTabDragActive.current = false;
      window.dispatchEvent(new CustomEvent("vellum:internal-drag-end"));
      stopTabAutoScroll();
      clearTabDropPreview();
      if (tabPreviewFrame.current !== null) window.cancelAnimationFrame(tabPreviewFrame.current);
      tabPreviewFrame.current = null;
      setTabDragPreview(null);
      document.body.classList.remove("is-dragging-workspace-tab");
      cleanup();
      setDraggingTab(null);
      if (!commit || !drag) return;
      flushPendingSaves();
      if (edgeDrop) update((state) => moveTabToSplit(state, drag.paneId, edgeDrop.paneId, drag.tabId, edgeDrop.position));
      else update((state) => moveTab(state, drag.paneId, drag.destinationPaneId, drag.tabId, drag.insertionIndex));
      suppressTabClick.current = drag.tabId;
      window.setTimeout(() => { if (suppressTabClick.current === drag.tabId) suppressTabClick.current = null; }, 150);
    };
    const move = (pointer: PointerEvent) => {
      const pending = pendingTabPointer.current;
      if (!pending || pointer.pointerId !== pending.pointerId) return;
      if (!activeTabPointerDrag.current) {
        if (Math.hypot(pointer.clientX - pending.startX, pointer.clientY - pending.startY) < 5) return;
        source.setPointerCapture(event.pointerId);
        const drag = { paneId: pending.paneId, tabId: pending.tabId, destinationPaneId: pending.paneId, insertionIndex: pending.insertionIndex };
        activeTabPointerDrag.current = drag;
        internalTabDragActive.current = true;
        window.dispatchEvent(new CustomEvent("vellum:internal-drag-start", { detail: { kind: "workspace-tab", id: pending.tabId } }));
        document.body.classList.add("is-dragging-workspace-tab");
        setDraggingTab(drag);
        setTabDragPreview({ title: pending.title, left: pointer.clientX - pending.offsetX, top: pointer.clientY - pending.offsetY, width: pending.width, height: pending.height });
      }
      pointer.preventDefault();
      updateTabPreview(pointer, pending);
      const element = document.elementFromPoint(pointer.clientX, pointer.clientY) as HTMLElement | null;
      const paneElement = element?.closest<HTMLElement>(".workspace-pane");
      const paneList = [...document.querySelectorAll<HTMLElement>(".workspace-pane")];
      const paneId = paneElement ? paneIds(workspaceRef.current.root)[paneList.indexOf(paneElement)] : undefined;
      const tabBar = element?.closest<HTMLElement>(".pane-tabs");
      if (paneId && tabBar) {
        const pane = findPane(workspaceRef.current.root, paneId);
        if (pane && paneId) {
          const insertion = tabInsertionIndex({ target: element ?? tabBar, currentTarget: tabBar, clientX: pointer.clientX }, pane.tabs, activeTabPointerDrag.current?.destinationPaneId === paneId ? activeTabPointerDrag.current.insertionIndex : undefined);
          const drag = { ...activeTabPointerDrag.current!, destinationPaneId: paneId, insertionIndex: insertion };
          activeTabPointerDrag.current = drag;
          tabEdgeDrop.current = null;
          clearTabDropPreview();
          updateTabAutoScroll(tabBar, pointer.clientX);
          setDraggingTab((current) => current && (current.destinationPaneId !== paneId || current.insertionIndex !== insertion) ? drag : current);
          return;
        }
      }
      updateTabAutoScroll(null, pointer.clientX);
      const edge = paneElement ? tabDropEdge(paneElement, pointer.clientX, pointer.clientY) : null;
      clearTabDropPreview();
      if (paneId && edge) {
        paneElement!.dataset.tabDropEdge = edge;
        tabEdgeDrop.current = { paneId, position: edge };
        setDraggingTab((current) => current?.destinationPaneId === "" ? current : current ? { ...current, destinationPaneId: "" } : current);
      } else {
        const pane = paneId ? findPane(workspaceRef.current.root, paneId) : null;
        if (pane && paneId) {
          const drag = { ...activeTabPointerDrag.current!, destinationPaneId: paneId, insertionIndex: pane.tabs.length };
          activeTabPointerDrag.current = drag;
          tabEdgeDrop.current = null;
          setDraggingTab((current) => current && (current.destinationPaneId !== paneId || current.insertionIndex !== pane.tabs.length) ? drag : current);
        } else {
          tabEdgeDrop.current = null;
          setDraggingTab((current) => current?.destinationPaneId === "" ? current : current ? { ...current, destinationPaneId: "" } : current);
        }
      }
    };
    const up = (pointer: PointerEvent) => { if (pointer.pointerId === event.pointerId) finish(true); };
    const cancel = (pointer: PointerEvent) => { if (pointer.pointerId === event.pointerId) finish(false); };
    const escape = (key: KeyboardEvent) => { if (key.key === "Escape") { key.preventDefault(); finish(false); } };
    const cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape);
      if (source.hasPointerCapture(event.pointerId)) source.releasePointerCapture(event.pointerId);
      tabPointerCleanup.current = null;
    };
    tabPointerCleanup.current = () => finish(false);
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape);
  };
  const selectTab = (paneId: string, item: Tab, activeTabId: string | null) => {
    if (suppressTabClick.current === item.id) { suppressTabClick.current = null; return; }
    const pane = findPane(workspace.root, paneId);
    const currentActiveTabId = pane?.activeTabId ?? activeTabId;
    if (item.id === currentActiveTabId) openPicker(paneId, "replace");
    else {
      window.dispatchEvent(new Event("vellum:flush-note-view-state"));
      flushPendingSaves();
      update((state) => activate(state, paneId, item.id));
    }
  };
  const isTabAvailable = useCallback((tab: Tab) => tab.resourceKind !== "note" || Boolean(documents[tab.resourceId]), [documents]);
  const isTabAvailableRef = useRef(isTabAvailable);
  isTabAvailableRef.current = isTabAvailable;
  const focusedPaneIdRef = useRef(focusedPaneId);
  focusedPaneIdRef.current = focusedPaneId;
  const reopenClosed = useCallback((paneId: string) => update((state) => reopenClosedItem(state, paneId, isTabAvailableRef.current)), [update]);
  const reopenPane = useCallback((paneId: string) => update((state) => reopenClosedPane(state, paneId, isTabAvailableRef.current)), [update]);
  const hasEligibleClosedTab = workspace.recentlyClosed.some((entry) => (isClosedTab(entry) && isTabAvailable(entry.tab)) || (isClosedPane(entry) && isPaneEligible(entry, isTabAvailable)));
  (window as unknown as { vellumCanReopenClosedTab?: boolean }).vellumCanReopenClosedTab = hasEligibleClosedTab;
  useEffect(() => {
    const reopen = (event: Event) => {
      const command = (event as CustomEvent<string>).detail;
      const current = workspaceRef.current;
      const paneId = focusedPaneIdRef.current ?? paneIds(current.root)[0];
      if (!paneId) return;
      const pane = findPane(current.root, paneId);
      if (command === "resource.rename") {
        const tab = pane?.tabs.find((item) => item.id === pane.activeTabId);
        if (pane && tab) window.dispatchEvent(new CustomEvent("vellum:workspace-rename-resource", { detail: { paneId: pane.id, tabId: tab.id } }));
        return;
      }
      if (command === "workspace.replace") { openPicker(paneId, "replace"); return; }
      if (command === "workspace.new-tab") { openPicker(paneId, "new"); return; }
      if (command === "workspace.close-tab") {
        if (pane?.activeTabId) update((state) => closeTabInState(state, paneId, pane.activeTabId!));
        return;
      }
      if (command === "workspace.next-tab" || command === "workspace.previous-tab") {
        if (pane?.tabs.length) {
          const currentIndex = Math.max(0, pane.tabs.findIndex((item) => item.id === pane.activeTabId));
          const offset = command === "workspace.next-tab" ? 1 : -1;
          const next = pane.tabs[(currentIndex + offset + pane.tabs.length) % pane.tabs.length];
          update((state) => activate(state, paneId, next.id));
        }
        return;
      }
      if (command === "workspace.split-right" || command === "workspace.split-below") {
        const anchor = [...document.querySelectorAll<HTMLElement>(".workspace-pane[data-pane-id]")].find((item) => item.dataset.paneId === paneId);
        if (anchor) splitPane(paneId, command === "workspace.split-right" ? "right" : "below", anchor);
        return;
      }
      if (command === "workspace.focus-next-pane") {
        const panes = paneIds(current.root);
        if (panes.length > 1) setFocusedPaneId(panes[(panes.indexOf(paneId) + 1) % panes.length]);
        return;
      }
      if (command === "workspace.maximize-pane") { setMaximizedPaneId((active) => active === paneId ? null : paneId); return; }
      const action = command === "workspace.reopen-tab" ? "item" : command === "workspace.reopen-pane" ? "pane" : null;
      if (!action) return;
      const available = isTabAvailableRef.current;
      if (action === "item") {
        const eligible = current.recentlyClosed.some((entry) => (isClosedTab(entry) && available(entry.tab)) || (isClosedPane(entry) && isPaneEligible(entry, available)));
        if (!eligible) return;
        reopenClosed(paneId);
      } else {
        const eligible = current.recentlyClosed.some((entry) => isClosedPane(entry) && isPaneEligible(entry, available));
        if (!eligible) return;
        reopenPane(paneId);
      }
    };
    const menuReopen = (event: Event) => reopenClosed((event as CustomEvent<string>).detail);
    window.addEventListener("vellum:shortcut-command", reopen);
    window.addEventListener("vellum:reopen-closed-tab", menuReopen);
    return () => {
      window.removeEventListener("vellum:shortcut-command", reopen);
      window.removeEventListener("vellum:reopen-closed-tab", menuReopen);
    };
  }, [openPicker, reopenClosed, reopenPane, splitPane, update]);
  const resolveExternalDrop = (action: "replace" | "new" | "import") => {
    if (!pendingExternalDrop || externalDropActionTaken.current) return;
    externalDropActionTaken.current = true;
    const pending = pendingExternalDrop;
    setPendingExternalDrop(null);
    void importExternalResources(pending.target, pending.paths, action);
  };
  const cancelExternalDrop = () => {
    externalDropProcessing.current = false;
    externalDropActionTaken.current = false;
    setPendingExternalDrop(null);
  };
  const resources: WorkspaceResource[] = [
    ...Object.values(documents).map((note) => ({ resourceId: note.id, title: note.title, resourceKind: "note" as const })),
    ...managedDocuments.map(documentResource),
  ];
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ item: SearchItem; handled: boolean }>).detail;
      if (!detail || detail.item.spaceId !== space.id || (detail.item.kind !== "note" && detail.item.kind !== "document")) return;
      const paneId = focusedPaneIdRef.current ?? paneIds(workspaceRef.current.root)[0];
      if (!paneId) return;
      detail.handled = true;
      window.dispatchEvent(new Event("vellum:flush-note-view-state"));
      flushPendingSaves();
      const item = detail.item;
      if (item.kind === "note" && !documentsRef.current[item.id]) updateDocuments((current) => ({ ...current, [item.id]: documentFrom(item.source) }));
      const resource: WorkspaceResource = item.kind === "note"
        ? { resourceKind: "note", resourceId: item.id, title: item.title }
        : documentResource(item.source);
      update((state) => openResourcesInPane(state, paneId, "new", [resource]));
    };
    window.addEventListener("vellum:search-new-tab", open);
    return () => window.removeEventListener("vellum:search-new-tab", open);
  }, [flushPendingSaves, space.id, update, updateDocuments]);
  useEffect(() => {
    const follow = (event: Event) => {
      const detail = (event as CustomEvent<{ documentId: string; page: number; sourceId?: string; paneId?: string; handled: boolean }>).detail;
      if (!detail?.paneId || !findPane(workspaceRef.current.root, detail.paneId)) return;
      const document = managedDocuments.find((item) => item.id === detail.documentId && item.spaceId === space.id && item.fileType.toLowerCase() === "pdf");
      if (!document) return;
      detail.handled = true;
      const paneId = detail.paneId;
      void (async () => {
        if (detail.sourceId) await pendingNotes.save(detail.sourceId);
        flushPendingSaves();
        update((state) => {
          const next = openResourcesInPane(state, paneId, "new", [documentResource(document)]);
          const tab = findPane(next.root, paneId)?.tabs.find((item) => item.id === findPane(next.root, paneId)?.activeTabId);
          return tab ? updateTabViewState(next, tab.id, { pdfPage: detail.page, scrollTop: 0 }) : next;
        });
        window.requestAnimationFrame(() => window.dispatchEvent(new CustomEvent("vellum:pdf-go-to-page", { detail: { documentId: document.id, page: detail.page } })));
      })().catch((reason) => setError(message(reason)));
    };
    window.addEventListener("vellum:open-pdf-reference", follow);
    return () => window.removeEventListener("vellum:open-pdf-reference", follow);
  }, [managedDocuments, space.id, flushPendingSaves, update]);
  const recentActiveTabs = useRef(new Map<string, string>());
  useEffect(() => {
    const next = new Map<string, string>();
    const visit = (node: Node | null) => {
      if (!node) return;
      if (node.kind === "split") { visit(node.first); visit(node.second); return; }
      const tab = node.tabs.find((item) => item.id === node.activeTabId);
      if (!tab) return;
      next.set(node.id, `${tab.id}:${tab.resourceId}`);
      if (recentActiveTabs.current.get(node.id) !== next.get(node.id)) recordRecentSearchResource(tab.resourceKind === "note" ? "note" : "document", tab.resourceId, space.id);
    };
    visit(workspace.root);
    recentActiveTabs.current = next;
  }, [workspace.root]);
  return <><section className="workspace-page"><header className="workspace-toolbar"><button className="icon-button" onClick={() => { flushPendingSaves(); flushWorkspaceLayout(); leave(); }} aria-label="Back to Space"><ArrowLeft size={16} /></button><span>{space.name}</span><span className="workspace-toolbar-spacer" /><WorkspaceSwitcher spaceId={space.id} workspaceId={workspaceId} workspaceName={workspaceName} switchWorkspace={switchToWorkspace} onRenamed={setWorkspaceName} onManage={manageWorkspaces} /><span>{commandShortcutLabel("workspace.replace", platform)}</span></header>{error && <p className="status-message">{error}</p>}{externalImporting && <p className="workspace-import-status" role="status">Importing dropped files…</p>}{!loaded ? <p className="workspace-empty">Restoring workspace…</p> : workspace.root ? <WorkspaceNodeReplacement node={workspace.root} picker={picker} pickerQuery={pickerQuery} setPickerQuery={setPickerQuery} openPicker={openPicker} closePicker={() => setPicker(null)} pickerRef={pickerRef} flushPendingSaves={flushPendingSaves} draggingTab={draggingTab} placeholderWidth={tabDragPreview?.width} startTabDrag={startTabDrag} selectTab={selectTab} splitMenu={splitMenu} setSplitMenu={setSplitMenu} splitPane={splitPane} maximizedPaneId={activeMaximizedPaneId} toggleMaximize={(id) => setMaximizedPaneId((current) => current === id ? null : id)} resizingSplit={resizingSplit} resizeSplit={resizeSplit} update={update} updateTabReadingState={updateTabReadingState} documents={documents} resources={resources} notesLoading={notesLoading} changeNote={changeNote} renameNote={renameNote} createNoteResource={createNoteResource} noteTitleToEdit={noteTitleToEdit} onTitleEditStarted={() => setNoteTitleToEdit(null)} /> : <div className="workspace-empty"><p>No panes open.</p><button className="button" onClick={() => update(() => empty())}>Open workspace</button></div>}</section>{tabDragPreview && <div className="workspace-tab-drag-preview" style={{ left: tabDragPreview.left, top: tabDragPreview.top, width: tabDragPreview.width, height: tabDragPreview.height }} aria-hidden="true"><span>{tabDragPreview.title}</span></div>}{pendingExternalDrop && <ExternalDropDialog pathCount={pendingExternalDrop.paths.length} onImport={() => resolveExternalDrop("import")} onOpenInNewTab={() => resolveExternalDrop("new")} onReplace={() => resolveExternalDrop("replace")} onCancel={cancelExternalDrop} />}</>;
}

function ExternalDropDialog({ pathCount, onImport, onOpenInNewTab, onReplace, onCancel }: { pathCount: number; onImport: () => void; onOpenInNewTab: () => void; onReplace: () => void; onCancel: () => void }) {
  return <div className="modal-backdrop" role="presentation"><section className="dialog external-drop-dialog" role="dialog" aria-modal="true" aria-labelledby="open-dropped-file-title"><header><h2 id="open-dropped-file-title">Open dropped file{pathCount === 1 ? "" : "s"}</h2><button className="icon-button" onClick={onCancel} aria-label="Cancel"><X size={16} /></button></header><div className="external-drop-options"><p>Choose how to use {pathCount === 1 ? "this file" : "these files"} in this pane.</p><button className="external-drop-option is-primary" onClick={onOpenInNewTab}><FilePlus2 size={18} /><span><strong>Open in a new tab</strong><small>Keep the current document open and add the imported files here.</small></span></button><button className="external-drop-option" onClick={onReplace}><ArrowRightLeft size={18} /><span><strong>Replace current document</strong><small>Import the files and replace the active tab with the first result.</small></span></button><button className="external-drop-option" onClick={onImport}><FileUp size={18} /><span><strong>Import only</strong><small>Add the files to this Space without opening them.</small></span></button></div></section></div>;
}

function WorkspaceSwitcher({ spaceId, workspaceId, workspaceName, switchWorkspace, onRenamed, onManage }: { spaceId: string; workspaceId: string; workspaceName: string; switchWorkspace: (id: string) => Promise<void>; onRenamed: (name: string) => void; onManage: () => void }) {
  const [open, setOpen] = useState(false), [workspaces, setWorkspaces] = useState<WorkspaceRecord[]>([]), [query, setQuery] = useState(""), [switching, setSwitching] = useState(false), [renaming, setRenaming] = useState(false), [draft, setDraft] = useState(workspaceName), [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), creating = useRef(false), switchingRef = useRef(false);
  const load = useCallback(async () => { try { setWorkspaces(await workspaceRepository.listWorkspaces(spaceId)); } catch (reason) { setError(message(reason)); } }, [spaceId]);
  useEffect(() => { setDraft(workspaceName); }, [workspaceName]);
  useEffect(() => { if (!open) return; void load(); requestAnimationFrame(() => input.current?.focus()); const dismiss = (event: PointerEvent) => { if (!root.current?.contains(event.target as globalThis.Node)) setOpen(false); }; const key = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); setOpen(false); setRenaming(false); } }; window.addEventListener("pointerdown", dismiss); window.addEventListener("keydown", key); return () => { window.removeEventListener("pointerdown", dismiss); window.removeEventListener("keydown", key); }; }, [load, open]);
  const select = async (id: string) => { if (id === workspaceId || switchingRef.current) return; switchingRef.current = true; setSwitching(true); setError(null); try { await switchWorkspace(id); setOpen(false); } catch (reason) { setError(message(reason)); } finally { switchingRef.current = false; setSwitching(false); } };
  const create = async () => { if (creating.current || switching) return; creating.current = true; setSwitching(true); let created: WorkspaceRecord | null = null; try { const name = nextWorkspaceName(workspaces); created = await workspaceRepository.createWorkspace(spaceId, name); const workspace = await workspaceRepository.saveWorkspaceState(created.id, { version: 1, stateJson: createEmptyWorkspaceStateJson() }); await select(workspace.id); } catch (reason) { if (created) await workspaceRepository.deleteWorkspace(created.id).catch(() => undefined); setError(message(reason)); } finally { creating.current = false; setSwitching(false); } };
  const rename = async () => { const name = draft.trim(); if (!name) { setDraft(workspaceName); setRenaming(false); return; } try { const workspace = await workspaceRepository.renameWorkspace(workspaceId, name); onRenamed(workspace.name); setRenaming(false); await load(); } catch (reason) { setError(message(reason)); } };
  const filtered = workspaces.filter((workspace) => workspace.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <div className="workspace-switcher" ref={root}><button className="workspace-switcher-trigger" onClick={() => setOpen((value) => !value)} aria-label="Switch workspace" aria-haspopup="dialog" aria-expanded={open}><span>{workspaceName}</span><ChevronDown size={13} /></button>{open && <div className="workspace-switcher-popover" role="dialog" aria-label="Switch workspace"><div className="workspace-switcher-search"><Search size={14} /><input ref={input} value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "ArrowDown") { event.preventDefault(); root.current?.querySelector<HTMLButtonElement>("[data-workspace-option]")?.focus(); } }} placeholder="Search workspaces…" /></div>{error && <p className="workspace-switcher-error" role="alert">{error}</p>}<div className="workspace-switcher-list">{filtered.length ? filtered.map((workspace) => <button key={workspace.id} data-workspace-option onClick={() => void select(workspace.id)} disabled={switching} className={workspace.id === workspaceId ? "is-current" : ""}><span>{workspace.name}</span>{workspace.id === workspaceId && <Check size={14} aria-label="Current workspace" />}</button>) : <p>No matching workspaces.</p>}</div><div className="workspace-switcher-actions">{renaming ? <input value={draft} aria-label="Rename workspace" onChange={(event) => setDraft(event.target.value)} onBlur={() => void rename()} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void rename(); } if (event.key === "Escape") { event.preventDefault(); setDraft(workspaceName); setRenaming(false); } }} autoFocus /> : <><button onClick={() => void create()} disabled={switching}><Plus size={14} />New workspace</button><button onClick={() => setRenaming(true)} disabled={switching}><Pencil size={14} />Rename workspace</button><button onClick={() => { setOpen(false); onManage(); }} disabled={switching}>Manage workspaces</button></>}</div></div>}</div>;
}

function nextWorkspaceName(workspaces: WorkspaceRecord[]) { const names = new Set(workspaces.map((workspace) => workspace.name.toLocaleLowerCase())); if (!names.has("new workspace")) return "New Workspace"; let suffix = 2; while (names.has(`new workspace ${suffix}`)) suffix += 1; return `New Workspace ${suffix}`; }

function WorkspaceNode({ node, picker, pickerQuery, setPickerQuery, openPicker, closePicker, pickerRef, flushPendingSaves, draggingTab, startTabDrag, updateTabDrag, dropTab, endTabDrag, selectTab, splitMenu, setSplitMenu, splitPane, maximizedPaneId, toggleMaximize, resizingSplit, resizeSplit, update, documents, notesLoading, changeNote, renameNote, noteTitleToEdit, onTitleEditStarted }: { node: Node; picker: Picker | null; pickerQuery: string; setPickerQuery: (value: string) => void; openPicker: (id: string, mode: Picker["mode"]) => void; closePicker: () => void; pickerRef: RefObject<HTMLElement | null>; flushPendingSaves: () => void; draggingTab: DraggingTab | null; startTabDrag: (event: ReactDragEvent<HTMLElement>, paneId: string, tabId: string, insertionIndex: number) => void; updateTabDrag: (event: ReactDragEvent<HTMLElement>, paneId: string, tabs: Tab[]) => void; dropTab: (event: ReactDragEvent<HTMLElement>, paneId: string, tabs: Tab[]) => void; endTabDrag: () => void; selectTab: (paneId: string, item: Tab, activeTabId: string | null) => void; splitMenu: string | null; setSplitMenu: (id: string | null) => void; splitPane: (id: string, position: SplitPosition, anchor: HTMLElement) => void; maximizedPaneId: string | null; toggleMaximize: (id: string) => void; resizingSplit: ResizingSplit | null; resizeSplit: (event: ReactPointerEvent<HTMLDivElement>, id: string, axis: Split["axis"], ratio: number) => void; update: (fn: (value: WorkspaceState) => WorkspaceState) => void; documents: Documents; notesLoading: boolean; changeNote: (id: string, content: string) => void; renameNote: (id: string, title: string) => Promise<void>; noteTitleToEdit: string | null; onTitleEditStarted: () => void }) {
  if (node.kind === "split") { const ratio = resizingSplit?.id === node.id ? resizingSplit.ratio : node.ratio; const firstVisible = !maximizedPaneId || containsPane(node.first, maximizedPaneId); const secondVisible = !maximizedPaneId || containsPane(node.second, maximizedPaneId); const childProps = { picker, pickerQuery, setPickerQuery, openPicker, closePicker, pickerRef, flushPendingSaves, draggingTab, startTabDrag, updateTabDrag, dropTab, endTabDrag, selectTab, splitMenu, setSplitMenu, splitPane, maximizedPaneId, toggleMaximize, resizingSplit, resizeSplit, update, documents, notesLoading, changeNote, renameNote, noteTitleToEdit, onTitleEditStarted }; return <div className={"workspace-split " + (node.axis === "horizontal" ? "is-horizontal" : "is-vertical")}><div className={"workspace-split-child " + (!firstVisible ? "is-hidden" : "")} style={{ flex: ratio + " 1 0" }}><WorkspaceNode node={node.first} {...childProps} /></div><div className={"workspace-divider " + (maximizedPaneId ? "is-hidden" : "")} onPointerDown={(event) => resizeSplit(event, node.id, node.axis, ratio)} /><div className={"workspace-split-child " + (!secondVisible ? "is-hidden" : "")} style={{ flex: (1 - ratio) + " 1 0" }}><WorkspaceNode node={node.second} {...childProps} /></div></div>; }
  const tab = node.tabs.find((item) => item.id === node.activeTabId);
  const document = tab?.resourceKind === "note" ? documents[tab.resourceId] : undefined;
  const pickerOpen = picker?.paneId === node.id;
  const availableNotes = Object.values(documents).filter((note) => note.title.toLocaleLowerCase().includes(pickerQuery.toLocaleLowerCase()));
  const chooseNote = (note: NoteDocument) => { flushPendingSaves(); update((state) => openInPane(state, node.id, picker?.mode ?? "new", note)); closePicker(); };
  const isDragDestination = draggingTab?.destinationPaneId === node.id;
  const isSamePaneDrag = isDragDestination && draggingTab?.paneId === node.id;
  const sourceIndex = isSamePaneDrag ? node.tabs.findIndex((item) => item.id === draggingTab.tabId) : -1;
  const insertionIndex = isDragDestination ? draggingTab.insertionIndex : -1;
  if (tab && tab.resourceKind !== "note") return <article className="workspace-pane"><header className="pane-header">{node.tabs.length > 1 ? <div className="pane-tabs" role="tablist" onDragOver={(event) => updateTabDrag(event, node.id, node.tabs)} onDrop={(event) => dropTab(event, node.id, node.tabs)}>{node.tabs.map((item, index) => <div key={item.id} data-tab-index={index} draggable className={"pane-tab " + (item.id === node.activeTabId ? "is-active " : "") + (item.id === draggingTab?.tabId && node.id === draggingTab.paneId ? "is-dragging " : "") + (isDragDestination && insertionIndex === index && (!isSamePaneDrag || (sourceIndex !== index && sourceIndex + 1 !== index)) ? "is-drop-before" : "")} onDragStart={(event) => startTabDrag(event, node.id, item.id, index)} onDragEnd={endTabDrag}><button className="pane-tab-label" role="tab" aria-selected={item.id === node.activeTabId} onClick={() => selectTab(node.id, item, node.activeTabId)}><span>{item.title}</span></button><button className="pane-tab-close" onClick={() => update((state) => close(state, node.id, item.id))} aria-label={"Close " + item.title}><X size={12} /></button></div>)}</div> : <span className="pane-title"><span>{tab.title}</span></span>}<div className="pane-actions"><button className="icon-button" onClick={() => openPicker(node.id, "new")} aria-label="New tab"><Plus size={15} /></button><div className="pane-split-menu"><button className="icon-button" onClick={() => setSplitMenu(splitMenu === node.id ? null : node.id)} aria-label="Pane options" aria-haspopup="menu" aria-expanded={splitMenu === node.id}><MoreHorizontal size={15} /></button>{splitMenu === node.id && <SplitPicker paneId={node.id} splitPane={splitPane} maximizedPaneId={maximizedPaneId} toggleMaximize={toggleMaximize} />}</div><button className="icon-button pane-close-button" onClick={() => update((state) => closePane(state, node.id))} aria-label="Close pane"><X size={15} /></button></div></header><div className="pane-content">{tab.resourceKind === "pdf" ? <PdfViewer documentId={tab.resourceId} title={tab.title} /> : <ManagedDocumentPlaceholder documentId={tab.resourceId} title={tab.title} />}</div></article>;
  return <article className="workspace-pane"><header className="pane-header">{node.tabs.length > 1 ? <div className={"pane-tabs " + (isDragDestination && insertionIndex === node.tabs.length && (!isSamePaneDrag || sourceIndex !== node.tabs.length - 1) ? "is-drop-at-end" : "")} role="tablist" onDragOver={(event) => updateTabDrag(event, node.id, node.tabs)} onDrop={(event) => dropTab(event, node.id, node.tabs)}>{node.tabs.map((item, index) => <div key={item.id} data-tab-index={index} draggable className={"pane-tab " + (item.id === node.activeTabId ? "is-active " : "") + (item.id === draggingTab?.tabId && node.id === draggingTab.paneId ? "is-dragging " : "") + (isDragDestination && insertionIndex === index && (!isSamePaneDrag || (sourceIndex !== index && sourceIndex + 1 !== index)) ? "is-drop-before" : "")} onDragStart={(event) => startTabDrag(event, node.id, item.id, index)} onDragEnd={endTabDrag}><button className="pane-tab-label" role="tab" aria-selected={item.id === node.activeTabId} aria-haspopup={item.id === node.activeTabId ? "dialog" : undefined} aria-expanded={item.id === node.activeTabId ? pickerOpen : undefined} onClick={() => selectTab(node.id, item, node.activeTabId)}><span>{item.title}</span>{item.id === node.activeTabId && <ChevronDown className="pane-title-chevron" size={13} aria-hidden="true" />}</button><button className="pane-tab-close" onClick={() => update((state) => close(state, node.id, item.id))} aria-label={"Close " + item.title}><X size={12} /></button></div>)}</div> : <button data-tab-index={0} className={"pane-title " + (isDragDestination && insertionIndex === 0 ? "is-drop-before " : "") + (isDragDestination && insertionIndex === node.tabs.length ? "is-drop-at-end" : "")} aria-haspopup="dialog" aria-expanded={pickerOpen} onDragOver={(event) => updateTabDrag(event, node.id, node.tabs)} onDrop={(event) => dropTab(event, node.id, node.tabs)} onClick={() => openPicker(node.id, "replace")}><span>{tab?.title ?? "Open document"}</span><ChevronDown className="pane-title-chevron" size={13} aria-hidden="true" /></button>}{document && <span className={"pane-save-status is-" + document.status} aria-live="polite">{saveLabel(document.status)}</span>}<div className="pane-actions"><button className="icon-button" onClick={() => openPicker(node.id, "new")} aria-label="New tab"><Plus size={15} /></button><div className="pane-split-menu"><button className="icon-button" onClick={() => setSplitMenu(splitMenu === node.id ? null : node.id)} aria-label="Pane options" aria-haspopup="menu" aria-expanded={splitMenu === node.id}><MoreHorizontal size={15} /></button>{splitMenu === node.id && <SplitPicker paneId={node.id} splitPane={splitPane} maximizedPaneId={maximizedPaneId} toggleMaximize={toggleMaximize} />}</div><button className="icon-button pane-close-button" onClick={() => update((state) => closePane(state, node.id))} aria-label="Close pane"><X size={15} /></button></div></header>{pickerOpen && <aside ref={pickerRef} className="content-picker" role="dialog" aria-label="Choose a document"><div><Search size={15} /><input autoFocus value={pickerQuery} onChange={(event) => setPickerQuery(event.target.value)} placeholder="Search this Space…" /></div>{availableNotes.length ? <div className="content-picker-results">{availableNotes.map((note) => <button key={note.id} onClick={() => chooseNote(note)}><span>{note.title}</span>{node.tabs.some((item) => item.resourceId === note.id) && <small>Open</small>}</button>)}</div> : <p>No matching notes.</p>}<button className="text-action" onClick={closePicker}>Close</button></aside>}<div className="pane-content">{tab?.unresolved ? <div className="pane-empty unavailable-resource" role="status"><p>{tab.title} is unavailable.</p><p>This resource was omitted from the Space archive ({tab.unresolved.reason}).</p></div> : tab?.resourceKind === "note" ? notesLoading ? <p className="pane-status">Loading note…</p> : document ? <NoteEditor key={document.id} noteId={document.id} spaceId={document.spaceId} paneId={node.id} title={document.title} content={document.content} onChange={(content) => changeNote(document.id, content)} onRename={(title) => renameNote(document.id, title)} startTitleEdit={document.id === noteTitleToEdit} onTitleEditStarted={onTitleEditStarted} /> : <div className="pane-empty"><p>This note is no longer available.</p></div> : <div className="pane-empty"><p>No document open.</p><button className="text-action" onClick={() => openPicker(node.id, "new")}>Choose content</button></div>}</div></article>;
}

void WorkspaceNode;

function WorkspaceNodeReplacement({ node, picker, pickerQuery, setPickerQuery, openPicker, closePicker, pickerRef, flushPendingSaves, draggingTab, placeholderWidth, startTabDrag, selectTab, splitMenu, setSplitMenu, splitPane, maximizedPaneId, toggleMaximize, resizingSplit, resizeSplit, update, updateTabReadingState, documents, resources, notesLoading, changeNote, renameNote, createNoteResource, noteTitleToEdit, onTitleEditStarted }: { node: Node; picker: Picker | null; pickerQuery: string; setPickerQuery: (value: string) => void; openPicker: (id: string, mode: Picker["mode"]) => void; closePicker: () => void; pickerRef: RefObject<HTMLElement | null>; flushPendingSaves: () => void; draggingTab: DraggingTab | null; placeholderWidth?: number; startTabDrag: (event: ReactPointerEvent<HTMLElement>, paneId: string, tabId: string, insertionIndex: number) => void; selectTab: (paneId: string, item: Tab, activeTabId: string | null) => void; splitMenu: string | null; setSplitMenu: (id: string | null) => void; splitPane: (id: string, position: SplitPosition, anchor: HTMLElement) => void; maximizedPaneId: string | null; toggleMaximize: (id: string) => void; resizingSplit: ResizingSplit | null; resizeSplit: (event: ReactPointerEvent<HTMLDivElement>, id: string, axis: Split["axis"], ratio: number) => void; update: (fn: (value: WorkspaceState) => WorkspaceState) => void; updateTabReadingState: (tabId: string, readingState: PdfReadingState) => void; documents: Documents; resources: WorkspaceResource[]; notesLoading: boolean; changeNote: (id: string, content: string) => void; renameNote: (id: string, title: string) => Promise<void>; createNoteResource: () => Promise<WorkspaceResource>; noteTitleToEdit: string | null; onTitleEditStarted: () => void }) {
  if (node.kind === "split") {
    const ratio = resizingSplit?.id === node.id ? resizingSplit.ratio : node.ratio;
    const firstVisible = !maximizedPaneId || containsPane(node.first, maximizedPaneId);
    const secondVisible = !maximizedPaneId || containsPane(node.second, maximizedPaneId);
    const childProps = { picker, pickerQuery, setPickerQuery, openPicker, closePicker, pickerRef, flushPendingSaves, draggingTab, placeholderWidth, startTabDrag, selectTab, splitMenu, setSplitMenu, splitPane, maximizedPaneId, toggleMaximize, resizingSplit, resizeSplit, update, updateTabReadingState, documents, resources, notesLoading, changeNote, renameNote, createNoteResource, noteTitleToEdit, onTitleEditStarted };
    return <div className={`workspace-split ${node.axis === "horizontal" ? "is-horizontal" : "is-vertical"}`}><div className={`workspace-split-child ${!firstVisible ? "is-hidden" : ""}`} style={{ flex: `${ratio} 1 0` }}><WorkspaceNodeReplacement node={node.first} {...childProps} /></div><div className={`workspace-divider ${maximizedPaneId ? "is-hidden" : ""}`} onPointerDown={(event) => resizeSplit(event, node.id, node.axis, ratio)} /><div className={`workspace-split-child ${!secondVisible ? "is-hidden" : ""}`} style={{ flex: `${1 - ratio} 1 0` }}><WorkspaceNodeReplacement node={node.second} {...childProps} /></div></div>;
  }
  const tab = node.tabs.find((item) => item.id === node.activeTabId);
  const note = tab?.resourceKind === "note" ? documents[tab.resourceId] : undefined;
  const pickerOpen = picker?.paneId === node.id;
  const normalizedQuery = normalizePickerQuery(pickerQuery);
  const noteResources = resources.filter((resource) => resource.resourceKind === "note" && resourceMatchesQuery(resource, normalizedQuery));
  const documentResources = resources.filter((resource) => resource.resourceKind !== "note" && resourceMatchesQuery(resource, normalizedQuery));
  const selectedResources = picker?.category === "documents" ? documentResources : noteResources;
  const chooseResource = (resource: WorkspaceResource) => { flushPendingSaves(); update((state) => openResourcesInPane(state, node.id, picker?.mode ?? "new", [resource])); closePicker(); };
  const [visitedNoteTabIds, setVisitedNoteTabIds] = useState<string[]>([]);
  const liveNoteTabIds = new Set(node.tabs.filter((item) => item.resourceKind === "note").map((item) => item.id));
  const activeNoteTabId = tab?.resourceKind === "note" ? tab.id : null;
  useEffect(() => {
    setVisitedNoteTabIds((current) => {
      const inactive = current.filter((id) => id !== activeNoteTabId && liveNoteTabIds.has(id)).slice(0, MAX_RETAINED_INACTIVE_NOTE_EDITORS);
      const next = activeNoteTabId ? [activeNoteTabId, ...inactive] : inactive;
      return next.length === current.length && next.every((id, index) => id === current[index]) ? current : next;
    });
  }, [node.tabs, tab?.id, tab?.resourceKind]);
  const renderedNoteTabIds = new Set([...(activeNoteTabId ? [activeNoteTabId] : []), ...visitedNoteTabIds.filter((id) => id !== activeNoteTabId && liveNoteTabIds.has(id)).slice(0, MAX_RETAINED_INACTIVE_NOTE_EDITORS)]);
  const openNoteTabs = node.tabs.filter((item) => item.resourceKind === "note" && !item.unresolved && renderedNoteTabIds.has(item.id) && documents[item.resourceId]);
  const [visitedPdfTabIds, setVisitedPdfTabIds] = useState<string[]>([]);
  const livePdfTabIds = new Set(node.tabs.filter((item) => item.resourceKind === "pdf").map((item) => item.id));
  const activePdfTabId = tab?.resourceKind === "pdf" ? tab.id : null;
  useEffect(() => {
    setVisitedPdfTabIds((current) => {
      const inactive = current.filter((id) => id !== activePdfTabId && livePdfTabIds.has(id)).slice(0, MAX_RETAINED_INACTIVE_PDF_VIEWERS);
      const next = activePdfTabId ? [activePdfTabId, ...inactive] : inactive;
      return next.length === current.length && next.every((id, index) => id === current[index]) ? current : next;
    });
  }, [node.tabs, tab?.id, tab?.resourceKind]);
  const renderedPdfTabIds = new Set([...(activePdfTabId ? [activePdfTabId] : []), ...visitedPdfTabIds.filter((id) => id !== activePdfTabId && livePdfTabIds.has(id)).slice(0, MAX_RETAINED_INACTIVE_PDF_VIEWERS)]);
  const openPdfTabs = node.tabs.filter((item) => item.resourceKind === "pdf" && !item.unresolved && renderedPdfTabIds.has(item.id));
  const isDragDestination = draggingTab?.destinationPaneId === node.id;
  const insertionIndex = isDragDestination ? draggingTab.insertionIndex : -1;
  const pickerPanel = pickerOpen && picker ? <ResourcePicker query={pickerQuery} category={picker.category} noteResources={noteResources} documentResources={documentResources} selectedResources={selectedResources} tabs={node.tabs} pickerRef={pickerRef} setQuery={setPickerQuery} setCategory={(category) => (openPicker as (id: string, mode: Picker["mode"], category?: PickerCategory) => void)(node.id, picker.mode, category)} chooseResource={chooseResource} createNoteResource={createNoteResource} /> : null;
  const header = <WorkspacePaneHeader paneId={node.id} tabs={node.tabs} activeTabId={node.activeTabId} pickerOpen={pickerOpen} draggingTabId={draggingTab?.tabId} draggingPaneId={draggingTab?.paneId} destinationPaneId={draggingTab?.destinationPaneId} insertionIndex={insertionIndex} placeholderWidth={placeholderWidth} onTabPointerDown={(event, item, index) => startTabDrag(event, node.id, item.id, index)} onSelectTab={(item) => selectTab(node.id, item, node.activeTabId)} onReplace={() => openPicker(node.id, "replace")} onNewTab={() => openPicker(node.id, "new")} onToggleMenu={() => setSplitMenu(splitMenu === node.id ? null : node.id)} menuOpen={splitMenu === node.id} menu={splitMenu === node.id ? <SplitPicker paneId={node.id} splitPane={splitPane} maximizedPaneId={maximizedPaneId} toggleMaximize={toggleMaximize} /> : null} onCloseTab={(item) => { window.dispatchEvent(new Event("vellum:flush-pdf-reading-state")); update((state) => close(state, node.id, item.id)); }} onClosePane={() => { window.dispatchEvent(new Event("vellum:flush-pdf-reading-state")); update((state) => closePane(state, node.id)); }} title={tab?.title ?? "Open document"} />;
  return <article className={`workspace-pane ${isDragDestination ? "is-tab-drop-target" : ""}`} data-pane-id={node.id}>
    {header}
    {pickerPanel}
    <div className="pane-content">
      {tab?.unresolved && <div className="pane-empty unavailable-resource" role="status">
        <p>{tab.title} is unavailable.</p>
        <p>This resource was omitted from the Space archive ({tab.unresolved.reason}).</p>
      </div>}
      {tab?.resourceKind === "note" && notesLoading && <p className="pane-status">Loading note…</p>}
      {tab?.resourceKind === "note" && !notesLoading && !note && <div className="pane-empty"><p>This note is no longer available.</p></div>}
      {!notesLoading && openNoteTabs.map((noteTab) => {
        const document = documents[noteTab.resourceId];
        const active = noteTab.id === tab?.id;
        return <div key={`${noteTab.id}:${noteTab.resourceId}`} className="pane-note-tab-content" hidden={!active}>
          <NoteEditor noteId={document.id} spaceId={document.spaceId} paneId={node.id}
            title={document.title} content={document.content} active={active} viewState={noteTab.viewState}
            onViewStateChange={(viewState) => updateTabReadingState(noteTab.id, viewState)}
            onChange={(content) => changeNote(document.id, content)}
            onRename={(title) => renameNote(document.id, title)}
            startTitleEdit={active && document.id === noteTitleToEdit} onTitleEditStarted={onTitleEditStarted} />
        </div>;
      })}
      {tab?.resourceKind !== "note" && tab?.resourceKind !== "pdf" && tab && !tab.unresolved &&
        <ManagedDocumentPlaceholder documentId={tab.resourceId} title={tab.title} />}
      {openPdfTabs.map((pdfTab) => <div key={`${pdfTab.id}:${pdfTab.resourceId}`} className="pane-pdf-tab-content" hidden={pdfTab.id !== tab?.id}>
        <PdfViewer documentId={pdfTab.resourceId} title={pdfTab.title} active={pdfTab.id === tab?.id}
          readingState={pdfTab.viewState} onReadingStateChange={(readingState) => updateTabReadingState(pdfTab.id, readingState)} />
      </div>)}
      {!tab && <div className="pane-empty"><p>No document open.</p><button className="text-action" onClick={() => openPicker(node.id, "new")}>Choose content</button></div>}
    </div>
  </article>;
}

function ResourceIcon({ resource }: { resource: Pick<WorkspaceResource, "resourceKind"> | Tab | undefined }) {
  if (resource?.resourceKind === "note") return <FilePenLine aria-hidden="true" />;
  if (resource?.resourceKind === "pdf") return <FileText aria-hidden="true" />;
  return <File aria-hidden="true" />;
}

function ResourcePicker({ query, category, noteResources, documentResources, selectedResources, tabs, pickerRef, setQuery, setCategory, chooseResource, createNoteResource }: { query: string; category: PickerCategory; noteResources: WorkspaceResource[]; documentResources: WorkspaceResource[]; selectedResources: WorkspaceResource[]; tabs: Tab[]; pickerRef: RefObject<HTMLElement | null>; setQuery: (value: string) => void; setCategory: (category: PickerCategory) => void; chooseResource: (resource: WorkspaceResource) => void; createNoteResource: () => Promise<WorkspaceResource> }) {
  const searching = Boolean(query.trim());
  const [creating, setCreating] = useState(false);
  const [creationError, setCreationError] = useState<string | null>(null);
  const creatingRef = useRef(false);
  const createNewNote = async () => {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setCreationError(null);
    try { chooseResource(await createNoteResource()); }
    catch (reason) { setCreationError(message(reason)); }
    finally { creatingRef.current = false; setCreating(false); }
  };
  const rows = (items: WorkspaceResource[]) => items.map((resource) => <button key={`${resource.resourceKind}:${resource.resourceId}`} onClick={() => chooseResource(resource)}><ResourceIcon resource={resource} /><span>{resource.title}</span>{resource.resourceKind !== "note" && <em>{fileExtension(resource.title)}</em>}{tabs.some((tab) => tab.resourceId === resource.resourceId && tab.resourceKind === resource.resourceKind) && <small>Open</small>}</button>);
  return <aside ref={pickerRef} className="content-picker" role="dialog" aria-label="Choose a resource"><div className="content-picker-search"><Search size={15} /><input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search this Space…" /></div>{searching ? noteResources.length || documentResources.length ? <div className="content-picker-results">{noteResources.length > 0 && <section><h3>Notes</h3>{rows(noteResources)}</section>}{documentResources.length > 0 && <section><h3>Documents</h3>{rows(documentResources)}</section>}</div> : <p>No matching content.</p> : <><div className="content-picker-categories" role="tablist" aria-label="Resource category"><button role="tab" aria-selected={category === "notes"} className={category === "notes" ? "is-active" : ""} onClick={() => setCategory("notes")}>Notes</button><button role="tab" aria-selected={category === "documents"} className={category === "documents" ? "is-active" : ""} onClick={() => setCategory("documents")}>Documents</button></div>{selectedResources.length ? <div className="content-picker-results">{rows(selectedResources)}</div> : <p>No {category} yet.</p>}</>}<div className="content-picker-actions">{(category === "notes" || searching) && <button className="content-picker-action" disabled={creating} onClick={() => void createNewNote()}><Plus size={14} />{creating ? "Creating…" : "Create new note"}</button>}{creationError && <p role="alert">{creationError}</p>}</div></aside>;
}

function normalizePickerQuery(value: string) { return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase().trim(); }
function fileExtension(title: string) { return title.split(".").pop()?.toUpperCase() ?? "FILE"; }
function resourceMatchesQuery(resource: WorkspaceResource, query: string) { return !query || normalizePickerQuery(`${resource.title} ${fileExtension(resource.title)}`).includes(query); }

function SplitPicker({ paneId, splitPane, maximizedPaneId, toggleMaximize }: { paneId: string; splitPane: (id: string, position: SplitPosition, anchor: HTMLElement) => void; maximizedPaneId: string | null; toggleMaximize: (id: string) => void }) {
  const maximized = maximizedPaneId === paneId;
  const canReopen = (window as unknown as { vellumCanReopenClosedTab?: boolean }).vellumCanReopenClosedTab ?? false;
  return <div className="split-menu-popover split-picker" role="menu"><button className="split-picker-action" role="menuitem" onClick={() => window.dispatchEvent(new CustomEvent("vellum:workspace-rename-resource", { detail: { paneId } }))}><Pencil size={14} aria-hidden="true" />Rename</button>{!maximized && (["left", "right", "above", "below"] as const).map((position) => <button key={position} role="menuitem" onClick={(event) => splitPane(paneId, position, event.currentTarget)} aria-label={"Split " + position}><span className={"split-diagram is-" + position}><i className="split-diagram-existing" /><i className="split-diagram-new" /></span><span>Split {position}</span></button>)}<button className="split-picker-action" role="menuitem" disabled={!canReopen} onClick={() => window.dispatchEvent(new CustomEvent("vellum:reopen-closed-tab", { detail: paneId }))}>Reopen Closed Tab <kbd>{commandShortcutLabel("workspace.reopen-tab", currentPlatform())}</kbd></button><button className="split-picker-action" role="menuitem" onClick={() => toggleMaximize(paneId)}>{maximized ? "Restore Layout" : "Maximize Pane"}</button></div>;
}

function ManagedDocumentPlaceholder({ documentId, title }: { documentId: string; title: string }) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openExternally = async () => {
    setOpening(true);
    setError(null);
    try { await documentsRepository.openExternally(documentId); }
    catch (reason) { setError(message(reason)); }
    finally { setOpening(false); }
  };
  return <div className="managed-document-placeholder"><p>{title}</p><span>Document preview is not available yet.</span><button className="button quiet" onClick={() => void openExternally()} disabled={opening}>{opening ? "Opening…" : "Open Externally"}</button>{error && <small role="alert">{error}</small>}</div>;
}

function documentFrom(note: Note): NoteDocument { const pending = pendingNotes.get(note.id); return pending ? { ...note, content: pending.content, revision: pending.revision, status: "failed" } : { ...note, revision: 0, status: "saved" }; }
function documentResource(document: ManagedDocument): WorkspaceResource {
  return {
    resourceId: document.id,
    title: document.title,
    resourceKind: isPdfFileType(document.fileType) ? "pdf" : "document",
  };
}
function externalDropEdge(pane: HTMLElement, x: number, y: number): SplitPosition | null { const bounds = pane.getBoundingClientRect(); const horizontal = bounds.width >= 343, vertical = bounds.height >= 231, edge = Math.min(44, Math.min(bounds.width, bounds.height) / 3); if (horizontal && x - bounds.left < edge) return "left"; if (horizontal && x - bounds.left > bounds.width - edge) return "right"; if (vertical && y - bounds.top < edge) return "above"; if (vertical && y - bounds.top > bounds.height - edge) return "below"; return null; }
function tabDropEdge(pane: HTMLElement, x: number, y: number): SplitPosition | null { const bounds = pane.getBoundingClientRect(); const horizontal = bounds.width >= 260, vertical = bounds.height >= 180, edgeX = bounds.width * .24, edgeY = bounds.height * .24; if (horizontal && x - bounds.left < edgeX) return "left"; if (horizontal && x > bounds.right - edgeX) return "right"; if (vertical && y - bounds.top < edgeY) return "above"; if (vertical && y > bounds.bottom - edgeY) return "below"; return null; }
function applyExternalResources(state: WorkspaceState, target: ExternalDropTarget, action: "replace" | "new" | "import", resources: WorkspaceResource[]): WorkspaceState {
  if (!resources.length || action === "import") return state;
  if (target.kind === "edge" && target.position) {
    const newPaneId = crypto.randomUUID();
    return openResourcesInPane(splitAt(state, target.paneId, target.position, newPaneId), newPaneId, "new", resources);
  }
  return openResourcesInPane(state, target.paneId, action === "replace" ? "replace" : "new", resources);
}
function openResourcesInPane(state: WorkspaceState, paneId: string, mode: "replace" | "new", resources: WorkspaceResource[]): WorkspaceState {
  return { ...state, root: map(state.root, paneId, (pane) => {
    let tabs = [...pane.tabs];
    let activeTabId = pane.activeTabId;
    const append = (resource: WorkspaceResource) => {
      const existing = tabs.find((tab) => tab.resourceId === resource.resourceId && tab.resourceKind === resource.resourceKind);
      if (existing) { activeTabId = existing.id; return; }
      const tab: Tab = { id: crypto.randomUUID(), ...resource, viewState: initialViewState(resource) };
      tabs.push(tab);
      activeTabId = tab.id;
    };
    const [first, ...rest] = resources;
    if (mode === "replace" && activeTabId && first) {
      const existing = tabs.find((tab) => tab.resourceId === first.resourceId && tab.resourceKind === first.resourceKind);
      if (existing) activeTabId = existing.id;
      else tabs = tabs.map((tab) => tab.id === activeTabId ? { ...tab, ...first, viewState: initialViewState(first) } : tab);
    } else if (first) append(first);
    rest.forEach(append);
    return { ...pane, tabs, activeTabId };
  }) };
}
function saveLabel(status: SaveStatus) { return status === "saving" ? "Saving…" : status === "failed" ? "Save failed" : "Saved"; }
function initialViewState(_resource: WorkspaceResource): Tab["viewState"] { return { scrollTop: 0 }; }
function updateTabViewState(state: WorkspaceState, tabId: string, readingState: Partial<WorkspaceTabViewState>): WorkspaceState {
  let changed = false;
  const root = updateTabById(state.root, tabId, (tab) => {
    const viewState = { ...tab.viewState, ...readingState };
    if (Object.keys(readingState).every((key) => tab.viewState[key as keyof Tab["viewState"]] === viewState[key as keyof Tab["viewState"]])) return tab;
    changed = true;
    return { ...tab, viewState };
  });
  return changed ? { ...state, root } : state;
}
function updateTabById(node: Node | null, tabId: string, update: (tab: Tab) => Tab): Node | null {
  if (!node) return null;
  if (node.kind === "pane") {
    const index = node.tabs.findIndex((tab) => tab.id === tabId);
    if (index < 0) return node;
    const tabs = [...node.tabs];
    tabs[index] = update(tabs[index]);
    return tabs[index] === node.tabs[index] ? node : { ...node, tabs };
  }
  const first = updateTabById(node.first, tabId, update);
  if (first !== node.first) return { ...node, first: first! };
  const second = updateTabById(node.second, tabId, update);
  return second === node.second ? node : { ...node, second: second! };
}
function mergeManagedDocuments(current: ManagedDocument[], imported: ManagedDocument[]) { return [...new Map([...current, ...imported].map((document) => [document.id, document])).values()]; }
function empty(): WorkspaceState { return createEmptyWorkspaceState(); }
function pane(id: string = crypto.randomUUID()): Pane { return createEmptyPane(id); }
function parseWithRepair(value: string): { state: WorkspaceState; repaired: boolean } {
  try {
    const state = JSON.parse(value) as WorkspaceState;
    if (!state || typeof state !== "object" || state.version !== 1) return { state: empty(), repaired: true };
    const recentlyClosed = Array.isArray(state.recentlyClosed) ? state.recentlyClosed.slice(0, MAX_RECENTLY_CLOSED) : [];
    // Older layouts stored every managed file as a generic document. PDF metadata
    // was not persisted with the tab, so use the original filename to migrate
    // those layouts without changing their pane, tab, or split structure.
    const root = migratePdfTabs(state.root);
    if (!hasPane(root)) return { state: { ...state, version: 1, root: pane(), recentlyClosed }, repaired: true };
    return { state: { ...state, root, recentlyClosed }, repaired: false };
  } catch { return { state: empty(), repaired: true }; }
}
function migratePdfTabs(node: Node | null | undefined): Node | null {
  if (!node || typeof node !== "object") return null;
  if (node.kind === "pane") {
    if (typeof node.id !== "string" || !Array.isArray(node.tabs)) return null;
    return {
      ...node,
      tabs: node.tabs.map((tab) => tab.resourceKind === "document" && isPdfFilename(tab.title) ? { ...tab, resourceKind: "pdf" } : tab),
    };
  }
  if (node.kind !== "split") return null;
  const first = migratePdfTabs(node.first);
  const second = migratePdfTabs(node.second);
  if (!first) return second;
  if (!second) return first;
  return { ...node, first, second };
}
function isPdfFileType(fileType: string) { return fileType.trim().toLocaleLowerCase() === "pdf" || fileType.trim().toLocaleLowerCase() === "application/pdf"; }
function isPdfFilename(filename: string) { return /\.pdf$/i.test(filename.trim()); }
function map(node: Node | null, id: string, fn: (value: Pane) => Node | null): Node | null { return mapPane(node, id, fn); }
function containsPane(node: Node, id: string): boolean { return node.kind === "pane" ? node.id === id : containsPane(node.first, id) || containsPane(node.second, id); }
function findResource(node: Node | null, resourceId: string): { paneId: string; tabId: string } | null { if (!node) return null; if (node.kind === "pane") { const tab = node.tabs.find((item) => item.resourceId === resourceId && item.resourceKind === "note"); return tab ? { paneId: node.id, tabId: tab.id } : null; } return findResource(node.first, resourceId) ?? findResource(node.second, resourceId); }
function addToFirstPane(node: Node, tab: Tab): Node { if (node.kind === "pane") return { ...node, tabs: [...node.tabs, tab], activeTabId: tab.id }; return { ...node, first: addToFirstPane(node.first, tab) }; }
function activate(state: WorkspaceState, id: string, tab: string): WorkspaceState { return { ...state, root: map(state.root, id, (value) => ({ ...value, activeTabId: tab })) }; }
function openNote(state: WorkspaceState, note: Note): WorkspaceState { const existing = findResource(state.root, note.id); if (existing) return activate(state, existing.paneId, existing.tabId); const tab: Tab = { id: crypto.randomUUID(), resourceId: note.id, title: note.title, resourceKind: "note", viewState: { scrollTop: 0 } }; return { ...state, root: state.root ? addToFirstPane(state.root, tab) : { kind: "pane", id: crypto.randomUUID(), tabs: [tab], activeTabId: tab.id } }; }
function openInPane(state: WorkspaceState, paneId: string, mode: Picker["mode"], note: Note): WorkspaceState { return { ...state, root: map(state.root, paneId, (pane) => { const existing = pane.tabs.find((tab) => tab.resourceId === note.id && tab.resourceKind === "note"); if (existing) return { ...pane, activeTabId: existing.id }; const resource = { resourceId: note.id, title: note.title, resourceKind: "note" as const, viewState: { scrollTop: 0 } }; if (mode === "replace" && pane.activeTabId) return { ...pane, tabs: pane.tabs.map((tab) => tab.id === pane.activeTabId ? { ...tab, ...resource } : tab) }; const tab: Tab = { id: crypto.randomUUID(), ...resource }; return { ...pane, tabs: [...pane.tabs, tab], activeTabId: tab.id }; }) }; }
function tabInsertionIndex(event: Pick<ReactDragEvent<HTMLElement>, "target" | "currentTarget" | "clientX">, tabs: Tab[], previousIndex?: number): number {
  const tabElements = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-tab-index]")];
  if (!tabElements.length) return 0;
  const midpoints = tabElements.map((element) => {
    const bounds = element.getBoundingClientRect();
    return { index: Number(element.dataset.tabIndex), midpoint: bounds.left + bounds.width / 2 };
  });
  let next = midpoints.find(({ midpoint }) => event.clientX < midpoint)?.index ?? tabs.length;
  if (previousIndex !== undefined && previousIndex !== next) {
    const boundary = midpoints.find(({ index }) => index === Math.min(previousIndex, next));
    if (boundary && Math.abs(event.clientX - boundary.midpoint) < 10) next = previousIndex;
  }
  return Math.max(0, Math.min(tabs.length, next));
}
function reorderTabs(state: WorkspaceState, paneId: string, tabId: string, insertionIndex: number): WorkspaceState { let changed = false; const root = map(state.root, paneId, (pane) => { const fromIndex = pane.tabs.findIndex((tab) => tab.id === tabId); if (fromIndex < 0) return pane; const targetIndex = Math.max(0, Math.min(pane.tabs.length - 1, insertionIndex > fromIndex ? insertionIndex - 1 : insertionIndex)); if (targetIndex === fromIndex) return pane; const tabs = [...pane.tabs]; const [tab] = tabs.splice(fromIndex, 1); tabs.splice(targetIndex, 0, tab); changed = true; return { ...pane, tabs }; }); return changed ? { ...state, root } : state; }
function moveTab(state: WorkspaceState, sourcePaneId: string, destinationPaneId: string, tabId: string, insertionIndex: number): WorkspaceState { if (sourcePaneId === destinationPaneId) return reorderTabs(state, sourcePaneId, tabId, insertionIndex); const source = findPane(state.root, sourcePaneId); const destination = findPane(state.root, destinationPaneId); const sourceIndex = source?.tabs.findIndex((tab) => tab.id === tabId) ?? -1; if (!source || !destination || sourceIndex < 0) return state; const tab = source.tabs[sourceIndex]; if (destination.tabs.some((item) => item.resourceId === tab.resourceId && item.resourceKind === tab.resourceKind)) return state; const sourceTabs = source.tabs.filter((item) => item.id !== tabId); const sourceActiveTabId = source.activeTabId === tabId ? sourceTabs[Math.min(sourceIndex, sourceTabs.length - 1)]?.id ?? null : source.activeTabId; const withoutSource = map(state.root, sourcePaneId, (pane) => sourceTabs.length ? { ...pane, tabs: sourceTabs, activeTabId: sourceActiveTabId } : null); const root = map(withoutSource, destinationPaneId, (pane) => { const tabs = [...pane.tabs]; tabs.splice(Math.max(0, Math.min(insertionIndex, tabs.length)), 0, tab); return { ...pane, tabs, activeTabId: tab.id }; }); return root ? { ...state, root } : state; }
function moveTabToSplit(state: WorkspaceState, sourcePaneId: string, targetPaneId: string, tabId: string, position: SplitPosition): WorkspaceState { const source = findPane(state.root, sourcePaneId); const target = findPane(state.root, targetPaneId); const index = source?.tabs.findIndex((tab) => tab.id === tabId) ?? -1; if (!source || !target || index < 0 || (sourcePaneId === targetPaneId && source.tabs.length < 2)) return state; const tab = source.tabs[index], remaining = source.tabs.filter((item) => item.id !== tabId); const activeTabId = source.activeTabId === tabId ? remaining[Math.min(index, remaining.length - 1)]?.id ?? null : source.activeTabId; const withoutSource = map(state.root, sourcePaneId, (pane) => remaining.length ? { ...pane, tabs: remaining, activeTabId } : null); const root = map(withoutSource, targetPaneId, (pane) => { const newPane: Pane = { kind: "pane", id: crypto.randomUUID(), tabs: [tab], activeTabId: tab.id }; const before = position === "left" || position === "above"; return { kind: "split", id: crypto.randomUUID(), axis: position === "left" || position === "right" ? "horizontal" : "vertical", ratio: .5, first: before ? newPane : pane, second: before ? pane : newPane }; }); return root ? { ...state, root } : state; }
function renameResource(node: Node | null, resourceId: string, resourceKind: Tab["resourceKind"], title: string): Node | null { if (!node) return null; if (node.kind === "pane") return { ...node, tabs: node.tabs.map((tab) => tab.resourceId === resourceId && tab.resourceKind === resourceKind ? { ...tab, title } : tab) }; return { ...node, first: renameResource(node.first, resourceId, resourceKind, title)!, second: renameResource(node.second, resourceId, resourceKind, title)! }; }
function splitAt(state: WorkspaceState, id: string, position: SplitPosition, newPaneId: string): WorkspaceState { return { ...state, root: map(state.root, id, (value) => { const axis = position === "left" || position === "right" ? "horizontal" : "vertical"; const newPane = pane(newPaneId); const newFirst = position === "left" || position === "above"; return { kind: "split", id: crypto.randomUUID(), axis, ratio: .5, first: newFirst ? newPane : value, second: newFirst ? value : newPane }; }) }; }
function setSplitRatio(state: WorkspaceState, id: string, ratio: number): WorkspaceState { return { ...state, root: updateSplit(state.root, id, (split) => ({ ...split, ratio })) }; }
function updateSplit(node: Node | null, id: string, update: (split: Split) => Split): Node | null { if (!node || node.kind === "pane") return node; if (node.id === id) return update(node); return { ...node, first: updateSplit(node.first, id, update)!, second: updateSplit(node.second, id, update)! }; }
function closePane(state: WorkspaceState, id: string): WorkspaceState { return closePaneInState(state, id); }
function close(state: WorkspaceState, id: string, tab: string): WorkspaceState { return closeTabInState(state, id, tab); }
function removeResourceFromWorkspace(state: WorkspaceState, resourceId: string, kind: "note" | "document"): WorkspaceState {
  const matches = (tab: Tab) => tab.resourceId === resourceId && (kind === "note" ? tab.resourceKind === "note" : tab.resourceKind !== "note");
  const prune = (node: Node | null): Node | null => {
    if (!node) return null;
    if (node.kind === "split") return { ...node, first: prune(node.first)!, second: prune(node.second)! };
    const tabs = node.tabs.filter((tab) => !matches(tab));
    const activeTabId = tabs.some((tab) => tab.id === node.activeTabId) ? node.activeTabId : tabs[0]?.id ?? null;
    return { ...node, tabs, activeTabId };
  };
  const root = prune(state.root);
  const removeClosed = (items: ClosedItem[]): ClosedItem[] => {
    const result: ClosedItem[] = [];
    for (const item of items) {
      if (isClosedTab(item)) { if (!matches(item.tab)) result.push(item); }
      else if (isClosedPane(item)) { const pane = { ...item.pane, tabs: item.pane.tabs.filter((tab) => !matches(tab)) }; if (pane.tabs.length) result.push({ ...item, pane }); }
      else result.push(item);
    }
    return result;
  };
  return { ...state, root, recentlyClosed: removeClosed(state.recentlyClosed) };
}
function message(value: unknown) { return value instanceof Error ? value.message : String(value); }
