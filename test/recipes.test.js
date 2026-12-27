import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  DEFAULT_RECIPE, RecipeConflictError, RecipeStore, asShotProfile, normalizeRecipe, recipeHasEdits,
} from '../src/recipes.js';

// Color Grading defaults: wheels off, Blending 50, Balance 0.
const NEUTRAL_GRADE = Object.freeze({
  gradeShadowHue: 0, gradeShadowSat: 0, gradeShadowLum: 0,
  gradeMidtoneHue: 0, gradeMidtoneSat: 0, gradeMidtoneLum: 0,
  gradeHighlightHue: 0, gradeHighlightSat: 0, gradeHighlightLum: 0,
  gradeGlobalHue: 0, gradeGlobalSat: 0, gradeGlobalLum: 0,
  gradeBlending: 50, gradeBalance: 0,
});

test('validates the bounded recipe contract', () => {
  assert.deepEqual(normalizeRecipe({ profile: 'FL2', exposure: '1.25', contrast: -20, saturation: 8 }), {
    profile: 'FL2', exposure: 1.25, brightness: 0, contrast: -20,
    highlightCompression: 0, shadowCompression: 0, black: 0, saturation: 8,
    denoise: 'off', sharpen: false, skinSmoothing: 0, skinSmoothingAreas: ['face'], lensCorrection: false,
    lensDistortion: false, lensVignette: false, lensChromaticAberration: false,
    coarseRotation: 0, straighten: 0,
    cropEnabled: false, cropAspect: 'original', cropScale: 1,
    cropCenterX: 0.5, cropCenterY: 0.5,
    cropLeft: null, cropTop: null, cropRight: null, cropBottom: null,
      noiseLuminance: 0, noiseDetail: 50, noiseColor: 0,
      toneContrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
      whiteBalance: 'asShot', temperature: null, tint: null, vibrance: 0,
      hslHue: [0, 0, 0, 0, 0, 0, 0, 0], hslSaturation: [0, 0, 0, 0, 0, 0, 0, 0], hslLuminance: [0, 0, 0, 0, 0, 0, 0, 0], ...NEUTRAL_GRADE, masks: [],
  });
  for (const profile of ['ST', 'PT', 'NT', 'VV', 'VV2', 'FL', 'FL2', 'FL3', 'SH', 'IN', 'BW']) {
    assert.equal(normalizeRecipe({ profile, exposure: 0, contrast: 0, saturation: 0 }).profile, profile);
  }
  assert.deepEqual(
    normalizeRecipe({
      profile: 'FL3', exposure: 0, contrast: 0, saturation: 0,
      lensDistortion: true, lensVignette: false, lensChromaticAberration: true,
    }),
    {
      profile: 'FL3', exposure: 0, brightness: 0, contrast: 0,
      highlightCompression: 0, shadowCompression: 0, black: 0, saturation: 0,
      denoise: 'off', sharpen: false, skinSmoothing: 0, skinSmoothingAreas: ['face'], lensCorrection: true,
      lensDistortion: true, lensVignette: false, lensChromaticAberration: true,
      coarseRotation: 0, straighten: 0,
      cropEnabled: false, cropAspect: 'original', cropScale: 1,
      cropCenterX: 0.5, cropCenterY: 0.5,
      cropLeft: null, cropTop: null, cropRight: null, cropBottom: null,
      noiseLuminance: 0, noiseDetail: 50, noiseColor: 0,
      toneContrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
      whiteBalance: 'asShot', temperature: null, tint: null, vibrance: 0,
      hslHue: [0, 0, 0, 0, 0, 0, 0, 0], hslSaturation: [0, 0, 0, 0, 0, 0, 0, 0], hslLuminance: [0, 0, 0, 0, 0, 0, 0, 0], ...NEUTRAL_GRADE, masks: [],
    },
  );
  assert.throws(() => normalizeRecipe({ profile: 'other', exposure: 0, contrast: 0, saturation: 0 }));
  assert.throws(() => normalizeRecipe({ profile: 'FL3', exposure: 6, contrast: 0, saturation: 0 }));
  assert.throws(() => normalizeRecipe({ profile: 'FL3', exposure: 0, contrast: 0, saturation: 0, denoise: 'extreme' }));
  assert.throws(() => normalizeRecipe({ profile: 'FL3', exposure: 0, contrast: 0, saturation: 0, coarseRotation: 45 }));
  assert.throws(() => normalizeRecipe({ profile: 'FL3', exposure: 0, contrast: 0, saturation: 0, cropScale: 5 }));
  assert.equal(normalizeRecipe({ profile: 'FL3', exposure: 0, contrast: 0, saturation: 0, skinSmoothing: 45 }).skinSmoothing, 45);
  assert.deepEqual(normalizeRecipe({
    profile: 'FL3', exposure: 0, contrast: 0, saturation: 0,
    skinSmoothingAreas: ['torso', 'face', 'arms'],
  }).skinSmoothingAreas, ['face', 'arms', 'torso']);
  assert.throws(() => normalizeRecipe({ profile: 'FL3', exposure: 0, contrast: 0, saturation: 0, skinSmoothing: 101 }));
  assert.throws(() => normalizeRecipe({
    profile: 'FL3', exposure: 0, contrast: 0, saturation: 0, skinSmoothingAreas: ['hands'],
  }));
});

