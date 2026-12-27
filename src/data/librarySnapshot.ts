import { invoke } from "./persistenceInvoke.ts";
import { snapshotPreparation, type SnapshotPreparationCoordinator } from "./snapshotPreparation.ts";

export type SnapshotPreparationResult = { preparationId: string };
export type LibrarySnapshotResult = { snapshotId: string };
export type LibrarySnapshotCommands = {
  begin(): Promise<SnapshotPreparationResult>;
  execute(preparationId: string): Promise<LibrarySnapshotResult>;
  cancel(preparationId: string): Promise<boolean>;
  release(preparationId: string): Promise<boolean>;
  dispose(snapshotId: string): Promise<boolean>;
};

const commands: LibrarySnapshotCommands = {
  begin: () => invoke<SnapshotPreparationResult>("begin_snapshot_preparation"),
  execute: (preparationId) => invoke<LibrarySnapshotResult>("execute_library_snapshot", { preparationId }),
  cancel: (preparationId) => invoke<boolean>("cancel_library_snapshot", { preparationId }),
  release: (preparationId) => invoke<boolean>("release_snapshot_preparation", { preparationId }),
  dispose: (snapshotId) => invoke<boolean>("dispose_library_snapshot", { snapshotId }),
};

/** Keeps the frontend fence until capture and backend lease cleanup have settled. */
export class LibrarySnapshotService {
  private active = false;
  private readonly commands: LibrarySnapshotCommands;
  private readonly coordinator: SnapshotPreparationCoordinator;
  constructor(commands: LibrarySnapshotCommands, coordinator: SnapshotPreparationCoordinator) {
    this.commands = commands;
    this.coordinator = coordinator;
  }

  dispose(snapshotId: string): Promise<boolean> { return this.commands.dispose(snapshotId); }

  async create(signal?: AbortSignal, onStage?: (stage: "preparation" | "snapshot-capture") => void): Promise<LibrarySnapshotResult> {
    if (this.active) throw new Error("A library snapshot is already in progress.");
    this.active = true;
    let id: string | undefined;
    let cancellation: Promise<void> | undefined;
    let cancellationError: unknown;
    let cleanupPromise: Promise<void> | undefined;
    let completed = false;
    const cancel = () => {
      if (id && !cancellation) {
        const preparationId = id;
        cancellation = Promise.resolve().then(() => this.commands.cancel(preparationId)).then(() => undefined, (error) => { cancellationError = error; });
      }
    };
    try {
      if (signal?.aborted) throw new DOMException("Snapshot cancelled.", "AbortError");
      const lease = await this.commands.begin();
      id = lease.preparationId;
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
      const preparationId = id;
      const cleanup = () => cleanupPromise ??= (async () => {
        signal?.removeEventListener("abort", cancel);
        try { await cancellation; }
        finally {
          try { await this.commands.release(preparationId); }
          catch (error) { if (!completed) throw error; }
        }
        if (!completed && cancellationError !== undefined) throw cancellationError;
      })();
      try {
        onStage?.("preparation");
        return await this.coordinator.prepare(async () => {
          onStage?.("snapshot-capture");
          const result = await this.commands.execute(preparationId);
          completed = true;
          return result;
        }, signal, cleanup);
      } finally {
        await cleanup();
      }
    } finally {
      signal?.removeEventListener("abort", cancel);
      this.active = false;
    }
  }
}

export const librarySnapshot = new LibrarySnapshotService(commands, snapshotPreparation);
