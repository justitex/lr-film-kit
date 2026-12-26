import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CALIBRATION_VARIANTS, calibrationVariant, parseVariantFileName, selectVariants, variantRecipe, variantXmp,
} from '../src/calibration-variants.js';
import { colorBand, compareGrids, deltaE2000, gridFromRgb48, linearSrgbToLab } from '../src/color-compare.js';
import { recipesEquivalent } from '../src/recipes.js';
import { descriptionAttributes, recipeFromXmp } from '../src/xmp-recipes.js';

test('calibration variants change one control each and round-trip through XMP import', () => {
  assert.equal(CALIBRATION_VARIANTS.length, 116);
  assert.equal(new Set(CALIBRATION_VARIANTS.map((variant) => variant.id)).size, 116);
  for (const variant of CALIBRATION_VARIANTS) {
    const expected = variantRecipe(variant, 'FL3');
    const { recipe, source } = recipeFromXmp(variantXmp(variant, { profile: 'FL3' }));
    assert.equal(source, 'crs', variant.id);
    assert.ok(recipesEquivalent(recipe, expected), variant.id);
  }
  const orange = variantRecipe(calibrationVariant('hsl-orange-sat+100'));
  assert.deepEqual(orange.hslSaturation, [0, 100, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(orange.hslHue, [0, 0, 0, 0, 0, 0, 0, 0]);
  const shadows = variantRecipe(calibrationVariant('shadows+100'));
  assert.deepEqual([shadows.shadows, shadows.highlights, shadows.exposure], [100, 0, 0]);
  assert.equal(variantRecipe(calibrationVariant('exposure-2')).exposure, -2);
  assert.equal(selectVariants(['tone']).length, 27); // base + 26
  assert.equal(selectVariants(['tone', 'global', 'grade']).length, 48);
  assert.equal(selectVariants(['vibrance-fine', 'grade-extra']).length, 15);
  assert.equal(variantRecipe(calibrationVariant('grade-highlight-lum-50')).gradeHighlightLum, -50);
  assert.equal(variantRecipe(calibrationVariant('vibrance-10')).vibrance, -10);
  const split = variantRecipe(calibrationVariant('grade-split-blend0-bal0'));
  assert.deepEqual([split.gradeShadowHue, split.gradeHighlightSat, split.gradeBlending], [220, 50, 0]);
  const warm = variantRecipe(calibrationVariant('wb-t5500-tint-30'));
  assert.deepEqual([warm.whiteBalance, warm.temperature, warm.tint], ['custom', 5500, -30]);
});

test('preset XMP carries Lightroom preset fields and neutral detail settings', () => {
  const xmp = variantXmp(calibrationVariant('vibrance+50'), {
    profile: 'FL2', preset: { name: 'vibrance+50', group: 'LR film 校準 5' },
  });
  const attributes = descriptionAttributes(xmp);
  assert.equal(attributes['crs:PresetType'], 'Normal');
  assert.match(attributes['crs:UUID'], /^[0-9A-F]{32}$/u);
  assert.equal(attributes['crs:CameraProfile'], 'Camera FL2');
  assert.equal(attributes['crs:Vibrance'], '50');
  for (const name of ['crs:Sharpness', 'crs:ColorNoiseReduction', 'crs:LensProfileEnable', 'crs:Clarity2012']) {
    assert.equal(attributes[name], '0', name);
  }
  assert.equal(attributes['lrfilm:Recipe'], undefined);
  assert.match(xmp, /<rdf:li xml:lang="x-default">LR film 校準 5<\/rdf:li>/u);
  assert.doesNotMatch(variantXmp(calibrationVariant('base')), /PresetType/u);
});

test('variant file names and group selection', () => {
  assert.deepEqual(parseVariantFileName('DSC03180__hsl-red-sat+100.tif'), { stem: 'DSC03180', variant: 'hsl-red-sat+100' });
  assert.deepEqual(parseVariantFileName('A__B__base.TIF'), { stem: 'A__B', variant: 'base' });
  assert.equal(parseVariantFileName('DSC03180.tif'), null);
  assert.equal(parseVariantFileName('DSC03180__unknown.tif'), null);
  const wb = selectVariants(['wb']);
  assert.deepEqual(wb.map((variant) => variant.id), [
    'base', 'wb-t3000', 'wb-t4000', 'wb-t5500', 'wb-t7500', 'wb-t5500-tint-30', 'wb-t5500-tint+30',
  ]);
  assert.throws(() => selectVariants(['curves']), /Unknown calibration group/u);
});

test('CIEDE2000 matches the Sharma reference pairs', () => {
  const pairs = [
    [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
    [[50, 0, 0], [50, -1, 2], 2.3669],
    [[50, 2.5, 0], [73, 25, -18], 27.1492],
    [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
    [[50, 2.5, 0], [50, 0, -2.5], 4.3065],
  ];
  for (const [left, right, expected] of pairs) {
    assert.ok(Math.abs(deltaE2000(left, right) - expected) < 1e-4, `${left} ${right}`);
  }
  const white = linearSrgbToLab([1, 1, 1]);
  assert.ok(Math.abs(white[0] - 100) < 1e-3 && Math.abs(white[1]) < 1e-2 && Math.abs(white[2]) < 1e-2);
});

function grid(colors) {
  return {
    cols: colors.length, rows: 1,
    cells: Float64Array.from(colors.flat()),
    clipped: new Uint8Array(colors.length),
  };
}

test('compareGrids reports error, band direction and effect strength', () => {
  const grey = [0.2, 0.2, 0.2];
  const green = [0.1, 0.3, 0.1];
  assert.equal(colorBand(grey), -1);
  assert.equal(colorBand(green), 3);
  const same = compareGrids(grid([grey, green]), grid([grey, green]));
  assert.equal(same.deltaE, 0);
  assert.equal(same.effect, null);

  // Lightroom desaturates green fully; LR film only halfway.
  const lightroomBase = grid([grey, green]);
  const oursBase = grid([grey, green]);
  const lightroom = grid([grey, [0.2, 0.2, 0.2]]);
  const ours = grid([grey, [0.15, 0.25, 0.15]]);
  const result = compareGrids(lightroom, ours, { lightroomBase, oursBase, targetBand: 3 });
  assert.ok(result.deltaE > 0);
  const band = result.bands.find((entry) => entry.band === 'green');
  assert.equal(band.cells, 1);
  assert.ok(band.dC > 0, 'LR film keeps more chroma than Lightroom');
  assert.equal(result.effect.targetCells, 1);
  assert.ok(result.effect.targetRatio > 0.3 && result.effect.targetRatio < 0.8, String(result.effect.targetRatio));

  const clipped = grid([grey, green]);
  clipped.clipped[1] = 1;
  assert.equal(compareGrids(clipped, grid([grey, green])).clipped, 1);
});

test('gridFromRgb48 averages 4×4 blocks in linear light', () => {
  const buffer = Buffer.alloc(4 * 4 * 6);
  for (let pixel = 0; pixel < 16; pixel += 1) {
    const value = pixel % 2 ? 65535 : 0;
    for (let channel = 0; channel < 3; channel += 1) buffer.writeUInt16LE(value, (pixel * 3 + channel) * 2);
  }
  const result = gridFromRgb48(buffer, { cols: 1, rows: 1 });
  assert.ok(Math.abs(result.cells[0] - 0.5) < 1e-9);
  assert.equal(result.clipped[0], 1);
});
