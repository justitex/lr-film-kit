import assert from 'node:assert/strict';
import test from 'node:test';
import { baselineFromHealth, evaluateRecovery, waitForRecovery } from '../src/startup-recovery.js';

const settled = (count = 10, extra = {}) => ({
  online: true,
  scan: { count, metadataIndexed: count, metadataPending: 0, complete: true, error: null, running: false, removalHold: null, lastScan: '2026-10-17T00:00:00.000Z', ...extra },
});

test('refuses a baseline unless the service is fully settled', () => {
  const baseline = baselineFromHealth(settled(), { now: new Date('2026-10-17T01:00:00Z') });
  assert.deepEqual(baseline, {
    format: 'lr-film-startup-baseline-v1', savedAt: '2026-10-17T01:00:00.000Z',
    count: 10, metadataIndexed: 10, lastScan: '2026-10-17T00:00:00.000Z',
  });
  assert.throws(() => baselineFromHealth(null), /unreachable/u);
  assert.throws(() => baselineFromHealth({ ...settled(), online: false }), /offline/u);
  assert.throws(() => baselineFromHealth(settled(10, { removalHold: { removed: 10, seen: 0 } })), /held/u);
});

test('reports a delayed NAS mount that recovers without losing the index', () => {
  const baseline = baselineFromHealth(settled());
  const report = evaluateRecovery(baseline, [
    { at: 't0', health: null },
    { at: 't1', health: { ...settled(), online: false, error: '相片來源目前離線或尚未掛載' } },
    { at: 't2', health: settled(10, { complete: false, error: '疑似來源未正確掛載', removalHold: { removed: 10, seen: 0 } }) },
    { at: 't3', health: settled(10, { running: true, complete: false }) },
    { at: 't4', health: settled() },
  ]);
  assert.equal(report.passed, true);
  assert.deepEqual(report.timeline, {
    firstSample: 't0', serviceReachable: 't1', sourceOnline: 't2', settled: 't4', lastSample: 't4',
  });
  assert.equal(report.observed.offlineSeen, true);
  assert.equal(report.observed.removalHoldSeen, true);
  assert.equal(report.observed.unreachableSamples, 1);
});

test('fails when the catalog shrinks or never settles', () => {
  const baseline = baselineFromHealth(settled());
  const shrunk = evaluateRecovery(baseline, [{ at: 't0', health: settled(4) }, { at: 't1', health: settled() }]);
  assert.equal(shrunk.passed, false);
  assert.match(shrunk.problems.join(), /dropped below baseline/u);
  const stuck = evaluateRecovery(baseline, [{ at: 't0', health: { ...settled(), online: false } }]);
  assert.equal(stuck.passed, false);
  assert.match(stuck.problems.join(), /offline/u);
});

test('polls until recovery or timeout', async () => {
  const baseline = baselineFromHealth(settled());
  const responses = [null, settled(10, { running: true, complete: false }), settled()];
  let clock = 0;
  const report = await waitForRecovery(baseline, {
    url: 'http://127.0.0.1:1',
    timeoutMs: 60_000,
    now: () => new Date(clock),
    sleep: async (ms) => { clock += ms; },
    fetchImpl: async () => {
      const health = responses.shift();
      if (!health) throw new Error('ECONNREFUSED');
      return { ok: true, json: async () => health };
    },
  });
  assert.equal(report.passed, true);
  assert.equal(report.observed.samples, 3);

  clock = 0;
  const timedOut = await waitForRecovery(baseline, {
    url: 'http://127.0.0.1:1', timeoutMs: 20_000, now: () => new Date(clock),
    sleep: async (ms) => { clock += ms; }, fetchImpl: async () => { throw new Error('down'); },
  });
  assert.equal(timedOut.passed, false);
  assert.equal(timedOut.observed.samples, 5);
});
