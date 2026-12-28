import { invoke } from "./persistenceInvoke.ts";
import { forgetRecentSearchResource } from "./globalSearch.ts";

export type ManagedDocument = {
  id: string;
  spaceId: string;
  title: string;
  originalFilename: string;
  available: boolean;
  referenceRoot: string | null;
  replacement: boolean;
  fileType: string;
  size: number;
  contentHash: string | null;
  createdAt: number;
  updatedAt: number;
};

export const documentsRepository = {
  list: (spaceId: string) => invoke<ManagedDocument[]>("list_documents", { spaceId }),
  recover: (spaceId: string, id: string, path: string, acceptedHash?: string) => invoke<{ status: "recovered" | "mismatch"; actualHash: string; expectedHash: string | null }>("recover_document", { spaceId, id, path, acceptedHash }),
  recoverRoot: (spaceId: string, rootId: string, path: string) => invoke<{ recovered: number; missing: number; mismatched: number }>("recover_document_root", { spaceId, rootId, path }),
  import: (spaceId: string, sourcePaths: string[]) => invoke<ManagedDocument[]>("import_documents", { spaceId, sourcePaths }),
  rename: (id: string, title: string) => invoke<ManagedDocument>("rename_document", { id, title }),
  removeFromSpace: async (id: string, spaceId: string) => { await invoke<void>("remove_resource_from_space", { kind: "document", id, spaceId }); dispatchResourceDeleted(id, spaceId); },
  deleteFromLibrary: async (id: string) => { await invoke<void>("delete_resource_from_library", { kind: "document", id }); forgetRecentSearchResource("document", id); dispatchResourceDeleted(id); },
  openExternally: (id: string) => invoke<void>("open_managed_document", { id }),
  read: (id: string) => invoke<number[]>("read_managed_document", { id }).then((bytes) => new Uint8Array(bytes)),
};

function dispatchResourceDeleted(id: string, spaceId?: string) {
  window.dispatchEvent(new CustomEvent("vellum:resource-deleted", { detail: { kind: "document", id, spaceId } }));
  window.dispatchEvent(new Event("vellum:tags-changed"));
  window.dispatchEvent(new Event("vellum:favorites-changed"));
}
