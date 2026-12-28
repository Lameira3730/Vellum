import test from 'node:test';
import assert from 'node:assert/strict';
import { ActivityTracker } from '../src/data/activityTracker.ts';

function fixture(enabled = false) {
  let mono = 0;
  let unix = 1_800_000_000;
  let id = 0;
  const sessions = new Map();
  const operations = [];
  let timerCallback = null;
  const repository = {
    recoverInterrupted: async () => { operations.push(['recover']); return 0; },
    getPreferences: async () => ({ version: 1, trackingEnabled: enabled, idleDetectionEnabled: true, idleThresholdMinutes: 5 }),
    savePreferences: async (preferences) => { operations.push(['preference', preferences.trackingEnabled, preferences.idleDetectionEnabled, preferences.idleThresholdMinutes]); },
    create: async (input) => {
      const session = { ...input, id: `session-${++id}`, createdAt: unix, updatedAt: unix };
      sessions.set(session.id, session); operations.push(['create', session.spaceId]); return session;
    },
    update: async (sessionId, input) => {
      const session = { ...sessions.get(sessionId), ...input, updatedAt: unix };
      sessions.set(sessionId, session); operations.push(['update', sessionId, input.activeDuration, input.pausedDuration]); return session;
    },
    complete: async (sessionId, endedAt) => {
      const session = { ...sessions.get(sessionId), endedAt, updatedAt: unix };
      sessions.set(sessionId, session); operations.push(['complete', sessionId, endedAt]); return session;
    },
    remove: async (sessionId) => { sessions.delete(sessionId); operations.push(['remove', sessionId]); },
    startSegment: async (sessionId, startedAt) => { operations.push(['segment-start', sessionId, startedAt]); },
    checkpointSegment: async (sessionId, checkpointAt) => { operations.push(['segment-checkpoint', sessionId, checkpointAt]); },
    closeSegment: async (sessionId, endedAt) => { operations.push(['segment-close', sessionId, endedAt]); },
  };
  const clock = {
    monotonicNow: () => mono,
    unixNow: () => unix,
    every: (callback) => { assert.equal(timerCallback, null, 'only one timer may be installed'); timerCallback = callback; return 1; },
    cancel: () => { timerCallback = null; },
  };
  const tracker = new ActivityTracker(repository, clock);
  return {
    tracker, sessions, operations,
    advance(seconds) { mono += seconds * 1000; unix += seconds; },
    tick() { timerCallback?.(); },
  };
}

test('tracking is disabled by default and creates one session across same-Space workspace changes', async () => {
  const f = fixture(false);
  assert.equal(await f.tracker.start(), false);
  await f.tracker.setContext('space-a', true);
  assert.equal([...f.sessions.values()].length, 0);
  await f.tracker.setEnabled(true);
  assert.equal([...f.sessions.values()].length, 1);
  const sessionId = [...f.sessions.keys()][0];
  await f.tracker.setContext('space-a', true);
  assert.deepEqual([...f.sessions.keys()], [sessionId]);
  assert.equal(f.operations.filter(([operation]) => operation === 'create').length, 1);
  await f.tracker.shutdown();
});

test('Space switches complete the old session and start one for an eligible destination', async () => {
  const f = fixture(true);
  await f.tracker.start();
  await f.tracker.setContext('space-a', true);
  const oldId = [...f.sessions.keys()][0];
  f.advance(12);
  await f.tracker.setContext('space-b', true);
  const newId = [...f.sessions.keys()].find((key) => key !== oldId);
  assert.ok(f.sessions.get(oldId).endedAt !== null);
  assert.equal(f.sessions.get(newId).spaceId, 'space-b');
  assert.equal(f.operations.filter(([operation]) => operation === 'create').length, 2);
  await f.tracker.shutdown();
});

test('focus loss pauses duration and focus return resumes the same session', async () => {
  const f = fixture(true);
  await f.tracker.start();
  await f.tracker.setContext('space-a', true);
  const sessionId = [...f.sessions.keys()][0];
  f.advance(10);
  await f.tracker.setFocused(false);
  f.advance(20);
  await f.tracker.setFocused(true);
  assert.equal(f.sessions.get(sessionId).activeDuration, 10);
  assert.equal(f.sessions.get(sessionId).pausedDuration, 20);
  assert.equal(f.operations.filter(([operation]) => operation === 'segment-start').length, 2);
  assert.equal(f.operations.filter(([operation]) => operation === 'segment-close').length, 1);
  assert.equal(f.operations.filter(([operation]) => operation === 'create').length, 1);
  await f.tracker.shutdown();
});

