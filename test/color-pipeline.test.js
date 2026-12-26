import assert from 'node:assert/strict';
import test from 'node:test';
import {
  composeToneCurve, NEUTRAL_TONE, srgbEncode, toneMap,
  adjustColor, composeLookTable, hslWeights, neutralFromLevels, NEUTRAL_COLOR_ADJUSTMENTS, rgbToHsv,
  temperatureTintToXy, whiteBalance, xyToTemperatureTint,
  HSL_HUE_DEGREES,
  HSL_LUMINANCE_STRENGTH,
  neutralCalibrationFor,
  TONE_CURVES,
  whitesHeadroomScale,
  displayLuminanceP99,
  createLookTransform as lookTransformFn,
} from '../public/color-pipeline.js';

// Sony ILCE-7CR Adobe Standard matrices and DSC03180.ARW's as-shot levels.
const adobeStandard = {
  colorMatrix1: [0.9185, -0.4857, 0.0505, -0.3651, 1.1061, 0.2982, -0.0161, 0.0698, 0.6769],
  colorMatrix2: [0.82, -0.2976, -0.0719, -0.4296, 1.2053, 0.2532, -0.0429, 0.1282, 0.5774],
  illuminant1: 17,
  illuminant2: 21,
};
const asShotNeutral = neutralFromLevels('2828 1024 1024 1642');
const calibration = [1.092, 1, 0.9533];

test('temperature and tint follow the DNG SDK Robertson conversion', () => {
  const d65 = xyToTemperatureTint(0.31271, 0.32902);
  assert.ok(Math.abs(d65.temperature - 6504) < 5);
  const a = xyToTemperatureTint(0.44757, 0.40745);
  assert.ok(Math.abs(a.temperature - 2856) < 5 && Math.abs(a.tint) < 1);
  const roundTrip = xyToTemperatureTint(...temperatureTintToXy(4321, -17));
  assert.ok(Math.abs(roundTrip.temperature - 4321) < 0.01 && Math.abs(roundTrip.tint + 17) < 0.01);
});

test('as-shot Temperature/Tint matches Lightroom for the A7CR sample', () => {
  const { asShot } = whiteBalance({ color: adobeStandard, asShotNeutral, calibration });
  // Lightroom shows 5600 / +21 for DSC03180.ARW with Adobe Standard.
  assert.ok(Math.abs(asShot.temperature - 5600) < 50, String(asShot.temperature));
  assert.ok(Math.abs(asShot.tint - 21) < 1.5, String(asShot.tint));
});

test('custom white balance is a ProPhoto matrix, identity at the as-shot values', () => {
  const { asShot } = whiteBalance({ color: adobeStandard, asShotNeutral, calibration });
  const same = whiteBalance({
    color: adobeStandard, asShotNeutral, calibration, mode: 'custom', temperature: asShot.temperature, tint: asShot.tint,
  });
  same.matrix.forEach((value, index) => assert.ok(Math.abs(value - [1, 0, 0, 0, 1, 0, 0, 0, 1][index]) < 2e-3));
  const warmer = whiteBalance({ color: adobeStandard, asShotNeutral, calibration, mode: 'custom', temperature: 8000, tint: 21 });
  assert.ok(warmer.matrix[0] > 1 && warmer.matrix[8] < 1, 'a higher temperature warms the image');
  const greener = whiteBalance({ color: adobeStandard, asShotNeutral, calibration, mode: 'custom', temperature: asShot.temperature, tint: -40 });
  assert.ok(greener.matrix[0] < 1 && greener.matrix[8] < 1, 'a negative tint (towards green) makes the result greener');
});

test('HSL bands partition the hue circle', () => {
  for (let hue = 0; hue < 360; hue += 7) {
    const weights = hslWeights(hue);
    assert.ok(Math.abs(weights.reduce((sum, value) => sum + value, 0) - 1) < 1e-9);
  }
});

test('colour adjustments leave neutrals alone and target the chosen colour', () => {
  const adjustments = (overrides) => ({ ...NEUTRAL_COLOR_ADJUSTMENTS, ...overrides });
  const gray = adjustColor([0.2, 0.2, 0.2], adjustments({ saturation: 80, luminance: [50, 50, 50, 50, 50, 50, 50, 50] }));
  gray.forEach((value) => assert.ok(Math.abs(value - 0.2) < 1e-6));

  const blue = [0.111, 0.063, 0.525]; // sRGB blue expressed in linear ProPhoto
  const desaturated = adjustColor(blue, adjustments({ hslSaturation: [0, 0, 0, 0, 0, -100, 0, 0] }));
  const [, saturation] = rgbToHsv(...desaturated);
  assert.ok(saturation < 0.05, `blue saturation ${saturation}`);
  const red = [0.4, 0.04, 0.03];
  const redAfter = adjustColor(red, adjustments({ hslSaturation: [0, 0, 0, 0, 0, -100, 0, 0] }));
  redAfter.forEach((value, index) => assert.ok(Math.abs(value - red[index]) < 0.01));
  const darkerBlue = adjustColor(blue, adjustments({ luminance: [0, 0, 0, 0, 0, -100, 0, 0] }));
  assert.ok(Math.max(...darkerBlue) < Math.max(...blue));
});

