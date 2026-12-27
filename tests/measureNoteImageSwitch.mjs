// Run with: node --experimental-strip-types tests/measureNoteImageSwitch.mjs
// Models the old NoteEditor widget load path and the shared cache path. It is a
// pipeline benchmark, not an interactive Tauri/WebView frame timing test.
import { performance } from "node:perf_hooks";
import { NoteImageCache } from "../src/data/noteImageCache.ts";

const bytes = Array.from({ length: 1024 * 1024 }, (_, index) => index % 256);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
globalThis.Image = class {
  naturalWidth = 1600;
  naturalHeight = 1200;
  src = "";
  async decode() { await wait(2); }
};

const notes = [["a", "b", "c"], ["b", "c", "d"], ["a", "b", "c"]];
async function run(cached) {
  let requests = 0;
  let urls = 0;
  let decodes = 0;
  const create = URL.createObjectURL;
  const cache = new NoteImageCache(async () => { requests++; await wait(3); return bytes; });
  URL.createObjectURL = (blob) => { urls++; return create.call(URL, blob); };
  const decode = Image.prototype.decode;
  Image.prototype.decode = async function () { decodes++; await decode.call(this); };
  const timings = [];
  try {
    for (const [index, hashes] of notes.entries()) {
      const start = performance.now();
      if (cached) {
        const leases = await Promise.all(hashes.map((hash) => cache.acquire(`note-${index}`, hash, "png")));
        timings.push(performance.now() - start);
        for (const lease of leases) lease.release();
      } else {
        const resources = await Promise.all(hashes.map(async () => {
          requests++;
          await wait(3);
          const blob = new Blob([Uint8Array.from(bytes)], { type: "image/png" });
          const url = URL.createObjectURL(blob);
          const image = new Image(); image.src = url;
          await image.decode();
          return url;
        }));
        timings.push(performance.now() - start);
        for (const url of resources) URL.revokeObjectURL(url);
      }
    }
  } finally { URL.createObjectURL = create; Image.prototype.decode = decode; }
  return { coldMs: timings[0], warmMs: timings.slice(1), requests, urls, decodes };
}

const repetitions = 8;
const results = [];
for (let index = 0; index < repetitions; index++) results.push({ before: await run(false), after: await run(true) });
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
for (const stage of ["before", "after"]) {
  const samples = results.map((item) => item[stage]);
  console.log(`${stage}: cold ${median(samples.map((item) => item.coldMs)).toFixed(1)} ms, warm A→B ${median(samples.map((item) => item.warmMs[0])).toFixed(1)} ms, warm B→A ${median(samples.map((item) => item.warmMs[1])).toFixed(1)} ms, requests ${samples[0].requests}, URLs ${samples[0].urls}, decodes ${samples[0].decodes}`);
}
