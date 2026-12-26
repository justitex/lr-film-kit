import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cropRectangle, DEFAULT_RAWTHERAPEE_EXECUTABLE, denoiseLayer,
  precisePreviewResizeLayer, PrecisePreviewError, profileFileFor, recipeToPp3,
} from '../src/precise-preview.js';

test('uses the bundled headless binary instead of the aborting macOS launcher', () => {
  assert.match(DEFAULT_RAWTHERAPEE_EXECUTABLE, /rawtherapee-cli-bin$/u);
});

test('precise previews override profile dimensions with a 2048px long edge', () => {
  const layer = precisePreviewResizeLayer();
  assert.match(layer, /Enabled=true/u);
  assert.match(layer, /Width=2048\nHeight=2048/u);
});

test('maps supported Sony cameras and film looks to fixed local profiles', () => {
  assert.equal(profileFileFor('ILCE-7CR', 'BW'), '08-Sony-ILCE-7CR-Camera-BW.pp3');
  assert.equal(profileFileFor('ILCE-7CR', 'PT'), '09-Sony-ILCE-7CR-Camera-PT.pp3');
  assert.equal(profileFileFor('ILCE-7CR', 'FL3'), '02-Sony-ILCE-7CR-Camera-FL3.pp3');
  assert.equal(profileFileFor('ILCE-7CR', 'IN'), '10-Sony-ILCE-7CR-Camera-IN.pp3');
  assert.equal(profileFileFor('ILCE-7CR', 'VV2'), '19-Sony-ILCE-7CR-Camera-VV2.pp3');
  assert.equal(profileFileFor('ILCE-7CM2', 'BW'), '11-Sony-ILCE-7CM2-Camera-BW.pp3');
  assert.equal(profileFileFor('ILCE-7CM2', 'PT'), '12-Sony-ILCE-7CM2-Camera-PT.pp3');
  assert.equal(profileFileFor('ILCE-7CM2', 'FL2'), '04-Sony-ILCE-7CM2-Camera-FL2.pp3');
  assert.equal(profileFileFor('ILCE-7CM2', 'IN'), '13-Sony-ILCE-7CM2-Camera-IN.pp3');
  assert.equal(profileFileFor('ILCE-7CM2', 'ST'), '23-Sony-ILCE-7CM2-Camera-ST.pp3');
  assert.throws(() => profileFileFor('OTHER', 'FL3'), PrecisePreviewError);
});

test('maps an exact Adobe LCP into the RawTherapee adjustment layer', () => {
  const pp3 = recipeToPp3({
    exposure: 0, contrast: 0, saturation: 0,
    lensDistortion: true, lensVignette: true, lensChromaticAberration: false,
    lensProfileSource: 'Adobe LCP', lensProfilePath: '/private/profiles/a078.lcp',
  });
  assert.match(pp3, /LcMode=lcp/);
  assert.match(pp3, /LCPFile=\/private\/profiles\/a078\.lcp/);
  assert.match(pp3, /UseDistortion=true/);
  assert.match(pp3, /UseVignette=true/);
  assert.match(pp3, /UseCA=false/);
});

test('creates a minimal RawTherapee adjustment layer from a recipe', () => {
  const pp3 = recipeToPp3({ exposure: 0.7, contrast: -12, saturation: 5 });
  assert.match(pp3, /\[Exposure\]/);
  assert.match(pp3, /Compensation=0\.7/);
  // Lightroom's baseline exposure for supported Sony bodies is added for RAW renders.
  assert.match(recipeToPp3({ exposure: 0.7, contrast: 0, saturation: 0 }, { Model: 'ILCE-7CR' }), /Compensation=1\.05/);
  assert.match(pp3, /Contrast=-12/);
  // Saturation is composed into the DCP look by the colour layer instead.
  assert.match(pp3, /Saturation=0/);
  assert.doesNotMatch(pp3, /InputProfile/);
  assert.match(pp3, /UseDistortion=false/);
  assert.match(pp3, /CA=false/);
});

test('keeps profiled lens corrections separate and avoids duplicate raw CA', () => {
  const pp3 = recipeToPp3({
    exposure: 0, contrast: 0, saturation: 0,
    lensDistortion: true, lensVignette: false, lensChromaticAberration: true,
  });
  assert.match(pp3, /UseDistortion=true/);
  assert.match(pp3, /UseVignette=false/);
  assert.match(pp3, /UseCA=true/);
  assert.match(pp3, /AutoFill=true/);
  assert.match(pp3, /\[RAW\]\nCA=false/);
});

