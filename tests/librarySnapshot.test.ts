import { test } from "node:test";
import { strict as assert } from "node:assert";
import { LibrarySnapshotService, type LibrarySnapshotCommands } from "../src/data/librarySnapshot.ts";
import { SnapshotPreparationCoordinator } from "../src/data/snapshotPreparation.ts";

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
function fixture() {
  const events: string[] = [];
  const coordinator = new SnapshotPreparationCoordinator();
  const commands: LibrarySnapshotCommands = {
    begin: async () => { events.push("begin"); return { preparationId: "lease" }; },
    execute: async () => { events.push("execute"); return { snapshotId: "snapshot" }; },
    cancel: async () => { events.push("cancel"); return true; },
    release: async () => { events.push("release"); return true; },
    dispose: async () => { events.push("dispose"); return true; },
  };
  return { events, coordinator, commands, service: new LibrarySnapshotService(commands, coordinator) };
}

test("lease, flush, capture and release run in order while writes defer", async () => {
  const f = fixture();
  const capture = deferred<void>();
  const started = deferred<void>();
  f.coordinator.register(async () => { f.events.push("flush"); });
  f.commands.execute = async () => { f.events.push("execute"); started.resolve(); await capture.promise; return { snapshotId: "opaque" }; };
  const result = f.service.create();
  await started.promise;
  const later = f.coordinator.runMutation(async () => { f.events.push("write"); });
  await assert.rejects(f.service.create(), /already in progress/);
  assert.deepEqual(f.events, ["begin", "flush", "execute"]);
  capture.resolve();
  assert.deepEqual(await result, { snapshotId: "opaque" });
  await later;
  assert.deepEqual(f.events, ["begin", "flush", "execute", "release", "write"]);
});

test("flush failure releases backend lease and frontend barrier", async () => {
  const f = fixture();
  f.coordinator.register(async () => { f.events.push("flush"); throw new Error("save failed"); });
  await assert.rejects(f.service.create(), /save failed/);
  assert.deepEqual(f.events, ["begin", "flush", "release"]);
  await f.coordinator.runMutation(async () => { f.events.push("write"); });
  assert.equal(f.events.at(-1), "write");
});

test("backend failure releases lease and deferred writes", async () => {
  const f = fixture();
  const started = deferred<void>();
  const finish = deferred<void>();
  f.commands.execute = async () => { started.resolve(); await finish.promise; throw new Error("capture failed"); };
  const result = f.service.create();
  await started.promise;
  const later = f.coordinator.runMutation(async () => { f.events.push("write"); });
  finish.resolve();
  await assert.rejects(result, /capture failed/);
  await later;
  assert.deepEqual(f.events, ["begin", "release", "write"]);
});

test("cancellation waits for capture and cancellation acknowledgement before resuming writes", async () => {
  const f = fixture();
  const started = deferred<void>();
  const capture = deferred<void>();
  const acknowledgement = deferred<void>();
  f.commands.execute = async () => { f.events.push("execute"); started.resolve(); await capture.promise; throw new Error("cancelled backend"); };
  f.commands.cancel = async () => { f.events.push("cancel"); await acknowledgement.promise; return true; };
  const controller = new AbortController();
  const result = f.service.create(controller.signal);
  await started.promise;
  const later = f.coordinator.runMutation(async () => { f.events.push("write"); });
  controller.abort();
  capture.resolve();
  await Promise.resolve();
  assert.deepEqual(f.events, ["begin", "execute", "cancel"]);
  acknowledgement.resolve();
  await assert.rejects(result, /cancelled backend/);
  await later;
  assert.deepEqual(f.events, ["begin", "execute", "cancel", "release", "write"]);
});

test("an already busy frontend coordinator still releases the acquired backend lease", async () => {
  const f = fixture();
  const blocked = deferred<void>();
  const active = f.coordinator.prepare(async () => { await blocked.promise; });
  await assert.rejects(f.service.create(), /already in progress/);
  assert.deepEqual(f.events, ["begin", "release"]);
  blocked.resolve();
  await active;
});

test("cancellation after capture completes returns the retained snapshot ID", async () => {
  const f = fixture();
  const abort = new AbortController();
  f.commands.execute = async () => { abort.abort(); return { snapshotId: "completed" }; };
  f.commands.cancel = async () => { f.events.push("cancel"); return false; };
  assert.deepEqual(await f.service.create(abort.signal), { snapshotId: "completed" });
  assert.deepEqual(f.events, ["begin", "cancel", "release"]);
  assert.equal(await f.service.dispose("completed"), true);
});