test('validates the free crop rectangle and extended aspect presets', () => {
  const base = { profile: 'FL3', exposure: 0, contrast: 0, saturation: 0 };
  const recipe = normalizeRecipe({
    ...base, straighten: -30, cropEnabled: true, cropAspect: '5:4',
    cropLeft: 0.1, cropTop: 0.2, cropRight: 0.7, cropBottom: 0.9,
  });
  assert.deepEqual(
    [recipe.cropAspect, recipe.straighten, recipe.cropLeft, recipe.cropTop, recipe.cropRight, recipe.cropBottom],
    ['5:4', -30, 0.1, 0.2, 0.7, 0.9],
  );
  for (const cropAspect of ['free', 'custom', '16:10', '7:5']) {
    assert.equal(normalizeRecipe({ ...base, cropAspect }).cropAspect, cropAspect);
  }
  assert.throws(() => normalizeRecipe({ ...base, cropAspect: '2:1' }));
  assert.throws(() => normalizeRecipe({ ...base, cropLeft: 0.1, cropTop: 0.1, cropRight: 0.9 }));
  assert.throws(() => normalizeRecipe({ ...base, cropLeft: 0.5, cropTop: 0, cropRight: 0.5, cropBottom: 1 }));
  assert.throws(() => normalizeRecipe({ ...base, cropLeft: -0.1, cropTop: 0, cropRight: 1, cropBottom: 1 }));
});

test('stores crop rectangles and keeps first-generation crops readable', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-recipes-crop-'));
  const store = new RecipeStore(path.join(root, 'recipes.sqlite'));
  const base = { profile: 'FL3', exposure: 0, contrast: 0, saturation: 0 };
  store.save('legacy', { ...base, cropEnabled: true, cropAspect: '1:1', cropScale: 1.5 }, 0);
  const legacy = store.get('legacy');
  assert.equal(legacy.cropLeft, null);
  assert.equal(legacy.cropScale, 1.5);
  store.save('photo', {
    ...base, straighten: 2.5, cropEnabled: true, cropAspect: 'free',
    cropLeft: 0.125, cropTop: 0.25, cropRight: 0.875, cropBottom: 0.75,
  }, 0);
  const saved = store.get('photo');
  assert.deepEqual([saved.cropLeft, saved.cropTop, saved.cropRight, saved.cropBottom], [0.125, 0.25, 0.875, 0.75]);
  const rolledBack = store.rollback('photo', 0, 1);
  assert.deepEqual([rolledBack.cropLeft, rolledBack.cropRight, rolledBack.straighten], [0, 1, 0]);
  store.close();
});

