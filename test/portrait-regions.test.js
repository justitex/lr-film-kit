import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPortraitRegions, hipRegion, normalizeSkinAreas, SKIN_AREA_BITS, SKIN_AREA_VALUES,
} from '../public/portrait-regions.js';

const standing = {
  joints: {
    leftShoulder: { x: 0.42, y: 0.25, confidence: 0.9 },
    rightShoulder: { x: 0.58, y: 0.25, confidence: 0.9 },
    leftHip: { x: 0.45, y: 0.55, confidence: 0.9 },
    rightHip: { x: 0.55, y: 0.55, confidence: 0.9 },
    leftKnee: { x: 0.45, y: 0.72, confidence: 0.9 },
    rightKnee: { x: 0.55, y: 0.72, confidence: 0.9 },
    leftAnkle: { x: 0.45, y: 0.9, confidence: 0.9 },
    rightAnkle: { x: 0.55, y: 0.9, confidence: 0.9 },
  },
};

test('legacy legs expand to thighs + calves and keep the old geometry', () => {
  assert.deepEqual(normalizeSkinAreas(['legs']), ['thighs', 'calves']);
  assert.deepEqual(normalizeSkinAreas(['calves', 'legs', 'face']), ['face', 'thighs', 'calves']);
  assert.ok(!normalizeSkinAreas(['legs']).includes('hips'));
  assert.throws(() => normalizeSkinAreas(['hands']), /face, arms, torso, hips, thighs, calves/u);
  // Bit positions of the pre-024 areas must not move.
  assert.deepEqual(SKIN_AREA_BITS.slice(0, 4), ['face', 'arms', 'legs', 'torso']);
  assert.ok(SKIN_AREA_VALUES.every((area) => SKIN_AREA_BITS.includes(area)));

  const legacy = buildPortraitRegions([], [standing], ['legs']);
  const split = buildPortraitRegions([], [standing], ['thighs', 'calves']);
  assert.deepEqual(legacy, split);
  assert.equal(split.segments.length, 4);
  assert.equal(split.ellipses.length, 2);
});

test('thighs and calves can be chosen separately', () => {
  const thighs = buildPortraitRegions([], [standing], ['thighs']);
  assert.equal(thighs.segments.length, 2);
  assert.ok(thighs.segments.every((segment) => segment.y2 <= 0.72 + 1e-9));
  assert.equal(thighs.ellipses.length, 0);
  const calves = buildPortraitRegions([], [standing], ['calves']);
  assert.ok(calves.segments.every((segment) => segment.y1 >= 0.72 - 1e-9));
  assert.equal(calves.ellipses.length, 2);
});

test('hip band sits across both hips, shifted down the body axis', () => {
  const band = hipRegion(standing, { x: 0.5, y: 0.25 });
  assert.ok(band);
  assert.ok(band.start.y > 0.55 && band.end.y > 0.55, 'pushed below the hip joints');
  assert.ok(band.start.x < 0.45 && band.end.x > 0.55, 'wider than the joints');
  const regions = buildPortraitRegions([], [standing], ['hips']);
  assert.equal(regions.segments.length, 1);
  assert.equal(regions.ellipses.length, 0);
});

test('hip band follows a tilted or upside-down body axis', () => {
  const lying = { joints: {
    leftHip: { x: 0.5, y: 0.45, confidence: 0.9 },
    rightHip: { x: 0.5, y: 0.55, confidence: 0.9 },
    leftKnee: { x: 0.7, y: 0.45, confidence: 0.9 },
    rightKnee: { x: 0.7, y: 0.55, confidence: 0.9 },
  } };
  const band = hipRegion(lying, null);
  assert.ok(band.start.x > 0.5 && band.end.x > 0.5, 'shifted toward the knees');
});

test('hips are never guessed from weak or missing joints', () => {
  const weak = structuredClone(standing);
  weak.joints.rightHip.confidence = 0.18;
  assert.equal(hipRegion(weak, { x: 0.5, y: 0.25 }), null);
  const oneHip = structuredClone(standing);
  delete oneHip.joints.rightHip;
  assert.equal(hipRegion(oneHip, { x: 0.5, y: 0.25 }), null);
  const noAxis = { joints: { leftHip: standing.joints.leftHip, rightHip: standing.joints.rightHip } };
  assert.equal(hipRegion(noAxis, null), null);
  assert.deepEqual(buildPortraitRegions([], [noAxis], ['hips']).segments, []);
});

test('unselected areas never get body geometry; face stays excluded', () => {
  const face = [{ x: 0.45, y: 0.1, width: 0.1, height: 0.12 }];
  const regions = buildPortraitRegions(face, [standing], ['hips']);
  assert.equal(regions.ellipses.length, 0);
  assert.equal(regions.exclusions.length, 1);
  assert.equal(regions.segments.length, 1);
});
