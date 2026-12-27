import { invoke } from "./persistenceInvoke.ts";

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
  openExternally: (id: string) => invoke<void>("open_managed_document", { id }),
  read: (id: string) => invoke<number[]>("read_managed_document", { id }).then((bytes) => new Uint8Array(bytes)),
};
