export type InternalDragKind = "space" | "folder" | "workspace-tab";
export type InternalSidebarDrag = { kind: "space" | "folder"; id: string };

export const INTERNAL_DRAG_TYPES: Record<InternalDragKind, string> = {
  space: "application/x-vellum-space-id",
  folder: "application/x-vellum-folder-id",
  "workspace-tab": "application/x-vellum-workspace-tab-id",
};

export function readInternalSidebarDrag(dataTransfer: Pick<DataTransfer, "getData">): InternalSidebarDrag | null {
  const spaceId = dataTransfer.getData(INTERNAL_DRAG_TYPES.space);
  if (spaceId) return { kind: "space", id: spaceId };
  const folderId = dataTransfer.getData(INTERNAL_DRAG_TYPES.folder);
  return folderId ? { kind: "folder", id: folderId } : null;
}

export function shouldHandleExternalFileDrag(internalDragKind: InternalDragKind | null): boolean {
  return internalDragKind === null;
}
