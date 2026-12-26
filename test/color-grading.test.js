import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  adjustColor, apply3, buildPreviewLut, colorGradeCube, colorGradeFromRecipe, colorGradeWeights, composeLookTable,
  gradeLinearSrgb, invert3, NEUTRAL_COLOR_ADJUSTMENTS, PROPHOTO_TO_SRGB, srgbDecode, srgbEncode,
} from '../public/color-pipeline.js';
import { gradeJpeg } from '../src/camera-looks.js';
import { DEFAULT_RECIPE, normalizeRecipe, RecipeStore } from '../src/recipes.js';
import { recipeFromXmp, recipeXmpAttributes } from '../src/xmp-recipes.js';

const SRGB_TO_PROPHOTO = invert3(PROPHOTO_TO_SRGB);
const fromSrgb = (r, g, b) => apply3(SRGB_TO_PROPHOTO, [r, g, b].map((v) => srgbDecode(v / 255)));
const toSrgb = (rgb) => apply3(PROPHOTO_TO_SRGB, rgb).map((v) => Math.round(srgbEncode(Math.max(0, v)) * 255));
const adjust = (overrides) => ({ ...NEUTRAL_COLOR_ADJUSTMENTS, ...overrides });

test('grading wheels follow Lightroom: shadows low, midtones middle, highlights high; Balance shifts them', () => {
  const peak = (zone) => {
    let best = 0;
    for (let lightness = 0.01; lightness <= 1; lightness += 0.01) {
      if (colorGradeWeights(lightness)[zone] > colorGradeWeights(best)[zone]) best = lightness;
    }
    return best;
  };
  assert.ok(peak('shadows') < 0.45, `shadows peak ${peak('shadows')}`);
  assert.ok(peak('midtones') > 0.45 && peak('midtones') < 0.75, `midtones peak ${peak('midtones')}`);
  assert.ok(peak('highlights') > 0.75, `highlights peak ${peak('highlights')}`);
  // Shadows already act on the darkest tones (Lightroom does not fade them out).
  assert.ok(colorGradeWeights(0.1).shadows > 0.02);
  // Balance + favours the highlights wheel, − the shadows wheel.
  assert.ok(colorGradeWeights(0.6, 50, 50).highlights > colorGradeWeights(0.6, 50, 0).highlights);
  assert.ok(colorGradeWeights(0.6, 50, -50).shadows > colorGradeWeights(0.6, 50, 0).shadows);
});

test('grading tints highlights and shadows of neutral display colours, keeps black black', () => {
  const grade = colorGradeFromRecipe({
    ...DEFAULT_RECIPE, gradeShadowHue: 181, gradeShadowSat: 60, gradeHighlightHue: 63, gradeHighlightSat: 60,
  });
  const graded = (value) => gradeLinearSrgb([value, value, value].map(srgbDecode), grade).map((v) => Math.round(srgbEncode(v) * 255));
  const bright = graded(0.9);
  assert.ok(bright[0] > bright[2] + 8 && bright[1] > bright[2] + 8, `highlights turn yellow: ${bright}`);
  const dark = graded(0.18);
  assert.ok(dark[1] > dark[0] + 3 && dark[2] > dark[0] + 3, `shadows turn cyan: ${dark}`);
  assert.deepEqual(graded(0), [0, 0, 0]);
  assert.equal(colorGradeFromRecipe(DEFAULT_RECIPE), null);
  assert.deepEqual(adjustColor([0.3, 0.3, 0.3], NEUTRAL_COLOR_ADJUSTMENTS), [0.3, 0.3, 0.3]);
  const lighter = colorGradeFromRecipe({ ...DEFAULT_RECIPE, gradeGlobalLum: 50 });
  assert.ok(gradeLinearSrgb([0.2, 0.2, 0.2], lighter)[0] > 0.2);
});

