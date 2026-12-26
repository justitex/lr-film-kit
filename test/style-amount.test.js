import assert from 'node:assert/strict';
import test from 'node:test';
import { applyStyleToRecipe, normalizeStyleAmount } from '../public/style-merge.js';

const photo = {
  profile: 'ST', exposure: 0, toneContrast: 0, saturation: 10, whiteBalance: 'asShot', temperature: null, tint: null,
  hslHue: [0, 0, 0, 0, 0, 0, 0, 0], hslSaturation: [10, 0, 0, 0, 0, 0, 0, 0], hslLuminance: [0, 0, 0, 0, 0, 0, 0, 0],
  gradeShadowHue: 350, gradeShadowSat: 20, gradeHighlightHue: 0, gradeHighlightSat: 0, gradeBlending: 50,
  cropLeft: 0.1,
};
const style = {
  profile: 'FL', exposure: 0.5, toneContrast: 40, saturation: -30,
  whiteBalance: 'custom', temperature: 4000, tint: 10,
  hslSaturation: [50, null, null, null, -20, null, null, null],
  gradeShadowHue: 10, gradeShadowSat: 40, gradeHighlightHue: 45, gradeHighlightSat: 30, gradeBlending: 70,
};

test('100% is exactly the full style and 0% leaves the photo unchanged', () => {
  const full = applyStyleToRecipe(photo, style);
  assert.deepEqual(applyStyleToRecipe(photo, style, { amount: 1 }), full);
  assert.equal(full.toneContrast, 40);
  assert.equal(full.temperature, 4000);
  assert.deepEqual(applyStyleToRecipe(photo, style, { amount: 0 }), photo);
});

test('50% moves sliders, HSL bands and grading halfway', () => {
  const half = applyStyleToRecipe(photo, style, { amount: 0.5 });
  assert.equal(half.exposure, 0.25);
  assert.equal(half.toneContrast, 20);
  assert.equal(half.saturation, -10);
  assert.deepEqual(half.hslSaturation, [30, 0, 0, 0, -10, 0, 0, 0], 'bands the style leaves alone stay');
  assert.equal(half.gradeShadowSat, 30);
  assert.equal(half.gradeBlending, 60);
  assert.equal(half.cropLeft, 0.1, 'non-look fields untouched');
});

test('grading hue turns the short way and takes the style hue for an untinted zone', () => {
  const half = applyStyleToRecipe(photo, style, { amount: 0.5 });
  assert.equal(half.gradeShadowHue, 0, '350° → 10° passes through 0°');
  assert.equal(half.gradeHighlightHue, 45, 'zone had no tint');
  assert.equal(half.gradeHighlightSat, 15);
});

test('profile switches above 0%; white balance blends in mireds when the base is known', () => {
  const light = applyStyleToRecipe(photo, style, { amount: 0.1 });
  assert.equal(light.profile, 'FL');
  assert.equal(light.temperature, 4000, 'unknown as-shot base: style white balance as is');
  const known = applyStyleToRecipe(photo, style, { amount: 0.5, baseWhiteBalance: { temperature: 6000, tint: 0 } });
  assert.equal(known.whiteBalance, 'custom');
  assert.equal(known.temperature, 4800, 'midpoint of 166.67 and 250 mired');
  assert.equal(known.tint, 5);
  const custom = applyStyleToRecipe({ ...photo, whiteBalance: 'custom', temperature: 6000, tint: 0 }, style, { amount: 0.5 });
  assert.equal(custom.temperature, 4800);
});

test('amount is validated', () => {
  assert.equal(normalizeStyleAmount(), 1);
  assert.equal(normalizeStyleAmount('35'), 0.35);
  for (const bad of [-1, 101, 'x', null, '']) assert.throws(() => normalizeStyleAmount(bad), TypeError);
  assert.throws(() => applyStyleToRecipe(photo, style, { amount: 2 }), TypeError);
});
