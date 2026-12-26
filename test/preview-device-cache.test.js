import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { createPreviewQueue } from '../public/preview-queue.js';

async function worker({ quota = false } = {}) {
  const entries = new Map();
  let downloads = 0;
  const source = (await readFile(new URL('../public/sw.js', import.meta.url), 'utf8')).replace(/^import .*\n/, '');
  const context = vm.createContext({
    createPreviewQueue, Response, Request, Headers, URL, Date,
    self: { addEventListener() {} },
    caches: { open: async () => ({
      match: async (key) => entries.get(key)?.clone(),
      delete: async (key) => entries.delete(key),
      put: async (key, response) => {
        if (quota) throw new Error('quota');
        entries.set(key, response.clone());
      },
      keys: async () => [...entries.keys()],
    }) },
    fetch: async () => { downloads++; return new Response('jpeg', { headers: { 'Content-Type': 'image/jpeg' } }); },
  });
  vm.runInContext(source, context);
  return { get: context.previewResponse, count: () => downloads };
}
const url = 'https://example.test/api/photos/abc/preview?size=1600&v=2';
test('prefetch and viewer reuse one persisted response, including concurrent requests', async () => {
  const sw = await worker();
  const [a, b] = await Promise.all([
    sw.get(new Request(url, { headers: { 'X-LR-Prefetch': '1' } })),
    sw.get(new Request(url)),
  ]);
  assert.equal(await a.text(), 'jpeg');
  assert.equal(await b.text(), 'jpeg');
  assert.equal(await (await sw.get(new Request(url))).text(), 'jpeg');
  assert.equal(sw.count(), 1);
});
test('quota failure does not claim prefetch success or prevent viewing', async () => {
  const sw = await worker({ quota: true });
  assert.equal((await sw.get(new Request(url, { headers: { 'X-LR-Prefetch': '1' } }))).status, 507);
  assert.equal(await (await sw.get(new Request(url))).text(), 'jpeg');
});
