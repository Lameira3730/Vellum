import type { SnapshotPreparationCoordinator, TrackerOperationPermit } from "./snapshotPreparation.ts";
import { closeDiagnostic } from "./closeDiagnostics.ts";
import type { ActivityTrackingPreferences, StudySession, StudySessionInput, studySessionsRepository } from "./studySessions.ts";

type SessionRepository = Pick<typeof studySessionsRepository, "create" | "update" | "complete" | "remove" | "recoverInterrupted" | "getPreferences" | "savePreferences" | "startSegment" | "checkpointSegment" | "closeSegment">;
type Clock = {
  monotonicNow: () => number;
  unixNow: () => number;
  every: (callback: () => void, delayMs: number) => ReturnType<typeof setInterval>;
  cancel: (timer: ReturnType<typeof setInterval>) => void;
};
type PauseReason = "context" | "focus" | "idle" | "suspension";

const CHECKPOINT_MS = 15_000;
const MAX_UNOBSERVED_GAP_MS = 30_000;
const IDLE_THRESHOLDS = [1, 3, 5, 10, 15, 30] as const;
const defaultClock: Clock = {
  monotonicNow: () => performance.now(),
  unixNow: () => Math.floor(Date.now() / 1000),
  every: (callback, delayMs) => setInterval(callback, delayMs),
  cancel: (timer) => clearInterval(timer),
};

/** Owns the single application-wide automatic study session. It records no content or input. */
export class ActivityTracker {
  private repository: SessionRepository;
  private readonly clock: Clock;
  private readonly admission?: { coordinator: SnapshotPreparationCoordinator; repositoryForPermit: (permit: TrackerOperationPermit) => SessionRepository };
  private enabled = false;
  private idleDetectionEnabled = true;
  private idleThresholdMinutes: ActivityTrackingPreferences["idleThresholdMinutes"] = 5;
  private focused = true;
  private spaceId: string | null = null;
  private eligible = false;
  private session: StudySession | null = null;
  private segmentOpen = false;
  private segmentNeedsCloseAt: number | null = null;
  private activeSince: number | null = null;
  private pausedSince: number | null = null;
  private activeMs = 0;
  private pausedMs = 0;
  private lastInteractionAt = 0;
  private lastCheckpointMono: number | null = null;
  private lastCheckpointUnix: number | null = null;
  private readonly pauseReasons = new Set<PauseReason>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private revision = 0;
  private pending: Promise<void> = Promise.resolve();
  private initialization: Promise<void> | null = null;
  private stopping = false;
  private snapshotTimerSuspended = false;

  constructor(repository: SessionRepository, clock: Clock = defaultClock, admission?: { coordinator: SnapshotPreparationCoordinator; repositoryForPermit: (permit: TrackerOperationPermit) => SessionRepository }) {
    this.repository = repository;
    this.clock = clock;
    this.admission = admission;
  }

  async start(): Promise<boolean> {
    this.initialization ??= this.admit(async () => {
      await this.repository.recoverInterrupted();
      const preferences = await this.repository.getPreferences();
      this.enabled = preferences.trackingEnabled;
      this.idleDetectionEnabled = preferences.idleDetectionEnabled;
      this.idleThresholdMinutes = preferences.idleThresholdMinutes;
      this.lastInteractionAt = this.clock.monotonicNow();
      this.markCheckpoint();
      if (!this.stopping && !this.snapshotTimerSuspended) this.timer = this.clock.every(() => { void this.enqueue(() => this.checkpoint()); }, CHECKPOINT_MS);
    });
    await this.initialization;
    await this.enqueue(() => this.reconcile());
    return this.enabled;
  }

  getIdlePreferences(): { enabled: boolean; thresholdMinutes: ActivityTrackingPreferences["idleThresholdMinutes"] } {
    return { enabled: this.idleDetectionEnabled, thresholdMinutes: this.idleThresholdMinutes };
  }

  setContext(spaceId: string | null, eligible: boolean): Promise<void> {
    this.detectSuspension();
    const nextEligible = eligible && spaceId !== null;
    if (this.spaceId !== spaceId || this.eligible !== nextEligible) {
      this.lastInteractionAt = this.clock.monotonicNow();
      this.pauseReasons.delete("suspension");
    }
    this.spaceId = spaceId;
    this.eligible = nextEligible;
    this.revision += 1;
    return this.enqueue(() => this.reconcile());
  }

