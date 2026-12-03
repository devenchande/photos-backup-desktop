'use strict';

// Backup filters, daily upload limit, charging hold and keep-awake (iOS
// 0.4.1 ports), with a stubbed GPMC client.
// Run with: node test/filters-and-limits-test.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseFromDate, filtersFrom, byDate, byMediaType } = require('../src/main/backupFilters');
const { DailyUploadTracker, limitReason, dayKey, formatDecimalBytes } = require('../src/main/dailyUploadBudget');
const { chargingReason, shouldKeepAwake } = require('../src/main/powerPolicy');
const { UploadQueue } = require('../src/main/uploadQueue');

const settingsOf = (data) => ({
  data,
  get: (key) => data[key],
  loadCompleted: () => new Set(),
  markCompleted: () => {},
});

const file = (name, mtime, size = 1000) => ({
  path: path.join(os.tmpdir(), 'photos', name), filename: name, size, mtimeMs: new Date(mtime).getTime(),
});

async function waitFor(condition, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('condition not met in time');
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('parseFromDate takes real local days only', () => {
  const d = parseFromDate('2024-03-05');
  assert.deepStrictEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()], [2024, 2, 5, 0]);
  for (const bad of ['2024-02-31', '2024-3-5', 'yesterday', '', null, 20240305]) {
    assert.strictEqual(parseFromDate(bad), null, String(bad));
  }
});

test('no filters when everything is at its default', () => {
  assert.strictEqual(filtersFrom(settingsOf({ mediaFilter: 'all', fromDateEnabled: false, fromDate: '2024-01-01' })), null);
  assert.strictEqual(filtersFrom(settingsOf({ mediaFilter: 'bogus' })), null);
});

test('the date cutoff uses the filename date when Date from filename is on', () => {
  // Named for 2023 but modified in 2025, as a copied file often is.
  const copied = file('IMG_20230101_120000.jpg', '2025-06-01T12:00:00');
  const recent = file('holiday.jpg', '2025-06-01T12:00:00');
  const old = file('scan.jpg', '2020-01-01T12:00:00');
  const on = filtersFrom(settingsOf({ fromDateEnabled: true, fromDate: '2024-01-01', dateFromFilename: true }));
  assert.deepStrictEqual(byDate([copied, recent, old], on).kept.map((f) => f.filename), ['holiday.jpg']);
  const off = filtersFrom(settingsOf({ fromDateEnabled: true, fromDate: '2024-01-01', dateFromFilename: false }));
  const result = byDate([copied, recent, old], off);
  assert.deepStrictEqual(result.kept.map((f) => f.filename), ['IMG_20230101_120000.jpg', 'holiday.jpg']);
  assert.strictEqual(result.excluded, 1);
});

test('the cutoff day itself is included', () => {
  const filters = filtersFrom(settingsOf({ fromDateEnabled: true, fromDate: '2024-05-10' }));
  assert.strictEqual(byDate([file('a.jpg', '2024-05-10T00:00:01')], filters).kept.length, 1);
  assert.strictEqual(byDate([file('b.jpg', '2024-05-09T23:59:59')], filters).kept.length, 0);
});

test('media types treat a Live Photo as a photo and count its two files', () => {
  const live = { ...file('IMG_1.HEIC', '2024-01-01'), motion: file('IMG_1.MOV', '2024-01-01') };
  const video = file('clip.mp4', '2024-01-01');
  const photo = file('pic.jpg', '2024-01-01');
  const photos = byMediaType([live, video, photo], filtersFrom(settingsOf({ mediaFilter: 'photos' })));
  assert.deepStrictEqual(photos.kept.map((f) => f.filename), ['IMG_1.HEIC', 'pic.jpg']);
  assert.strictEqual(photos.excluded, 1);
  const videos = byMediaType([live, video, photo], filtersFrom(settingsOf({ mediaFilter: 'videos' })));
  assert.deepStrictEqual(videos.kept.map((f) => f.filename), ['clip.mp4']);
  assert.strictEqual(videos.excluded, 3);
});

test('the daily tracker persists today and starts again tomorrow', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-'));
  const target = path.join(dir, 'daily.json');
  let now = new Date(2026, 0, 15, 23, 59, 0);
  const tracker = new DailyUploadTracker(target, { now: () => now });
  tracker.record(400);
  tracker.record(-5);
  tracker.flush();
  assert.strictEqual(new DailyUploadTracker(target, { now: () => now }).usedToday(), 400);
  assert.strictEqual(tracker.msUntilNextDay(), 60000);
  now = new Date(2026, 0, 16, 0, 0, 1);
  assert.strictEqual(tracker.usedToday(), 0);
  assert.strictEqual(new DailyUploadTracker(target, { now: () => now }).usedToday(), 0);
  assert.strictEqual(dayKey(now), '2026-01-16');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the limit only holds once reached, and never when off', () => {
  assert.strictEqual(limitReason(0, 9e12), null);
  assert.strictEqual(limitReason(1e9, 999999999), null);
  assert.match(limitReason(1e9, 1e9), /Daily upload limit reached \(1 GB\)/);
  assert.strictEqual(formatDecimalBytes(500e6), '500 MB');
  assert.strictEqual(formatDecimalBytes(2.5e9), '2.5 GB');
});

