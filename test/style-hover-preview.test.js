// Hover/focus style preview, lifted out of public/app.js and run in a VM with
// synthetic stand-ins for the editor, so the real code is tested.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { applyStyleToRecipe, styleLookFields } from '../public/style-merge.js';

const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const from = source.indexOf('let stylePreview = null;');
const code = source.slice(from, source.indexOf('function updateStyleAmount() {', from));

function editor() {
  const saved = { photoId: 'p1', revision: 3, updatedAt: 't', profile: 'ST', exposure: 0, saturation: 0, whiteBalance: 'asShot', temperature: null, tint: null };
  const context = vm.createContext({
    currentRecipe: saved, currentCameraSupported: true, recipeSaving: false, renders: 0,
    draft: { ...saved, exposure: 0.4, sharpen: true },
    styleLibrary: [{ id: 'warm', settings: { profile: 'FL', saturation: 20 } }, { id: 'bw', settings: { profile: 'BW' } }],
    baseline: null,
    draftRecipe() { return { ...context.draft }; },
    activeStyleBaseline() { return context.baseline; },
    styleLookFields, applyStyleToRecipe,
    styleAmount: () => 1, asShotWhiteBalance: () => null,
    setRecipe(recipe) { context.currentRecipe = recipe; context.draft = { ...recipe }; },
    applyApproximateRecipe() { context.renders += 1; },
  });
  vm.runInContext(code, context);
  const item = (id) => ({ disabled: false, dataset: { styleId: id } });
  return { context, item, saved };
}

test('hovering shows a style and leaving restores the exact draft', () => {
  const { context, item, saved } = editor();
  const before = { ...context.draft };
  context.previewStyleItem(item('warm'));
  assert.equal(context.draft.profile, 'FL');
  assert.equal(context.draft.saturation, 20);
  assert.equal(context.draft.sharpen, true, 'non-look edits kept while previewing');
  assert.equal(context.currentRecipe, saved, 'saved revision untouched');
  context.previewStyleItem(item('bw'));
  assert.equal(context.draft.profile, 'BW');
  assert.equal(context.draft.saturation, 0, 'styles replace, never stack');
  context.endStylePreview();
  assert.deepEqual({ ...context.draft }, { ...before });
  assert.equal(context.currentRecipe, saved);
});

test('re-hovering the same row does not re-render; nothing to restore without a preview', () => {
  const { context, item } = editor();
  context.previewStyleItem(item('warm'));
  context.previewStyleItem(item('warm'));
  assert.equal(context.renders, 1);
  context.endStylePreview();
  context.endStylePreview();
  assert.equal(context.renders, 2);
});

test('"無風格" previews the pre-style look of an already styled photo', () => {
  const { context, item } = editor();
  context.baseline = { photoId: 'p1', look: { profile: 'NT', saturation: -5 } };
  context.draft = { ...context.draft, profile: 'FL', saturation: 20 };
  context.previewStyleItem(item(''));
  assert.equal(context.draft.profile, 'NT');
  assert.equal(context.draft.saturation, -5);
  context.endStylePreview();
  assert.equal(context.draft.profile, 'FL');
});

test('no preview while saving, and a preview from another photo is dropped', () => {
  const { context, item } = editor();
  context.recipeSaving = true;
  context.previewStyleItem(item('warm'));
  assert.equal(context.renders, 0);
  context.recipeSaving = false;
  context.previewStyleItem(item('warm'));
  context.currentRecipe = { ...context.currentRecipe, photoId: 'p2' };
  context.draft = { ...context.currentRecipe };
  context.endStylePreview();
  assert.equal(context.draft.photoId, 'p2', 'other photo not overwritten');
  assert.equal(context.renders, 1);
});
