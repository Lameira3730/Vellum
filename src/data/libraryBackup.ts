import { listen } from "@tauri-apps/api/event";
import { invoke } from "./persistenceInvoke.ts";
import { librarySnapshot, type LibrarySnapshotResult } from "./librarySnapshot.ts";

export type LibraryBackupStage =
  | "preparation"
  | "snapshot-capture"
  | "serialization"
  | "manifest-generation"
  | "archive-writing"
  | "verification"
  | "publication";

export type LibraryBackupProgress = {
  operationId: string;
  stage: LibraryBackupStage;
  bytesCompleted: number;
  bytesTotal: number | null;
};

export type LibraryBackupResult = {
  operationId: string;
  destination: string;
};

export class LibraryBackupError extends Error {
  readonly operationId: string;
  readonly snapshotId?: string;
  readonly cancelled: boolean;
  constructor(message: string, operationId: string, snapshotId?: string, cancelled = false) {
    super(message);
    this.name = "LibraryBackupError";
    this.operationId = operationId;
    this.snapshotId = snapshotId;
    this.cancelled = cancelled;
  }
}

export type LibraryBackupCommands = {
  create(snapshotId: string, destination: string, operationId: string): Promise<void>;
  cancel(operationId: string): Promise<boolean>;
  dispose(snapshotId: string): Promise<boolean>;
};
export type BackupSnapshotService = {
  create(signal?: AbortSignal, onStage?: (stage: "preparation" | "snapshot-capture") => void): Promise<LibrarySnapshotResult>;
  dispose(snapshotId: string): Promise<boolean>;
};
type ProgressListener = (event: LibraryBackupProgress) => void;
type Subscribe = (listener: ProgressListener) => Promise<() => void>;

const commands: LibraryBackupCommands = {
  create: (snapshotId, destination, operationId) =>
    invoke<void>("create_library_backup", { snapshotId, destination, operationId }),
  cancel: (operationId) => invoke<boolean>("cancel_library_backup", { operationId }),
  dispose: (snapshotId) => invoke<boolean>("dispose_library_snapshot", { snapshotId }),
};
const subscribe: Subscribe = async (listener) => {
  const unlisten = await listen<LibraryBackupProgress>("vellum:library-backup-progress", ({ payload }) => listener(payload));
  return unlisten;
};

function operationId(): string {
  return globalThis.crypto.randomUUID();
}
function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
function abortError(): Error {
  return new DOMException("Library backup cancelled.", "AbortError");
}

/** Captures under the frontend barrier, then exports after application writes resume. */
export class LibraryBackupService {
  private active = false;
  private currentCancel: (() => Promise<boolean>) | null = null;
  private readonly commands: LibraryBackupCommands;
  private readonly snapshots: BackupSnapshotService;
  private readonly subscribe: Subscribe;

  constructor(
    commands: LibraryBackupCommands,
    snapshots: BackupSnapshotService,
    subscribeProgress: Subscribe,
  ) {
    this.commands = commands;
    this.snapshots = snapshots;
    this.subscribe = subscribeProgress;
  }

  async cancel(): Promise<boolean> {
    return this.currentCancel ? this.currentCancel() : false;
  }

  async create(
    destination: string,
    onProgress?: (progress: LibraryBackupProgress) => void,
    signal?: AbortSignal,
  ): Promise<LibraryBackupResult> {
    return this.runExclusive(async () => {
      const captureAbort = new AbortController();
      const relayAbort = () => captureAbort.abort();
      signal?.addEventListener("abort", relayAbort, { once: true });
      let snapshotId: string | undefined;
      const captureOperation = operationId();
      this.currentCancel = async () => {
        captureAbort.abort();
        return true;
      };
      try {
        if (signal?.aborted) throw abortError();
        const snapshot = await this.snapshots.create(captureAbort.signal, (stage) => {
          try { onProgress?.({ operationId: captureOperation, stage, bytesCompleted: 0, bytesTotal: null }); } catch { /* observers cannot interrupt capture */ }
        });
        snapshotId = snapshot.snapshotId;
        // A cancellation that arrives after capture committed must not leave an
        // unowned retained snapshot behind.
        if (captureAbort.signal.aborted || signal?.aborted) {
          await this.snapshots.dispose(snapshotId);
          throw new LibraryBackupError("Library backup cancelled.", captureOperation, undefined, true);
        }
        return await this.exportSnapshotInternal(snapshotId, destination, onProgress, signal);
      } catch (error) {
        if (error instanceof LibraryBackupError) throw error;
        throw new LibraryBackupError(
          asError(error).message,
          captureOperation,
          snapshotId,
          captureAbort.signal.aborted || (signal?.aborted ?? false),
        );
      } finally {
        signal?.removeEventListener("abort", relayAbort);
      }
    });
  }

  /** Reuses an intentionally retained snapshot after a failed or cancelled export. */
  async exportSnapshot(
    snapshotId: string,
    destination: string,
    onProgress?: (progress: LibraryBackupProgress) => void,
    signal?: AbortSignal,
  ): Promise<LibraryBackupResult> {
    return this.runExclusive(() => this.exportSnapshotInternal(snapshotId, destination, onProgress, signal));
  }

  dispose(snapshotId: string): Promise<boolean> {
    return this.commands.dispose(snapshotId);
  }

  private async runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (this.active) throw new Error("A library backup is already in progress.");
    this.active = true;
    try { return await operation(); }
    finally {
      this.currentCancel = null;
      this.active = false;
    }
  }

  private async exportSnapshotInternal(
    snapshotId: string,
    destination: string,
    onProgress?: (progress: LibraryBackupProgress) => void,
    signal?: AbortSignal,
  ): Promise<LibraryBackupResult> {
    const id = operationId();
    let started = false;
    let cancelRequested = false;
    let cancellationRequested = false;
    let cancelPromise: Promise<boolean> | undefined;
    const cancelBackend = () => {
      cancellationRequested = true;
      return cancelPromise ??= this.commands.cancel(id);
    };
    this.currentCancel = async () => {
      cancelRequested = true;
      return started ? cancelBackend() : true;
    };
    const abort = () => {
      cancelRequested = true;
      if (started) void cancelBackend().catch(() => undefined);
    };
    signal?.addEventListener("abort", abort, { once: true });
    let unlisten: (() => void) | undefined;
    try {
      if (signal?.aborted || cancelRequested) throw new LibraryBackupError("Library backup cancelled.", id, snapshotId, true);
      unlisten = await this.subscribe((progress) => {
        if (progress.operationId !== id) return;
        try { onProgress?.(progress); } catch { /* observers cannot interrupt the export */ }
      });
      if (signal?.aborted || cancelRequested) throw new LibraryBackupError("Library backup cancelled.", id, snapshotId, true);
      started = true;
      const exportPromise = this.commands.create(snapshotId, destination, id);
      if (signal?.aborted) abort();
      await exportPromise;
      return { operationId: id, destination };
    } catch (error) {
      throw new LibraryBackupError(
        asError(error).message,
        id,
        snapshotId,
        cancellationRequested || cancelRequested || (signal?.aborted ?? false),
      );
    } finally {
      signal?.removeEventListener("abort", abort);
      unlisten?.();
    }
  }
}

export const libraryBackup = new LibraryBackupService(commands, librarySnapshot, subscribe);
