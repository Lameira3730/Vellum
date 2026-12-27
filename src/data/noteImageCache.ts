import { invoke } from "./persistenceInvoke.ts";

export type NoteImageLease = {
  url: string;
  blob: Blob;
  width: number;
  height: number;
  release: () => void;
};

export type NoteImageCacheStats = { bytes: number; activeBytes: number; clearableBytes: number; entries: number; activeEntries: number };

type Entry = { url: string; blob: Blob; width: number; height: number; bytes: number; users: number };

// Only inactive images count toward eviction. Visible images keep their URL valid
// even when several panes exceed the cache budget together.
export class NoteImageCache {
  private readonly entries = new Map<string, Entry>();
  private readonly pending = new Map<string, Promise<Entry>>();
  private readonly read: (noteId: string, hash: string) => Promise<number[]>;
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  private trimQueued = false;

  constructor(
    read: (noteId: string, hash: string) => Promise<number[]> = (noteId, hash) => invoke<number[]>("read_note_image", { noteId, hash }),
    maxBytes = 64 * 1024 * 1024,
    maxEntries = 48,
  ) { this.read = read; this.maxBytes = maxBytes; this.maxEntries = maxEntries; }

  dimensions(hash: string): { width: number; height: number } | null {
    const entry = this.entries.get(hash);
    return entry ? { width: entry.width, height: entry.height } : null;
  }

  stats(): NoteImageCacheStats {
    let bytes = 0; let activeBytes = 0; let activeEntries = 0;
    for (const entry of this.entries.values()) {
      bytes += entry.bytes;
      if (entry.users > 0) { activeBytes += entry.bytes; activeEntries += 1; }
    }
    return { bytes, activeBytes, clearableBytes: bytes - activeBytes, entries: this.entries.size, activeEntries };
  }

  clearUnused(): number {
    let cleared = 0;
    for (const [hash, entry] of this.entries) {
      if (entry.users > 0) continue;
      this.entries.delete(hash);
      cleared += entry.bytes;
      URL.revokeObjectURL(entry.url);
    }
    return cleared;
  }

  async acquire(noteId: string, hash: string, extension: string): Promise<NoteImageLease> {
    let entry = this.entries.get(hash);
    if (!entry) {
      let request = this.pending.get(hash);
      if (!request) {
        request = this.load(noteId, hash, extension);
        this.pending.set(hash, request);
        void request.finally(() => { if (this.pending.get(hash) === request) this.pending.delete(hash); }).catch(() => undefined);
      }
      entry = await request;
    }
    // Refresh LRU order. Each caller gets an independent, idempotent lease.
    this.entries.delete(hash);
    this.entries.set(hash, entry);
    entry.users += 1;
    this.queueTrim();
    let released = false;
    return { url: entry.url, blob: entry.blob, width: entry.width, height: entry.height, release: () => {
      if (released) return;
      released = true;
      entry.users -= 1;
      this.queueTrim();
    } };
  }

  private async load(noteId: string, hash: string, extension: string): Promise<Entry> {
    const bytes = await this.read(noteId, hash);
    const mime = extension === "jpg" ? "image/jpeg" : `image/${extension}`;
    const blob = new Blob([Uint8Array.from(bytes)], { type: mime });
    const url = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const entry: Entry = { url, blob, width: image.naturalWidth, height: image.naturalHeight, bytes: blob.size, users: 0 };
      this.entries.set(hash, entry);
      return entry;
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    }
  }

  private queueTrim() {
    if (this.trimQueued) return;
    this.trimQueued = true;
    queueMicrotask(() => { this.trimQueued = false; this.trim(); });
  }

  private trim() {
    let bytes = 0;
    for (const entry of this.entries.values()) bytes += entry.bytes;
    for (const [hash, entry] of this.entries) {
      if (bytes <= this.maxBytes && this.entries.size <= this.maxEntries) break;
      if (entry.users) continue;
      this.entries.delete(hash);
      bytes -= entry.bytes;
      URL.revokeObjectURL(entry.url);
    }
  }
}

export const noteImageCache = new NoteImageCache();