  setFocused(focused: boolean): Promise<void> {
    this.detectSuspension();
    this.focused = focused;
    this.revision += 1;
    return this.enqueue(() => this.reconcile());
  }

  /** Interaction callback takes no event payload so content and coordinates cannot be retained. */
  recordInteraction(): void {
    if (!this.enabled || !this.eligible || !this.focused || this.stopping) return;
    this.detectSuspension();
    this.lastInteractionAt = this.clock.monotonicNow();
    const resumedFromIdle = this.pauseReasons.delete("idle");
    const resumedFromSuspension = this.pauseReasons.delete("suspension");
    if (resumedFromIdle || resumedFromSuspension) void this.enqueue(() => this.reconcile());
  }

  setEnabled(enabled: boolean): Promise<void> {
    const previous = this.enabled;
    const revision = ++this.revision;
    this.enabled = enabled;
    if (enabled && !previous) {
      this.lastInteractionAt = this.clock.monotonicNow();
      this.pauseReasons.delete("idle");
      this.pauseReasons.delete("suspension");
    }
    return this.enqueue(async () => {
      try {
        await this.savePreferences();
      } catch (error) {
        if (this.revision === revision) this.enabled = previous;
        await this.reconcile();
        throw error;
      }
      await this.reconcile();
    });
  }

  setIdlePreferences(enabled: boolean, thresholdMinutes: ActivityTrackingPreferences["idleThresholdMinutes"]): Promise<void> {
    if (!IDLE_THRESHOLDS.includes(thresholdMinutes)) return Promise.reject(new Error("Unsupported idle detection threshold."));
    this.detectSuspension();
    const previousEnabled = this.idleDetectionEnabled;
    const previousThreshold = this.idleThresholdMinutes;
    const revision = ++this.revision;
    this.idleDetectionEnabled = enabled;
    this.idleThresholdMinutes = thresholdMinutes;
    this.lastInteractionAt = this.clock.monotonicNow();
    this.pauseReasons.delete("idle");
    this.pauseReasons.delete("suspension");
    return this.enqueue(async () => {
      try {
        await this.savePreferences();
      } catch (error) {
        if (this.revision === revision) {
          this.idleDetectionEnabled = previousEnabled;
          this.idleThresholdMinutes = previousThreshold;
        }
        await this.reconcile();
        throw error;
      }
      await this.reconcile();
    });
  }

  suspendSnapshotTimer(): () => void {
    this.snapshotTimerSuspended = true;
    if (this.timer !== null) { this.clock.cancel(this.timer); this.timer = null; }
    return () => {
      this.snapshotTimerSuspended = false;
      if (!this.stopping && this.initialization && this.timer === null) {
        this.timer = this.clock.every(() => { void this.enqueue(() => this.checkpoint()); }, CHECKPOINT_MS);
      }
    };
  }

  /** Drain queued tracker writes, then persist the current session checkpoint. */
  async checkpointForSnapshot(flushRepository?: SessionRepository): Promise<void> {
    const original = this.repository;
    if (flushRepository) this.repository = flushRepository;
    try {
      if (this.initialization) await this.initialization;
      await this.checkpoint();
    } finally { this.repository = original; }
  }

  async shutdown(): Promise<void> {
    closeDiagnostic("ActivityTracker.shutdown entered", { alreadyStopping: this.stopping });
    if (this.stopping) return this.pending;
    this.stopping = true;
    if (this.timer !== null) { this.clock.cancel(this.timer); this.timer = null; }
    this.revision += 1;
    await this.enqueue(() => this.finish());
    closeDiagnostic("ActivityTracker.shutdown operation drained");
  }

  private async savePreferences(): Promise<void> {
    await this.repository.savePreferences({
      version: 1,
      trackingEnabled: this.enabled,
      idleDetectionEnabled: this.idleDetectionEnabled,
      idleThresholdMinutes: this.idleThresholdMinutes,
    });
  }

  private admit(operation: () => Promise<void>): Promise<void> {
    if (!this.admission) return operation();
    const admission = this.admission;
    return admission.coordinator.runTrackerOperation(async (permit) => {
      const original = this.repository;
      this.repository = admission.repositoryForPermit(permit);
      try { await operation(); } finally { this.repository = original; }
    });
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const previous = this.pending;
    if (!this.admission) {
      this.pending = previous.catch(() => undefined).then(operation);
    } else {
      const admission = this.admission;
      this.pending = admission.coordinator.runTrackerOperation(async (permit) => {
        await previous.catch(() => undefined);
        const original = this.repository;
        this.repository = admission.repositoryForPermit(permit);
        try { await operation(); } finally { this.repository = original; }
      });
    }
    return this.pending;
  }

