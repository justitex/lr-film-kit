import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  createShareHandler, downloadName, escapeHtml, ShareImageCache, stripMetadataArguments,
} from '../src/share-server.js';
import { isShareToken, normalizeShareRequest, ShareStore } from '../src/shares.js';

const execFileAsync = promisify(execFile);
const DAY = 86_400_000;

async function tempDir() {
  return mkdtemp(path.join(tmpdir(), 'lr-film-shares-'));
}

function store(directory, clock) {
  let counter = 0;
  return new ShareStore(path.join(directory, 'shares.sqlite'), {
    now: () => clock.now,
    token: () => `${'T'.repeat(30)}${String(counter += 1).padStart(2, '0')}`,
  });
}

test('normalizeShareRequest validates days, ids and title', () => {
  assert.deepEqual(normalizeShareRequest({ days: 7, mediaIds: ['a', 'b', 'a'], title: ' 婚禮\u0007 ' }),
    { days: 7, ids: ['a', 'b'], title: '婚禮' });
  assert.throws(() => normalizeShareRequest({ days: 3, mediaIds: ['a'] }), TypeError);
  assert.throws(() => normalizeShareRequest({ days: 1, mediaIds: [] }), TypeError);
  assert.throws(() => normalizeShareRequest({ days: 1, mediaIds: ['../x'] }), TypeError);
  assert.throws(() => normalizeShareRequest({ days: 1, mediaIds: Array.from({ length: 201 }, (_, i) => `p${i}`) }), TypeError);
  assert.equal(normalizeShareRequest({ days: 30, mediaIds: ['a'], title: 'x'.repeat(100) }).title.length, 60);
});