test('grading stays out of the LookTable and is the last step of the preview and the RAW render', async () => {
  const [hues, sats, vals] = [12, 4, 6];
  const data = new Float32Array(hues * sats * vals * 3);
  for (let index = 0; index < data.length; index += 3) data.set([0, 1, 1], index);
  const table = { hueDivisions: hues, satDivisions: sats, valDivisions: vals, data, srgbEncoded: true };
  const grade = colorGradeFromRecipe({ ...DEFAULT_RECIPE, gradeHighlightHue: 63, gradeHighlightSat: 80 });
  // An HSV LookTable cannot tint neutrals and wraps hue between cells, so the grade must not go there.
  assert.equal(composeLookTable(table, adjust({})), table);
  const profile = { baselineExposureOffset: 0, lookTable: null, toneCurve: null };
  const size = 9;
  const plain = buildPreviewLut(profile, size);
  const lut = buildPreviewLut(profile, size, { grade });
  const white = ((size - 1) * size * size + (size - 1) * size + (size - 1)) * 4;
  const grey = Math.round((size - 1) * 0.8);
  const light = ((grey * size + grey) * size + grey) * 4;
  assert.deepEqual([...plain.subarray(white, white + 3)], [255, 255, 255]);
  assert.ok(lut[light] > lut[light + 2] + 5, `light grey turns warm: ${[...lut.subarray(light, light + 3)]}`);
  assert.equal(lut[0] + lut[1] + lut[2], 0);

  const cube = colorGradeCube(grade, 5).trim().split('\n');
  assert.equal(cube[1], 'LUT_3D_SIZE 5');
  assert.equal(cube.length, 4 + 125);
  assert.equal(cube[4], '0.000000 0.000000 0.000000');

  const directory = await mkdtemp(path.join(os.tmpdir(), 'lr-film-grade-jpeg-'));
  const jpeg = path.join(directory, 'render.jpg');
  await writeFile(jpeg, 'raw');
  const calls = [];
  const runner = async (executable, args, options) => {
    calls.push({ executable, args, options });
    const filter = args[args.indexOf('-vf') + 1];
    const cubeName = /^lut3d=file=([^:]+):interp=tetrahedral$/u.exec(filter)[1];
    assert.match(await readFile(path.join(options.cwd, cubeName), 'utf8'), /LUT_3D_SIZE 33/u);
    await writeFile(args.at(-1), 'graded');
  };
  assert.equal(await gradeJpeg(jpeg, DEFAULT_RECIPE, { ffmpegPath: 'ffmpeg', runner }), false);
  assert.equal(calls.length, 0);
  assert.equal(await gradeJpeg(jpeg, { ...DEFAULT_RECIPE, gradeHighlightSat: 30 }, { ffmpegPath: 'ffmpeg', runner }), true);
  assert.equal(await readFile(jpeg, 'utf8'), 'graded');
  assert.deepEqual(await readdir(directory), ['render.jpg']);
});

test('recipes store, validate and exchange Color Grading through Lightroom XMP', async () => {
  const base = { profile: 'IN', exposure: 0, contrast: 0, saturation: 0 };
  assert.throws(() => normalizeRecipe({ ...base, gradeShadowHue: 361 }), /gradeShadowHue/u);
  assert.throws(() => normalizeRecipe({ ...base, gradeHighlightSat: -1 }), /gradeHighlightSat/u);
  const graded = { ...base, gradeShadowHue: 181, gradeShadowSat: 13, gradeMidtoneHue: 204, gradeMidtoneSat: 23,
    gradeHighlightHue: 63, gradeHighlightSat: 32, gradeBlending: 70, gradeBalance: -10 };
  const store = new RecipeStore(path.join(await mkdtemp(path.join(os.tmpdir(), 'lr-film-grade-')), 'recipes.sqlite'));
  store.save('photo-grade', graded, 0);
  const saved = store.get('photo-grade');
  assert.deepEqual([saved.gradeShadowHue, saved.gradeMidtoneSat, saved.gradeHighlightHue, saved.gradeBlending, saved.gradeBalance],
    [181, 23, 63, 70, -10]);
  assert.equal(store.rollback('photo-grade', 0, 1).gradeHighlightSat, 0);
  store.close();

  const attributes = recipeXmpAttributes(normalizeRecipe(graded));
  assert.equal(attributes['crs:SplitToningShadowHue'], '181');
  assert.equal(attributes['crs:ColorGradeMidtoneSat'], '23');
  assert.equal(attributes['crs:SplitToningHighlightSaturation'], '32');
  const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
     crs:SplitToningHighlightHue="63" crs:SplitToningHighlightSaturation="32" crs:ColorGradeMidtoneHue="204"
     crs:ColorGradeMidtoneSat="23" crs:SplitToningBalance="-10"/></rdf:RDF></x:xmpmeta>`;
  const { recipe } = recipeFromXmp(xmp);
  assert.deepEqual([recipe.gradeHighlightHue, recipe.gradeHighlightSat, recipe.gradeMidtoneHue, recipe.gradeBalance, recipe.gradeBlending],
    [63, 32, 204, -10, 50]);
});

test('zone Luminance follows Lightroom: Shadows lifts the darkest tones most, Highlights the brightest', () => {
  const lift = (field, value, grey) => {
    const grade = colorGradeFromRecipe({ ...DEFAULT_RECIPE, [field]: value });
    return gradeLinearSrgb([grey, grey, grey], grade)[0] - grey;
  };
  assert.ok(lift('gradeShadowLum', 50, 0.01) > lift('gradeShadowLum', 50, 0.4));
  assert.ok(lift('gradeHighlightLum', 50, 0.7) > lift('gradeHighlightLum', 50, 0.05));
  assert.ok(lift('gradeHighlightLum', -50, 0.7) < 0);
  assert.ok(lift('gradeGlobalLum', 50, 0.2) > 0 && lift('gradeGlobalLum', -50, 0.2) < 0);
  assert.deepEqual(gradeLinearSrgb([0, 0, 0], colorGradeFromRecipe({ ...DEFAULT_RECIPE, gradeShadowLum: 100 })), [0, 0, 0]);
});