test('persists recipe revisions and detects stale writes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-recipes-'));
  const databasePath = path.join(root, 'recipes.sqlite');
  let store = new RecipeStore(databasePath);

  assert.equal(store.get('photo-1').revision, 0);
  const first = store.save('photo-1', {
    profile: 'FL3', exposure: 0.5, contrast: 12, saturation: -4,
    skinSmoothing: 45, skinSmoothingAreas: ['face', 'arms', 'torso'],
  }, 0);
  assert.equal(first.revision, 1);
  assert.equal(first.skinSmoothing, 45);
  assert.deepEqual(first.skinSmoothingAreas, ['face', 'arms', 'torso']);
  assert.throws(() => store.save('photo-1', {
    profile: 'FL2', exposure: 0, contrast: 0, saturation: 0,
  }, 0), RecipeConflictError);
  store.close();

  store = new RecipeStore(databasePath);
  assert.deepEqual(store.get('photo-1'), first);
  assert.equal(store.get('photo-1').skinSmoothing, 45);
  assert.deepEqual(store.get('photo-1').skinSmoothingAreas, ['face', 'arms', 'torso']);
  store.close();
});

test('reads pre-024 leg masks as thighs + calves and stores the new areas', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-skin-areas-'));
  const databasePath = path.join(root, 'recipes.sqlite');
  let store = new RecipeStore(databasePath);
  const saved = store.save('photo-1', {
    profile: 'FL3', exposure: 0, contrast: 0, saturation: 0,
    skinSmoothing: 40, skinSmoothingAreas: ['face', 'hips', 'thighs'],
  }, 0);
  assert.deepEqual(saved.skinSmoothingAreas, ['face', 'hips', 'thighs']);
  store.close();

  // Simulate an old row: face (1) + legacy legs (4).
  const database = new DatabaseSync(databasePath);
  const table = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%skin_areas%'").get().name;
  database.prepare(`UPDATE ${table} SET skin_areas = 5`).run();
  database.close();

  store = new RecipeStore(databasePath);
  assert.deepEqual(store.get('photo-1').skinSmoothingAreas, ['face', 'thighs', 'calves']);
  store.close();
});

test('tracks effective edits independently from revision history', () => {
  const store = new RecipeStore();
  const cameraDefault = { ...DEFAULT_RECIPE, profile: 'IN', lensCorrection: true,
    lensDistortion: true, lensVignette: true, lensChromaticAberration: true };

  assert.equal(recipeHasEdits(cameraDefault, cameraDefault), false);
  const edited = store.save('photo-1', { ...cameraDefault, exposure: 0.5 }, 0, { defaultRecipe: cameraDefault });
  assert.equal(edited.isEdited, true);
  const reset = store.save('photo-1', cameraDefault, 1, { defaultRecipe: cameraDefault });
  assert.equal(reset.revision, 2);
  assert.equal(reset.isEdited, false);
  assert.deepEqual(store.latestEditStates(), [{
    photoId: 'photo-1', isEdited: false, updatedAt: reset.updatedAt,
  }]);
  assert.deepEqual(store.history('photo-1').map((recipe) => recipe.isEdited), [false, true]);
  store.close();
});

test('reconciles edit state for recipes created before semantic tracking', () => {
  const store = new RecipeStore();
  const cameraDefault = { ...DEFAULT_RECIPE, profile: 'IN', lensCorrection: true,
    lensDistortion: true, lensVignette: true, lensChromaticAberration: true };
  store.save('reset-photo', cameraDefault, 0);
  store.save('changed-photo', { ...cameraDefault, exposure: 0.5 }, 0);

  assert.equal(store.reconcileEditState('reset-photo', cameraDefault).isEdited, false);
  assert.equal(store.reconcileEditState('changed-photo', cameraDefault).isEdited, true);
  assert.deepEqual(store.latestEditStates().map(({ photoId, isEdited }) => ({ photoId, isEdited })), [
    { photoId: 'changed-photo', isEdited: true },
    { photoId: 'reset-photo', isEdited: false },
  ]);
  store.close();
});

test('rollback creates a new revision without deleting history', () => {
  const store = new RecipeStore();
  store.save('photo-1', { profile: 'FL2', exposure: 1, contrast: 2, saturation: 3 }, 0);
  store.save('photo-1', { profile: 'FL3', exposure: -1, contrast: -2, saturation: -3 }, 1);

  const restored = store.rollback('photo-1', 1, 2);
  assert.equal(restored.revision, 3);
  assert.deepEqual(
    { profile: restored.profile, exposure: restored.exposure, contrast: restored.contrast, saturation: restored.saturation },
    { profile: 'FL2', exposure: 1, contrast: 2, saturation: 3 },
  );
  assert.deepEqual(store.history('photo-1').map((item) => item.revision), [3, 2, 1]);
  store.close();
});

