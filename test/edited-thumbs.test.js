import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { EditedThumbs } from '../src/edited-thumbs.js';

// Stand-in for sips: copies the input to the --out path.
const fakeSips = async (_tool, args) => { await copyFile(args.at(-3), args.at(-1)); return { stdout: '' }; };

test('edited thumbnails render once per revision, newest wins, old ones go', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-edited-thumbs-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'render.jpg');
  await writeFile(source, 'jpeg-bytes');
  let revision = 3;
  const renders = [];
  const thumbs = new EditedThumbs({
    cacheRoot: root, runner: fakeSips,
    render: async (mediaId) => { renders.push(mediaId); return { path: source, revision }; },
  });
  assert.equal(await thumbs.file('photo-aaaa', 3, 320), null, 'nothing before the render');
  thumbs.request('photo-aaaa', 3);
  await thumbs.running;
  assert.equal(await thumbs.ready('photo-aaaa', 3), true);
  assert.match(await thumbs.file('photo-aaaa', 3, 320), /photo-aaaa-r3-320\.jpg$/u, 'the 320 px file is made on demand');
  thumbs.request('photo-aaaa', 3);
  await thumbs.running;
  assert.deepEqual(renders, ['photo-aaaa'], 'a ready revision is not rendered again');

  // A new save: the render reports the current revision, older files are removed.
  revision = 5;
  thumbs.request('photo-aaaa', 4);
  thumbs.request('photo-aaaa', 5);
  await thumbs.running;
  assert.deepEqual(renders, ['photo-aaaa', 'photo-aaaa'], 'queued twice, rendered once');
  assert.deepEqual((await readdir(path.join(root, 'edited-thumbs'))).sort(), ['photo-aaaa-r5.jpg']);
  assert.equal(thumbs.pathFor('../x', 1), null);
});

test('a failed render is not retried for the same revision', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-edited-thumbs-fail-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  let calls = 0;
  const thumbs = new EditedThumbs({ cacheRoot: root, runner: fakeSips, render: async () => { calls += 1; throw new Error('denoise failed'); } });
  thumbs.request('photo-bbbb', 2);
  await thumbs.running;
  thumbs.request('photo-bbbb', 2);
  await thumbs.running;
  assert.equal(calls, 1);
});