test('composed look tables equal the look followed by the adjustment at grid points', () => {
  const [hues, sats, vals] = [12, 4, 4];
  const data = new Float32Array(hues * sats * vals * 3);
  for (let index = 0; index < data.length; index += 3) data.set([5, 1.1, 0.95], index);
  const table = { hueDivisions: hues, satDivisions: sats, valDivisions: vals, data, srgbEncoded: true };
  assert.equal(composeLookTable(table, NEUTRAL_COLOR_ADJUSTMENTS), table);
  const composed = composeLookTable(table, { ...NEUTRAL_COLOR_ADJUSTMENTS, saturation: -100 });
  for (let index = 0; index < data.length; index += 3) {
    const satIndex = (index / 3) % sats;
    if (satIndex > 0) assert.ok(composed.data[index + 1] < 0.05, `cell ${index / 3}`);
  }
});

test('white balance picked from a pixel makes that pixel neutral', async () => {
  const { neutralToXy, apply3 } = await import('../public/color-pipeline.js');
  // As-shot linear ProPhoto sample of a slightly warm wall.
  const sample = [0.21, 0.18, 0.12];
  const neutral = sample.map((value, index) => value * asShotNeutral[index]);
  const reference = neutral.map((value, index) => value * calibration[index]);
  const picked = xyToTemperatureTint(...neutralToXy(reference.map((value) => value / reference[1]), adobeStandard));
  const { matrix } = whiteBalance({
    color: adobeStandard, asShotNeutral, calibration, mode: 'custom', temperature: picked.temperature, tint: picked.tint,
  });
  const [r, g, b] = apply3(matrix, sample);
  assert.ok(Math.abs(r / g - 1) < 1e-3 && Math.abs(b / g - 1) < 1e-3, `${r} ${g} ${b}`);
});

test('Basic-panel tone curves move tones in Lightroom directions and stay monotonic', () => {
  const identity = Float32Array.from([0, 0, 0.5, 0.5, 1, 1]);
  assert.equal(composeToneCurve(identity, NEUTRAL_TONE), identity);
  for (let value = 0; value <= 1; value += 0.05) assert.ok(Math.abs(toneMap(value, NEUTRAL_TONE) - value) < 1e-12);
  const at = (curve, x) => {
    let best = 0;
    for (let index = 0; index < curve.length / 2; index += 1) if (curve[index * 2] <= x) best = index;
    return srgbEncode(curve[best * 2 + 1]);
  };
  const shadows = composeToneCurve(identity, { ...NEUTRAL_TONE, shadows: 80 });
  assert.ok(at(shadows, 0.05) > srgbEncode(0.05) + 0.05, 'shadows lift dark tones');
  assert.ok(Math.abs(at(shadows, 0.9) - srgbEncode(0.9)) < 0.02, 'shadows leave highlights alone');
  const highlights = composeToneCurve(identity, { ...NEUTRAL_TONE, highlights: -80 });
  assert.ok(at(highlights, 0.5) < srgbEncode(0.5) - 0.05);
  const contrast = composeToneCurve(identity, { ...NEUTRAL_TONE, contrast: 80 });
  assert.ok(at(contrast, 0.03) < srgbEncode(0.03) && at(contrast, 0.7) > srgbEncode(0.7));
  const strong = composeToneCurve(Float32Array.from(Array.from({ length: 256 }, (_, i) => (i % 2 ? 0 : 0) + (Math.floor(i / 2) / 127))), {
    contrast: 100, highlights: 100, shadows: -100, whites: 100, blacks: -100,
  });
  assert.equal(strong.length, 256, 'resampled to the DCP tag size');
  for (let index = 1; index < strong.length / 2; index += 1) assert.ok(strong[index * 2 + 1] >= strong[(index - 1) * 2 + 1]);
});

