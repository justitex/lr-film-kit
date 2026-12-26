import assert from 'node:assert/strict';
import test from 'node:test';
import {
  presentSimilarityResult, similarityGroupById, similaritySelectionKey,
} from '../public/similar-review.js';

test('selection keys are stable regardless of click order', () => {
  assert.equal(similaritySelectionKey(['b', 'a', 'c']), similaritySelectionKey(new Set(['c', 'b', 'a'])));
  assert.equal(similaritySelectionKey([]), '');
});

test('presents visual groups without inventing a best-photo decision', () => {
  const result = presentSimilarityResult({
    analysis: 'proxy-visual-v1',
    captureCount: 3,
    discardedSingletons: 1,
    groups: [{
      id: 'group-1', captureCount: 2, assetCount: 3, spanSeconds: 1.2, confidence: 'high',
      reasons: ['same-folder', 'proxy-perceptual-hash'],
      captures: [
        { captureId: 'capture-a', primaryMediaId: 'raw-a', assetIds: ['raw-a', 'jpeg-a'], name: 'A.ARW', capturedAt: '2026-10-18T01:00:00Z' },
        { captureId: 'capture-b', primaryMediaId: 'raw-b', assetIds: ['raw-b'], name: 'B.ARW', capturedAt: '2026-10-18T01:00:01Z', visualDistanceFromPrevious: 4 },
      ],
    }],
    notice: '只供建議',
  });

  assert.equal(result.visuallyAnalyzed, true);
  assert.equal(result.referenceSearch, false);
  assert.equal(result.groupCount, 1);
  assert.equal(result.discardedSingletons, 1);
  assert.deepEqual(result.groups[0].reasons, ['同一資料夾', '代理圖畫面相似']);
  assert.equal(result.groups[0].captures[1].visualDistanceFromPrevious, 4);
  assert.equal('recommendedMediaId' in result.groups[0], false);
});

test('keeps an empty analysis useful for a no-match message', () => {
  const result = presentSimilarityResult({
    analysis: 'proxy-visual-v1', captureCount: 8, groups: [], discardedSingletons: 2,
  });
  assert.equal(result.groupCount, 0);
  assert.equal(result.captureCount, 8);
  assert.deepEqual(result.groups, []);
});

test('identifies a one-photo reference search', () => {
  const result = presentSimilarityResult({
    analysis: 'proxy-visual-v1', captureCount: 0, groups: [],
    scope: { type: 'reference', mediaId: 'one' },
  });
  assert.equal(result.referenceSearch, true);
});

test('finds a stable group for the inline survey without guessing', () => {
  const review = { groups: [{ id: 'one' }, { id: 'two' }] };
  assert.equal(similarityGroupById(review, 'two'), review.groups[1]);
  assert.equal(similarityGroupById(review, 'missing'), null);
  assert.equal(similarityGroupById(null, 'one'), null);
});

