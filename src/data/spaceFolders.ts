export type SpaceFolder = { id: string; name: string; order: number; expanded: boolean };
export type SpacePlacement = { id: string; folderId: string | null; order: number };
export type SpaceFolderState = { version: 1; folders: SpaceFolder[]; spaces: SpacePlacement[] };

export const EMPTY_SPACE_FOLDER_STATE: SpaceFolderState = { version: 1, folders: [], spaces: [] };

export async function createSpaceFolder(state: SpaceFolderState, persist: (next: SpaceFolderState) => Promise<void>, makeId: () => string = () => globalThis.crypto.randomUUID()): Promise<{ state: SpaceFolderState; folderId: string }> {
  const rootOrder = Math.max(-1, ...state.folders.map((item) => item.order), ...state.spaces.filter((item) => item.folderId === null).map((item) => item.order)) + 1;
  const folder = { id: makeId(), name: "Untitled Folder", order: rootOrder, expanded: true };
  const next = { ...state, folders: [...state.folders, folder] };
  await persist(next);
  return { state: next, folderId: folder.id };
}

export function normalizeSpaceFolderState(state: SpaceFolderState, spaceIds: string[]): SpaceFolderState {
  const live = new Set(spaceIds);
  const folders = [...state.folders].sort((a, b) => a.order - b.order);
  const folderIds = new Set(folders.map((folder) => folder.id));
  const placements = new Map(state.spaces.filter((item) => live.has(item.id)).map((item) => [item.id, item]));
  return { version: 1, folders, spaces: spaceIds.map((id, index) => {
    const placement = placements.get(id);
    return { id, folderId: placement?.folderId && folderIds.has(placement.folderId) ? placement.folderId : null, order: placement?.order ?? index };
  }) };
}

export function removeSpaceFolder(state: SpaceFolderState, id: string): SpaceFolderState {
  const root = rootEntries(state);
  const folderIndex = root.findIndex((item) => item.kind === "folder" && item.id === id);
  const children = state.spaces.filter((item) => item.folderId === id).sort((a, b) => a.order - b.order).map((item) => ({ kind: "space" as const, id: item.id }));
  if (folderIndex >= 0) root.splice(folderIndex, 1, ...children);
  return withRootOrder({ ...state, folders: state.folders.filter((folder) => folder.id !== id), spaces: state.spaces.map((item) => item.folderId === id ? { ...item, folderId: null } : item) }, root);
}

export function placeSpace(state: SpaceFolderState, id: string, folderId: string | null, beforeId?: string): SpaceFolderState {
  const moving = state.spaces.find((item) => item.id === id);
  if (!moving || (folderId && !state.folders.some((folder) => folder.id === folderId))) return state;
  const group = state.spaces.filter((item) => item.id !== id && item.folderId === folderId).sort((a, b) => a.order - b.order);
  const at = beforeId ? group.findIndex((item) => item.id === beforeId) : -1;
  if (at < 0) group.push({ ...moving, folderId, order: group.length }); else group.splice(at, 0, { ...moving, folderId, order: at });
  const ordered = group.map((item, order) => ({ ...item, folderId, order }));
  const rest = state.spaces.filter((item) => item.id !== id && item.folderId !== folderId);
  return { ...state, spaces: [...rest, ...ordered] };
}

export function reorderFolder(state: SpaceFolderState, id: string, beforeId?: string): SpaceFolderState {
  if (beforeId) return reorderSpaceRootItem(state, "folder", id, "folder", beforeId);
  return appendRootItem(state, "folder", id);
}

type RootEntry = { kind: "space" | "folder"; id: string };
function rootEntries(state: SpaceFolderState): RootEntry[] {
  return [
    ...state.folders.map((item) => ({ kind: "folder" as const, id: item.id, order: item.order })),
    ...state.spaces.filter((item) => item.folderId === null).map((item) => ({ kind: "space" as const, id: item.id, order: item.order })),
  ].sort((a, b) => a.order - b.order || a.kind.localeCompare(b.kind)).map(({ kind, id }) => ({ kind, id }));
}

function withRootOrder(state: SpaceFolderState, entries: RootEntry[]): SpaceFolderState {
  const orderMap = new Map(entries.map((item, index) => [`${item.kind}:${item.id}`, index]));
  return {
    ...state,
    folders: state.folders.map((item) => ({ ...item, order: orderMap.get(`folder:${item.id}`) ?? item.order })),
    spaces: state.spaces.map((item) => item.folderId === null ? { ...item, order: orderMap.get(`space:${item.id}`) ?? item.order } : item),
  };
}

function appendRootItem(state: SpaceFolderState, kind: "space" | "folder", id: string): SpaceFolderState {
  const entries = rootEntries(state).filter((item) => !(item.kind === kind && item.id === id));
  if (!state.folders.some((item) => kind === "folder" && item.id === id) && !state.spaces.some((item) => kind === "space" && item.id === id)) return state;
  entries.push({ kind, id });
  return withRootOrder(state, entries);
}

export function dropSidebarItem(state: SpaceFolderState, source: { kind: "space" | "folder"; id: string }, target: { kind: "space" | "folder"; id: string; folderId?: string | null; side?: "before" | "after"; intent?: "inside" | "insert" } | { kind: "root-end" }): SpaceFolderState {
  if (target.kind === "root-end") {
    if (source.kind === "folder") return appendRootItem(state, "folder", source.id);
    const rootPlacement = placeSpace(state, source.id, null);
    return appendRootItem(rootPlacement, "space", source.id);
  }
  if (source.kind === "folder") {
    if (target.kind === "space" && target.folderId) return state;
    if (target.kind === "folder" && target.intent === "inside") return state;
    return reorderSpaceRootItem(state, "folder", source.id, target.kind, target.id, target.side === "after");
  }
  if (target.kind === "folder" && target.intent === "inside") return placeSpace(state, source.id, target.id);
  const destinationFolderId = target.kind === "space" ? target.folderId ?? null : null;
  if (destinationFolderId === null) {
    const placed = placeSpace(state, source.id, null);
    return reorderSpaceRootItem(placed, "space", source.id, target.kind, target.id, target.side === "after");
  }
  const group = state.spaces.filter((item) => item.folderId === destinationFolderId && item.id !== source.id).sort((a, b) => a.order - b.order);
  const targetIndex = group.findIndex((item) => item.id === target.id);
  if (targetIndex < 0) return placeSpace(state, source.id, destinationFolderId);
  group.splice(targetIndex + (target.side === "after" ? 1 : 0), 0, { id: source.id, folderId: destinationFolderId, order: 0 });
  const orderMap = new Map(group.map((item, index) => [item.id, index]));
  return { ...state, spaces: state.spaces.map((item) => item.id === source.id || item.folderId === destinationFolderId ? { ...item, folderId: destinationFolderId, order: orderMap.get(item.id) ?? item.order } : item) };
}

export function reorderSpaceRootItem(state: SpaceFolderState, kind: "space" | "folder", id: string, beforeKind: "space" | "folder", beforeId: string, after = false): SpaceFolderState {
  const entries = rootEntries(state);
  const moving = entries.find((item) => item.kind === kind && item.id === id);
  if (!moving) return state;
  const remaining = entries.filter((item) => !(item.kind === kind && item.id === id));
  const before = remaining.findIndex((item) => item.kind === beforeKind && item.id === beforeId);
  remaining.splice(before < 0 ? remaining.length : before + (after ? 1 : 0), 0, moving);
  return withRootOrder(state, remaining);
}
