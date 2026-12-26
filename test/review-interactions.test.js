import assert from 'node:assert/strict';
import test from 'node:test';
import {
  horizontalSwipe, neighborIndexes, viewerNavigationState,
} from '../public/review-interactions.js';

test('accepts deliberate horizontal swipes and ignores taps or vertical scrolling', () => {
  assert.equal(horizontalSwipe({ x: 260, y: 100, time: 0 }, { x: 120, y: 110, time: 300 }), 1);
  assert.equal(horizontalSwipe({ x: 80, y: 100, time: 0 }, { x: 180, y: 90, time: 300 }), -1);
  assert.equal(horizontalSwipe({ x: 100, y: 100, time: 0 }, { x: 130, y: 102, time: 100 }), 0);
  assert.equal(horizontalSwipe({ x: 100, y: 100, time: 0 }, { x: 175, y: 240, time: 200 }), 0);
  assert.equal(horizontalSwipe({ x: 240, y: 100, time: 0 }, { x: 100, y: 100, time: 1200 }), 0);
});

test('preloads only the bounded previous and next neighbors', () => {
  assert.deepEqual(neighborIndexes(0, 4), [1]);
  assert.deepEqual(neighborIndexes(2, 4), [1, 3]);
  assert.deepEqual(neighborIndexes(3, 4), [2]);
  assert.deepEqual(neighborIndexes(0, 1), []);
});

test('wider preload radius lists nearest neighbors first and stays in bounds', () => {
  assert.deepEqual(neighborIndexes(5, 10, 2), [4, 6, 3, 7]);
  assert.deepEqual(neighborIndexes(0, 10, 2), [1, 2]);
  assert.deepEqual(neighborIndexes(9, 10, 2), [8, 7]);
});

test('viewer navigation stops at result boundaries and counts unloaded results', () => {
  assert.deepEqual(viewerNavigationState(0, 120, 236), {
    position: 1, total: 236, canPrevious: false, canNext: true, nextIsLoaded: true,
  });
  assert.deepEqual(viewerNavigationState(119, 120, 236), {
    position: 120, total: 236, canPrevious: true, canNext: true, nextIsLoaded: false,
  });
  assert.deepEqual(viewerNavigationState(235, 236, 236), {
    position: 236, total: 236, canPrevious: true, canNext: false, nextIsLoaded: false,
  });
});
