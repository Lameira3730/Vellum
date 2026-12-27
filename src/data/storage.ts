import { invoke } from "./persistenceInvoke.ts";

export type StorageCategory = { bytes: number; files: number };
export type StorageSpace = { id: string; name: string; notesBytes: number; documentsBytes: number; imageBytes: number; sharedBytes: number; totalBytes: number };
export type StorageExternalReference = { id: string; title: string; spaceIds: string[]; available: boolean };
export type StorageResource = { id: string; title: string; path: string; bytes: number; spaceIds: string[] };
export type StorageDuplicateGroup = { sha256: string; bytes: number; resources: StorageResource[]; sharedPhysicalFile: boolean };
export type StorageOrphan = { path: string; bytes: number; sha256: string; deletable: boolean; reason: string | null };
export type PreviousLibrary = { id: string; path: string; bytes: number; modifiedAt: number | null; verified: boolean };
export type StorageReport = {
  libraryPath: string; totalBytes: number; notes: StorageCategory; documents: StorageCategory; imageAttachments: StorageCategory;
  themes: StorageCategory; snippets: StorageCategory; database: StorageCategory; temporaryFiles: StorageCategory; other: StorageCategory;
  spaces: StorageSpace[]; externalReferences: StorageExternalReference[]; duplicateGroups: StorageDuplicateGroup[];
  orphans: StorageOrphan[]; previousLibraries: PreviousLibrary[];
};
export const storageRepository = {
  report: () => invoke<StorageReport>("get_storage_report"),
  openLibrary: () => invoke<void>("open_library_folder"),
  clearTemporary: () => invoke<number>("clear_storage_temporary_files"),
  deleteOrphan: (relative: string) => invoke<void>("delete_storage_orphan", { relative }),
  openPrevious: (id: string) => invoke<void>("open_previous_library", { id }),
  deletePrevious: (id: string) => invoke<void>("delete_previous_library", { id }),
};

export function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  const amount = value / 1024 ** index;
  return `${amount >= 10 || index === 0 ? amount.toFixed(0) : amount.toFixed(1)} ${units[index]}`;
}
