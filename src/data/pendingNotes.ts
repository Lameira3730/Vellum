import type { FlushPermit } from "./snapshotPreparation.ts";
import { closeDiagnostic } from "./closeDiagnostics.ts";

export type PendingNote = { id: string; content: string; revision: number };
type SaveResult = { updatedAt: number; content: string };
type Save = (id: string, content: string, permit?: FlushPermit) => Promise<SaveResult>;

/** In-memory edits live independently of editor mounts. */
export class PendingNoteBuffer {
  private readonly pending = new Map<string, PendingNote>();
  private readonly deferred = new Map<string, PendingNote>();
  private frozen = false;
  private readonly revisions = new Map<string, number>();
  private readonly inflight = new Map<string, Promise<SaveResult | undefined>>();
  private readonly saveNote: Save;
  private readonly isPreparing: () => boolean;
  constructor(saveNote: Save, isPreparing: () => boolean = () => false) { this.saveNote = saveNote; this.isPreparing = isPreparing; }

  stage(id: string, content: string): PendingNote {
    const revision = (this.revisions.get(id) ?? 0) + 1;
    this.revisions.set(id, revision);
    const entry = { id, content, revision };
    (this.frozen ? this.deferred : this.pending).set(id, entry);
    return entry;
  }
  get(id: string): PendingNote | undefined { return this.deferred.get(id) ?? this.pending.get(id); }

  /** Prevent queued edits from recreating a note after its delete is committed. */
  async discard(id: string): Promise<PendingNote | undefined> {
    const queued = this.deferred.get(id) ?? this.pending.get(id);
    this.pending.delete(id);
    this.deferred.delete(id);
    const inflight = this.inflight.get(id);
    if (inflight) await inflight.catch(() => undefined);
    const latest = this.deferred.get(id) ?? this.pending.get(id) ?? queued;
    this.pending.delete(id);
    this.deferred.delete(id);
    this.revisions.set(id, (this.revisions.get(id) ?? 0) + 1);
    return latest;
  }

  restore(entry: PendingNote): void {
    const revision = (this.revisions.get(entry.id) ?? 0) + 1;
    this.revisions.set(entry.id, revision);
    (this.frozen ? this.deferred : this.pending).set(entry.id, { ...entry, revision });
  }

  freezeEdits(): () => void {
    if (this.frozen) throw new Error("Note edits are already frozen.");
    this.frozen = true;
    return () => {
      this.frozen = false;
      for (const [id, entry] of this.deferred) this.pending.set(id, entry);
      this.deferred.clear();
      queueMicrotask(() => {
        for (const id of this.pending.keys()) void this.save(id).catch(() => undefined);
      });
    };
  }

  async save(id: string, permit?: FlushPermit): Promise<SaveResult | undefined> {
    if (!permit && this.isPreparing()) return undefined;
    const previous = this.inflight.get(id);
    if (previous) { await previous.catch(() => undefined); return this.save(id, permit); }
    const entry = this.pending.get(id);
    if (!entry) return undefined;
    const saving = this.saveNote(id, entry.content, permit).then((result) => {
      if (this.pending.get(id)?.revision === entry.revision) this.pending.delete(id);
      return result;
    });
    this.inflight.set(id, saving);
    try { return await saving; }
    finally { if (this.inflight.get(id) === saving) this.inflight.delete(id); }
  }

  async flush(permit: FlushPermit): Promise<void> {
    closeDiagnostic("pending note flush started", { pending: this.pending.size });
    for (let attempt = 0; this.pending.size && attempt < 8; attempt += 1) {
      const entries = [...this.pending.keys()];
      await Promise.all(entries.map((id) => this.save(id, permit)));
    }
    if (this.pending.size) throw new Error("Notes kept changing during snapshot preparation.");
    closeDiagnostic("pending note flush completed", { pending: this.pending.size });
  }
}
