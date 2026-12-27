import test from "node:test";
import assert from "node:assert/strict";
import { NoteImageCache } from "../src/data/noteImageCache.ts";

const created: string[] = [];
const revoked: string[] = [];
let sequence = 0;
let decodes = 0;
URL.createObjectURL = () => { const url = `blob:test-${++sequence}`; created.push(url); return url; };
URL.revokeObjectURL = (url) => { revoked.push(url); };
globalThis.Image = class {
  naturalWidth = 800;
  naturalHeight = 600;
  src = "";
  async decode() { decodes++; await Promise.resolve(); }
} as typeof Image;

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("concurrent and subsequent uses share one read, decode, and URL", async () => {
  let reads = 0;
  const cache = new NoteImageCache(async () => { reads++; return [1, 2, 3]; }, 10, 4);
  const before = created.length;
  const beforeDecodes = decodes;
  const [first, second] = await Promise.all([cache.acquire("note-a", "hash", "png"), cache.acquire("note-b", "hash", "png")]);
  assert.equal(reads, 1);
  assert.equal(created.length - before, 1);
  assert.equal(decodes - beforeDecodes, 1);
  assert.equal(first.url, second.url);
  assert.deepEqual(cache.dimensions("hash"), { width: 800, height: 600 });
  first.release(); second.release();
  const third = await cache.acquire("note-a", "hash", "png");
  assert.equal(third.url, first.url);
  assert.equal(reads, 1);
  third.release();
});

test("LRU evicts only unleased URLs and releases them once", async () => {
  const cache = new NoteImageCache(async () => [1, 2, 3], 6, 2);
  const pinned = await cache.acquire("note", "pinned", "png");
  const old = await cache.acquire("note", "old", "png");
  old.release();
  const recent = await cache.acquire("note", "recent", "png");
  await settle();
  assert.ok(revoked.includes(old.url));
  assert.ok(!revoked.includes(pinned.url));
  assert.ok(!revoked.includes(recent.url));
  pinned.release(); pinned.release(); recent.release();
  await settle();
  assert.equal(revoked.filter((url) => url === old.url).length, 1);
});

test("failed reads can be retried", async () => {
  let reads = 0;
  const cache = new NoteImageCache(async () => { if (++reads === 1) throw Error("missing"); return [1]; });
  await assert.rejects(cache.acquire("note", "hash", "png"), /missing/);
  const lease = await cache.acquire("note", "hash", "png");
  assert.equal(reads, 2);
  lease.release();
});

test("failed decoding revokes its temporary URL", async () => {
  const previous = globalThis.Image;
  globalThis.Image = class { src = ""; async decode() { throw Error("decode failed"); } } as typeof Image;
  try {
    const cache = new NoteImageCache(async () => [1]);
    const before = created.length;
    await assert.rejects(cache.acquire("note", "broken", "png"), /decode failed/);
    assert.equal(created.length, before + 1);
    assert.ok(revoked.includes(created[before]));
  } finally { globalThis.Image = previous; }
});

test("manual cache cleanup clears unused images and preserves active viewer leases", async () => {
  const cache = new NoteImageCache(async () => [1, 2, 3]);
  const active = await cache.acquire("note", "active", "png");
  const unused = await cache.acquire("note", "unused", "png");
  unused.release();
  assert.equal(cache.stats().activeEntries, 1);
  assert.equal(cache.stats().clearableBytes, unused.blob.size);
  assert.equal(cache.clearUnused(), unused.blob.size);
  assert.ok(!revoked.includes(active.url));
  assert.ok(revoked.includes(unused.url));
  assert.equal(cache.dimensions("active")?.width, 800);
  assert.equal(cache.stats().activeEntries, 1);
  active.release();
});
