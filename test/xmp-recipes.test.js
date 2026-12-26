import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { markerXmp, mergePortableXmp } from '../src/portability.js';
import { DEFAULT_RECIPE, normalizeRecipe } from '../src/recipes.js';
import {
  descriptionAttributes, previewRecipeImport, recipeFromXmp, recipeXmpAttributes,
} from '../src/xmp-recipes.js';

// Real Lightroom sidecars kept next to the local sample RAW; not part of the repo.
const samples = { skip: existsSync('LR-film-handoff/samples/01-DSC03180.xmp') && existsSync('LR-film-handoff/samples/01-DSC03180-2.xmp')
  ? false : 'local Lightroom sample sidecars not present' };

const asset = Object.freeze({
  id: 'media-raw-xmp-1', name: 'DSC0001.ARW', stem: 'DSC0001', format: 'ARW',
  mediaType: 'raw', relativePath: 'event/DSC0001.ARW',
});

const edited = Object.freeze({
  ...DEFAULT_RECIPE,
  profile: 'IN', exposure: 1.25, toneContrast: 14, highlights: -35, shadows: 42,
  whites: 8, blacks: -12, saturation: 7, vibrance: 18, sharpen: true,
  noiseLuminance: 30, noiseDetail: 55, noiseColor: 25,
  skinSmoothing: 45, skinSmoothingAreas: ['face', 'arms', 'torso'],
  lensDistortion: true, lensVignette: true, lensChromaticAberration: true,
  lensCorrection: true, whiteBalance: 'custom', temperature: 5950, tint: 26,
  hslHue: [1, 2, 3, 4, 5, 6, 7, 8],
  hslSaturation: [-1, -2, -3, -4, -5, -6, -7, -8],
  hslLuminance: [8, 7, 6, 5, 4, 3, 2, 1],
});

test('writes Lightroom Camera Raw attributes and exact LR film recipe JSON', () => {
  const attributes = recipeXmpAttributes(edited);
  assert.equal(attributes['crs:CameraProfile'], 'Camera IN');
  assert.equal(attributes['crs:Exposure2012'], '1.25');
  assert.equal(attributes['crs:WhiteBalance'], 'Custom');
  assert.equal(attributes['crs:Temperature'], '5950');
  assert.equal(attributes['crs:HueAdjustmentAqua'], '5');
  assert.equal(attributes['crs:ColorNoiseReduction'], '25');
  assert.equal(attributes['crs:LensProfileEnable'], '1');
  assert.equal(attributes['crs:AutoLateralCA'], '1');
  const xmp = markerXmp(asset, { rating: 5, flag: 'pick', color: 'blue' }, {
    generatedAt: '2026-10-15T00:00:00.000Z', recipe: edited,
  });
  const parsed = recipeFromXmp(xmp);
  assert.equal(parsed.source, 'lrfilm');
  assert.deepEqual(parsed.warnings, []);
  assert.deepEqual(parsed.recipe, normalizeRecipe(edited));
});

test('reads the provided Lightroom sidecars without treating applied pixels as editable settings', samples, async () => {
  const [cameraIn, cameraFl3] = await Promise.all([
    readFile('LR-film-handoff/samples/01-DSC03180.xmp', 'utf8'),
    readFile('LR-film-handoff/samples/01-DSC03180-2.xmp', 'utf8'),
  ]);
  const first = recipeFromXmp(cameraIn);
  const second = recipeFromXmp(cameraFl3);
  assert.equal(first.source, 'crs');
  assert.equal(first.recipe.profile, 'IN');
  assert.equal(second.recipe.profile, 'FL3');
  assert.equal(first.recipe.noiseColor, 25);
  assert.equal(first.recipe.sharpen, true);
  assert.deepEqual(first.warnings, []);
  const alreadyApplied = recipeFromXmp(cameraIn.replace('crs:AlreadyApplied="False"', 'crs:AlreadyApplied="True"'));
  assert.equal(alreadyApplied.recipe, null);
  assert.equal(alreadyApplied.source, 'already-applied');
});

