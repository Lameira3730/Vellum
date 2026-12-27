import test from "node:test";
import assert from "node:assert/strict";
import {
  UpdateService,
  compareVersions,
  isNewerVersion,
  type NativeUpdateHandle,
  type UpdatePreferences,
} from "../src/data/updater.ts";

function makeHandle(overrides: Partial<NativeUpdateHandle> = {}): NativeUpdateHandle & { closed: number } {
  const handle = {
    version: "0.9.0",
    currentVersion: "0.1.0",
    body: "Beta release notes",
    date: "2026-12-27T00:00:00Z",
    closed: 0,
    async downloadAndInstall() {},
    async close() { handle.closed += 1; },
    ...overrides,
  };
  return handle;
}

test("compareVersions handles release, leading v, and pre-release semver", () => {
  assert.equal(compareVersions("0.9.0", "0.1.0"), 1);
  assert.equal(compareVersions("v1.0.0", "1.0.0"), 0);
  assert.equal(compareVersions("0.1.0", "0.9.0"), -1);
  assert.equal(compareVersions("0.9.0", "0.9.0-beta.1"), 1);
  assert.equal(compareVersions("0.9.0-beta.2", "0.9.0-beta.1"), 1);
  assert.equal(isNewerVersion("0.2.0", "0.1.0"), true);
  assert.equal(isNewerVersion("0.1.0", "0.1.0"), false);
  assert.equal(isNewerVersion("0.0.9", "0.1.0"), false);
});

test("startup auto-check runs when enabled and opens modal on newer version", async () => {
  const handle = makeHandle({ version: "0.9.0" });
  let saved: UpdatePreferences | null = null;
  const service = new UpdateService({
    isDesktop: () => true,
    getCurrentVersion: async () => "0.1.0",
    loadPreferences: async () => ({ version: 1, autoCheck: true, lastCheckedAt: null }),
    savePreferences: async (prefs) => { saved = prefs; },
    checkForUpdate: async () => handle,
    now: () => new Date("2026-12-27T18:00:00Z"),
  });

  await service.initialize();
  await new Promise((resolve) => setTimeout(resolve, 0));

  const state = service.getState();
  assert.equal(state.status, "available");
  assert.equal(state.modalOpen, true);
  assert.equal(state.available?.version, "0.9.0");
  assert.equal(saved?.lastCheckedAt, "2026-12-27T18:00:00.000Z");
});

test("disabled automatic checks skip startup network check", async () => {
  let checks = 0;
  const service = new UpdateService({
    isDesktop: () => true,
    getCurrentVersion: async () => "0.1.0",
    loadPreferences: async () => ({ version: 1, autoCheck: false, lastCheckedAt: null }),
    savePreferences: async () => {},
    checkForUpdate: async () => { checks += 1; return null; },
  });

  await service.initialize();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(checks, 0);
  assert.equal(service.getState().status, "idle");
});

test("offline and no-release errors stay silent on startup and inform manual checks", async () => {
  const offline = new UpdateService({
    isDesktop: () => true,
    getCurrentVersion: async () => "0.1.0",
    checkForUpdate: async () => { throw new Error("network offline"); },
  });
  await offline.checkForUpdates({ manual: false });
  assert.equal(offline.getState().status, "idle");
  assert.equal(offline.getState().error, null);

  await offline.checkForUpdates({ manual: true });
  assert.equal(offline.getState().status, "failed");
  assert.match(offline.getState().error ?? "", /offline/i);

  const noRelease = new UpdateService({
    isDesktop: () => true,
    getCurrentVersion: async () => "0.1.0",
    checkForUpdate: async () => { throw new Error("404 latest.json not found"); },
  });
  await noRelease.checkForUpdates({ manual: true });
  assert.equal(noRelease.getState().status, "up-to-date");
  assert.match(noRelease.getState().message ?? "", /no published release/i);
});

test("manual checks work with startup checks disabled, discover session releases, and reopen dismissed updates", async () => {
  let checks = 0;
  const service = new UpdateService({
    isDesktop: () => true,
    getCurrentVersion: async () => "0.9.0",
    loadPreferences: async () => ({ version: 1, autoCheck: false, lastCheckedAt: null }),
    savePreferences: async () => {},
    checkForUpdate: async () => {
      checks += 1;
      return checks === 1 ? null : makeHandle({ version: "1.0.0" });
    },
  });

  await service.initialize();
  assert.equal(checks, 0);
  await service.checkForUpdates({ manual: true });
  assert.equal(checks, 1);
  assert.equal(service.getState().message, "You're up to date.");
  await service.checkForUpdates({ manual: true });
  assert.equal(checks, 2);
  assert.equal(service.getState().available?.version, "1.0.0");
  assert.equal(service.getState().modalOpen, true);

  service.dismissModal();
  assert.equal(service.getState().modalOpen, false);
  await service.checkForUpdates({ manual: true });
  assert.equal(checks, 3);
  assert.equal(service.getState().modalOpen, true);
  assert.equal(service.getState().available?.version, "1.0.0");
  await service.dispose();
});

