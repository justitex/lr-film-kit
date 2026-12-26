import assert from 'node:assert/strict';
import test from 'node:test';
import { assertWritableFoldersOutsideLibraries } from '../src/library-guard.js';

const base = {
  libraryRoot: '/photos/library', extraSources: [{ label: 'Travel', path: '/nas/travel' }],
  dataRoot: '/app/data', cacheRoot: '/fast/cache', outputRoot: '/app/out', backupRoot: null, styleInboxRoot: '/app/data/inbox',
};

test('accepts writable folders that sit apart from every photo source', () => {
  assert.doesNotThrow(() => assertWritableFoldersOutsideLibraries(base));
  assert.doesNotThrow(() => assertWritableFoldersOutsideLibraries({ ...base, cacheRoot: '/photos/library-cache' }), 'sibling with a shared prefix is fine');
});

test('refuses a cache, output or data folder inside, equal to, or around a photo source', () => {
  assert.throws(() => assertWritableFoldersOutsideLibraries({ ...base, cacheRoot: '/photos/library/.cache' }), /LR_FILM_CACHE_ROOT/u);
  assert.throws(() => assertWritableFoldersOutsideLibraries({ ...base, outputRoot: '/nas/travel/exports' }), /LR_FILM_OUTPUT_ROOT.*Travel/u);
  assert.throws(() => assertWritableFoldersOutsideLibraries({ ...base, dataRoot: '/photos/library' }), /LR_FILM_DATA_ROOT/u);
  assert.throws(() => assertWritableFoldersOutsideLibraries({ ...base, backupRoot: '/photos' }), /LR_FILM_BACKUP_ROOT/u);
});
