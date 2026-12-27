type Release = () => void;
export type FlushPermit = object;
export type TrackerOperationPermit = object;
type Participant = (permit: FlushPermit) => Promise<void | Release>;

/** Serializes preparation and holds registered fences through the supplied operation. */
export class SnapshotPreparationCoordinator {
  private active = false;
  private frozen = false;
  private flushPermit: FlushPermit | null = null;
  private readonly trackerPermits = new WeakSet<object>();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly deferred: Array<() => void> = [];
  private readonly participants = new Set<Participant>();

  register(participant: Participant): () => void {
    this.participants.add(participant);
    return () => { this.participants.delete(participant); };
  }

  isPreparing(): boolean { return this.active; }

  assertMutationAllowed(): void {
    if (this.active) throw new Error("Snapshot preparation is in progress.");
  }

  runMutation<T>(operation: () => Promise<T>, permit?: FlushPermit | TrackerOperationPermit): Promise<T> {
    if (permit && permit !== this.flushPermit && !this.trackerPermits.has(permit)) return Promise.reject(new Error("Invalid snapshot flush permit."));
    if (this.frozen && !permit) return new Promise<T>((resolve, reject) => {
      this.deferred.push(() => { this.runMutation(operation).then(resolve, reject); });
    });
    let write: Promise<T>;
    try { write = Promise.resolve(operation()); } catch (error) { return Promise.reject(error); }
    this.pending.add(write);
    void write.then(() => this.pending.delete(write), () => this.pending.delete(write));
    return write;
  }

  isTrackerPermit(permit: object): boolean { return this.trackerPermits.has(permit); }

  runTrackerOperation<T>(operation: (permit: TrackerOperationPermit) => Promise<T>): Promise<T> {
    return this.runMutation(async () => {
      const permit: TrackerOperationPermit = {};
      this.trackerPermits.add(permit);
      try { return await operation(permit); }
      finally { this.trackerPermits.delete(permit); }
    });
  }

  async prepare<T>(operation: () => Promise<T>, signal?: AbortSignal, beforeRelease?: () => Promise<void>): Promise<T> {
    if (this.active) throw new Error("Snapshot preparation is already in progress.");
    this.active = true;
    this.frozen = true;
    const permit: FlushPermit = {};
    this.flushPermit = permit;
    const releases: Release[] = [];
    const check = () => { if (signal?.aborted) throw new DOMException("Snapshot preparation cancelled.", "AbortError"); };
    try {
      check();
      while (this.pending.size) {
        const results = await Promise.allSettled([...this.pending]);
        const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
        if (failure) throw failure.reason;
        check();
      }
      for (const participant of this.participants) {
        const release = await participant(permit);
        if (release) releases.push(release);
        check();
      }
      this.flushPermit = null;
      while (this.pending.size) {
        const results = await Promise.allSettled([...this.pending]);
        const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
        if (failure) throw failure.reason;
        check();
      }
      // Once capture returns a committed result, return it even if cancellation
      // arrived too late for the backend to cancel that capture.
      return await operation();
    } finally {
      try { await beforeRelease?.(); }
      finally {
        try { for (const release of releases.reverse()) release(); }
        finally {
          this.flushPermit = null;
          this.frozen = false;
          this.active = false;
          for (const resume of this.deferred.splice(0)) resume();
        }
      }
    }
  }
}

export const snapshotPreparation = new SnapshotPreparationCoordinator();
