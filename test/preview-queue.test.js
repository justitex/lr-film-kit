import test from 'node:test';
import assert from 'node:assert/strict';
import { createPreviewQueue } from '../public/preview-queue.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));
test('shared downloads deduplicate and foreground promotes queued work', async () => {
  const queue = createPreviewQueue(1);
  const started = [];
  let release;
  const first = queue('first', () => new Promise((resolve) => { release = resolve; }), true);
  await tick();
  const back = queue('back', () => started.push('back'), true);
  const front = queue('front', () => started.push('front'), true);
  const promoted = queue('front', () => assert.fail('duplicate work'), false);
  assert.equal(front, promoted);
  release();
  await Promise.all([first, back, front]);
  assert.deepEqual(started, ['front', 'back']);
});

test('limits concurrency and releases failed work for retry', async () => {
  const queue = createPreviewQueue(2);
  let active = 0;
  let peak = 0;
  await Promise.all(Array.from({ length: 12 }, (_, id) => queue(String(id), async () => {
    peak = Math.max(peak, ++active);
    await tick();
    active--;
  }, true)));
  assert.equal(peak, 2);
  await assert.rejects(queue('retry', async () => { throw new Error('offline'); }), /offline/);
  await tick();
  assert.equal(await queue('retry', () => 'ok'), 'ok');
});
