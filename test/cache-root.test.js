import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { RawTherapeeExporter } from '../src/export-worker.js';
import { PortraitSmoother } from '../src/portrait-smoothing.js';
import { PrecisePreviewRenderer } from '../src/precise-preview.js';

const execFileAsync = promisify(execFile);
const configUrl = new URL('../src/config.js', import.meta.url).href;

async function configFor(env) {
  const script = `const { config } = await import(${JSON.stringify(configUrl)});
    console.log(JSON.stringify({ dataRoot: config.dataRoot, cacheRoot: config.cacheRoot }));`;
  const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    env: { PATH: process.env.PATH, ...env },
  });
  return JSON.parse(stdout);
}

test('cache root defaults to the data root and can be moved separately', async () => {
  const shared = await configFor({ LR_FILM_DATA_ROOT: '/tmp/lr-data' });
  assert.equal(shared.cacheRoot, '/tmp/lr-data');
  const split = await configFor({ LR_FILM_DATA_ROOT: '/tmp/lr-data', LR_FILM_CACHE_ROOT: '/tmp/lr-cache' });
  assert.deepEqual(split, { dataRoot: '/tmp/lr-data', cacheRoot: '/tmp/lr-cache' });
});

test('renderers keep settings and tools with data but write rebuildable files to the cache root', () => {
  const roots = { projectRoot: '/p', dataRoot: '/data', cacheRoot: '/cache', outputRoot: '/out' };
  const precise = new PrecisePreviewRenderer(roots);
  assert.equal(precise.outputRoot, path.join('/cache', 'precise-previews'));
  assert.equal(precise.lookBaseRoot, path.join('/cache', 'look-bases'));
  assert.equal(precise.detailRoot, path.join('/cache', 'detail-previews'));
  assert.equal(precise.cacheRoot, path.join('/cache', 'rawtherapee-cache'));
  assert.equal(precise.settingsRoot, path.join('/data', 'rawtherapee-settings'));
  const smoother = new PortraitSmoother(roots);
  assert.equal(smoother.faceCacheRoot, path.join('/cache', 'portrait-faces'));
  assert.equal(smoother.toolRoot, path.join('/data', 'portrait-tools'));
  const exporter = new RawTherapeeExporter({ ...roots, catalog: null });
  assert.equal(exporter.cacheRoot, path.join('/cache', 'rawtherapee-cache'));
  assert.equal(exporter.workRoot, path.join('/data', 'export-work'));
});
