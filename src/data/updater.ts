import { isTauri } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { check, type DownloadEvent, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { snapshotPreparation } from "./snapshotPreparation.ts";
import { viewPreferencesRepository } from "./viewPreferences.ts";

export const UPDATE_PREFERENCES_KEY = "updates.global";
export const REPOSITORY_URL = "https://github.com/Lameira3730/vellum";
export const RELEASES_URL = "https://github.com/Lameira3730/vellum/releases";

export type UpdateStatus =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "installing"
  | "restarting"
  | "failed";

export type UpdatePreferences = {
  version: 1;
  autoCheck: boolean;
  lastCheckedAt: string | null;
};

export const DEFAULT_UPDATE_PREFERENCES: UpdatePreferences = {
  version: 1,
  autoCheck: true,
  lastCheckedAt: null,
};

export type AvailableUpdateInfo = {
  version: string;
  currentVersion: string;
  body: string | null;
  date: string | null;
};

export type UpdateState = {
  status: UpdateStatus;
  currentVersion: string;
  preferences: UpdatePreferences;
  available: AvailableUpdateInfo | null;
  progress: { downloaded: number; total: number | null; percent: number | null } | null;
  message: string | null;
  error: string | null;
  modalOpen: boolean;
  lastCheckManual: boolean;
};

export interface NativeUpdateHandle {
  version: string;
  currentVersion: string;
  body?: string;
  date?: string;
  downloadAndInstall(onEvent?: (event: DownloadEvent) => void): Promise<void>;
  close(): Promise<void>;
}

export interface UpdaterDeps {
  isDesktop?: () => boolean;
  getCurrentVersion?: () => Promise<string>;
  checkForUpdate?: () => Promise<NativeUpdateHandle | null>;
  relaunchApp?: () => Promise<void>;
  loadPreferences?: () => Promise<Partial<UpdatePreferences> | null>;
  savePreferences?: (prefs: UpdatePreferences) => Promise<void>;
  prepareForInstall?: <T>(operation: () => Promise<T>) => Promise<T>;
  isCriticalOperationActive?: () => boolean;
  flushBeforePrepare?: () => void;
  now?: () => Date;
}

export function normalizeUpdatePreferences(raw: Partial<UpdatePreferences> | null | undefined): UpdatePreferences {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_UPDATE_PREFERENCES };
  return {
    version: 1,
    autoCheck: raw.autoCheck !== false,
    lastCheckedAt: typeof raw.lastCheckedAt === "string" ? raw.lastCheckedAt : null,
  };
}

