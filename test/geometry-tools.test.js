import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FULL_CROP, cropFitsImage, cropPixelRatio, estimateHorizon, fitCropToRotation, largestCropForRatio,
  legacyCropRect, moveCrop, recipeCropRect, renderedImageSize, resizeCrop, rotateCropQuarter,
  straightenFromLine,
} from '../public/geometry-tools.js';

function syntheticHorizon(angleDegrees, width = 320, height = 200) {
  const data = new Uint8ClampedArray(width * height * 4);
  const slope = Math.tan(angleDegrees * Math.PI / 180);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      const boundary = height / 2 + slope * (x - width / 2);
      const value = y < boundary ? 230 : 25;
      data[index] = value;
      data[index + 1] = value;
      data[index + 2] = value;
      data[index + 3] = 255;
    }
  }
  return { data, width, height };
}

test('estimates a conservative correction for a strong tilted horizon', () => {
  const result = estimateHorizon(syntheticHorizon(4));
  assert.ok(result);
  assert.ok(Math.abs(result.correctionAngle + 4) < 0.6);
  assert.ok(result.confidence > 0.25);
});

test('does not invent a horizon in a flat image', () => {
  const image = syntheticHorizon(0, 24, 24);
  image.data.fill(128);
  assert.equal(estimateHorizon(image), null);
});

const close = (actual, expected, tolerance = 1e-4) => assert.ok(
  Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`,
);

test('rotation shrinks the crop around its centre so no empty corners remain', () => {
  const aspect = 1.5;
  for (const angle of [-45, -12, -0.5, 3, 10, 30, 45]) {
    const rect = fitCropToRotation(FULL_CROP, angle, aspect);
    assert.ok(cropFitsImage(rect, angle, aspect), `angle ${angle}`);
    close(cropPixelRatio(rect, aspect), aspect, 1e-3);
    close((rect.left + rect.right) / 2, 0.5, 1e-5);
  }
  const radians = 10 * Math.PI / 180;
  const rect = fitCropToRotation(FULL_CROP, 10, aspect);
  close(rect.right - rect.left, 1 / (Math.cos(radians) + 1.5 * Math.sin(radians)));
  // An off-centre crop keeps its centre and proportions.
  const small = { left: 0.6, top: 0.1, right: 0.9, bottom: 0.4 };
  const fitted = fitCropToRotation(small, 8, aspect);
  assert.ok(cropFitsImage(fitted, 8, aspect));
  close(cropPixelRatio(fitted, aspect), cropPixelRatio(small, aspect), 1e-3);
  assert.deepEqual(fitCropToRotation(small, 0, aspect), small);
});

test('aspect presets produce the largest crop that fits the rotated image', () => {
  const square = largestCropForRatio(1, 0, 1.5);
  close(square.left, 1 / 6, 1e-5);
  close(square.right, 5 / 6, 1e-5);
  close(square.top, 0, 1e-5);
  close(square.bottom, 1, 1e-5);
  const tilted = largestCropForRatio(16 / 9, 7, 1.5);
  assert.ok(cropFitsImage(tilted, 7, 1.5));
  close(cropPixelRatio(tilted, 1.5), 16 / 9, 1e-3);
  // It touches a constraint: growing it by 1% would not fit.
  const grown = {
    left: tilted.left - 0.005, right: tilted.right + 0.005,
    top: tilted.top - 0.005 * 1.5 / (16 / 9), bottom: tilted.bottom + 0.005 * 1.5 / (16 / 9),
  };
  assert.ok(!cropFitsImage(grown, 7, 1.5));
});

test('moving and resizing stop at the rotated image edge', () => {
  const aspect = 1.5;
  const start = { left: 0.4, top: 0.4, right: 0.6, bottom: 0.6 };
  const moved = moveCrop(start, 1, 0, 5, aspect);
  assert.ok(cropFitsImage(moved, 5, aspect));
  assert.ok(moved.right > 0.85 && moved.right < 1);
  close(moved.right - moved.left, 0.2, 1e-5);
  // A blocked axis does not freeze the other one (the tilted right edge
  // leans outward toward the top after a clockwise rotation).
  const slid = moveCrop(moved, 0.5, -0.05, 5, aspect);
  assert.ok(slid.top < moved.top);
  assert.ok(cropFitsImage(slid, 5, aspect));

  const free = resizeCrop(start, 'se', 2, 2, { angle: 5, aspect });
  assert.ok(cropFitsImage(free, 5, aspect));
  assert.equal(free.left, 0.4);
  assert.equal(free.top, 0.4);

  const ratio = cropPixelRatio(start, aspect);
  const locked = resizeCrop(start, 'nw', 0, 0.3, { angle: 5, aspect, ratio });
  assert.ok(cropFitsImage(locked, 5, aspect));
  close(cropPixelRatio(locked, aspect), ratio, 1e-3);
  assert.equal(locked.right, 0.6);
  assert.equal(locked.bottom, 0.6);

  const edge = resizeCrop(start, 'e', 0.8, 0.5, { aspect: 1.5, ratio });
  close(cropPixelRatio(edge, aspect), ratio, 1e-3);
  close((edge.top + edge.bottom) / 2, 0.5, 1e-5);

  const tiny = resizeCrop(start, 'w', 0.9, 0.5, { aspect });
  assert.ok(tiny.right - tiny.left >= 0.02 - 1e-6);
});

test('quarter rotations keep the crop on the same image content', () => {
  const rect = { left: 0.1, top: 0.2, right: 0.5, bottom: 0.6 };
  const clockwise = rotateCropQuarter(rect, 1);
  assert.deepEqual(clockwise, { left: 0.4, top: 0.1, right: 0.8, bottom: 0.5 });
  const back = rotateCropQuarter(clockwise, -1);
  for (const key of Object.keys(rect)) close(back[key], rect[key], 1e-12);
});

test('straighten tool levels a drawn horizon or plumbs a vertical', () => {
  close(straightenFromLine(0, 0, 0, 100, 10), -5.71, 0.01);
  close(straightenFromLine(2, 0, 0, 5, 100), 4.86, 0.01);
  assert.equal(straightenFromLine(44, 0, 0, 100, -10), 45);
  assert.equal(straightenFromLine(0, 5, 5, 5.2, 5.1), null);
});

test('frame size follows Sony raw size, EXIF orientation and coarse rotation', () => {
  assert.deepEqual(renderedImageSize({ ImageWidth: 6000, ImageHeight: 4000 }), { width: 6000, height: 4000 });
  assert.deepEqual(renderedImageSize({ ImageWidth: 6000, ImageHeight: 4000, Orientation: 6 }), { width: 4000, height: 6000 });
  assert.deepEqual(
    renderedImageSize({ ImageWidth: 9728, ImageHeight: 6656, SonyRawImageSize: '9568 6376', Orientation: 8 }, 90),
    { width: 9568, height: 6376 },
  );
  assert.equal(renderedImageSize({}), null);
});

test('first-generation crops convert to rectangles', () => {
  const rect = legacyCropRect({ cropEnabled: true, cropAspect: '1:1', cropScale: 2, cropCenterX: 0.9, cropCenterY: 0.5 }, 1.5);
  close(rect.right - rect.left, 1 / 3);
  close(rect.right, 1);
  assert.deepEqual(recipeCropRect({ cropEnabled: false }, 1.5), FULL_CROP);
  assert.deepEqual(
    recipeCropRect({ cropLeft: 0.1, cropTop: 0.2, cropRight: 0.3, cropBottom: 0.4 }, 1.5),
    { left: 0.1, top: 0.2, right: 0.3, bottom: 0.4 },
  );
});