test('a late idle checkpoint closes the active segment at the idle deadline', async () => {
  const f = fixture(true);
  await f.tracker.start();
  await f.tracker.setContext('space-a', true);
  await f.tracker.setIdlePreferences(true, 1);
  for (let interval = 0; interval < 3; interval += 1) {
    f.advance(15);
    f.tick();
    await new Promise((resolve) => setImmediate(resolve));
  }
  f.advance(25);
  f.tick();
  await new Promise((resolve) => setImmediate(resolve));
  const closes = f.operations.filter(([operation]) => operation === 'segment-close');
  assert.equal(closes.length, 1);
  assert.equal(closes[0][2], 1_800_000_060);
  assert.equal([...f.sessions.values()][0].activeDuration, 60);
  f.tracker.recordInteraction();
  await f.tracker.setFocused(true);
  assert.equal(f.operations.filter(([operation]) => operation === 'segment-start').length, 2);
  await f.tracker.shutdown();
});

test('startup asks persistence to recover interrupted sessions before tracking resumes', async () => {
  const f = fixture(true);
  await f.tracker.start();
  assert.equal(f.operations[0][0], 'recover');
  assert.equal(f.operations.filter(([operation]) => operation === 'recover').length, 1);
  await f.tracker.shutdown();
});

test('navigating to a global context pauses and returning resumes the same session', async () => {
  const f = fixture(true);
  await f.tracker.start();
  await f.tracker.setContext('space-a', true);
  const sessionId = [...f.sessions.keys()][0];
  f.advance(8);
  await f.tracker.setContext('space-a', false);
  f.advance(15);
  await f.tracker.setContext('space-a', true);
  assert.equal(f.sessions.get(sessionId).activeDuration, 8);
  assert.equal(f.sessions.get(sessionId).pausedDuration, 15);
  assert.equal(f.operations.filter(([operation]) => operation === 'create').length, 1);
  await f.tracker.shutdown();
});

test('periodic checkpoint persists the monotonic active duration', async () => {
  const f = fixture(true);
  await f.tracker.start();
  await f.tracker.setContext('space-a', true);
  const sessionId = [...f.sessions.keys()][0];
  f.advance(17);
  f.tick();
  await f.tracker.setFocused(true);
  assert.equal(f.sessions.get(sessionId).activeDuration, 17);
  await f.tracker.shutdown();
});

test('idle threshold pauses the same session and interaction resumes it', async () => {
  const f = fixture(true);
  await f.tracker.start();
  await f.tracker.setContext('space-a', true);
  const sessionId = [...f.sessions.keys()][0];
  for (let minute = 0; minute < 20; minute += 1) {
    f.advance(15);
    f.tick();
    await f.tracker.setFocused(true);
  }
  assert.equal(f.sessions.get(sessionId).activeDuration, 300);
  assert.equal(f.sessions.get(sessionId).endedAt, null);
  f.tracker.recordInteraction();
  await f.tracker.setFocused(true);
  assert.equal(f.operations.filter(([operation]) => operation === 'create').length, 1);
  f.advance(10);
  await f.tracker.shutdown();
});

test('changing the threshold resets the idle clock and persists the setting', async () => {
  const f = fixture(true);
  await f.tracker.start();
  await f.tracker.setContext('space-a', true);
  const sessionId = [...f.sessions.keys()][0];
  await f.tracker.setIdlePreferences(true, 1);
  assert.equal(f.sessions.get(sessionId).endedAt, null);
  assert.deepEqual(f.operations.filter(([operation]) => operation === 'preference').at(-1), ['preference', true, true, 1]);
  for (let interval = 0; interval < 4; interval += 1) {
    f.advance(15);
    f.tick();
    await f.tracker.setFocused(true);
  }
  assert.equal(f.sessions.get(sessionId).activeDuration, 60);
  assert.equal(f.sessions.get(sessionId).endedAt, null);
  await f.tracker.setIdlePreferences(false, 1);
  assert.equal(f.sessions.get(sessionId).endedAt, null);
  f.tracker.recordInteraction();
  await f.tracker.setFocused(true);
  await f.tracker.shutdown();
});

test('idle and focus pause reasons overlap without duplicate sessions or double resume', async () => {
  const f = fixture(true);
  await f.tracker.start();
  await f.tracker.setContext('space-a', true);
  const sessionId = [...f.sessions.keys()][0];
  await f.tracker.setIdlePreferences(true, 1);
  for (let interval = 0; interval < 4; interval += 1) {
    f.advance(15);
    f.tick();
    await f.tracker.setFocused(true);
  }
  await f.tracker.setFocused(false);
  f.advance(30);
  await f.tracker.setFocused(true);
  assert.equal(f.sessions.get(sessionId).activeDuration, 60);
  assert.equal(f.sessions.get(sessionId).pausedDuration, 0);
  f.tracker.recordInteraction();
  await f.tracker.setFocused(true);
  assert.equal(f.sessions.get(sessionId).pausedDuration, 30);
  assert.equal(f.operations.filter(([operation]) => operation === 'create').length, 1);
  assert.equal(f.sessions.get(sessionId).spaceId, 'space-a');
  await f.tracker.shutdown();
});