test('maps first-generation centered crops and coarse rotation into PP3 geometry', () => {
  const recipe = {
    exposure: 0, contrast: 0, saturation: 0,
    coarseRotation: 90, straighten: 0,
    cropEnabled: true, cropAspect: '1:1', cropScale: 1,
    cropCenterX: 0.5, cropCenterY: 0.5,
  };
  const crop = cropRectangle(recipe, { ImageWidth: 6000, ImageHeight: 4000 });
  assert.deepEqual({ x: crop.x, y: crop.y, width: crop.width, height: crop.height }, {
    x: 0, y: 1000, width: 4000, height: 4000,
  });
  const pp3 = recipeToPp3(recipe, { ImageWidth: 6000, ImageHeight: 4000 });
  assert.match(pp3, /\[Coarse Transformation\]\nRotate=90/);
  assert.match(pp3, /\[Rotation\]\nDegree=0/);
  assert.match(pp3, /\[Crop\]\nEnabled=true\nX=0\nY=1000\nW=4000\nH=4000/);
});

test('straightening flips to RawTherapee rotation sign and crops away empty corners', () => {
  const recipe = { exposure: 0, contrast: 0, saturation: 0, straighten: 10 };
  const metadata = { ImageWidth: 6000, ImageHeight: 4000 };
  const crop = cropRectangle(recipe, metadata);
  // Largest centred 3:2 inside a 3:2 frame rotated 10°: scale = 1 / (cos + 1.5 sin).
  const scale = 1 / (Math.cos(Math.PI / 18) + 1.5 * Math.sin(Math.PI / 18));
  assert.ok(Math.abs(crop.width - 6000 * scale) <= 2);
  assert.ok(Math.abs(crop.height - 4000 * scale) <= 2);
  assert.ok(Math.abs(crop.x - (6000 - crop.width) / 2) <= 1);
  const pp3 = recipeToPp3(recipe, metadata);
  assert.match(pp3, /\[Rotation\]\nDegree=-10/);
  assert.match(pp3, /AutoFill=false/);
  assert.match(pp3, /\[Crop\]\nEnabled=true/);
});

test('distortion correction keeps AutoFill and scales the straightened crop to match', () => {
  const metadata = { ImageWidth: 6000, ImageHeight: 4000 };
  const recipe = {
    exposure: 0, contrast: 0, saturation: 0, straighten: 10, lensDistortion: true,
    cropLeft: 0.3, cropTop: 0.3, cropRight: 0.6, cropBottom: 0.6,
  };
  const scale = Math.cos(Math.PI / 18) + 1.5 * Math.sin(Math.PI / 18);
  const crop = cropRectangle(recipe, metadata, { autoFill: true });
  assert.ok(Math.abs(crop.width - 0.3 * scale * 6000) <= 2);
  assert.ok(Math.abs(crop.x - (0.5 - 0.2 * scale) * 6000) <= 2);
  // The whole straightened frame becomes the whole output once AutoFill fills it.
  assert.equal(cropRectangle({ ...recipe, cropLeft: 0, cropTop: 0, cropRight: 1, cropBottom: 1 }, metadata, { autoFill: true }), null);
  assert.match(recipeToPp3(recipe, metadata), /AutoFill=true/);
});

test('free crop rectangles use the oriented RawTherapee frame size', () => {
  const recipe = {
    exposure: 0, contrast: 0, saturation: 0, straighten: 0, cropEnabled: true,
    cropLeft: 0.25, cropTop: 0.1, cropRight: 0.75, cropBottom: 0.6,
  };
  const metadata = { ImageWidth: 9728, ImageHeight: 6656, SonyRawImageSize: '9568 6376', Orientation: 8 };
  const crop = cropRectangle(recipe, metadata);
  assert.deepEqual({ x: crop.x, y: crop.y, width: crop.width, height: crop.height }, {
    x: 1594, y: 957, width: 3188, height: 4784,
  });
  assert.equal(cropRectangle({ ...recipe, cropLeft: 0, cropTop: 0, cropRight: 1, cropBottom: 1 }, metadata), null);
  assert.match(recipeToPp3({ ...recipe, cropRight: 1, cropLeft: 0, cropTop: 0, cropBottom: 1 }, metadata), /\[Crop\]\nEnabled=false/);
});

test('noise reduction uses manual chrominance so the Color amount takes effect', () => {
  assert.equal(denoiseLayer({}), 'Enabled=false\n');
  const layer = denoiseLayer({ noiseLuminance: 30, noiseDetail: 60, noiseColor: 25 });
  assert.match(layer, /Enabled=true/);
  assert.match(layer, /Luma=30\nLdetail=60\nChroma=25/);
  assert.match(layer, /C2Method=MANU/);
  assert.match(layer, /Median=false/);
  assert.match(denoiseLayer({ denoise: 'high' }), /Luma=50/);
  assert.match(recipeToPp3({ exposure: 0, contrast: 0, saturation: 0, noiseColor: 25 }), /\[Directional Pyramid Denoising\]\nEnabled=true/);
});
