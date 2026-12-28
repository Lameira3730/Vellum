import { test } from "node:test";
import { strict as assert } from "node:assert";
import { PendingNoteBuffer } from "../src/data/pendingNotes.ts";
import { SnapshotPreparationCoordinator } from "../src/data/snapshotPreparation.ts";
import { runConfirmedAction } from "../src/data/confirmedAction.ts";

test("pending edit survives its editor lifetime and failed autosave", async () => {
  let fail = true;
  const buffer = new PendingNoteBuffer(async (_id, content) => { if (fail) throw new Error("disk"); return { content, updatedAt: 1 }; });
  buffer.stage("note", "unsaved");
  await assert.rejects(buffer.save("note"), /disk/);
  assert.equal(buffer.get("note")?.content, "unsaved");
  fail = false;
  await buffer.save("note");
  assert.equal(buffer.get("note"), undefined);
});

test("stale completion cannot clear a newer revision and saves are ordered", async () => {
  let finish!: () => void;
  const blocked = new Promise<void>((resolve) => { finish = resolve; });
  const writes: string[] = [];
  const buffer = new PendingNoteBuffer(async (_id, content) => { writes.push(content); if (content === "first") await blocked; return { content, updatedAt: 1 }; });
  buffer.stage("note", "first");
  const first = buffer.save("note");
  buffer.stage("note", "second");
  const second = buffer.save("note");
  finish();
  await first;
  assert.equal(buffer.get("note")?.content, "second");
  await second;
  assert.deepEqual(writes, ["first", "second"]);
  assert.equal(buffer.get("note"), undefined);
});

test("duplicate note tab instances share the resource autosave queue", async () => {
  const writes: string[] = [];
  const buffer = new PendingNoteBuffer(async (id, content) => { assert.equal(id, "shared-note"); writes.push(content); return { content, updatedAt: writes.length }; });
  // Both editor instances stage against the same note identity; the latest shared
  // document revision is what the resource-level autosave commits.
  buffer.stage("shared-note", "first editor edit");
  buffer.stage("shared-note", "second editor sees and extends shared content");
  await buffer.save("shared-note");
  assert.deepEqual(writes, ["second editor sees and extends shared content"]);
});

test("snapshot flush uses authorization and aborts on a failed note", async () => {
  const coordinator = new SnapshotPreparationCoordinator();
  let fail = true;
  const buffer = new PendingNoteBuffer(async (_id, content, permit) => coordinator.runMutation(async () => { if (fail) throw new Error("write failed"); return { content, updatedAt: 1 }; }, permit), () => coordinator.isPreparing());
  coordinator.register(async (permit) => { await buffer.flush(permit); });
  buffer.stage("note", "draft");
  await assert.rejects(coordinator.prepare(async () => assert.fail("capture ran")), /write failed/);
  assert.equal(buffer.get("note")?.content, "draft");
  fail = false;
  await coordinator.prepare(async () => { assert.equal(buffer.get("note"), undefined); });
});

test("autosave during preparation leaves the edit for the authorized flush", async () => {
  let preparing = true;
  const saved: string[] = [];
  const buffer = new PendingNoteBuffer(async (_id, content) => { saved.push(content); return { content, updatedAt: 1 }; }, () => preparing);
  buffer.stage("note", "draft");
  await buffer.save("note");
  assert.deepEqual(saved, []);
  await buffer.flush({});
  assert.deepEqual(saved, ["draft"]);
  preparing = false;
});

test("programmatic edits during snapshot are retained and saved after release", async () => {
  const coordinator = new SnapshotPreparationCoordinator();
  const writes: string[] = [];
  const buffer = new PendingNoteBuffer(async (_id, content, permit) => coordinator.runMutation(async () => { writes.push(content); return { content, updatedAt: 1 }; }, permit), () => coordinator.isPreparing());
  coordinator.register(async () => buffer.freezeEdits());
  coordinator.register(async (permit) => { await buffer.flush(permit); });
  buffer.stage("note", "before");
  await coordinator.prepare(async () => {
    assert.deepEqual(writes, ["before"]);
    buffer.stage("note", "after");
    assert.equal(buffer.get("note")?.content, "after");
    assert.deepEqual(writes, ["before"]);
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(writes, ["before", "after"]);
  assert.equal(buffer.get("note"), undefined);
});

test("discard waits for an in-flight note save and prevents later autosaves", async () => {
  let finish!: () => void;
  const blocked = new Promise<void>((resolve) => { finish = resolve; });
  const writes: string[] = [];
  const buffer = new PendingNoteBuffer(async (_id, content) => { writes.push(content); await blocked; return { content, updatedAt: 1 }; });
  buffer.stage("note", "pending draft");
  const saving = buffer.save("note");
  const deleting = buffer.discard("note");
  finish();
  await Promise.all([saving, deleting]);
  await buffer.save("note");
  assert.deepEqual(writes, ["pending draft"]);
  assert.equal(buffer.get("note"), undefined);
});

test("canceling permanent deletion leaves the operation untouched", async () => {
  let deleted = false;
  const result = await runConfirmedAction(() => false, async () => { deleted = true; });
  assert.equal(result, false);
  assert.equal(deleted, false);
});

test("failed permanent deletion propagates the error for visible feedback", async () => {
  await assert.rejects(runConfirmedAction(() => true, async () => { throw new Error("database unavailable"); }), /database unavailable/);
});