test('copies legacy grouped recipes to the migrated RAW media ID idempotently', () => {
  const store = new RecipeStore();
  store.save('legacy-group', { profile: 'FL3', exposure: 1, contrast: 2, saturation: 3 }, 0);
  const migration = [{ oldId: 'legacy-group', newId: 'raw-asset' }];
  assert.equal(store.migratePhotoIds(migration), 1);
  assert.equal(store.migratePhotoIds(migration), 0);
  assert.equal(store.get('raw-asset').revision, 1);
  assert.equal(store.get('raw-asset').exposure, 1);
  assert.equal(store.get('legacy-group').revision, 1);
  store.close();
});

test('migrates existing basic recipes with safe quality defaults', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-recipe-migration-'));
  const databasePath = path.join(root, 'recipes.sqlite');
  const legacy = new DatabaseSync(databasePath);
  legacy.exec(`
    CREATE TABLE recipe_revisions (
      photo_id TEXT NOT NULL, revision INTEGER NOT NULL, profile TEXT NOT NULL,
      exposure REAL NOT NULL, contrast REAL NOT NULL, saturation REAL NOT NULL,
      created_at TEXT NOT NULL, PRIMARY KEY (photo_id, revision)
    );
    INSERT INTO recipe_revisions VALUES ('photo-1', 1, 'FL3', 0.5, 4, -2, '2026-10-06T00:00:00.000Z');
  `);
  legacy.close();

  const store = new RecipeStore(databasePath);
  const migrated = store.get('photo-1');
  assert.equal(migrated.revision, 1);
  assert.equal(migrated.brightness, 0);
  assert.equal(migrated.denoise, 'off');
  assert.equal(migrated.sharpen, false);
  assert.equal(migrated.lensCorrection, false);
  assert.equal(migrated.lensDistortion, false);
  store.close();
});

test('rebuilds the legacy profile constraint and preserves old FL2 revisions', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-profile-constraint-'));
  const databasePath = path.join(root, 'recipes.sqlite');
  const legacy = new DatabaseSync(databasePath);
  legacy.exec(`
    CREATE TABLE recipe_revisions (
      photo_id TEXT NOT NULL, revision INTEGER NOT NULL,
      profile TEXT NOT NULL CHECK (profile IN ('FL2', 'FL3')),
      exposure REAL NOT NULL, brightness REAL NOT NULL DEFAULT 0,
      contrast REAL NOT NULL, highlight_compression REAL NOT NULL DEFAULT 0,
      shadow_compression REAL NOT NULL DEFAULT 0, black_level REAL NOT NULL DEFAULT 0,
      saturation REAL NOT NULL, denoise TEXT NOT NULL DEFAULT 'off',
      sharpen INTEGER NOT NULL DEFAULT 0, lens_correction INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, PRIMARY KEY (photo_id, revision)
    );
    INSERT INTO recipe_revisions VALUES
      ('photo-1', 1, 'FL2', 0, 0, 0, 0, 0, 0, 0, 'off', 0, 1, '2026-10-06T00:00:00.000Z');
  `);
  legacy.close();

  const store = new RecipeStore(databasePath);
  assert.equal(store.get('photo-1').profile, 'FL2');
  assert.equal(store.get('photo-1').lensCorrection, true);
  assert.equal(store.save('photo-2', { profile: 'BW', exposure: 0, contrast: 0, saturation: 0 }, 0).profile, 'BW');
  store.close();
});

test('maps the camera Creative Look to the matching profile', () => {
  assert.equal(asShotProfile({ CreativeStyle: 'IN' }), 'IN');
  assert.equal(asShotProfile({ CreativeStyle: 'fl3' }), 'FL3');
  assert.equal(asShotProfile({ CreativeStyle: 'Vivid' }), 'VV');
  assert.equal(asShotProfile({ CreativeStyle: 'B&W' }), 'BW');
  assert.equal(asShotProfile({ CreativeStyle: 'SE' }), null);
  assert.equal(asShotProfile({}), null);
});

