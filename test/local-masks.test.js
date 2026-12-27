import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import {
  activeLocalMasks, applyLocalLayers, featherRadius, guidedFilter, LOCAL_MASK_LIMIT, localAdjustPixel,
  maskWeights, newLocalMask, normalizeLocalMasks, refineMask,
} from '../public/local-adjust.js';
import { grayPng, jpegSize, LocalMasker } from '../src/local-masks.js';
import { normalizeRecipe, RecipeStore } from '../src/recipes.js';

const ZERO = { exposure: 0, contrast: 0, highlights: 0, shadows: 0, temperature: 0, tint: 0, saturation: 0, clarity: 0 };

test('normalizes AI masks and rejects bad ones', () => {
  const mask = newLocalMask('person', 'a1');
  assert.deepEqual(mask, { id: 'a1', kind: 'person', enabled: true, invert: false, feather: 20, ...ZERO });
  assert.deepEqual(normalizeLocalMasks(undefined), []);
  assert.throws(() => normalizeLocalMasks([{ id: 'a1', kind: 'sky' }]));
  assert.throws(() => normalizeLocalMasks([{ id: 'A!', kind: 'person' }]));
  assert.throws(() => normalizeLocalMasks([{ id: 'a1', kind: 'person', exposure: 4 }]));
  assert.throws(() => normalizeLocalMasks([{ id: 'a1', kind: 'person' }, { id: 'a1', kind: 'subject' }]));
  assert.throws(() => normalizeLocalMasks(Array.from({ length: LOCAL_MASK_LIMIT + 1 }, (_, i) => ({ id: `m${i}`, kind: 'person' }))));
  assert.deepEqual(activeLocalMasks([mask, { ...mask, id: 'b', exposure: 0.5 }, { ...mask, id: 'c', exposure: 1, enabled: false }]).map((m) => m.id), ['b']);
});

test('recipes keep masks across save and history without a schema change', () => {
  const store = new RecipeStore(':memory:');
  const base = { profile: 'FL3', exposure: 0, contrast: 0, saturation: 0 };
  const masks = [{ ...newLocalMask('subject', 'x1'), invert: true, exposure: -0.75, saturation: -30 }];
  const saved = store.save('p1', { ...base, masks }, 0);
  assert.deepEqual(saved.masks, masks);
  const next = store.save('p1', { ...base, masks: [] }, 1);
  assert.deepEqual(next.masks, []);
  assert.deepEqual(store.history('p1')[1].masks, masks);
  assert.deepEqual(normalizeRecipe(base).masks, []);
  store.close();
});

test('neutral adjustments leave pixels alone and each slider moves the right way', () => {
  for (const value of [0, 0.1, 0.5, 0.9, 1]) {
    const [r, g, b] = localAdjustPixel(value, value * 0.8, value * 0.6, ZERO, value);
    assert.ok(Math.abs(r - value) < 1e-6 && Math.abs(g - value * 0.8) < 1e-6 && Math.abs(b - value * 0.6) < 1e-6);
  }
  const mid = [0.5, 0.45, 0.4];
  const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  assert.ok(lum(localAdjustPixel(...mid, { ...ZERO, exposure: 1 }, 0.45)) > lum(mid));
  assert.ok(lum(localAdjustPixel(...mid, { ...ZERO, exposure: -1 }, 0.45)) < lum(mid));
  const dark = [0.12, 0.1, 0.09];
  assert.ok(lum(localAdjustPixel(...dark, { ...ZERO, shadows: 60 }, 0.1)) > lum(dark));
  const bright = [0.9, 0.88, 0.85];
  assert.ok(lum(localAdjustPixel(...bright, { ...ZERO, highlights: -60 }, 0.88)) < lum(bright));
  const warm = localAdjustPixel(...mid, { ...ZERO, temperature: 50 }, 0.45);
  assert.ok(warm[0] > mid[0] && warm[2] < mid[2]);
  const grey = localAdjustPixel(...mid, { ...ZERO, saturation: -100 }, 0.45);
  assert.ok(Math.abs(grey[0] - grey[2]) < 1e-6);
});

test('feathering and inversion produce smooth weights; the guided filter stays in range', () => {
  const width = 40; const height = 30;
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) for (let x = 20; x < width; x += 1) mask[y * width + x] = 255;
  assert.ok(featherRadius(100, width, height) > 0);
  const sharp = maskWeights(mask, width, height, { feather: 0 });
  assert.equal(sharp[15 * width + 19], 0);
  assert.equal(sharp[15 * width + 20], 1);
  const soft = maskWeights(mask, 400, 3, { feather: 0 });
  assert.ok(soft.every((value) => value >= 0 && value <= 1));
  const inverted = maskWeights(mask, width, height, { feather: 0, invert: true });
  assert.equal(inverted[15 * width + 5], 1);
  const guide = new Float32Array(width * height).map((_, i) => ((i % width) >= 20 ? 0.9 : 0.1));
  const rough = new Float32Array(width * height).map((_, i) => ((i % width) >= 17 ? 1 : 0));
  const refined = guidedFilter(guide, rough, width, height, 3, 1e-3);
  assert.ok(refined.every((value) => value >= 0 && value <= 1));
  assert.ok(refined[15 * width + 30] > 0.9 && refined[15 * width + 5] < 0.1);
  const { coverage } = refineMask(mask, new Uint8Array(width * height).fill(128), width, height);
  assert.ok(coverage > 0.4 && coverage < 0.6);
});

test('layers only change pixels inside the mask', () => {
  const width = 4; const height = 2;
  const rgb = new Uint8Array(width * height * 3).fill(128);
  const weights = new Float32Array([1, 1, 0, 0, 1, 1, 0, 0]);
  applyLocalLayers(rgb, width, height, [{ adjust: { ...ZERO, exposure: 1 }, weights, width, height }],
    { values: new Float32Array(width * height).fill(0.5), width, height });
  assert.ok(rgb[0] > 128);
  assert.equal(rgb[3 * 3], 128);
});

test('reads JPEG sizes and writes valid grayscale PNGs', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x40, 0x02, 0x80, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(jpegSize(jpeg), { width: 640, height: 320 });
  assert.throws(() => jpegSize(Buffer.from([0, 1, 2])));
  const png = grayPng(new Uint8Array([0, 64, 128, 255, 10, 20]), 3, 2);
  assert.equal(png.subarray(1, 4).toString('ascii'), 'PNG');
  const idatStart = png.indexOf('IDAT') + 4;
  const idatLength = png.readUInt32BE(idatStart - 8);
  const rows = inflateSync(png.subarray(idatStart, idatStart + idatLength));
  assert.deepEqual([...rows], [0, 0, 64, 128, 0, 255, 10, 20]);
});

test('a recipe without active masks never touches the JPEG', async () => {
  const masker = new LocalMasker({
    projectRoot: '/nonexistent', dataRoot: '/nonexistent',
    runner: async () => { throw new Error('should not run'); },
  });
  assert.deepEqual(await masker.applyJpeg('/nonexistent/a.jpg', []), { applied: false, masks: [] });
  assert.deepEqual(await masker.applyJpeg('/nonexistent/a.jpg', [newLocalMask('person', 'a')]), { applied: false, masks: [] });
});