test('HSL luminance follows the Lightroom-fitted per-band strength', () => {
  const adjustments = (luminance) => ({ ...NEUTRAL_COLOR_ADJUSTMENTS, luminance });
  const blue = [0.111, 0.063, 0.525]; // saturated, so full strength applies
  const y = (rgb) => 0.2880 * rgb[0] + 0.7119 * rgb[1] + 0.0001 * rgb[2]; // ProPhoto luminance
  const darker = adjustColor(blue, adjustments([0, 0, 0, 0, 0, -100, 0, 0]));
  const lighter = adjustColor(blue, adjustments([0, 0, 0, 0, 0, 100, 0, 0]));
  // OKLab L scales by (1 ± strength); linear luminance by roughly its cube.
  const expectedDark = (1 - HSL_LUMINANCE_STRENGTH[5]) ** 3;
  assert.ok(Math.abs(y(darker) / y(blue) - expectedDark) < 0.08, `dark ratio ${y(darker) / y(blue)}`);
  assert.ok(y(lighter) > y(blue));
  // Much gentler than the old uniform 0.4 (which gave ~0.22 here).
  assert.ok(y(darker) / y(blue) > 0.35);
  // Pale colours get a proportionally smaller change.
  const paleBlue = [0.2, 0.2, 0.23];
  const pale = adjustColor(paleBlue, adjustments([0, 0, 0, 0, 0, -100, 0, 0]));
  assert.ok(y(pale) / y(paleBlue) > y(darker) / y(blue));
});

test('white-balance calibration follows the per-lens daylight levels stored by Sony bodies', () => {
  const close = (actual, expected, tolerance = 0.005) => actual.forEach((value, index) => (
    assert.ok(Math.abs(value - expected[index]) < tolerance, `${actual} vs ${expected}`)));
  // Fitted per photo against Lightroom (A4): Tamron vs Sony G lens on the same ILCE-7CR.
  close(neutralCalibrationFor({ Model: 'ILCE-7CR', WB_RGBLevelsDaylight: '2646 1024 1715' }), [1.09, 1, 0.958]);
  close(neutralCalibrationFor({ Model: 'ILCE-7CR', WB_RGBLevelsDaylight: '2574 1024 1830' }), [1.058, 1, 1.022]);
  close(neutralCalibrationFor({ Model: 'ILCE-7CM2', WB_RGBLevelsDaylight: '2562 1024 1574' }), [1.0625, 1, 0.964]);
  // Missing or malformed tag, or another model: the given fallback.
  const fallback = [1.092, 1, 0.9533];
  assert.equal(neutralCalibrationFor({ Model: 'ILCE-7CR' }, fallback), fallback);
  assert.equal(neutralCalibrationFor({ Model: 'ILCE-7CR', WB_RGBLevelsDaylight: '0 1024 1715' }, fallback), fallback);
  assert.equal(neutralCalibrationFor({ Model: 'ILCE-7M4', WB_RGBLevelsDaylight: '2646 1024 1715' }, fallback), fallback);
  assert.deepEqual(neutralCalibrationFor(null), [1, 1, 1]);
});

test('HSL hue and saturation use the Lightroom-fitted per-band strengths', () => {
  const adjustments = (overrides) => ({ ...NEUTRAL_COLOR_ADJUSTMENTS, ...overrides });
  const blue = [0.111, 0.063, 0.525];
  const hueOf = (rgb) => { const [h] = rgbToHsv(...rgb); return h * 360; };
  // Blue +100 hue now turns much further than the old uniform 30°.
  const shifted = hueOf(adjustColor(blue, adjustments({ hue: [0, 0, 0, 0, 0, 100, 0, 0] })));
  const shiftDegrees = Math.abs(((shifted - hueOf(blue) + 540) % 360) - 180);
  assert.ok(HSL_HUE_DEGREES[5] > 60 && shiftDegrees > 25, `blue hue shift ${shiftDegrees}°`);
  // Red saturation −100 no longer removes all colour (Lightroom keeps some).
  const red = [0.4, 0.04, 0.03];
  const [, redSat] = rgbToHsv(...adjustColor(red, adjustments({ hslSaturation: [-100, 0, 0, 0, 0, 0, 0, 0] })));
  assert.ok(redSat > 0.05 && redSat < rgbToHsv(...red)[1]);
});

