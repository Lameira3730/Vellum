import { test } from "node:test";
import { strict as assert } from "node:assert";
import {
  LibraryBackupError,
  LibraryBackupService,
  type BackupSnapshotService,
  type LibraryBackupCommands,
  type LibraryBackupProgress,
} from "../src/data/libraryBackup.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function fixture() {
  const calls: string[] = [];
  const listeners = new Set<(progress: LibraryBackupProgress) => void>();
  const commands: LibraryBackupCommands = {
    create: async (snapshotId, destination, id) => {
      calls.push(`backup:${snapshotId}:${destination}:${id}`);
      for (const listener of listeners) {
        listener({ operationId: "unrelated", stage: "archive-writing", bytesCompleted: 99, bytesTotal: 100 });
        listener({ operationId: id, stage: "archive-writing", bytesCompleted: 40, bytesTotal: 100 });
      }
    },
    cancel: async (id) => { calls.push(`cancel:${id}`); return true; },
    dispose: async (id) => { calls.push(`dispose:${id}`); return true; },
  };
  const snapshots: BackupSnapshotService = {
    create: async (_signal, onStage) => {
      calls.push("capture");
      onStage?.("preparation");
      onStage?.("snapshot-capture");
      return { snapshotId: "retained-1" };
    },
    dispose: async (id) => commands.dispose(id),
  };
  const service = new LibraryBackupService(commands, snapshots, async (listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); calls.push("unlisten"); };
  });
  return { calls, commands, snapshots, service, listeners };
}

test("captures first, filters progress by operation ID and releases listener after export", async () => {
  const f = fixture();
  const progress: LibraryBackupProgress[] = [];
  const result = await f.service.create("/exports/library.velbackup", (event) => progress.push(event));
  assert.equal(result.destination, "/exports/library.velbackup");
  assert.deepEqual(f.calls.slice(0, 2), ["capture", `backup:retained-1:/exports/library.velbackup:${result.operationId}`]);
  assert.deepEqual(progress.map((event) => event.stage), ["preparation", "snapshot-capture", "archive-writing"]);
  assert.deepEqual(progress.at(-1), { operationId: result.operationId, stage: "archive-writing", bytesCompleted: 40, bytesTotal: 100 });
  assert.equal(f.listeners.size, 0);
  assert.equal(f.calls.at(-1), "unlisten");
});

test("cancellation during snapshot capture uses the snapshot cancellation signal", async () => {
  const f = fixture();
  const started = deferred<void>();
  f.snapshots.create = (signal) => new Promise((_resolve, reject) => {
    started.resolve();
    signal?.addEventListener("abort", () => reject(new DOMException("cancelled", "AbortError")), { once: true });
  });
  const result = f.service.create("/exports/library.velbackup");
  await started.promise;
  assert.equal(await f.service.cancel(), true);
  await assert.rejects(result, (error: unknown) => error instanceof LibraryBackupError && error.cancelled);
  assert.equal(f.calls.some((call) => call.startsWith("backup:")), false);
});

test("cancellation during archive export invokes the backup cancellation command", async () => {
  const f = fixture();
  const started = deferred<string>();
  const finish = deferred<void>();
  f.commands.create = async (_snapshot, _destination, id) => { started.resolve(id); await finish.promise; throw new Error("cancelled export"); };
  const result = f.service.create("/exports/library.velbackup");
  const id = await started.promise;
  assert.equal(await f.service.cancel(), true);
  assert.ok(f.calls.includes(`cancel:${id}`));
  finish.resolve();
  await assert.rejects(result, (error: unknown) => error instanceof LibraryBackupError && error.cancelled && error.snapshotId === "retained-1");
});

test("failed export releases listener and operation state while retaining snapshot for retry", async () => {
  const f = fixture();
  let fail = true;
  f.commands.create = async (_snapshot, _destination, id) => {
    f.calls.push(`attempt:${id}`);
    if (fail) throw new Error("destination exists");
  };
  let retainedId: string | undefined;
  await assert.rejects(
    f.service.create("/exports/library.velbackup"),
    (error: unknown) => {
      assert.ok(error instanceof LibraryBackupError);
      retainedId = error.snapshotId;
      return error.message === "destination exists";
    },
  );
  assert.equal(retainedId, "retained-1");
  assert.equal(f.listeners.size, 0);
  fail = false;
  const result = await f.service.exportSnapshot(retainedId!, "/exports/retry.velbackup");
  assert.equal(result.destination, "/exports/retry.velbackup");
  assert.equal(f.listeners.size, 0);
  assert.equal(f.calls.filter((call) => call.startsWith("capture")).length, 1);
});

test("rejects duplicate concurrent requests", async () => {
  const f = fixture();
  const started = deferred<void>();
  const finish = deferred<void>();
  f.commands.create = async () => { started.resolve(); await finish.promise; };
  const active = f.service.create("/exports/library.velbackup");
  await started.promise;
  await assert.rejects(f.service.create("/exports/other.velbackup"), /already in progress/);
  finish.resolve();
  await active;
});
