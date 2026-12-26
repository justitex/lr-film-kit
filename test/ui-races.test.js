// Regression tests for the two races found in docs/qa/UI_ACCEPTANCE_20261110.md
// (UX-01, UX-02). The functions are lifted out of public/app.js and run in a VM
// with synthetic stand-ins for the DOM and network, so the real code is tested.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
function extract(start, end) {
  const from = source.indexOf(start);
  assert.ok(from >= 0, `missing ${start}`);
  return source.slice(from, source.indexOf(end, from));
}

function saveContext() {
  const requests = [];
  const context = vm.createContext({
    visiblePhotos: [{ id: 'synthetic', mediaType: 'raw' }], selectedIndex: 0,
    currentRecipe: { revision: 1, exposure: 0 }, draft: { exposure: 1 }, recipeSaving: false,
    currentCameraSupported: true, status: '', committed: [],
    elements: { saveRecipe: { disabled: false }, undoRecipe: {}, recipeRevision: {}, recipeStatus: {}, adoptRemoteRecipe: { hidden: true } },
    statusText(_element, text) { context.status = text; },
    draftRecipe() { return { ...context.draft }; },
    recipesEqual(left, right) { return left.exposure === right.exposure; },
    hasUnsavedRecipe() { return context.draft.exposure !== context.currentRecipe.exposure; },
    applyApproximateRecipe() {},
    requestJson(url, options) { return new Promise((resolve, reject) => requests.push({ url, options, resolve, reject })); },
    setRecipe(recipe) { context.currentRecipe = recipe; context.draft = { exposure: recipe.exposure }; },
    applyCommittedRecipeState(id, recipe) { context.committed.push([id, recipe.revision]); },
  });
  vm.runInContext(extract('function commitSavedRecipeKeepingDraft(', 'async function undoRecipe() {'), context);
  return { context, requests };
}

test('UX-01: an adjustment made while saving survives the save response', async () => {
  const { context, requests } = saveContext();
  const saving = vm.runInContext('saveRecipe()', context);
  context.draft = { exposure: 2 };
  requests[0].resolve({ recipe: { revision: 2, exposure: 1 } });
  await saving;
  assert.equal(context.draft.exposure, 2, 'newer draft kept');
  assert.equal(context.currentRecipe.revision, 2, 'saved revision becomes the baseline');
  assert.match(context.status, /尚未儲存/u);
  assert.deepEqual(context.committed, [['synthetic', 2]]);
});

function conflict(recipe) {
  return Object.assign(new Error('conflict'), { status: 409, body: { recipe } });
}

test('UX-01: a save conflict keeps the draft and takes the other device as baseline', async () => {
  const { context, requests } = saveContext();
  const saving = vm.runInContext('saveRecipe()', context);
  requests[0].reject(conflict({ revision: 5, exposure: -1 }));
  await saving;
  assert.equal(context.draft.exposure, 1, 'my unsaved adjustment survives');
  assert.equal(context.currentRecipe.revision, 5, 'next save is based on the other device');
  assert.equal(context.elements.adoptRemoteRecipe.hidden, false, 'offer to take theirs');
  assert.equal(context.elements.saveRecipe.disabled, false);
  assert.match(context.status, /版本 5.*保留/u);
  assert.deepEqual(context.committed, [['synthetic', 5]]);
  const again = vm.runInContext('saveRecipe()', context);
  assert.equal(JSON.parse(requests[1].options.body).baseRevision, 5);
  assert.equal(JSON.parse(requests[1].options.body).recipe.exposure, 1);
  requests[1].resolve({ recipe: { revision: 6, exposure: 1 } });
  await again;
  assert.equal(context.elements.adoptRemoteRecipe.hidden, true);
});

test('UX-01: a non-conflict save error leaves draft and baseline alone', async () => {
  const { context, requests } = saveContext();
  const saving = vm.runInContext('saveRecipe()', context);
  requests[0].reject(Object.assign(new Error('離線'), { status: 0 }));
  await saving;
  assert.equal(context.draft.exposure, 1);
  assert.equal(context.currentRecipe.revision, 1);
  assert.equal(context.elements.adoptRemoteRecipe.hidden, true);
  assert.equal(context.status, '離線');
});

