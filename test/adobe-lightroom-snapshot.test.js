import assert from 'node:assert/strict';
import test from 'node:test';
import { captureAdobeLightroomSnapshot } from '../src/adobe-lightroom-snapshot.js';

function response(value, { guarded = false, status = 200 } = {}) {
  const body = `${guarded ? 'while(1){}' : ''}${JSON.stringify(value)}`;
  return new Response(body, { status, headers: { 'content-type': 'application/json' } });
}

test('captures every Adobe album and membership page without persisting credentials', async () => {
  const calls = [];
  const replies = new Map([
    ['https://lr.adobe.io/v2/catalog', response({ id: 'catalog' }, { guarded: true })],
    ['https://lr.adobe.io/v2/catalogs/catalog/albums?limit=100', response({
      base: 'https://lr.adobe.io/v2/catalogs/catalog/',
      resources: [
        { id: 'folder', type: 'album', subtype: 'project_set', payload: { name: '旅行' } },
        { id: 'taipei', type: 'album', subtype: 'project', payload: { name: '台北' } },
      ],
      links: { next: { href: 'albums?limit=100&name_after=taipei' } },
    })],
    ['https://lr.adobe.io/v2/catalogs/catalog/albums?limit=100&name_after=taipei', response({
      resources: [
        { id: 'family', type: 'album', subtype: 'project', payload: { name: '家人' } },
      ], links: {},
    })],
    ['https://lr.adobe.io/v2/catalogs/catalog/albums/taipei/assets?embed=asset&limit=500', response({
      base: 'https://lr.adobe.io/v2/catalogs/catalog/',
      resources: [{ id: 'membership-1', asset: { id: 'asset-1' } }],
      links: { next: { href: 'albums/taipei/assets?embed=asset&limit=500&captured_before=next' } },
    })],
    ['https://lr.adobe.io/v2/catalogs/catalog/albums/taipei/assets?embed=asset&limit=500&captured_before=next', response({
      resources: [{ id: 'membership-2', asset: { id: 'asset-2' } }], links: {},
    })],
    ['https://lr.adobe.io/v2/catalogs/catalog/albums/family/assets?embed=asset&limit=500', response({
      resources: [], links: {},
    })],
  ]);
  const progress = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    const reply = replies.get(String(url));
    if (!reply) return response({ error: 'unexpected URL' }, { status: 404 });
    return reply.clone();
  };

  const snapshot = await captureAdobeLightroomSnapshot({
    apiKey: 'private-key', accessToken: 'private-token', fetchImpl,
    onProgress: (event) => progress.push(event),
  });

  assert.equal(snapshot.albums.pages.length, 2);
  assert.equal(snapshot.albumAssets.taipei.pages.length, 2);
  assert.equal(snapshot.albumAssets.family.pages[0].resources.length, 0);
  assert.equal(snapshot.albumAssets.folder, undefined);
  assert.deepEqual(progress.map((event) => event.completedAlbums), [1, 2, 3]);
  assert.equal(JSON.stringify(snapshot).includes('private-key'), false);
  assert.equal(JSON.stringify(snapshot).includes('private-token'), false);
  assert.equal(calls.every(({ options }) => options.redirect === 'error'), true);
  assert.equal(calls.every(({ options }) => options.headers['X-API-Key'] === 'private-key'), true);
  assert.equal(calls.every(({ options }) => options.headers.Authorization === 'Bearer private-token'), true);
});

test('rejects external pagination URLs and loops before marking a snapshot complete', async () => {
  const replies = new Map([
    ['https://lr.adobe.io/v2/catalog', response({ id: 'catalog' })],
    ['https://lr.adobe.io/v2/catalogs/catalog/albums?limit=100', response({
      resources: [], links: { next: { href: 'https://example.com/stolen' } },
    })],
  ]);
  await assert.rejects(() => captureAdobeLightroomSnapshot({
    apiKey: 'key', accessToken: 'token',
    fetchImpl: async (url) => replies.get(String(url))?.clone(),
  }), /unsafe URL/u);

  replies.set('https://lr.adobe.io/v2/catalogs/catalog/albums?limit=100', response({
    resources: [], links: { next: { href: '/v2/catalogs/catalog/albums?limit=100' } },
  }));
  await assert.rejects(() => captureAdobeLightroomSnapshot({
    apiKey: 'key', accessToken: 'token',
    fetchImpl: async (url) => replies.get(String(url))?.clone(),
  }), /pagination loop/u);
});

test('requires credentials and rejects failed or invalid Adobe responses', async () => {
  await assert.rejects(() => captureAdobeLightroomSnapshot(), /API key is required/u);
  await assert.rejects(() => captureAdobeLightroomSnapshot({ apiKey: 'key', accessToken: 'token',
    fetchImpl: async () => response({ error: 'denied' }, { status: 403 }) }), /failed \(403\)/u);
  await assert.rejects(() => captureAdobeLightroomSnapshot({ apiKey: 'key', accessToken: 'token',
    fetchImpl: async () => new Response('not-json') }), /invalid JSON/u);
});