test('validates and stores white balance, vibrance and HSL', async () => {
  const base = { profile: 'IN', exposure: 0, contrast: 0, saturation: 0 };
  assert.throws(() => normalizeRecipe({ ...base, whiteBalance: 'custom' }));
  assert.throws(() => normalizeRecipe({ ...base, whiteBalance: 'auto' }));
  assert.throws(() => normalizeRecipe({ ...base, hslHue: [1, 2, 3] }));
  assert.throws(() => normalizeRecipe({ ...base, hslLuminance: [0, 0, 0, 0, 0, 0, 0, 101] }));
  const asShot = normalizeRecipe({ ...base, temperature: 4000, tint: 5 });
  assert.equal(asShot.temperature, null);
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-recipes-color-'));
  const store = new RecipeStore(path.join(root, 'recipes.sqlite'));
  store.save('photo', {
    ...base, whiteBalance: 'custom', temperature: 4300, tint: -12, vibrance: 25,
    hslHue: [0, 10, 0, 0, 0, 0, 0, 0], hslSaturation: [0, 0, 0, 0, 0, -40, 0, 0], hslLuminance: [0, 0, 0, 0, 0, -30, 0, 0],
  }, 0);
  const saved = store.get('photo');
  assert.deepEqual(
    [saved.whiteBalance, saved.temperature, saved.tint, saved.vibrance, saved.hslHue[1], saved.hslSaturation[5], saved.hslLuminance[5]],
    ['custom', 4300, -12, 25, 10, -40, -30],
  );
  const reset = store.rollback('photo', 0, 1);
  assert.deepEqual([reset.whiteBalance, reset.temperature, reset.vibrance, reset.hslSaturation[5]], ['asShot', null, 0, 0]);
  store.close();
});

test('maps legacy denoise levels onto Lightroom-style noise sliders', async () => {
  const base = { profile: 'IN', exposure: 0, contrast: 0, saturation: 0 };
  assert.deepEqual(
    (({ noiseLuminance, noiseDetail, noiseColor }) => [noiseLuminance, noiseDetail, noiseColor])(normalizeRecipe({ ...base, denoise: 'high' })),
    [50, 50, 0],
  );
  assert.equal(normalizeRecipe({ ...base, denoise: 'auto', noiseLuminance: 10 }).noiseLuminance, 10);
  assert.throws(() => normalizeRecipe({ ...base, noiseColor: 101 }));
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-recipes-noise-'));
  const databasePath = path.join(root, 'recipes.sqlite');
  const store = new RecipeStore(databasePath);
  store.save('new', { ...base, noiseLuminance: 30, noiseDetail: 60, noiseColor: 25 }, 0);
  store.save('legacy', { ...base, denoise: 'auto' }, 0);
  store.close();
  // Rows written before the noise columns existed keep their legacy meaning.
  const raw = new DatabaseSync(databasePath);
  raw.exec("UPDATE recipe_revisions SET noise_luminance = NULL, noise_detail = NULL, noise_color = NULL WHERE photo_id = 'legacy'");
  raw.close();
  const reopened = new RecipeStore(databasePath);
  const fresh = reopened.get('new');
  assert.deepEqual([fresh.noiseLuminance, fresh.noiseDetail, fresh.noiseColor], [30, 60, 25]);
  const legacy = reopened.get('legacy');
  assert.deepEqual([legacy.noiseLuminance, legacy.noiseDetail, legacy.noiseColor], [25, 50, 0]);
  reopened.close();
});

test('stores Lightroom Basic-panel tone', async () => {
  const base = { profile: 'IN', exposure: 0, contrast: 0, saturation: 0 };
  assert.throws(() => normalizeRecipe({ ...base, highlights: -101 }));
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-recipes-tone-'));
  const store = new RecipeStore(path.join(root, 'recipes.sqlite'));
  store.save('photo-tone', { ...base, toneContrast: 20, highlights: -60, shadows: 45, whites: 10, blacks: -15 }, 0);
  const saved = store.get('photo-tone');
  assert.deepEqual([saved.toneContrast, saved.highlights, saved.shadows, saved.whites, saved.blacks], [20, -60, 45, 10, -15]);
  assert.equal(store.rollback('photo-tone', 0, 1).highlights, 0);
  store.close();
});