test('charging hold and keep-awake decisions', () => {
  assert.strictEqual(chargingReason({ onlyWhileCharging: true, onBattery: false }), null);
  assert.strictEqual(chargingReason({ onlyWhileCharging: false, onBattery: true }), null);
  assert.match(chargingReason({ onlyWhileCharging: true, onBattery: true }), /charger/);
  const counts = (active, waiting) => ({ active, waiting });
  assert.strictEqual(shouldKeepAwake(null), false);
  assert.strictEqual(shouldKeepAwake({ counts: counts(1, 0), paused: true }), true);
  assert.strictEqual(shouldKeepAwake({ counts: counts(0, 3) }), true);
  assert.strictEqual(shouldKeepAwake({ counts: counts(0, 3), paused: true }), false);
  assert.strictEqual(shouldKeepAwake({ counts: counts(0, 3), waitReason: 'x' }), false);
  assert.strictEqual(shouldKeepAwake({ counts: counts(0, 3), halted: 'x' }), false);
  assert.strictEqual(shouldKeepAwake({ counts: counts(0, 0) }), false);
});

// A client that "sends" each file in two progress steps.
function sendingClient(log) {
  return {
    async upload(filePath, { onPhase }) {
      log.push(filePath);
      onPhase({ phase: 'hashing', fraction: 1 });
      onPhase({ phase: 'sending', sent: 0, total: 1000 });
      onPhase({ phase: 'sending', sent: 600, total: 1000 });
      onPhase({ phase: 'sending', sent: 1000, total: 1000 });
      onPhase({ phase: 'finalizing' });
      return { outcome: 'uploaded', mediaKey: `key-${log.length}`, hash: 'h' };
    },
  };
}

function memoryTracker() {
  return { bytes: 0, record(n) { this.bytes += n; }, usedToday() { return this.bytes; }, msUntilNextDay: () => 3600000 };
}

const queueFor = (data, client, dailyUploads) => new UploadQueue({
  credential: { authData: 'x', email: 't@example.com' },
  // The same object, so a test can change a setting while the queue runs.
  settings: settingsOf(Object.assign(data, { concurrency: data.concurrency ?? 1 })),
  clientFactory: () => client,
  dailyUploads,
});

test('the queue counts sent bytes and stops starting uploads at the daily limit', async () => {
  const log = [];
  const tracker = memoryTracker();
  const data = { dailyUploadLimitBytes: 2500 };
  const queue = queueFor(data, sendingClient(log), tracker);
  await queue.enqueueScan(['a', 'b', 'c', 'd', 'e'].map((n) => file(`${n}.jpg`, '2024-01-01')));
  await waitFor(() => queue.activeCount === 0 && queue.waitReason);
  // 1000 bytes each: the third upload crosses 2500, the fourth never starts.
  assert.strictEqual(log.length, 3);
  assert.strictEqual(tracker.bytes, 3000);
  assert.match(queue.waitReason, /Daily upload limit reached/);
  assert.strictEqual(queue.summary().waiting, 2);
  // Raising the limit lets the rest go.
  data.dailyUploadLimitBytes = 10000;
  queue.pump();
  await waitFor(() => queue.isIdle);
  assert.strictEqual(log.length, 5);
  assert.strictEqual(queue.waitReason, null);
  clearTimeout(queue.dailyLimitWake);
});

test('an already-backed-up file costs nothing against the limit', async () => {
  const tracker = memoryTracker();
  const client = {
    async upload(_p, { onPhase }) {
      onPhase({ phase: 'hashing', fraction: 1 });
      onPhase({ phase: 'checkingDuplicate' });
      return { outcome: 'alreadyBackedUp', mediaKey: 'k', hash: 'h' };
    },
  };
  const queue = queueFor({ dailyUploadLimitBytes: 500e6 }, client, tracker);
  await queue.enqueueScan([file('a.jpg', '2024-01-01'), file('b.jpg', '2024-01-01')]);
  await waitFor(() => queue.isIdle);
  assert.strictEqual(tracker.bytes, 0);
});

test('a charging hold keeps new uploads waiting until it lifts', async () => {
  const log = [];
  const queue = queueFor({}, sendingClient(log), memoryTracker());
  queue.setWaitReason('power', chargingReason({ onlyWhileCharging: true, onBattery: true }));
  await queue.enqueueScan([file('a.jpg', '2024-01-01'), file('b.jpg', '2024-01-01')]);
  await new Promise((r) => setTimeout(r, 100));
  assert.strictEqual(log.length, 0);
  assert.strictEqual(queue.summary().waiting, 2);
  queue.setWaitReason('power', null);
  await waitFor(() => queue.isIdle);
  assert.strictEqual(log.length, 2);
});

(async () => {
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`ok - ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`not ok - ${name}\n${error.stack}`);
    }
  }
  console.log(failed ? `${failed} failed` : `all ${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