  private refreshPauseReasons(now: number): number | null {
    if (!this.eligible || this.spaceId === null) this.pauseReasons.add("context");
    else this.pauseReasons.delete("context");
    if (!this.focused) this.pauseReasons.add("focus");
    else this.pauseReasons.delete("focus");
    let idleDeadline: number | null = null;
    if (this.enabled && this.eligible && this.idleDetectionEnabled) {
      const deadline = this.lastInteractionAt + this.idleThresholdMinutes * 60_000;
      if (now >= deadline) { this.pauseReasons.add("idle"); idleDeadline = deadline; }
      else this.pauseReasons.delete("idle");
    } else {
      this.pauseReasons.delete("idle");
    }
    return idleDeadline;
  }

  private async reconcile(): Promise<void> {
    if (this.session && this.session.spaceId !== this.spaceId) await this.finish();
    const now = this.clock.monotonicNow();
    const idleDeadline = this.refreshPauseReasons(now);
    if (!this.enabled) {
      if (this.session) await this.finish();
      return;
    }
    if (!this.session) {
      if (!this.eligible || !this.focused || this.pauseReasons.has("idle") || this.pauseReasons.has("suspension") || this.stopping) return;
      const revision = this.revision;
      const startedAt = this.clock.unixNow();
      const input: StudySessionInput = { spaceId: this.spaceId, workspaceId: null, startedAt, endedAt: null, activeDuration: 0, pausedDuration: 0, source: "automatic" };
      const session = await this.repository.create(input);
      try { await this.repository.startSegment(session.id, startedAt); }
      catch (error) { await this.repository.remove(session.id); throw error; }
      if (revision !== this.revision || !this.enabled || !this.focused || !this.eligible || this.spaceId !== session.spaceId || this.stopping) {
        await this.repository.remove(session.id);
        return;
      }
      this.session = session;
      this.segmentOpen = true;
      this.activeMs = 0;
      this.pausedMs = 0;
      this.activeSince = this.clock.monotonicNow();
      this.pausedSince = null;
      return;
    }
    if (this.session && this.segmentNeedsCloseAt !== null) {
      await this.repository.closeSegment(this.session.id, this.segmentNeedsCloseAt);
      this.segmentNeedsCloseAt = null;
      this.segmentOpen = false;
      this.activeSince = null;
      this.pausedSince = this.clock.monotonicNow();
    }
    if (this.pauseReasons.size > 0) {
      const pausedFrom = this.pauseReasons.has("suspension") ? now : idleDeadline ?? now;
      if (this.activeSince !== null) await this.pause(pausedFrom, pausedFrom);
      return;
    }
    if (this.activeSince === null) await this.resume();
  }

  private async pause(activeEnd: number, pausedStart: number): Promise<void> {
    if (!this.session || this.activeSince === null) return;
    this.activeMs += Math.max(0, activeEnd - this.activeSince);
    this.activeSince = null;
    this.pausedSince = pausedStart;
    if (this.segmentOpen) {
      // Translate the monotonic boundary back to wall time. This matters when an
      // idle timer fires late: the idle interval must not be attributed as study.
      const observedAt = this.clock.monotonicNow();
      const segmentEnd = this.clock.unixNow() - Math.floor(Math.max(0, observedAt - activeEnd) / 1000);
      await this.repository.closeSegment(this.session.id, segmentEnd);
      this.segmentOpen = false;
    }
    await this.persist();
  }

  private async resume(): Promise<void> {
    if (!this.session || this.activeSince !== null) return;
    if (this.pausedSince !== null) this.pausedMs += Math.max(0, this.clock.monotonicNow() - this.pausedSince);
    this.pausedSince = null;
    await this.repository.startSegment(this.session.id, this.clock.unixNow());
    this.segmentOpen = true;
    this.activeSince = this.clock.monotonicNow();
    await this.persist();
  }

