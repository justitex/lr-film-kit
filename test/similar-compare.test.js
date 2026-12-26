import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createSimilarityCompare, resetSimilarityCompare, selectSimilarityCompare,
  transformSimilarityCompare,
} from '../public/similar-compare.js';

test('starts a two-photo comparison with distinct captures', () => {
  assert.equal(createSimilarityCompare(1), null);
  assert.deepEqual(createSimilarityCompare(4), {
    leftIndex: 0, rightIndex: 1, scale: 1, x: 0, y: 0,
  });
});

test('changing either side keeps the pair distinct and resets its view', () => {
  const state = { leftIndex: 0, rightIndex: 1, scale: 3, x: 20, y: -10 };
  assert.deepEqual(selectSimilarityCompare(state, 'left', 1, 4), {
    leftIndex: 1, rightIndex: 2, scale: 1, x: 0, y: 0,
  });
  assert.deepEqual(selectSimilarityCompare(state, 'right', 0, 4), {
    leftIndex: 1, rightIndex: 0, scale: 1, x: 0, y: 0,
  });
});

test('synchronized zoom and pan stay inside the visible comparison bounds', () => {
  const state = createSimilarityCompare(2);
  const zoomed = transformSimilarityCompare(state, { scale: 3, x: 500, y: -500 }, 200, 120);
  assert.deepEqual(zoomed, {
    leftIndex: 0, rightIndex: 1, scale: 3, x: 200, y: -120,
  });
  assert.deepEqual(transformSimilarityCompare(zoomed, { scale: 1 }, 200, 120), state);
  assert.deepEqual(resetSimilarityCompare({ ...zoomed, scale: 4 }), state);
});
