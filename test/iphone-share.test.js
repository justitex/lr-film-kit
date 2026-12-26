import assert from 'node:assert/strict';
import test from 'node:test';
import { downloadIphoneExport, outputFileName, shareIphoneExport } from '../public/iphone-share.js';

test('iPhone share sends the completed JPEG to the native share sheet', async () => {
  const shared = [];
  class FakeFile {
    constructor(parts, name, options) { Object.assign(this, { parts, name, type: options.type }); }
  }
  const result = await shareIphoneExport({
    downloadUrl: '/api/iphone-exports/job/file',
    outputRelativePath: '相簿/_輸出/iPhone/job/街景__ARW__iPhone.jpg',
  }, {
    fetchImpl: async () => ({ ok: true, blob: async () => new Blob(['jpeg']) }),
    FileClass: FakeFile,
    navigatorObject: {
      canShare: ({ files }) => files[0].type === 'image/jpeg',
      share: async (data) => shared.push(data),
    },
  });
  assert.equal(result, 'shared');
  assert.equal(shared[0].files[0].name, '街景__ARW__iPhone.jpg');
  assert.equal(shared[0].files[0].type, 'image/jpeg');
});

test('iPhone share falls back to a normal download when file sharing is unavailable', async () => {
  const fallbacks = [];
  let fetched = false;
  const result = await shareIphoneExport({ downloadUrl: '/photo.jpg' }, {
    fetchImpl: async () => { fetched = true; },
    navigatorObject: {}, FileClass: class {}, fallback: (url) => fallbacks.push(url),
  });
  assert.equal(result, 'download');
  assert.deepEqual(fallbacks, ['/photo.jpg']);
  assert.equal(fetched, false);
  assert.equal(outputFileName({ outputRelativePath: String.raw`folder\photo.jpg` }), 'photo.jpg');
  assert.equal(outputFileName({ outputName: '一般輸出.jpg' }), '一般輸出.jpg');
});

test('download fallback clicks a hidden attachment without navigating the PWA', () => {
  const clicked = [];
  const appended = [];
  const anchor = { click: () => clicked.push(true), remove: () => { anchor.removed = true; } };
  downloadIphoneExport('/api/iphone-exports/job/file', {
    documentObject: { createElement: () => anchor, body: { append: (node) => appended.push(node) } },
  });
  assert.equal(anchor.href, '/api/iphone-exports/job/file');
  assert.equal(anchor.download, '');
  assert.equal(anchor.hidden, true);
  assert.deepEqual(clicked, [true]);
  assert.deepEqual(appended, [anchor]);
  assert.equal(anchor.removed, true);
});

test('iPhone batch summary waits for queued and running jobs only', async () => {
  const { summarizeIphoneBatch } = await import('../public/iphone-share.js');
  assert.deepEqual(summarizeIphoneBatch([{ status: 'completed' }, { status: 'running' }, { status: 'failed' }]),
    { total: 3, completed: 1, pending: 1, failed: 1, settled: false });
  assert.equal(summarizeIphoneBatch([{ status: 'completed' }, { status: 'cancelled' }]).settled, true);
});

test('iPhone batch prefetches completed JPEGs with unique names and shares them in one sheet', async () => {
  const { prepareIphoneShareFiles, shareIphoneFiles } = await import('../public/iphone-share.js');
  class FakeFile {
    constructor(parts, name, options) { Object.assign(this, { parts, name, type: options.type }); }
  }
  const fetched = [];
  const jobs = [
    { status: 'completed', downloadUrl: '/a', outputRelativePath: 'x/_輸出/iPhone/1/街景__ARW__iPhone.jpg' },
    { status: 'failed', downloadUrl: null },
    { status: 'completed', downloadUrl: '/b', outputRelativePath: 'y/_輸出/iPhone/2/街景__ARW__iPhone.jpg' },
  ];
  const files = await prepareIphoneShareFiles(jobs, {
    fetchImpl: async (url) => { fetched.push(url); return { ok: true, blob: async () => new Blob([url]) }; },
    FileClass: FakeFile,
  });
  assert.deepEqual(fetched, ['/a', '/b']);
  assert.deepEqual(files.map((file) => file.name), ['街景__ARW__iPhone.jpg', '街景__ARW__iPhone-2.jpg']);
  const shared = [];
  const result = await shareIphoneFiles(files, jobs, {
    navigatorObject: { canShare: () => true, share: async (data) => shared.push(data) },
  });
  assert.equal(result, 'shared');
  assert.equal(shared.length, 1);
  assert.equal(shared[0].files.length, 2);
});

test('iPhone batch falls back to downloading each completed JPEG without share support', async () => {
  const { prepareIphoneShareFiles, shareIphoneFiles } = await import('../public/iphone-share.js');
  const downloads = [];
  const jobs = [{ status: 'completed', downloadUrl: '/a' }, { status: 'failed' }, { status: 'completed', downloadUrl: '/b' }];
  const result = await shareIphoneFiles([{}, {}], jobs, { navigatorObject: {}, fallback: (url) => downloads.push(url) });
  assert.equal(result, 'download');
  assert.deepEqual(downloads, ['/a', '/b']);
  await assert.rejects(prepareIphoneShareFiles([{ status: 'completed', downloadUrl: '/a' }], {
    fetchImpl: async () => ({ ok: false, status: 410 }), FileClass: class {},
  }), /HTTP 410/u);
});
