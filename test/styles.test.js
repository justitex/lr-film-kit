import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  applyStyleToRecipe, describeStyleSettings, normalizeStyleSettings, styleLookFields, styleSettingsFromRecipe,
} from '../public/style-merge.js';
import { DEFAULT_RECIPE, normalizeRecipe } from '../src/recipes.js';
import { StyleNotFoundError, StyleStore, styleFromXmp } from '../src/styles.js';
import { recipeXmpAttributes } from '../src/xmp-recipes.js';

const filmLabXmp = await readFile(new URL('./fixtures/film-lab-preset.xmp', import.meta.url), 'utf8');

const editedPhoto = Object.freeze({
  ...DEFAULT_RECIPE,
  profile: 'IN', exposure: 1, toneContrast: 5, sharpen: true, skinSmoothing: 40,
  lensCorrection: true, lensDistortion: true, cropEnabled: true, cropAspect: '5:4',
  cropLeft: 0.1, cropTop: 0.1, cropRight: 0.9, cropBottom: 0.9, straighten: 2,
  hslHue: [1, 2, 3, 4, 5, 6, 7, 8],
});

function xmpWith(attributes) {
  const body = Object.entries(attributes).map(([key, value]) => `${key}="${value}"`).join('\n   ');
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
   ${body}/></rdf:RDF></x:xmpmeta>`;
}

test('reads a Film Lab preset as a partial style', () => {
  const { settings, ignored, presetName } = styleFromXmp(filmLabXmp);
  assert.deepEqual(settings, {
    exposure: 0.45, toneContrast: -17, highlights: -60, shadows: 46, whites: 54, blacks: 57,
    hslHue: [-17, null, null, null, null, -27, null, null],
    hslSaturation: [-15, null, null, null, null, -10, null, null],
    hslLuminance: [0, null, null, null, null, -1, null, null],
  });
  assert.deepEqual(ignored, []);
  assert.match(presetName, /^Film Lab 8a6d3d93740e/u);
  assert.deepEqual(describeStyleSettings(settings),
    ['曝光度', '對比', '亮部', '陰影', '白色', '黑色', 'HSL 色相', 'HSL 飽和度', 'HSL 明亮度']);
});

test('applying a style keeps crop, lens, detail, profile and untouched HSL bands', () => {
  const { settings } = styleFromXmp(filmLabXmp);
  const next = normalizeRecipe(applyStyleToRecipe(editedPhoto, settings));
  assert.equal(next.exposure, 0.45);
  assert.equal(next.highlights, -60);
  assert.equal(next.profile, 'IN');
  assert.equal(next.sharpen, true);
  assert.equal(next.skinSmoothing, 40);
  assert.equal(next.lensDistortion, true);
  assert.equal(next.cropEnabled, true);
  assert.equal(next.cropLeft, 0.1);
  assert.equal(next.straighten, 2);
  assert.deepEqual(next.hslHue, [-17, 2, 3, 4, 5, -27, 7, 8]);
  assert.deepEqual(next.hslLuminance, [0, 0, 0, 0, 0, -1, 0, 0]);
  // The input recipe is not mutated.
  assert.deepEqual(editedPhoto.hslHue, [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('restoring the pre-style look undoes a style but keeps crop, lens and detail', () => {
  const { settings } = styleFromXmp(filmLabXmp);
  const baseline = styleLookFields(editedPhoto);
  assert.equal(baseline.cropLeft, undefined);
  assert.equal(baseline.sharpen, undefined);
  const styled = applyStyleToRecipe(editedPhoto, settings);
  // Later non-look edits in the draft survive "no style".
  const restored = normalizeRecipe({ ...styled, cropLeft: 0.2, ...baseline });
  assert.equal(restored.cropLeft, 0.2);
  assert.equal(restored.exposure, normalizeRecipe(editedPhoto).exposure);
  assert.equal(restored.profile, normalizeRecipe(editedPhoto).profile);
  assert.deepEqual(restored.hslHue, [1, 2, 3, 4, 5, 6, 7, 8]);
  // The snapshot does not share arrays with the recipe.
  baseline.hslHue[0] = 99;
  assert.equal(editedPhoto.hslHue[0], 1);
});

test('reports Lightroom look settings LR film cannot render instead of dropping them silently', () => {
  const { settings, ignored } = styleFromXmp(xmpWith({
    'crs:Name': 'Teal', 'crs:CameraProfile': 'Adobe Color', 'crs:Contrast2012': '+10',
    'crs:Clarity2012': '-10', 'crs:Dehaze': '0', 'crs:SplitToningHighlightHue': '63',
    'crs:WhiteBalance': 'Custom', 'crs:Temperature': '5200', 'crs:Tint': '+8',
  }));
  // Color Grading is a supported look setting now; Clarity is not.
  assert.deepEqual(settings, {
    toneContrast: 10, gradeHighlightHue: 63, whiteBalance: 'custom', temperature: 5200, tint: 8,
  });
  assert.deepEqual(ignored, ['CameraProfile=Adobe Color', 'Clarity2012=-10']);
});

test('keeps the Adobe Camera Matching profile and reads exact LR film recipes', () => {
  assert.equal(styleFromXmp(xmpWith({ 'crs:CameraProfile': 'Camera FL3', 'crs:Saturation': '-8' })).settings.profile, 'FL3');
  const attributes = recipeXmpAttributes({ ...DEFAULT_RECIPE, profile: 'NT', vibrance: 12 });
  const escaped = attributes['lrfilm:Recipe'].replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  const { settings } = styleFromXmp(xmpWith({ 'lrfilm:Recipe': escaped }));
  assert.equal(settings.profile, 'NT');
  assert.equal(settings.vibrance, 12);
  assert.deepEqual(settings.hslHue, [0, 0, 0, 0, 0, 0, 0, 0]);
});

test('rejects XMP without usable look settings and already-applied pixels', () => {
  assert.throws(() => styleFromXmp(xmpWith({ 'crs:Clarity2012': '+20' })), RangeError);
  assert.throws(() => styleFromXmp(xmpWith({ 'crs:AlreadyApplied': 'True', 'crs:Contrast2012': '5' })), RangeError);
  assert.throws(() => styleFromXmp(''), TypeError);
});

test('validates style settings strictly', () => {
  assert.throws(() => normalizeStyleSettings({}), /at least one/u);
  assert.throws(() => normalizeStyleSettings({ cropLeft: 0.2 }), /Unsupported style field/u);
  assert.throws(() => normalizeStyleSettings({ exposure: 9 }), /exposure/u);
  assert.throws(() => normalizeStyleSettings({ temperature: 5000 }), /whiteBalance/u);
  assert.throws(() => normalizeStyleSettings({ hslHue: [1, 2] }), /8 values/u);
  assert.throws(() => normalizeStyleSettings({ profile: 'Adobe Color' }), /profile/u);
  // An HSL array of only nulls changes nothing and is dropped.
  assert.deepEqual(normalizeStyleSettings({ vibrance: 5, hslHue: new Array(8).fill(null) }), { vibrance: 5 });
});

test('captures the full look of an edited photo without crop or detail settings', () => {
  const settings = styleSettingsFromRecipe({ ...editedPhoto, whiteBalance: 'custom', temperature: 6100, tint: -4 });
  assert.equal(settings.profile, 'IN');
  assert.equal(settings.temperature, 6100);
  assert.equal(settings.cropLeft, undefined);
  assert.equal(settings.sharpen, undefined);
  assert.deepEqual(settings.hslHue, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(styleSettingsFromRecipe(editedPhoto, { includeProfile: false }).profile, undefined);
});

test('stores, renames and deletes styles', () => {
  const store = new StyleStore();
  const style = store.create({
    name: '  Frieren   look ',
    settings: { exposure: 0.45 },
    source: { kind: 'film-lab', jobId: '8a6d3d93740e', url: 'https://www.facebook.com/share/r/x/', extra: 'dropped' },
  });
  assert.equal(style.name, 'Frieren look');
  assert.deepEqual(style.source, { kind: 'film-lab', url: 'https://www.facebook.com/share/r/x/', jobId: '8a6d3d93740e' });
  assert.equal(store.list().length, 1);
  assert.equal(store.rename(style.id, 'Frieren').name, 'Frieren');
  assert.throws(() => store.rename(style.id, '   '), /name is required/u);
  assert.throws(() => store.create({ name: 'x', settings: { exposure: 0 }, source: { kind: 'web' } }), /Unsupported style source/u);
  store.delete(style.id);
  assert.equal(store.get(style.id), null);
  assert.throws(() => store.delete(style.id), StyleNotFoundError);
  assert.equal(store.get('../../etc'), null);
  store.close();
});

test('exports a style as a partial XMP preset that imports back losslessly', async () => {
  const { styleToXmp, styleFromXmp: parse } = await import('../src/styles.js');
  const style = {
    id: 'abcdef0123456789',
    name: '暖膚 & "青影" <A7CR>',
    settings: {
      profile: 'FL3', exposure: 0.35, shadows: 20, whiteBalance: 'custom', temperature: 5400, tint: 8,
      hslHue: [null, -6, null, null, null, 4, null, null], gradeShadowHue: 200, gradeShadowSat: 12,
    },
  };
  const xmp = styleToXmp(style);
  assert.match(xmp, /crs:CameraProfile="Camera FL3"/u);
  assert.match(xmp, /crs:Exposure2012="\+0\.35"/u);
  assert.match(xmp, /crs:HueAdjustmentOrange="-6"/u);
  assert.match(xmp, /<rdf:li xml:lang="x-default">暖膚 &amp; &quot;青影&quot; &lt;A7CR&gt;<\/rdf:li>/u);
  assert.doesNotMatch(xmp, /crs:Contrast2012|crs:HueAdjustmentRed|crs:Sharpness|crs:HasCrop/u, 'only carried settings are written');
  const parsed = parse(xmp);
  assert.deepEqual(parsed.settings, style.settings);
  assert.equal(parsed.presetName, style.name);
  assert.deepEqual(parsed.ignored, []);

  // Without the lrfilm:Style payload (e.g. edited in Lightroom) the crs: fields alone still describe the same look.
  const plain = parse(xmp.replace(/\s+lrfilm:Style="[^"]*"/u, ''));
  assert.deepEqual(plain.settings, style.settings);
  assert.deepEqual(plain.ignored, []);
});
