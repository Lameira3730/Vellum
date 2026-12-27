import { test } from "node:test";
import { strict as assert } from "node:assert";
import { SnapshotPreparationCoordinator } from "../src/data/snapshotPreparation.ts";

test("participants complete in order before operation and concurrent preparation is rejected", async () => {
  const coordinator = new SnapshotPreparationCoordinator();
  const order: string[] = [];
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  coordinator.register(async () => { order.push("flush"); await pending; });
  coordinator.register(async () => { order.push("checkpoint"); });
  const first = coordinator.prepare(async () => { order.push("operation"); });
  await assert.rejects(coordinator.prepare(async () => {}), /already in progress/);
  assert.deepEqual(order, ["flush"]);
  release();
  await first;
  assert.deepEqual(order, ["flush", "checkpoint", "operation"]);
});

test("failed participant aborts operation and releases coordinator", async () => {
  const coordinator = new SnapshotPreparationCoordinator();
  const unregister = coordinator.register(async () => { throw new Error("save failed"); });
  await assert.rejects(coordinator.prepare(async () => { assert.fail("must not run"); }), /save failed/);
  unregister();
  assert.equal(await coordinator.prepare(async () => 42), 42);
});

test("mutation guard holds through operation and releases on cancellation", async () => {
  const coordinator = new SnapshotPreparationCoordinator();
  const abort = new AbortController();
  let releasePending!: () => void;
  let resumed = false;
  const pending = new Promise<void>((resolve) => { releasePending = resolve; });
  coordinator.register(async () => { return () => { resumed = true; }; });
  coordinator.register(async () => { await pending; });
  const preparation = coordinator.prepare(async () => assert.fail("cancelled operation ran"), abort.signal);
  await Promise.resolve();
  assert.throws(() => coordinator.assertMutationAllowed(), /in progress/);
  abort.abort();
  releasePending();
  await assert.rejects(preparation, { name: "AbortError" });
  assert.equal(resumed, true);
  coordinator.assertMutationAllowed();
});

test("participant fences remain until the operation completes", async () => {
  const coordinator = new SnapshotPreparationCoordinator();
  let resumed = false;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  coordinator.register(async () => () => { resumed = true; });
  const operation = coordinator.prepare(async () => { await pending; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(resumed, false);
  assert.throws(() => coordinator.assertMutationAllowed(), /in progress/);
  finish();
  await operation;
  assert.equal(resumed, true);
});

test("accepted writes drain before capture and later writes resume afterward", async () => {
  const coordinator = new SnapshotPreparationCoordinator();
  const order: string[] = [];
  let finishWrite!: () => void;
  let finishCapture!: () => void;
  const pendingWrite = new Promise<void>((resolve) => { finishWrite = resolve; });
  const capture = new Promise<void>((resolve) => { finishCapture = resolve; });
  const write = coordinator.runMutation(async () => { order.push("write"); await pendingWrite; order.push("written"); });
  const preparation = coordinator.prepare(async () => { order.push("capture"); await capture; });
  await Promise.resolve();
  const deferred = coordinator.runMutation(async () => { order.push("deferred"); });
  assert.deepEqual(order, ["write"]);
  finishWrite();
  await write;
  while (!order.includes("capture")) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(order, ["write", "written", "capture"]);
  finishCapture();
  await preparation;
  await deferred;
  assert.deepEqual(order, ["write", "written", "capture", "deferred"]);
});

test("deferred writes resume after failed capture", async () => {
  const coordinator = new SnapshotPreparationCoordinator();
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const preparation = coordinator.prepare(async () => { await pending; throw new Error("capture failed"); });
  await Promise.resolve();
  let ran = false;
  const deferred = coordinator.runMutation(async () => { ran = true; });
  assert.equal(ran, false);
  finish();
  await assert.rejects(preparation, /capture failed/);
  await deferred;
  assert.equal(ran, true);
});

test("ordinary writes during flush are deferred while explicitly authorized writes finish", async () => {
  const coordinator = new SnapshotPreparationCoordinator();
  const order: string[] = [];
  let beginFlush!: () => void;
  let finishFlush!: () => void;
  const started = new Promise<void>((resolve) => { beginFlush = resolve; });
  const finish = new Promise<void>((resolve) => { finishFlush = resolve; });
  let stalePermit: object | undefined;
  coordinator.register(async (permit) => {
    stalePermit = permit;
    beginFlush();
    await coordinator.runMutation(async () => { order.push("authorized"); await finish; }, permit);
  });
  const preparation = coordinator.prepare(async () => { order.push("snapshot"); });
  await started;
  const one = coordinator.runMutation(async () => { order.push("one"); });
  const two = coordinator.runMutation(async () => { order.push("two"); });
  assert.deepEqual(order, ["authorized"]);
  finishFlush();
  await preparation;
  await Promise.all([one, two]);
  assert.deepEqual(order, ["authorized", "snapshot", "one", "two"]);
  await assert.rejects(coordinator.runMutation(async () => {}, stalePermit), /Invalid snapshot flush permit/);
});

test("ordinary writes deferred during a cancelled flush resume in order", async () => {
  const coordinator = new SnapshotPreparationCoordinator();
  const abort = new AbortController();
  let entered!: () => void;
  let complete!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const wait = new Promise<void>((resolve) => { complete = resolve; });
  coordinator.register(async (permit) => { entered(); await coordinator.runMutation(async () => { await wait; }, permit); });
  const preparation = coordinator.prepare(async () => assert.fail("cancelled"), abort.signal);
  await started;
  const order: number[] = [];
  const one = coordinator.runMutation(async () => { order.push(1); });
  const two = coordinator.runMutation(async () => { order.push(2); });
  abort.abort();
  complete();
  await assert.rejects(preparation, { name: "AbortError" });
  await Promise.all([one, two]);
  assert.deepEqual(order, [1, 2]);
});
