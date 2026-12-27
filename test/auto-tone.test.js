import assert from 'node:assert/strict';
import test from 'node:test';
import { AUTO_TONE_FIELDS, analyzePixels, autoToneFromStats, blendAutoTone } from '../public/auto-tone.js';

// A grey ramp image: values spread evenly between low and high.
function ramp(low, high, count = 4000, tint = [1, 1, 1]) {
  const data = new Uint8ClampedArray(count * 4);
  for (let index = 0; index < count; index += 1) {
    const value = low + ((high - low) * index) / (count - 1);
    data.set([value * tint[0], value * tint[1], value * tint[2], 255], index * 4);
  }
  return data;
}

test('analyzePixels reports luminance percentiles and chroma', () => {
  const stats = analyzePixels(ramp(0, 255));
  assert.ok(Math.abs(stats.p50 - 128) <= 2);
  assert.ok(stats.p02 <= 6 && stats.p98 >= 249);
  assert.equal(stats.meanChroma, 0);
  assert.ok(analyzePixels(ramp(40, 200, 4000, [1, 0.6, 0.4])).meanChroma > 0.4);
  assert.throws(() => analyzePixels(new Uint8ClampedArray(0)), TypeError);
});

test('a dark, flat photo is brightened and opened up; a bright one is pulled down', () => {
  const dark = autoToneFromStats(analyzePixels(ramp(5, 110)));
  assert.ok(dark.exposure > 0.3, `exposure ${dark.exposure}`);
  assert.ok(dark.toneContrast > 0);
  assert.ok(dark.highlights <= 0 && dark.whites > 0);
  const bright = autoToneFromStats(analyzePixels(ramp(120, 255)));
  assert.ok(bright.exposure < 0, `exposure ${bright.exposure}`);
  assert.ok(bright.blacks < 0, 'a lifted black point is deepened');
});

test('a well exposed full-range photo is left almost alone, within slider limits', () => {
  const values = autoToneFromStats(analyzePixels(ramp(2, 253)));
  assert.equal(values.exposure, 0);
  assert.equal(values.toneContrast, 0);
  for (const field of AUTO_TONE_FIELDS) assert.ok(Number.isFinite(values[field]), field);
  const extreme = autoToneFromStats(analyzePixels(ramp(0, 8)));
  assert.ok(extreme.exposure <= 1.5 && extreme.shadows <= 40 && extreme.whites <= 30 && extreme.vibrance <= 15);
  assert.equal(Math.round(extreme.exposure * 20), extreme.exposure * 20, 'exposure lands on the 0.05 slider step');
});

test('blendAutoTone goes from the values before (0) to the suggestion (1)', () => {
  const before = { exposure: 0.2, toneContrast: 10, highlights: 0, shadows: 0, whites: 0, blacks: 0, vibrance: 5 };
  const target = { exposure: 1, toneContrast: 20, highlights: -40, shadows: 30, whites: 10, blacks: -10, vibrance: 15 };
  assert.deepEqual(blendAutoTone(before, target, 0), before);
  assert.deepEqual(blendAutoTone(before, target, 1), target);
  const half = blendAutoTone(before, target, 0.5);
  assert.equal(half.exposure, 0.6);
  assert.equal(half.highlights, -20);
  assert.deepEqual(blendAutoTone(before, target, 7), target, 'strength is clamped');
});