test('share tokens are 32 url-safe characters from a real generator', async () => {
  const directory = await tempDir();
  try {
    const shares = new ShareStore(path.join(directory, 's.sqlite'));
    const share = shares.create({ days: 1, items: [{ mediaId: 'a', name: 'a.ARW', exportJobId: null }] });
    assert.ok(isShareToken(share.token));
    assert.equal(isShareToken('short'), false);
    assert.equal(isShareToken(`${'a'.repeat(31)}/`), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('store: create, look up by token, expire, revoke and prune', async () => {
  const directory = await tempDir();
  const clock = { now: Date.UTC(2026, 11, 3) };
  try {
    const shares = store(directory, clock);
    const share = shares.create({ title: '測試', days: 7, items: [
      { mediaId: 'p1', name: 'A.ARW', exportJobId: 'job-1' }, { mediaId: 'p2', name: 'B.JPG', exportJobId: null },
    ] });
    assert.equal(share.state, 'active');
    assert.deepEqual(share.items.map((item) => [item.position, item.mediaId, item.exportJobId]),
      [[0, 'p1', 'job-1'], [1, 'p2', null]]);
    assert.equal(shares.byToken(share.token).status, 'active');
    assert.equal(shares.byToken('X'.repeat(32)).status, 'unknown');

    clock.now += 7 * DAY;
    assert.equal(shares.byToken(share.token).status, 'gone');
    assert.equal(shares.get(share.id).state, 'expired');

    const second = shares.create({ days: 1, items: [{ mediaId: 'p3', name: '', exportJobId: null }] });
    shares.revoke(second.id);
    assert.equal(shares.byToken(second.token).status, 'gone');
    assert.equal(shares.get(second.id).state, 'revoked');
    assert.equal(shares.revoke('00000000-0000-0000-0000-000000000000'), null);

    clock.now += 31 * DAY;
    assert.equal(shares.prune(30), 2);
    assert.equal(shares.list().length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

function call(handler, method, url) {
  return new Promise((resolve, reject) => {
    const request = Readable.from([]);
    Object.assign(request, { method, url, headers: {} });
    const chunks = [];
    const response = new Writable({
      write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done(); },
    });
    response.headersSent = false;
    response.writeHead = (status, headers) => { response.status = status; response.headers = headers; response.headersSent = true; };
    const originalEnd = response.end.bind(response);
    response.end = (chunk) => {
      if (chunk) chunks.push(Buffer.from(chunk));
      originalEnd();
      return response;
    };
    response.on('finish', () => resolve({ status: response.status, headers: response.headers, body: Buffer.concat(chunks) }));
    handler(request, response).catch(reject);
  });
}

test('public handler only serves share pages and images', async () => {
  const directory = await tempDir();
  const clock = { now: Date.now() };
  try {
    const shares = store(directory, clock);
    const share = shares.create({ title: '<b>派對</b>', days: 7, items: [
      { mediaId: 'ready', name: '我的 照片.ARW', exportJobId: 'j1' },
      { mediaId: 'wait', name: 'W.ARW', exportJobId: 'j2' },
    ] });
    const imagePath = path.join(directory, 'shared.jpg');
    await writeFile(imagePath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const resolveImage = async (_share, item) => (item.mediaId === 'ready'
      ? { state: 'ready', source: { path: '/library/source.jpg', resize: true, key: 'k' } } : { state: 'pending' });
    const images = { ensure: async (source) => { assert.equal(source.path, '/library/source.jpg'); return imagePath; } };
    const handler = createShareHandler({ shares, resolveImage, images, now: () => clock.now });

    const pageResponse = await call(handler, 'GET', `/s/${share.token}`);
    assert.equal(pageResponse.status, 200);
    const html = pageResponse.body.toString();
    assert.match(html, /&lt;b&gt;派對&lt;\/b&gt;/u);
    assert.doesNotMatch(html, /<b>派對/u);
    assert.match(html, new RegExp(`/s/${share.token}/0\\.jpg\\?dl=1`, 'u'));
    assert.match(html, /處理中/u);
    assert.doesNotMatch(html, /<script/u);
    assert.match(pageResponse.headers['Content-Security-Policy'], /default-src 'none'/u);
    assert.equal(pageResponse.headers['X-Robots-Tag'], 'noindex, nofollow, noarchive');

    const image = await call(handler, 'GET', `/s/${share.token}/0.jpg?dl=1`);
    assert.equal(image.status, 200);
    assert.equal(image.headers['Content-Type'], 'image/jpeg');
    assert.match(image.headers['Content-Disposition'], /attachment; filename\*=UTF-8''/u);
    assert.equal((await call(handler, 'GET', `/s/${share.token}/0.jpg`)).headers['Content-Disposition'], undefined);
    assert.equal((await call(handler, 'GET', `/s/${share.token}/1.jpg`)).status, 503);
    assert.equal((await call(handler, 'GET', `/s/${share.token}/9.jpg`)).status, 404);

    for (const pathname of ['/', '/api/photos', '/api/shares', '/s/', `/s/${share.token}/../x`, '/s/short',
      `/s/${share.token}/0.png`, '/login', `/S/${share.token}`]) {
      assert.equal((await call(handler, 'GET', pathname)).status, 404, pathname);
    }
    assert.equal((await call(handler, 'POST', `/s/${share.token}`)).status, 405);
    assert.equal((await call(handler, 'GET', `/s/${'Z'.repeat(32)}`)).status, 404);

    shares.revoke(share.id);
    assert.equal((await call(handler, 'GET', `/s/${share.token}`)).status, 410);
    assert.equal((await call(handler, 'GET', `/s/${share.token}/0.jpg`)).status, 410);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('helpers escape html, name downloads and strip all metadata but the colour profile', () => {
  assert.equal(escapeHtml('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.equal(downloadName('DSC 0001.ARW', 0), 'DSC_0001.jpg');
  assert.equal(downloadName('../../etc/passwd', 3), 'passwd.jpg');
  assert.equal(downloadName('', 4), 'photo-5.jpg');
  assert.deepEqual(stripMetadataArguments('/tmp/a.jpg'), ['-all=', '--ICC_Profile:all', '-overwrite_original', '/tmp/a.jpg']);
});

const EXIFTOOL = '/opt/homebrew/bin/exiftool';
test('ShareImageCache removes GPS and camera EXIF from a real JPEG', { skip: !existsSync(EXIFTOOL) }, async () => {
  const directory = await tempDir();
  try {
    const source = path.join(directory, 'source.jpg');
    // A tiny real JPEG from sips, then tagged with GPS and camera fields.
    const png = path.join(directory, 'seed.png');
    await writeFile(png, Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64'));
    await execFileAsync('/usr/bin/sips', ['-s', 'format', 'jpeg', png, '--out', source]);
    await execFileAsync(EXIFTOOL, ['-overwrite_original', '-GPSLatitude=25.03', '-GPSLatitudeRef=N',
      '-GPSLongitude=121.56', '-GPSLongitudeRef=E', '-Make=Sony', '-SerialNumber=12345', source]);
    const cache = new ShareImageCache(path.join(directory, 'cache'));
    const output = await cache.ensure({ path: source, resize: false });
    const { stdout } = await execFileAsync(EXIFTOOL, ['-j', '-GPS:all', '-Make', '-SerialNumber', output]);
    const tags = JSON.parse(stdout)[0];
    assert.equal(tags.GPSLatitude, undefined);
    assert.equal(tags.Make, undefined);
    assert.equal(tags.SerialNumber, undefined);
    assert.equal(await cache.ensure({ path: source, resize: false }), output);

    const keyed = { path: source, resize: false, key: 'iphone:job' };
    assert.equal(await cache.has(keyed), false);
    const kept = await cache.ensure(keyed);
    await rm(source);
    assert.equal(await cache.has(keyed), true);
    assert.equal(await cache.ensure(keyed), kept);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