test('long suspended gaps are discarded and require an interaction to resume', async () => {
  const f = fixture(true);
  await f.tracker.start();
  await f.tracker.setContext('space-a', true);
  const sessionId = [...f.sessions.keys()][0];
  f.advance(3600);
  f.tick();
  await f.tracker.setFocused(true);
  assert.equal(f.sessions.get(sessionId).activeDuration, 0);
  f.tracker.recordInteraction();
  await f.tracker.setFocused(true);
  f.advance(5);
  await f.tracker.shutdown();
  assert.equal(f.operations.filter(([operation]) => operation === 'create').length, 1);
});

test('admitted tracker operation completes its second write while snapshot admission is frozen', async () => {
  const { SnapshotPreparationCoordinator } = await import('../src/data/snapshotPreparation.ts');
  const coordinator = new SnapshotPreparationCoordinator();
  const order = [];
  let entered;
  let resume;
  const firstStarted = new Promise((resolve) => { entered = resolve; });
  const firstFinish = new Promise((resolve) => { resume = resolve; });
  let operationPermit;
  const makeRepository = (permit) => ({
    recoverInterrupted: () => coordinator.runMutation(async () => 0, permit),
    getPreferences: async () => ({ version: 1, trackingEnabled: true, idleDetectionEnabled: true, idleThresholdMinutes: 5 }),
    savePreferences: () => coordinator.runMutation(async () => {}, permit),
    create: (input) => coordinator.runMutation(async () => { operationPermit = permit; order.push('first'); entered(); await firstFinish; return { ...input, id: 'one', createdAt: 1, updatedAt: 1 }; }, permit),
    startSegment: () => coordinator.runMutation(async () => { order.push('second'); }, permit),
    checkpointSegment: () => coordinator.runMutation(async () => {}, permit),
    closeSegment: () => coordinator.runMutation(async () => {}, permit),
    update: (id, input) => coordinator.runMutation(async () => ({ ...input, id, createdAt: 1, updatedAt: 1 }), permit),
    complete: () => coordinator.runMutation(async () => ({}), permit),
    remove: () => coordinator.runMutation(async () => {}, permit),
  });
  const clock = { monotonicNow: () => 0, unixNow: () => 1, every: () => 1, cancel: () => {} };
  const tracker = new ActivityTracker(makeRepository(), clock, { coordinator, repositoryForPermit: makeRepository });
  await tracker.start();
  const trackerOperation = tracker.setContext('space', true);
  await firstStarted;
  const snapshot = coordinator.prepare(async () => { order.push('snapshot'); });
  const later = coordinator.runMutation(async () => { order.push('deferred'); });
  assert.deepEqual(order, ['first']);
  resume();
  await trackerOperation;
  await snapshot;
  await later;
  assert.deepEqual(order, ['first', 'second', 'snapshot', 'deferred']);
  await assert.rejects(coordinator.runMutation(async () => {}, operationPermit), /Invalid snapshot flush permit/);
});

test('shutdown acquires its tracker writer after snapshot fences are released', async () => {
  const { SnapshotPreparationCoordinator } = await import('../src/data/snapshotPreparation.ts');
  const coordinator = new SnapshotPreparationCoordinator();
  const operations = [];
  const repositoryForPermit = (permit) => {
    const write = (name, value) => coordinator.runMutation(async () => { operations.push([name, value]); }, permit);
    return {
      recoverInterrupted: () => write('recover'),
      getPreferences: async () => ({ version: 1, trackingEnabled: true, idleDetectionEnabled: false, idleThresholdMinutes: 5 }),
      savePreferences: () => write('preferences'),
      create: async (input) => { await write('create'); return { ...input, id: 'shutdown-session', createdAt: 1, updatedAt: 1 }; },
      startSegment: () => write('start-segment'),
      checkpointSegment: () => write('checkpoint-segment'),
      closeSegment: () => write('close-segment'),
      update: async (id, input) => { await write('update'); return { ...input, id, createdAt: 1, updatedAt: 1 }; },
      complete: async (id) => { await write('complete'); return { id }; },
      remove: () => write('remove'),
    };
  };
  const clock = { monotonicNow: () => 0, unixNow: () => 10, every: () => 1, cancel: () => {} };
  const tracker = new ActivityTracker(repositoryForPermit({}), clock, { coordinator, repositoryForPermit });
  await tracker.start();
  await tracker.setContext('space', true);
  coordinator.register(async (permit) => tracker.checkpointForSnapshot(repositoryForPermit(permit)));
  await coordinator.prepare(async () => { operations.push(['snapshot']); });
  await tracker.shutdown();
  assert.ok(operations.findIndex(([name]) => name === 'snapshot') < operations.findIndex(([name]) => name === 'complete'));
  assert.equal(operations.filter(([name]) => name === 'complete').length, 1);
});