  private currentDurations(at: number): { activeDuration: number; pausedDuration: number } {
    const active = this.activeMs + (this.activeSince === null ? 0 : Math.max(0, at - this.activeSince));
    const paused = this.pausedMs + (this.pausedSince === null ? 0 : Math.max(0, at - this.pausedSince));
    return { activeDuration: Math.floor(active / 1000), pausedDuration: Math.floor(paused / 1000) };
  }

  private async persist(endedAt: number | null = null): Promise<void> {
    if (!this.session) return;
    const now = this.clock.monotonicNow();
    const wallNow = this.clock.unixNow();
    const { activeDuration, pausedDuration } = this.currentDurations(now);
    const input: StudySessionInput = {
      spaceId: this.session.spaceId,
      workspaceId: this.session.workspaceId,
      startedAt: this.session.startedAt,
      endedAt: null,
      activeDuration,
      pausedDuration,
      source: "automatic",
    };
    this.session = await this.repository.update(this.session.id, input);
    if (this.segmentOpen && this.activeSince !== null) await this.repository.checkpointSegment(this.session.id, wallNow);
    if (endedAt !== null) this.session = await this.repository.complete(this.session.id, endedAt);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("vellum:study-activity-updated"));
      if (endedAt !== null) window.dispatchEvent(new Event("vellum:study-session-list-updated"));
    }
    const observedAt = this.clock.monotonicNow();
    if (this.activeSince !== null) { this.activeMs += Math.max(0, now - this.activeSince); this.activeSince = observedAt; }
    if (this.pausedSince !== null) { this.pausedMs += Math.max(0, now - this.pausedSince); this.pausedSince = observedAt; }
  }

  private async checkpoint(): Promise<void> {
    const now = this.clock.monotonicNow();
    this.detectSuspension(now);
    if (this.session && this.segmentNeedsCloseAt !== null) {
      await this.repository.closeSegment(this.session.id, this.segmentNeedsCloseAt);
      this.segmentNeedsCloseAt = null;
      this.segmentOpen = false;
      this.activeSince = null;
      this.pausedSince = now;
    }
    const idleDeadline = this.refreshPauseReasons(now);
    if (this.session && this.pauseReasons.size > 0 && this.activeSince !== null) {
      const pausedFrom = this.pauseReasons.has("suspension") ? now : idleDeadline ?? now;
      await this.pause(pausedFrom, pausedFrom);
    } else if (this.session && this.pauseReasons.size === 0 && this.activeSince === null) {
      await this.resume();
    }
    if (this.session) await this.persist();
    this.markCheckpoint();
  }

  private detectSuspension(now = this.clock.monotonicNow()): void {
    if (this.lastCheckpointMono === null || this.lastCheckpointUnix === null) return;
    const monotonicGap = Math.max(0, now - this.lastCheckpointMono);
    const wallGap = Math.max(0, (this.clock.unixNow() - this.lastCheckpointUnix) * 1000);
    if (monotonicGap <= MAX_UNOBSERVED_GAP_MS && wallGap - monotonicGap <= MAX_UNOBSERVED_GAP_MS) return;
    this.pauseReasons.add("suspension");
    // Discard the unobserved span so sleep and long event-loop stalls cannot become study time.
    if (this.segmentOpen) this.segmentNeedsCloseAt = this.lastCheckpointUnix ?? this.clock.unixNow();
    if (this.activeSince !== null) this.activeSince = null;
    if (this.pausedSince !== null) this.pausedSince = now;
    if (this.session && this.pausedSince === null) this.pausedSince = now;
  }

  private markCheckpoint(): void {
    this.lastCheckpointMono = this.clock.monotonicNow();
    this.lastCheckpointUnix = this.clock.unixNow();
  }

  private async finish(): Promise<void> {
    if (!this.session) return;
    const end = this.clock.unixNow();
    if (this.segmentNeedsCloseAt !== null) {
      await this.repository.closeSegment(this.session.id, this.segmentNeedsCloseAt);
      this.segmentNeedsCloseAt = null;
      this.segmentOpen = false;
      this.activeSince = null;
      this.pausedSince = this.clock.monotonicNow();
    } else if (this.segmentOpen) {
      await this.repository.closeSegment(this.session.id, end);
      this.segmentOpen = false;
    }
    await this.persist(end);
    this.session = null;
    this.activeSince = null;
    this.pausedSince = null;
    this.activeMs = 0;
    this.pausedMs = 0;
    this.segmentOpen = false;
    this.pauseReasons.clear();
  }
}