test("manual network failure can be retried successfully in the same session", async () => {
  let checks = 0;
  const handle = makeHandle({ version: "1.0.0" });
  const service = new UpdateService({
    isDesktop: () => true,
    getCurrentVersion: async () => "0.9.0",
    savePreferences: async () => {},
    checkForUpdate: async () => {
      checks += 1;
      if (checks === 1) throw new Error("network offline");
      return handle;
    },
  });

  await service.checkForUpdates({ manual: true });
  assert.equal(service.getState().status, "failed");
  await service.checkForUpdates({ manual: true });
  assert.equal(checks, 2);
  assert.equal(service.getState().status, "available");
  assert.equal(service.getState().modalOpen, true);
  await service.dispose();
});

test("downgrades and same-version responses are ignored and native handles are closed", async () => {
  const handle = makeHandle({ version: "0.0.9" });
  const service = new UpdateService({
    isDesktop: () => true,
    getCurrentVersion: async () => "0.1.0",
    savePreferences: async () => {},
    checkForUpdate: async () => handle,
  });

  await service.checkForUpdates({ manual: true });
  assert.equal(service.getState().status, "up-to-date");
  assert.equal(service.getState().available, null);
  assert.equal(handle.closed, 1);
});

test("dismissing with Later suppresses repeat automatic prompt but allows manual reopen", async () => {
  const handleA = makeHandle({ version: "0.9.0" });
  const handleB = makeHandle({ version: "0.9.0" });
  let count = 0;
  const service = new UpdateService({
    isDesktop: () => true,
    getCurrentVersion: async () => "0.1.0",
    savePreferences: async () => {},
    checkForUpdate: async () => (count++ === 0 ? handleA : handleB),
  });

  await service.checkForUpdates({ manual: false });
  assert.equal(service.getState().modalOpen, true);
  service.dismissModal();
  assert.equal(service.getState().modalOpen, false);

  await service.checkForUpdates({ manual: false });
  assert.equal(service.getState().modalOpen, false);
  assert.equal(handleA.closed, 1);

  service.openModal();
  assert.equal(service.getState().modalOpen, true);
  await service.dispose();
  assert.equal(handleB.closed, 1);
});

test("duplicate concurrent checks are deduplicated", async () => {
  let checks = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const service = new UpdateService({
    isDesktop: () => true,
    getCurrentVersion: async () => "0.1.0",
    savePreferences: async () => {},
    checkForUpdate: async () => { checks += 1; await gate; return null; },
  });

  const p1 = service.checkForUpdates({ manual: true });
  const p2 = service.checkForUpdates({ manual: true });
  release();
  await Promise.all([p1, p2]);
  assert.equal(checks, 1);
});

test("download progress, resource cleanup, and relaunch run after safe preparation", async () => {
  const events: string[] = [];
  const handle = makeHandle({
    version: "0.9.0",
    async downloadAndInstall(onEvent) {
      events.push("install");
      onEvent?.({ event: "Started", data: { contentLength: 100 } });
      onEvent?.({ event: "Progress", data: { chunkLength: 60 } });
      onEvent?.({ event: "Progress", data: { chunkLength: 40 } });
      onEvent?.({ event: "Finished" });
    },
  });
  const service = new UpdateService({
    isDesktop: () => true,
    getCurrentVersion: async () => "0.1.0",
    savePreferences: async () => {},
    checkForUpdate: async () => handle,
    flushBeforePrepare: () => { events.push("flush"); },
    prepareForInstall: async (op) => { events.push("prepare-start"); await op(); events.push("prepare-end"); },
    relaunchApp: async () => { events.push("relaunch"); },
  });

  await service.checkForUpdates({ manual: true });
  await service.installUpdate();

  assert.deepEqual(events, ["flush", "prepare-start", "install", "prepare-end", "relaunch"]);
  assert.equal(service.getState().status, "restarting");
  assert.equal(service.getState().progress?.percent, 100);
  assert.equal(handle.closed, 1);
});

test("unsaved note failure aborts install cleanly and critical operations block updates", async () => {
  let relaunched = false;
  let downloaded = false;
  const handle = makeHandle({
    async downloadAndInstall() { downloaded = true; },
  });
  let critical = true;
  const service = new UpdateService({
    isDesktop: () => true,
    getCurrentVersion: async () => "0.1.0",
    savePreferences: async () => {},
    checkForUpdate: async () => handle,
    isCriticalOperationActive: () => critical,
    prepareForInstall: async () => { throw new Error("Unable to save note"); },
    relaunchApp: async () => { relaunched = true; },
  });

  await service.checkForUpdates({ manual: true });
  await service.installUpdate();
  assert.equal(service.getState().status, "failed");
  assert.match(service.getState().error ?? "", /critical operation/i);
  assert.equal(downloaded, false);

  critical = false;
  await service.installUpdate();
  assert.equal(service.getState().status, "failed");
  assert.match(service.getState().error ?? "", /Unable to save note/);
  assert.equal(downloaded, false);
  assert.equal(relaunched, false);
});