/** Strict semver comparison (supports optional leading 'v' and pre-release tags). */
export function compareVersions(a: string, b: string): number {
  const parse = (value: string) => {
    const cleaned = value.trim().replace(/^v/i, "");
    const [core, pre] = cleaned.split("-", 2);
    const nums = core.split(".").map((part) => {
      const n = Number.parseInt(part, 10);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    });
    while (nums.length < 3) nums.push(0);
    return { nums: nums.slice(0, 3), pre: pre ? pre.split(".") : null };
  };
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < 3; i += 1) {
    if (left.nums[i] !== right.nums[i]) return left.nums[i] > right.nums[i] ? 1 : -1;
  }
  if (!left.pre && !right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  const len = Math.max(left.pre.length, right.pre.length);
  for (let i = 0; i < len; i += 1) {
    const lp = left.pre[i];
    const rp = right.pre[i];
    if (lp === undefined) return -1;
    if (rp === undefined) return 1;
    const ln = /^\d+$/.test(lp) ? Number(lp) : null;
    const rn = /^\d+$/.test(rp) ? Number(rp) : null;
    if (ln !== null && rn !== null) {
      if (ln !== rn) return ln > rn ? 1 : -1;
    } else if (lp !== rp) {
      return lp > rp ? 1 : -1;
    }
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0;
}

function classifyCheckError(reason: unknown): { noRelease: boolean; message: string } {
  const text = reason instanceof Error ? reason.message : String(reason);
  if (/404|not found|no release|could not find|latest\.json/i.test(text)) {
    return { noRelease: true, message: "No published update is available yet." };
  }
  if (/network|dns|timed? ?out|offline|connection|failed to fetch|error sending request/i.test(text)) {
    return { noRelease: false, message: "Unable to check for updates while offline." };
  }
  return { noRelease: false, message: `Update check failed: ${text}` };
}

export class UpdateService {
  private state: UpdateState;
  private readonly listeners = new Set<(state: UpdateState) => void>();
  private activeHandle: NativeUpdateHandle | null = null;
  private readonly dismissedVersions = new Set<string>();
  private checkInFlight: Promise<void> | null = null;
  private installInFlight: Promise<void> | null = null;
  private initialized = false;
  private readonly deps: Required<UpdaterDeps>;

  constructor(deps: UpdaterDeps = {}) {
    this.deps = {
      isDesktop: deps.isDesktop ?? (() => isTauri()),
      getCurrentVersion: deps.getCurrentVersion ?? (() => getVersion()),
      checkForUpdate: deps.checkForUpdate ?? (async () => (await check()) as Update | null),
      relaunchApp: deps.relaunchApp ?? (() => relaunch()),
      loadPreferences: deps.loadPreferences ?? (() => viewPreferencesRepository.get<UpdatePreferences>(UPDATE_PREFERENCES_KEY)),
      savePreferences: deps.savePreferences ?? ((prefs) => viewPreferencesRepository.save(UPDATE_PREFERENCES_KEY, prefs)),
      prepareForInstall: deps.prepareForInstall ?? ((op) => snapshotPreparation.prepare(op)),
      isCriticalOperationActive: deps.isCriticalOperationActive ?? (() => snapshotPreparation.isPreparing()),
      flushBeforePrepare: deps.flushBeforePrepare ?? (() => {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new Event("vellum:flush-pdf-reading-state"));
        }
      }),
      now: deps.now ?? (() => new Date()),
    };
    this.state = {
      status: "idle",
      currentVersion: "0.0.0",
      preferences: { ...DEFAULT_UPDATE_PREFERENCES },
      available: null,
      progress: null,
      message: null,
      error: null,
      modalOpen: false,
      lastCheckManual: false,
    };
  }

  getState(): UpdateState {
    return this.state;
  }

  subscribe(listener: (state: UpdateState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => { this.listeners.delete(listener); };
  }

  private updateState(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }

  private async releaseHandle(): Promise<void> {
    const handle = this.activeHandle;
    this.activeHandle = null;
    if (handle) {
      try { await handle.close(); } catch { /* best-effort native cleanup */ }
    }
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    if (!this.deps.isDesktop()) return;
    try {
      const [currentVersion, rawPrefs] = await Promise.all([
        this.deps.getCurrentVersion().catch(() => this.state.currentVersion),
        this.deps.loadPreferences().catch(() => null),
      ]);
      const preferences = normalizeUpdatePreferences(rawPrefs);
      this.updateState({ currentVersion, preferences });
      if (preferences.autoCheck) {
        void this.checkForUpdates({ manual: false });
      }
    } catch {
      // Never block application startup on updater initialization.
    }
  }

  async setAutoCheck(autoCheck: boolean): Promise<void> {
    const preferences: UpdatePreferences = { ...this.state.preferences, autoCheck };
    this.updateState({ preferences });
    if (this.deps.isDesktop()) {
      await this.deps.savePreferences(preferences);
    }
  }

  openModal(): void {
    if (this.state.available) {
      this.updateState({ modalOpen: true });
    }
  }

  dismissModal(): void {
    if (this.state.status === "downloading" || this.state.status === "installing" || this.state.status === "restarting") {
      return;
    }
    if (this.state.available) {
      this.dismissedVersions.add(this.state.available.version);
    }
    this.updateState({ modalOpen: false });
  }

  async checkForUpdates({ manual }: { manual: boolean }): Promise<void> {
    if (this.checkInFlight) return this.checkInFlight;
    if (this.installInFlight) return;
    if (!this.deps.isDesktop()) {
      if (manual) {
        this.updateState({
          status: "failed",
          lastCheckManual: true,
          error: "Update checks require the Vellum desktop application.",
          message: null,
        });
      }
      return;
    }

    const run = (async () => {
      this.updateState({
        status: "checking",
        lastCheckManual: manual,
        error: null,
        message: manual ? "Checking for updates…" : null,
      });

      try {
        const currentVersion = this.state.currentVersion !== "0.0.0"
          ? this.state.currentVersion
          : await this.deps.getCurrentVersion();
        const candidate = await this.deps.checkForUpdate();
        const lastCheckedAt = this.deps.now().toISOString();
        const preferences: UpdatePreferences = { ...this.state.preferences, lastCheckedAt };
        void this.deps.savePreferences(preferences).catch(() => undefined);

        if (!candidate) {
          await this.releaseHandle();
          this.updateState({
            status: "up-to-date",
            currentVersion,
            preferences,
            available: null,
            progress: null,
            error: null,
            message: manual ? "You're up to date." : null,
            modalOpen: false,
          });
          return;
        }

        if (!isNewerVersion(candidate.version, currentVersion)) {
          try { await candidate.close(); } catch { /* ignore */ }
          await this.releaseHandle();
          this.updateState({
            status: "up-to-date",
            currentVersion,
            preferences,
            available: null,
            progress: null,
            error: null,
            message: manual ? "You're up to date." : null,
            modalOpen: false,
          });
          return;
        }

        await this.releaseHandle();
        this.activeHandle = candidate;
        const alreadyDismissed = this.dismissedVersions.has(candidate.version);
        this.updateState({
          status: "available",
          currentVersion,
          preferences,
          available: {
            version: candidate.version,
            currentVersion,
            body: candidate.body?.trim() ? candidate.body.trim() : null,
            date: candidate.date ?? null,
          },
          progress: null,
          error: null,
          message: `Version ${candidate.version} is available.`,
          modalOpen: manual || !alreadyDismissed,
        });
      } catch (reason) {
        const classified = classifyCheckError(reason);
        if (!manual) {
          // Silent on offline or unpublished release during automatic startup checks.
          this.updateState({
            status: "idle",
            error: null,
            message: null,
          });
          return;
        }
        this.updateState({
          status: classified.noRelease ? "up-to-date" : "failed",
          error: classified.noRelease ? null : classified.message,
          message: classified.noRelease ? classified.message : null,
        });
      }
    })();

    this.checkInFlight = run;
    try {
      await run;
    } finally {
      this.checkInFlight = null;
    }
  }

  async installUpdate(): Promise<void> {
    if (this.installInFlight) return this.installInFlight;
    const handle = this.activeHandle;
    if (!handle || !this.state.available) return;

    if (this.deps.isCriticalOperationActive()) {
      this.updateState({
        status: "failed",
        error: "Another critical operation (backup, restore, or import) is in progress. Try updating again after it finishes.",
        message: null,
      });
      return;
    }

    const run = (async () => {
      let downloaded = 0;
      let total: number | null = null;
      this.updateState({
        status: "downloading",
        progress: { downloaded: 0, total: null, percent: null },
        error: null,
        message: "Preparing library and downloading update…",
        modalOpen: true,
      });

      try {
        this.deps.flushBeforePrepare();
        await this.deps.prepareForInstall(async () => {
          await handle.downloadAndInstall((event: DownloadEvent) => {
            if (event.event === "Started") {
              total = typeof event.data.contentLength === "number" && event.data.contentLength > 0
                ? event.data.contentLength
                : null;
              downloaded = 0;
              this.updateState({
                status: "downloading",
                progress: { downloaded, total, percent: total ? 0 : null },
                message: "Downloading update…",
              });
            } else if (event.event === "Progress") {
              downloaded += event.data.chunkLength;
              const percent = total ? Math.min(100, Math.round((downloaded / total) * 100)) : null;
              this.updateState({
                status: "downloading",
                progress: { downloaded, total, percent },
                message: percent !== null ? `Downloading update… ${percent}%` : "Downloading update…",
              });
            } else if (event.event === "Finished") {
              this.updateState({
                status: "installing",
                progress: { downloaded, total: total ?? downloaded, percent: 100 },
                message: "Installing update…",
              });
            }
          });
        });

        await this.releaseHandle();
        this.updateState({
          status: "restarting",
          message: "Restarting Vellum…",
          error: null,
        });
        await this.deps.relaunchApp();
      } catch (reason) {
        const text = reason instanceof Error ? reason.message : String(reason);
        this.updateState({
          status: "failed",
          error: `Update could not be installed: ${text}`,
          message: null,
        });
      }
    })();

    this.installInFlight = run;
    try {
      await run;
    } finally {
      this.installInFlight = null;
    }
  }

  async dispose(): Promise<void> {
    await this.releaseHandle();
  }
}

export const updateService = new UpdateService();
