// Step undo of the unsaved draft, lifted out of public/app.js and run in a VM.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const from = source.indexOf('const DRAFT_HISTORY_LIMIT');
const code = source.slice(from, source.indexOf('function applyApproximateRecipe(', from));

function editor() {
  const saved = { photoId: 'p1', revision: 2, updatedAt: 't', exposure: 0 };
  const context = vm.createContext({
    setTimeout: () => 0, clearTimeout: () => {},
    currentRecipe: saved, currentCameraSupported: true, recipeSaving: false, stylePreview: null, status: '',
    draft: { exposure: 0 },
    elements: { undoStep: { disabled: true, hidden: false }, saveRecipe: { hidden: false }, recipeStatus: {} },
    draftRecipe() { return { ...context.draft }; },
    setRecipe(recipe) { context.currentRecipe = recipe; context.draft = { exposure: recipe.exposure }; },
    applyApproximateRecipe() {},
    recipesEqual(left, right) { return left.exposure === right.exposure; },
    statusText(_element, text) { context.status = text; },
  });
  vm.runInContext(`${code}\nthis.history = () => draftHistory;`, context);
  context.draftCheckpoint(); // the loaded recipe is the base
  return { context, saved };
}

test('each settled change is one step and 復原 walks back to the saved state', () => {
  const { context, saved } = editor();
  assert.equal(context.elements.undoStep.disabled, true, 'nothing to undo yet');
  for (const exposure of [0.5, 1, 1.5]) {
    context.draft = { exposure };
    context.draftCheckpoint();
  }
  context.draftCheckpoint();
  assert.equal(context.history().stack.length, 3, 'an unchanged checkpoint adds nothing');
  assert.equal(context.elements.undoStep.disabled, false);
  context.undoDraftStep();
  assert.equal(context.draft.exposure, 1);
  assert.equal(context.currentRecipe, saved, 'saved revision kept');
  context.undoDraftStep();
  context.undoDraftStep();
  assert.equal(context.draft.exposure, 0);
  assert.match(context.status, /已儲存的版本相同/u);
  assert.equal(context.elements.undoStep.disabled, true);
});

test('a change made after undoing becomes the next step', () => {
  const { context } = editor();
  context.draft = { exposure: 1 };
  context.draftCheckpoint();
  context.undoDraftStep();
  context.draft = { exposure: -1 };
  context.draftCheckpoint();
  context.undoDraftStep();
  assert.equal(context.draft.exposure, 0);
});

test('no snapshot mid-drag or during a style preview; another photo starts over', () => {
  const { context } = editor();
  vm.runInContext('draftPointerDown = true', context);
  context.draft = { exposure: 0.3 };
  context.draftCheckpoint();
  assert.equal(context.history().stack.length, 0);
  vm.runInContext('draftPointerDown = false', context);
  context.stylePreview = { key: 'warm' };
  context.draftCheckpoint();
  assert.equal(context.history().stack.length, 0);
  context.stylePreview = null;
  context.draftCheckpoint();
  assert.equal(context.history().stack.length, 1);
  context.currentRecipe = { photoId: 'p2', revision: 1, exposure: 0 };
  context.draft = { exposure: 0 };
  context.draftCheckpoint();
  assert.equal(context.history().stack.length, 0);
  assert.equal(context.elements.undoStep.disabled, true);
});

test('hidden for photos that cannot be edited, disabled while saving', () => {
  const { context } = editor();
  context.draft = { exposure: 1 };
  context.draftCheckpoint();
  context.recipeSaving = true;
  context.updateUndoStepButton();
  assert.equal(context.elements.undoStep.disabled, true);
  context.undoDraftStep();
  assert.equal(context.draft.exposure, 1, 'no undo while a save is in flight');
  context.currentCameraSupported = false;
  context.updateUndoStepButton();
  assert.equal(context.elements.undoStep.hidden, true);
  assert.equal(context.elements.saveRecipe.hidden, true);
});
