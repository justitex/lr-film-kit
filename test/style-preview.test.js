import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  applyStyleToPixels, parsePpm, renderStylePreview, skippedOnImage, styleColorTransform,
} from '../src/style-preview.js';
import { styleFromXmp } from '../src/styles.js';

const ffmpegPath = '/opt/homebrew/bin/ffmpeg';
const filmLabXmp = await readFile(new URL('./fixtures/film-lab-preset.xmp', import.meta.url), 'utf8');
const pixels = (...rgb) => Uint8Array.from(rgb.flat());

test('a neutral style leaves the image unchanged', () => {
  const source = pixels([10, 20, 30], [128, 128, 128], [250, 200, 40], [0, 0, 0], [255, 255, 255]);
  const out = applyStyleToPixels(source, { exposure: 0 });
  for (let i = 0; i < source.length; i += 1) assert.ok(Math.abs(out[i] - source[i]) <= 1, `channel ${i}: ${source[i]} → ${out[i]}`);
});

test('exposure, saturation and tone move pixels the expected way', () => {
  const [grey] = [pixels([118, 118, 118])];
  assert.ok(applyStyleToPixels(grey, { exposure: 1 })[0] > 150);
  assert.ok(applyStyleToPixels(grey, { exposure: -1 })[0] < 90);
  const [r, g, b] = applyStyleToPixels(pixels([200, 60, 40]), { saturation: -100 });
  assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 3, `desaturated to ${r},${g},${b}`);
  assert.ok(applyStyleToPixels(pixels([20, 20, 20]), { blacks: 100 })[0] > 30);
  // HSL only touches its band: blue hue moves blue, leaves a red pixel alone.
  const out = applyStyleToPixels(pixels([40, 80, 220], [200, 30, 30]), { hslHue: [null, null, null, null, null, -60, null, null] });
  assert.notDeepEqual([...out.slice(0, 3)], [40, 80, 220]);
  assert.ok([...out.slice(3)].every((value, i) => Math.abs(value - [200, 30, 30][i]) <= 1));
});

test('uses the same maths as LR film recipes and reports what an image cannot show', () => {
  const transform = styleColorTransform({ toneContrast: 30 });
  const [dark] = transform(0.2, 0.2, 0.2);
  const [bright] = transform(0.8, 0.8, 0.8);
  assert.ok(dark < 0.2 && bright > 0.8, 'contrast is an S-curve');
  assert.deepEqual(skippedOnImage({ profile: 'FL3', whiteBalance: 'custom', temperature: 5000, tint: 0, exposure: 1 }), ['profile', 'whiteBalance']);
  assert.deepEqual(skippedOnImage(styleFromXmp(filmLabXmp).settings), []);
});

test('renders a Film Lab style onto a JPEG through ffmpeg', async () => {
  const { stdout: png } = await promisify(execFile)(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
    'testsrc=size=64x48:rate=1', '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'], { encoding: 'buffer' });
  const result = await renderStylePreview(png, styleFromXmp(filmLabXmp).settings, { ffmpegPath });
  assert.equal(result.width, 64);
  assert.equal(result.height, 48);
  assert.deepEqual([...result.jpeg.subarray(0, 2)], [0xff, 0xd8]);
  await assert.rejects(renderStylePreview(Buffer.from('not an image'), { exposure: 0 }, { ffmpegPath }), /could not be processed/u);
  await assert.rejects(renderStylePreview(png, { cropLeft: 1 }, { ffmpegPath }), /Unsupported style field/u);
});

test('parses binary PPM headers with comments', () => {
  const ppm = Buffer.concat([Buffer.from('P6\n# made by test\n2 1\n255\n', 'latin1'), Buffer.from([1, 2, 3, 4, 5, 6])]);
  const { width, height, pixels: data } = parsePpm(ppm);
  assert.deepEqual([width, height, [...data]], [2, 1, [1, 2, 3, 4, 5, 6]]);
  assert.throws(() => parsePpm(Buffer.from('P3\n1 1\n255\n0 0 0')), /Unsupported/u);
});