test('merges owned settings while preserving Lightroom history, masks, and unknown fields', samples, async () => {
  const existing = await readFile('LR-film-handoff/samples/01-DSC03180.xmp', 'utf8');
  const generated = markerXmp(asset, { rating: 2, flag: 'reject', color: 'red' }, {
    generatedAt: '2026-10-15T00:00:00.000Z', recipe: edited,
  });
  const merged = mergePortableXmp(existing, generated);
  const attributes = descriptionAttributes(merged);
  assert.equal(attributes['xmp:Rating'], '2');
  assert.equal(attributes['crs:Exposure2012'], '1.25');
  assert.equal(attributes['crs:CameraProfile'], 'Camera IN');
  assert.equal(attributes['exif:ExposureTime'], '1/250');
  assert.match(merged, /<xmpMM:History>/u);
  assert.match(merged, /<crs:MaskGroupBasedCorrections>/u);
  assert.equal((merged.match(/crs:Exposure2012=/gu) ?? []).length, 1);
  assert.deepEqual(recipeFromXmp(merged).recipe, normalizeRecipe(edited));
});

test('keeps unvalidated crop coordinates only in exact LR film JSON', () => {
  const cropped = { ...edited, cropEnabled: true, cropLeft: 0.1, cropTop: 0.2,
    cropRight: 0.8, cropBottom: 0.9, straighten: 3.2 };
  const attributes = recipeXmpAttributes(cropped);
  assert.equal(attributes['crs:HasCrop'], undefined);
  assert.equal(attributes['lrfilm:CropInterop'], 'pending-lightroom-sample-validation');
  assert.equal(recipeFromXmp(markerXmp(asset, {}, { recipe: cropped })).recipe.straighten, 3.2);
});

test('marker-only handoff preserves existing develop attributes, history and masks', samples, async () => {
  const existing = await readFile('LR-film-handoff/samples/01-DSC03180.xmp', 'utf8');
  const merged = mergePortableXmp(existing, markerXmp(asset, {
    rating: 5, flag: 'reject', color: 'purple',
  }));
  const before = descriptionAttributes(existing);
  const after = descriptionAttributes(merged);
  for (const [name, value] of Object.entries(before)) {
    if (name.startsWith('crs:')) assert.equal(after[name], value, name);
  }
  assert.equal(after['xmp:Rating'], '5');
  assert.equal(after['xmpDM:pick'], '-1');
  assert.equal(after['xmp:Label'], 'Purple');
  assert.match(merged, /<xmpMM:History>/u);
  assert.match(merged, /<crs:MaskGroupBasedCorrections>/u);
});

test('marker-only handoff keeps an existing exact LR film recipe and crop warning', () => {
  const existing = markerXmp(asset, { flag: 'pick' }, {
    recipe: { ...edited, cropEnabled: true, straighten: 3.2 },
  });
  const merged = mergePortableXmp(existing, markerXmp(asset, { flag: 'none', rating: 0 }));
  const before = descriptionAttributes(existing);
  const after = descriptionAttributes(merged);
  assert.equal(after['lrfilm:Recipe'], before['lrfilm:Recipe']);
  assert.equal(after['lrfilm:CropInterop'], before['lrfilm:CropInterop']);
  assert.equal(after['xmpDM:pick'], '0');
  assert.equal(after['xmpDM:good'], undefined);
});

test('previews XMP recipe differences before any caller persists them', samples, async () => {
  const xmp = await readFile('LR-film-handoff/samples/01-DSC03180-2.xmp', 'utf8');
  const preview = previewRecipeImport(DEFAULT_RECIPE, xmp);
  assert.equal(preview.source, 'crs');
  assert.equal(preview.recipe.profile, 'FL3');
  assert.ok(preview.changes.some(({ field }) => field === 'noiseColor'));
  assert.ok(preview.changes.every(({ field }) => Object.hasOwn(DEFAULT_RECIPE, field)));
});

test('rejects already-applied and oversized XMP imports', samples, async () => {
  const xmp = await readFile('LR-film-handoff/samples/01-DSC03180.xmp', 'utf8');
  assert.throws(
    () => previewRecipeImport(DEFAULT_RECIPE, xmp.replace('crs:AlreadyApplied="False"', 'crs:AlreadyApplied="True"')),
    /already applied/u,
  );
  assert.throws(() => previewRecipeImport(DEFAULT_RECIPE, 'x'.repeat((16 * 1024 * 1024) + 1)), /16 MiB/u);
});
