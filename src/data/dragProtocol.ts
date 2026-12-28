import { classifyImportPaths } from "./importTypes.ts";

export type InternalDragKind = "space" | "folder" | "workspace-tab" | "layout-resize";
export type InternalSidebarDrag = { kind: "space" | "folder"; id: string };

export const INTERNAL_DRAG_TYPES: Record<InternalDragKind, string> = {
  space: "application/x-vellum-space-id",
  folder: "application/x-vellum-folder-id",
  "workspace-tab": "application/x-vellum-workspace-tab-id",
  "layout-resize": "application/x-vellum-layout-resize",
};

export function readInternalSidebarDrag(dataTransfer: Pick<DataTransfer, "getData">): InternalSidebarDrag | null {
  const spaceId = dataTransfer.getData(INTERNAL_DRAG_TYPES.space);
  if (spaceId) return { kind: "space", id: spaceId };
  const folderId = dataTransfer.getData(INTERNAL_DRAG_TYPES.folder);
  return folderId ? { kind: "folder", id: folderId } : null;
}

export function hasSupportedExternalFiles(paths: readonly string[] | null | undefined): boolean {
  if (!paths?.length) return false;
  const classified = classifyImportPaths([...paths]);
  return classified.notes.length > 0 || classified.documents.length > 0;
}

export function shouldHandleExternalFileDrag(internalDragKind: InternalDragKind | null, paths: readonly string[] | null | undefined): boolean {
  return internalDragKind === null && hasSupportedExternalFiles(paths);
}

export function containsImageFilePath(paths: readonly string[]): boolean {
  return paths.some((path) => /\.(png|jpe?g|gif|webp)$/i.test(path));
}

/** Tracks one native drag lifecycle without timing-based duplicate suppression. */
export class NativeExternalDragSession {
  private acceptedPaths: string[] = [];
  private consumed = false;

  enter(internalDragKind: InternalDragKind | null, paths: readonly string[]): boolean {
    this.consumed = false;
    const accepted = shouldHandleExternalFileDrag(internalDragKind, paths);
    this.acceptedPaths = accepted ? [...paths] : [];
    return accepted;
  }

  isActive(internalDragKind: InternalDragKind | null): boolean {
    return internalDragKind === null && !this.consumed && this.acceptedPaths.length > 0;
  }

  get paths(): string[] { return [...this.acceptedPaths]; }

  consumeDrop(internalDragKind: InternalDragKind | null, paths: readonly string[]): string[] | null {
    if (!this.isActive(internalDragKind)) return null;
    this.consumed = true;
    const accepted = shouldHandleExternalFileDrag(internalDragKind, paths);
    this.acceptedPaths = [];
    return accepted ? [...paths] : null;
  }

  cancel(): void {
    this.acceptedPaths = [];
    this.consumed = false;
  }
}

export function shouldShowExternalDropFeedback(session: NativeExternalDragSession, internalDragKind: InternalDragKind | null, overNoteEditor: boolean): boolean {
  return session.isActive(internalDragKind) && !(overNoteEditor && containsImageFilePath(session.paths));
}
