import type { LibraryBackupProgress, LibraryBackupResult } from "./libraryBackup.ts";

export type BackupDialogState = {
  status: "ready" | "running" | "failed" | "complete";
  destination: string | null;
  progress: LibraryBackupProgress | null;
  error: string | null;
  retrySnapshotId: string | null;
  result: LibraryBackupResult | null;
};
export type BackupDialogAction =
  | { type: "start"; destination: string }
  | { type: "progress"; progress: LibraryBackupProgress }
  | { type: "failure"; error: string; snapshotId?: string }
  | { type: "success"; result: LibraryBackupResult }
  | { type: "reset" };

export const initialBackupDialogState: BackupDialogState = {
  status: "ready",
  destination: null,
  progress: null,
  error: null,
  retrySnapshotId: null,
  result: null,
};

export function suggestedBackupFilename(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `vellum-backup-${year}-${month}-${day}.velbackup`;
}

export function backupDialogReducer(state: BackupDialogState, action: BackupDialogAction): BackupDialogState {
  switch (action.type) {
    case "start": return { ...state, status: "running", destination: action.destination, progress: null, error: null, result: null };
    case "progress": return { ...state, status: "running", progress: action.progress };
    case "failure": return { ...state, status: "failed", progress: null, error: action.error, retrySnapshotId: action.snapshotId ?? null };
    case "success": return { ...state, status: "complete", progress: null, error: null, retrySnapshotId: null, result: action.result };
    case "reset": return initialBackupDialogState;
  }
}

export function backupStageLabel(stage: LibraryBackupProgress["stage"]): string {
  switch (stage) {
    case "preparation": return "Preparing your library…";
    case "snapshot-capture": return "Capturing a consistent snapshot…";
    case "serialization": return "Serializing library records…";
    case "manifest-generation": return "Building the backup manifest…";
    case "archive-writing": return "Writing the backup archive…";
    case "verification": return "Verifying archive contents…";
    case "publication": return "Publishing the backup file…";
  }
}