test('Basic-panel tone follows the curves measured in Lightroom', () => {
  for (const x of [0, 0.2, 0.5, 0.8, 1]) assert.equal(toneMap(x, NEUTRAL_TONE), x);
  // Whites +100 lifts midtones strongly; +50 only a little (non-linear, as in Lightroom).
  const lift100 = toneMap(0.45, { whites: 100 }) - 0.45;
  const lift50 = toneMap(0.45, { whites: 50 }) - 0.45;
  assert.ok(lift100 > 0.2 && lift50 > 0 && lift50 < lift100 / 3, `whites lifts ${lift50} / ${lift100}`);
  // Blacks −100 darkens the lower midtones; Shadows +100 lifts the darkest tones most.
  assert.ok(toneMap(0.35, { blacks: -100 }) < 0.35 - 0.2);
  assert.ok(toneMap(0.1, { shadows: 100 }) - 0.1 > toneMap(0.7, { shadows: 100 }) - 0.7);
  // Stays within 0–1 and monotonic for an extreme mix.
  let previous = -1;
  for (let x = 0; x <= 1.0001; x += 0.01) {
    const y = toneMap(x, { contrast: 100, highlights: -100, shadows: 100, whites: 100, blacks: 100 });
    assert.ok(y >= 0 && y <= 1);
    assert.ok(y >= previous - 1e-9, `not monotonic at ${x}`);
    previous = y;
  }
  for (const slider of Object.keys(TONE_CURVES)) for (const knots of Object.values(TONE_CURVES[slider])) assert.ok(knots.every(Number.isFinite));
});

test('Vibrance: neutrals untouched, + grows faster towards +100, − fitted to Lightroom', () => {
  const adjustments = (vibrance) => ({ ...NEUTRAL_COLOR_ADJUSTMENTS, vibrance });
  const chromaOf = (rgb) => { const [, s] = rgbToHsv(...rgb); return s; };
  const gray = [0.2, 0.2, 0.2];
  for (const v of [-100, -50, 50, 100]) adjustColor(gray, adjustments(v)).forEach((x) => assert.ok(Math.abs(x - 0.2) < 1e-6));
  const muted = [0.111 * 0.4 + 0.12, 0.063 * 0.4 + 0.12, 0.525 * 0.4 + 0.12];
  const base = chromaOf(muted);
  // +: a muted colour gains chroma; the gain from +50 to +100 exceeds 0 to +50 (Lightroom).
  const g50 = chromaOf(adjustColor(muted, adjustments(50))) - base;
  const g100 = chromaOf(adjustColor(muted, adjustments(100))) - base;
  assert.ok(g50 > 0 && g100 - g50 > g50, `+50 ${g50}, +100 ${g100}`);
  // −: already strong at −50 (Lightroom), stronger at −100, never negative.
  const half = chromaOf(adjustColor(muted, adjustments(-50)));
  const full = chromaOf(adjustColor(muted, adjustments(-100)));
  assert.ok(half < base * 0.75, `-50 keeps ${half / base}`);
  assert.ok(full < half && full >= 0);
});

test('positive Whites adapts to the photo p99 like Lightroom; everything else is unchanged', () => {
  const t = typeof toneMapFn === 'function' ? toneMapFn : toneMap;
  // Mean calibration p99 keeps the measured curve; no p99 behaves as before.
  assert.equal(whitesHeadroomScale(0.899), 1);
  assert.equal(whitesHeadroomScale(undefined), 1);
  assert.equal(whitesHeadroomScale(null), 1);
  assert.equal(t(0.5, { whites: 100, p99: null }), t(0.5, { whites: 100, p99: 0.899 }));
  assert.equal(t(0.5, { whites: 100, p99: 0.899 }), t(0.5, { whites: 100 }));
  // Less headroom (already near white) → weaker lift; more headroom → stronger.
  const lift = (p99) => t(0.5, { whites: 100, p99 }) - 0.5;
  assert.ok(lift(1) < lift(0.899) && lift(0.899) < lift(0.77));
  assert.equal(whitesHeadroomScale(0.94), 1);
  // Negative Whites and other sliders ignore p99.
  assert.equal(t(0.5, { whites: -100, p99: 1 }), t(0.5, { whites: -100 }));
  assert.equal(t(0.5, { shadows: 50, p99: 1 }), t(0.5, { shadows: 50 }));
  // Highlights pulled down first leaves Whites more room (p99 carried through).
  const withHighlights = t(0.5, { highlights: -60, whites: 54, p99: 0.95 }) - t(0.5, { highlights: -60, p99: 0.95 });
  const alone = t(0.5, { whites: 54, p99: 0.95 }) - 0.5;
  assert.ok(withHighlights > alone * 0.9, `${withHighlights} vs ${alone}`);
});

test('display p99 of a look base follows its brightest tones', () => {
  const identity = (r, g, b) => [r, g, b];
  const pixels = new Uint8Array(300 * 3);
  pixels.fill(64);
  for (let index = 297 * 3; index < 300 * 3; index += 1) pixels[index] = 250; // 1% bright
  const p99 = displayLuminanceP99(pixels, identity);
  assert.ok(p99 > 0.2 && p99 < 1);
  const brighter = displayLuminanceP99(pixels, identity, { gain: 2 });
  assert.ok(brighter > p99);
  assert.equal(displayLuminanceP99(new Uint8Array(0), identity), null);
  assert.equal(typeof lookTransformFn, 'function');
});