test('UX-01: an unchanged draft adopts the saved recipe as before', async () => {
  const { context, requests } = saveContext();
  const saving = vm.runInContext('saveRecipe()', context);
  requests[0].resolve({ recipe: { revision: 2, exposure: 1 } });
  await saving;
  assert.deepEqual(context.draft, { exposure: 1 });
  assert.equal(context.currentRecipe.revision, 2);
});

test('UX-01: a second save waits for the first instead of sending a stale revision', async () => {
  const { context, requests } = saveContext();
  const first = vm.runInContext('saveRecipe()', context);
  context.draft = { exposure: 2 };
  await vm.runInContext('saveRecipe()', context);
  assert.equal(requests.length, 1);
  requests[0].resolve({ recipe: { revision: 2, exposure: 1 } });
  await first;
  assert.equal(context.recipeSaving, false);
  const second = vm.runInContext('saveRecipe()', context);
  assert.equal(JSON.parse(requests[1].options.body).baseRevision, 2);
  requests[1].resolve({ recipe: { revision: 3, exposure: 2 } });
  await second;
  assert.equal(context.currentRecipe.revision, 3);
});

function pagingContext() {
  const requests = [];
  const paging = vm.createContext({
    URLSearchParams, PAGE_SIZE: 120, photos: [], total: 0, hasMore: false, pageGeneration: 0,
    editCounts: { edited: 0, unedited: 0 }, libraryTotal: 0, selectedMediaIds: new Set(),
    foldersGeneration: 'g', loadMoreObserver: null, notices: [],
    elements: { loadMore: { disabled: false }, refresh: { disabled: false }, status: {}, summary: {} },
    filter: 'old',
    libraryQuery() { return new URLSearchParams({ q: paging.filter }); },
    requestJson(url) { return new Promise((resolve, reject) => requests.push({ url, resolve, reject })); },
    allOutbox: async () => [], similaritySelectionKey() { return ''; }, resetSimilarityReview() {},
    render() {}, statusText() {}, setNotice(text) { paging.notices.push(text); }, orderAutoPickPhotos: (list) => list,
    scheduleScanPoll() {}, scheduleScopeCounts() {}, loadFolders() {}, loadFacets() {}, defaultMarker() { return {}; },
  });
  vm.runInContext(extract('async function requestPage(', 'function loadPage('), paging);
  const page = (...ids) => ({ photos: ids.map((id) => ({ id })), total: ids.length, hasMore: false, scan: { generation: 'g' }, source: { online: true } });
  return { paging, requests, page };
}

test('UX-02: a late response from an older filter is dropped', async () => {
  const { paging, requests, page } = pagingContext();
  const old = vm.runInContext('requestPage({ reset: true })', paging);
  paging.filter = 'new';
  const recent = vm.runInContext('requestPage({ reset: true })', paging);
  requests[1].resolve(page('new'));
  await recent;
  requests[0].resolve(page('old'));
  await old;
  assert.deepEqual(paging.photos.map((photo) => photo.id), ['new']);
  assert.equal(paging.total, 1);
});

test('UX-02: a load-more begun before a filter change does not mix into the new scope', async () => {
  const { paging, requests, page } = pagingContext();
  paging.photos = [{ id: 'old-1' }];
  const more = vm.runInContext('requestPage()', paging);
  paging.filter = 'new';
  const recent = vm.runInContext('requestPage({ reset: true })', paging);
  requests[1].resolve(page('new'));
  await recent;
  requests[0].resolve(page('old-2'));
  await more;
  assert.deepEqual(paging.photos.map((photo) => photo.id), ['new']);
});

test('UX-02: an error from a superseded request shows no notice', async () => {
  const { paging, requests, page } = pagingContext();
  const old = vm.runInContext('requestPage({ reset: true })', paging);
  const recent = vm.runInContext('requestPage({ reset: true })', paging);
  requests[1].resolve(page('new'));
  await recent;
  const before = paging.notices.length;
  requests[0].reject(new Error('timeout'));
  await old;
  assert.equal(paging.notices.length, before);
  assert.deepEqual(paging.photos.map((photo) => photo.id), ['new']);
});
