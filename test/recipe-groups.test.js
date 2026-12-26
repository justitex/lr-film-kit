import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_RECIPE } from '../src/recipes.js';
import { groupsInRecipe, pasteGroupOf, pickRecipeGroups, PASTE_GROUPS } from '../public/recipe-groups.js';

const GEOMETRY = new Set([
  'coarseRotation', 'straighten', 'cropEnabled', 'cropAspect', 'cropScale', 'cropCenterX', 'cropCenterY',
  'cropLeft', 'cropTop', 'cropRight', 'cropBottom',
]);

test('every copyable recipe field belongs to a named group', () => {
  for (const field of Object.keys(DEFAULT_RECIPE)) {
    if (GEOMETRY.has(field)) continue;
    assert.notEqual(pasteGroupOf(field), 'other', `${field} has no paste group`);
  }
  assert.equal(pasteGroupOf('gradeMidtoneSat'), 'color');
  assert.equal(pasteGroupOf('someFutureField'), 'other');
});

test('picking white balance only leaves everything else alone', () => {
  const clip = { profile: 'FL', exposure: 0.7, whiteBalance: 'custom', temperature: 4300, tint: 6, hslHue: [1, 0, 0, 0, 0, 0, 0, 0], sharpen: true };
  assert.deepEqual(pickRecipeGroups(clip, ['whiteBalance']), { whiteBalance: 'custom', temperature: 4300, tint: 6 });
  assert.deepEqual(pickRecipeGroups(clip, ['color', 'detail']), { hslHue: [1, 0, 0, 0, 0, 0, 0, 0], sharpen: true });
  assert.deepEqual(pickRecipeGroups(clip, []), {});
});

test('the dialog lists only groups present in the clipboard, in display order', () => {
  const ids = groupsInRecipe({ tint: 0, exposure: 1, skinSmoothing: 20 }).map((group) => group.id);
  assert.deepEqual(ids, ['light', 'whiteBalance', 'skin']);
  assert.equal(PASTE_GROUPS.at(-1).id, 'other');
});
