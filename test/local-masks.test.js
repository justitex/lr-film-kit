import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import {
  activeLocalMasks, applyLocalLayers, BRUSH_POINT_LIMIT, brushRaster, composeMaskParts, detectorKind, featherRadius, gradientWeight, guidedFilter, LOCAL_MASK_LIMIT,
  localAdjustPixel, MASK_COMPONENT_LIMIT, maskPartsLabel, maskWeights, newLocalMask, newMaskComponent, normalizeLocalMask,
  normalizeLocalMasks, outputMapping, refineMask, resampleMask,
} from '../public/local-adjust.js';
import { grayPng, jpegSize, LocalMasker, validDetectorKind } from '../src/local-masks.js';
import { normalizeRecipe, RecipeStore } from '../src/recipes.js';

const ZERO = { exposure: 0, contrast: 0, highlights: 0, shadows: 0, temperature: 0, tint: 0, saturation: 0, clarity: 0 };

test('normalizes AI masks and rejects bad ones', () => {
  const mask = newLocalMask('person', 'a1');
  assert.deepEqual(mask, {
    id: 'a1', components: [{ kind: 'person', mode: 'add', pick: null }], enabled: true, invert: false, feather: 20, ...ZERO,
  });
  assert.deepEqual(normalizeLocalMasks(undefined), []);
  assert.throws(() => normalizeLocalMasks([{ id: 'a1', kind: 'cloud' }]));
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

test('first-phase masks migrate to one part; parts are validated', () => {
  const old = normalizeLocalMask({ id: 'a1', kind: 'subject', exposure: 0.5 });
  assert.deepEqual(old.components, [{ kind: 'subject', mode: 'add', pick: null }]);
  assert.equal(old.kind, undefined);
  assert.equal(old.exposure, 0.5);
  // The first part is always "add", whatever was stored.
  const mixed = normalizeLocalMask({ id: 'b', components: [
    { kind: 'subject', mode: 'subtract' },
    { kind: 'person', mode: 'subtract', pick: { x: 0.4, y: 0.6 } },
    { kind: 'linear', mode: 'intersect', x1: 0.5, y1: 0, x2: 0.5, y2: 0.6 },
  ] });
  assert.deepEqual(mixed.components.map((part) => part.mode), ['add', 'subtract', 'intersect']);
  assert.equal(maskPartsLabel(mixed), '主體 − 人物（點選） ∩ 線性漸層');
  assert.throws(() => normalizeLocalMask({ id: 'c', components: [] }));
  assert.throws(() => normalizeLocalMask({ id: 'c', components: [{ kind: 'cloud' }] }));
  assert.throws(() => normalizeLocalMask({ id: 'c', components: [{ kind: 'person', pick: { x: 1.5, y: 0 } }] }));
  assert.throws(() => normalizeLocalMask({ id: 'c', components: [{ kind: 'linear', x1: 0.5, y1: 0.5, x2: 0.5, y2: 0.5 }] }));
  assert.throws(() => normalizeLocalMask({ id: 'c', components: [{ kind: 'person' }, { kind: 'subject', mode: 'xor' }] }));
  assert.throws(() => normalizeLocalMask({ id: 'c', components: Array.from({ length: MASK_COMPONENT_LIMIT + 1 }, () => ({ kind: 'person' })) }));
  assert.deepEqual(newMaskComponent('radial', 'subtract'), { kind: 'radial', mode: 'subtract', cx: 0.5, cy: 0.5, rx: 0.25, ry: 0.25 });
});

test('gradients fade the right way and parts combine as add, subtract and intersect', () => {
  const linear = { kind: 'linear', x1: 0.5, y1: 0.2, x2: 0.5, y2: 0.8 };
  assert.equal(gradientWeight(linear, 0.3, 0.1), 1);
  assert.equal(gradientWeight(linear, 0.3, 0.9), 0);
  assert.ok(Math.abs(gradientWeight(linear, 0.9, 0.5) - 0.5) < 1e-9);
  const radial = { kind: 'radial', cx: 0.5, cy: 0.5, rx: 0.2, ry: 0.2 };
  assert.equal(gradientWeight(radial, 0.5, 0.55), 1);
  assert.equal(gradientWeight(radial, 0.9, 0.5), 0);
  const width = 4; const height = 1;
  const a = new Float32Array([1, 1, 0, 0]);
  const b = new Float32Array([0, 1, 1, 0]);
  const parts = (mode) => [{ kind: 'subject', mode: 'add', pick: null }, { kind: 'person', mode, pick: null }];
  assert.deepEqual([...composeMaskParts(parts('add'), width, height, [a, b])], [1, 1, 1, 0]);
  assert.deepEqual([...composeMaskParts(parts('subtract'), width, height, [a, b])], [1, 0, 0, 0]);
  assert.deepEqual([...composeMaskParts(parts('intersect'), width, height, [a, b])], [0, 1, 0, 0]);
  // An AI part that found nothing counts as empty.
  assert.deepEqual([...composeMaskParts(parts('subtract'), width, height, [a, null])], [1, 1, 0, 0]);
  const half = composeMaskParts([{ kind: 'linear', mode: 'add', x1: 0, y1: 0.5, x2: 1, y2: 0.5 }], 4, 1, [null]);
  assert.ok(half[0] > 0.9 && half[3] < 0.1);
  const grid = resampleMask(new Uint8Array([0, 255]), 2, 1, 4, 1);
  assert.deepEqual([...grid].map((value) => Math.round(value * 4) / 4), [0, 0.25, 0.75, 1]);
});

test('maps preview-base points into the cropped, rotated output and back', () => {
  const close = (a, b) => a.every((value, i) => Math.abs(value - b[i]) < 1e-9);
  const plain = outputMapping({}, 1.5);
  assert.ok(close(plain.toOutput(0.25, 0.75), [0.25, 0.75]));
  // Quarter turn clockwise: the top-left of the base ends up top-right.
  const turned = outputMapping({ coarseRotation: 90 }, 1.5);
  assert.ok(close(turned.toOutput(0, 0), [1, 0]));
  assert.ok(close(turned.toOutput(1, 1), [0, 1]));
  const half = outputMapping({ coarseRotation: 180 }, 1.5);
  assert.ok(close(half.toOutput(0.2, 0.3), [0.8, 0.7]));
  const cropped = outputMapping({ cropEnabled: true, cropLeft: 0.25, cropTop: 0, cropRight: 0.75, cropBottom: 1 }, 1.5);
  assert.ok(close(cropped.toOutput(0.5, 0.5), [0.5, 0.5]));
  assert.ok(close(cropped.toOutput(0.25, 0.1), [0, 0.1]));
  for (const recipe of [{ straighten: 4 }, { coarseRotation: 270, straighten: -7, cropEnabled: true, cropLeft: 0.1, cropTop: 0.2, cropRight: 0.8, cropBottom: 0.9 }]) {
    const mapping = outputMapping(recipe, 1.5);
    for (const point of [[0.3, 0.6], [0.5, 0.5], [0.71, 0.22]]) {
      assert.ok(close(mapping.toBase(...mapping.toOutput(...point)), point));
    }
  }
  // Straightening rotates clockwise for positive angles, like the viewer.
  const tilted = outputMapping({ straighten: 10 }, 1);
  const [u, v] = tilted.toOutput(0.5, 0.2);
  assert.ok(u > 0.5 && v < 0.5);
});

test('picked points are passed to the detector in output coordinates', async () => {
  const calls = [];
  const masker = new LocalMasker({
    projectRoot: '/nonexistent', dataRoot: '/nonexistent',
    runner: async () => { throw new Error('unused'); },
  });
  masker.detect = async (path, kind, edge, pick) => {
    calls.push({ kind, pick });
    const width = 4; const height = 2;
    return { width, height, mask: new Uint8Array(8).fill(kind === 'none' ? 0 : 255), coverage: 1, found: kind !== 'none', luma: new Float32Array(8).fill(0.5), rgb: new Uint8Array(24) };
  };
  masker.composite = async () => {};
  const masks = [
    { ...newLocalMask('person', 'a'), exposure: 1, components: [{ kind: 'person', mode: 'add', pick: { x: 0.25, y: 0.5 } }] },
    { ...newLocalMask('person', 'b'), exposure: 1, components: [{ kind: 'person', mode: 'add', pick: { x: 0.1, y: 0.5 } }] },
  ];
  const recipe = { cropEnabled: true, cropLeft: 0.2, cropTop: 0, cropRight: 0.8, cropBottom: 1 };
  await masker.applyJpeg('/nonexistent/a.jpg', masks, { recipe, metadata: { width: 6000, height: 4000 } }).catch(() => {});
  const picked = calls.filter((call) => call.kind === 'person');
  // 0.25 → (0.25 − 0.2) / 0.6; 0.1 is cropped away so it is never detected.
  assert.equal(picked.length, 1);
  assert.ok(Math.abs(picked[0].pick.x - 0.05 / 0.6) < 1e-9 && Math.abs(picked[0].pick.y - 0.5) < 1e-9);
});

test('face parts are validated, ordered and named for the detector', () => {
  const mask = newLocalMask('face', 'f1');
  assert.deepEqual(mask.components, [{ kind: 'face', mode: 'add', pick: null, parts: ['skin'] }]);
  assert.equal(mask.feather, 6);
  const part = normalizeLocalMask({ id: 'f2', components: [{ kind: 'face', parts: ['lips', 'iris', 'lips'], pick: { x: 0.4, y: 0.3 } }] }).components[0];
  assert.deepEqual(part.parts, ['iris', 'lips']);
  assert.equal(detectorKind(part), 'face:iris,lips');
  assert.equal(detectorKind({ kind: 'person', pick: null }), 'person');
  assert.equal(maskPartsLabel({ components: [part] }), '臉部（虹膜、嘴唇，點選）');
  assert.throws(() => normalizeLocalMask({ id: 'f3', components: [{ kind: 'face', parts: [] }] }));
  assert.throws(() => normalizeLocalMask({ id: 'f3', components: [{ kind: 'face', parts: ['nose'] }] }));
  // Missing parts (hand-written recipes) mean skin.
  assert.deepEqual(normalizeLocalMask({ id: 'f4', components: [{ kind: 'face' }] }).components[0].parts, ['skin']);
  for (const kind of ['person', 'subject', 'face:skin', 'face:teeth,eyes', 'sky']) assert.ok(validDetectorKind(kind), kind);
  for (const kind of ['face', 'face:', 'face:nose', 'face:skin;rm', 'cloud', '../x']) assert.ok(!validDetectorKind(kind), kind);
});

test('face detections pass the face parts to the detector, and tiny ones still count', async () => {
  const calls = [];
  const masker = new LocalMasker({
    projectRoot: '/nonexistent', dataRoot: '/nonexistent',
    runner: async () => { throw new Error('unused'); },
  });
  masker.detect = async (path, kind) => {
    calls.push(kind);
    const mask = new Uint8Array(100 * 100);
    if (kind.startsWith('face:')) mask[5050] = 255; // one pixel in ten thousand
    return { width: 100, height: 100, mask, coverage: kind === 'none' ? 0 : 0.0001, found: kind !== 'none', luma: new Float32Array(10000).fill(0.5), rgb: new Uint8Array(30000) };
  };
  const mask = { ...newLocalMask('face', 'f'), feather: 0, exposure: 1, components: [{ kind: 'face', mode: 'add', pick: null, parts: ['eyes', 'lips'] }] };
  const result = await masker.applyJpeg('/nonexistent/a.jpg', [mask], { recipe: {}, metadata: { width: 6000, height: 4000 } }).catch((error) => ({ error }));
  assert.deepEqual(calls.filter((kind) => kind !== 'none'), ['face:eyes,lips']);
  // Kept as a layer, it goes on to decode the (missing) JPEG instead of returning "not applied".
  assert.ok(result.error, `a one-pixel face part must not be dropped as empty: ${JSON.stringify(result)}`);
});

test('brush strokes: validated, painted, erased and mapped like gradients', () => {
  const mask = newLocalMask('brush', 'b1');
  assert.deepEqual(mask.components, [{ kind: 'brush', mode: 'add', strokes: [] }]);
  assert.equal(mask.feather, 0);
  const part = normalizeLocalMask({ id: 'b2', components: [{ kind: 'brush', strokes: [
    { r: 0.1, soft: 0, pts: [0.2, 0.5, 0.8, 0.5] },
    { r: 0.05, soft: 0, erase: true, pts: [0.5, 0.5] },
    { r: 0.1, soft: 0, flow: 0.5, pts: [0.5, 0.15] },
  ] }] }).components[0];
  assert.deepEqual(part.strokes[0], { r: 0.1, soft: 0, flow: 1, erase: false, pts: [0.2, 0.5, 0.8, 0.5] });
  assert.equal(maskPartsLabel({ components: [part] }), '筆刷（3 筆）');
  const width = 300; const height = 200; const aspect = 1.5;
  const raster = brushRaster(part, width, height, aspect);
  const at = (u, v) => raster[Math.floor(v * height) * width + Math.floor(u * width)];
  assert.equal(at(0.3, 0.5), 1); // on the line
  assert.equal(at(0.5, 0.5), 0); // erased afterwards
  assert.equal(at(0.3, 0.75), 0); // 0.25 heights away
  assert.ok(Math.abs(at(0.5, 0.15) - 0.5) < 1e-6); // half density
  // A soft brush fades from the core to the rim.
  const soft = brushRaster({ strokes: [{ r: 0.1, soft: 100, flow: 1, erase: false, pts: [0.5, 0.5] }] }, width, height, aspect);
  const edge = soft[Math.floor(0.56 * height) * width + 150];
  assert.ok(edge > 0.1 && edge < 0.9, `soft edge ${edge}`);
  // Composition samples the base raster through toBase (here: the output is the right half).
  const combined = composeMaskParts([part], 150, 200, [null], { toBase: (u, v) => [0.5 + u * 0.5, v], aspect });
  assert.equal(combined[100 * 150 + 30], 1); // u 0.6, v 0.5
  assert.equal(combined[100 * 150 + 0], 0); // u 0.5: erased
  // Reusing the earlier strokes' raster gives the same result.
  const grown = { ...part, strokes: [...part.strokes, { r: 0.05, soft: 50, flow: 1, erase: false, pts: [0.1, 0.9, 0.3, 0.9] }] };
  composeMaskParts([part], 300, 200, [null], { aspect, reuseBrush: true });
  const reused = composeMaskParts([grown], 300, 200, [null], { aspect, reuseBrush: true });
  assert.deepEqual(reused, composeMaskParts([grown], 300, 200, [null], { aspect }));
  // Limits keep saved recipes small.
  assert.throws(() => normalizeLocalMask({ id: 'b3', components: [{ kind: 'brush', strokes: [{ r: 0.1, pts: [0.5] }] }] }));
  assert.throws(() => normalizeLocalMask({ id: 'b3', components: [{ kind: 'brush', strokes: [{ r: 0.9, pts: [0.5, 0.5] }] }] }));
  const many = Array.from({ length: (BRUSH_POINT_LIMIT + 1) * 2 }, (_, index) => (index % 2 ? 0.5 : 0.1 + index / (BRUSH_POINT_LIMIT * 4)));
  assert.throws(() => normalizeLocalMask({ id: 'b3', components: [{ kind: 'brush', strokes: [{ r: 0.1, pts: many }] }] }), /另開/);
  // A full brush recipe fits the recipe body limit with room to spare.
  const full = Array.from({ length: 12 }, () => ({ kind: 'brush', mode: 'add', strokes: [{ r: 0.1, soft: 50, flow: 1, erase: false, pts: many.slice(0, BRUSH_POINT_LIMIT * 2).map((value) => Math.round(value * 1e4) / 1e4 + 0.0001) }] }));
  assert.ok(JSON.stringify(full).length < 2 * 1024 * 1024);
});

test('sky rules: smooth bright top grows, indoor scenes and dark blue walls do not, foreground stays out', async () => {
  const { detectSky, skyMask, skySceneAllowed } = await import('../src/sky-mask.js');
  const width = 240; const height = 160;
  // Top 40 %: smooth sky getting lighter downwards; below: textured green; a "person" box in the sky.
  const photo = (sky = [110, 160, 235], noise = 60) => {
    const rgb = new Uint8Array(width * height * 3);
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      if (y < height * 0.4) { const lift = y / 3; rgb[i] = sky[0] + lift; rgb[i + 1] = sky[1] + lift; rgb[i + 2] = Math.min(255, sky[2] + lift / 2); }
      else { const n = ((x * 7919 + y * 104729) % 97) / 97 * noise; rgb[i] = 40 + n; rgb[i + 1] = 90 + n; rgb[i + 2] = 30 + n / 2; }
    }
    return rgb;
  };
  const foreground = new Uint8Array(width * height);
  for (let y = 10; y < 60; y += 1) for (let x = 100; x < 130; x += 1) foreground[y * width + x] = 255;
  const outdoor = { outdoor: 0.5 };
  const sky = skyMask(photo(), width, height, { labels: outdoor, foreground });
  assert.equal(sky.found, true, sky.reason);
  assert.ok(sky.coverage > 0.3 && sky.coverage < 0.41, `coverage ${sky.coverage}`);
  assert.equal(sky.mask[20 * width + 20], 255);
  assert.equal(sky.mask[120 * width + 20], 0); // grass
  assert.equal(sky.mask[30 * width + 115], 0); // the person
  // Indoors (a white wall looks like an overcast sky): not without a tap; a tap overrides.
  const indoor = { window: 0.7, outdoor: 0.02 };
  assert.equal(skySceneAllowed(indoor), false);
  assert.equal(skySceneAllowed({ tree: 0.7, sky: 0.08, blue_sky: 0.08 }), true);
  assert.equal(skyMask(photo([230, 230, 230]), width, height, { labels: indoor }).reason, 'indoor');
  assert.equal(skyMask(photo([230, 230, 230]), width, height, { labels: indoor, pick: { x: 0.1, y: 0.1 } }).found, true);
  // A dark blue wall at the top of an otherwise bright frame is not a sky.
  const tunnel = photo([20, 70, 110], 0);
  for (let i = Math.round(height * 0.4) * width * 3; i < tunnel.length; i += 1) tunnel[i] = 235;
  assert.equal(skyMask(tunnel, width, height, { labels: outdoor }).found, false);
  // Full-size helper: runs at ~512 px and scales back.
  const big = 4; const bigRgb = new Uint8Array(width * big * height * big * 3); const small = photo();
  for (let y = 0; y < height * big; y += 1) for (let x = 0; x < width * big; x += 1) for (let c = 0; c < 3; c += 1) bigRgb[(y * width * big + x) * 3 + c] = small[(Math.floor(y / big) * width + Math.floor(x / big)) * 3 + c];
  const full = detectSky(bigRgb, null, width * big, height * big, { labels: outdoor });
  assert.equal(full.found, true);
  assert.equal(full.mask.length, width * big * height * big);
  assert.ok(full.mask[50 * width * big + 50] > 200 && full.mask[500 * width * big + 50] < 50);
});
