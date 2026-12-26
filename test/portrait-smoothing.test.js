import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  normalizeFaces, portraitFilterGraph, portraitSpatialSigma, prunePortraitFaceCache,
} from '../src/portrait-smoothing.js';
import { portraitRadiusScale } from '../public/portrait-smoothing-math.js';

test('normalizes bounded Vision face rectangles and caps shader/filter work', () => {
  const faces = normalizeFaces([
    { x: 0.1, y: 0.2, width: 0.3, height: 0.4, confidence: 0.8 },
    { x: -1, y: 0, width: 1, height: 1 },
    ...new Array(10).fill({ x: 0, y: 0, width: 0.1, height: 0.1 }),
  ]);
  assert.equal(faces.length, 8);
  assert.deepEqual(faces[0], { x: 0.1, y: 0.2, width: 0.3, height: 0.4, confidence: 0.8 });
});

test('builds a face-bounded skin mask with edge-preserving smoothing', () => {
  const graph = portraitFilterGraph([{ x: 0.4, y: 0.2, width: 0.2, height: 0.25 }], 50);
  assert.match(graph, /bilateral=sigmaS=5\.00:sigmaR=0\.0725/u);
  assert.match(graph, /between\(cb\(X,Y\),72,145\)/u);
  assert.match(graph, /maskedmerge/u);
  assert.equal(portraitFilterGraph([], 50), null);
  assert.equal(portraitFilterGraph([{ x: 0, y: 0, width: 1, height: 1 }], 0), null);
});

test('scales the smoothing radius with output resolution', () => {
  assert.equal(portraitRadiusScale(1600, 1067), 1);
  assert.equal(portraitRadiusScale(2560, 1707), 1.6);
  assert.equal(portraitSpatialSigma(50, 1600, 1067), 5);
  assert.equal(portraitSpatialSigma(50, 2560, 1707), 8);
  assert.equal(portraitSpatialSigma(50, 800, 1200), 3.75);
  assert.equal(portraitSpatialSigma(50, 20_000, 12_000), 40);
  const graph = portraitFilterGraph(
    [{ x: 0.4, y: 0.2, width: 0.2, height: 0.25 }],
    50,
    { width: 2560, height: 1707 },
  );
  assert.match(graph, /bilateral=sigmaS=8\.00:sigmaR=0\.0725/u);
});

test('intersects the portrait mask with a resized Vision person segmentation mask', () => {
  const graph = portraitFilterGraph(
    [{ x: 0.4, y: 0.2, width: 0.2, height: 0.25 }],
    50,
    { width: 2560, height: 1707, personMask: true },
  );
  assert.match(graph, /\[1:v\]scale=2560:1707:flags=bilinear/u);
  assert.match(graph, /\[portrait_geometry_mask\]\[portrait_person_mask\]blend=all_mode=multiply/u);
});

test('builds selectable limb capsules from local body-pose joints', () => {
  const bodies = [{ joints: {
    leftShoulder: { x: 0.4, y: 0.3, confidence: 0.9 },
    leftElbow: { x: 0.3, y: 0.5, confidence: 0.9 },
    leftWrist: { x: 0.25, y: 0.7, confidence: 0.9 },
  } }];
  const graph = portraitFilterGraph([], 40, { bodies, areas: ['arms'] });
  assert.match(graph, /sqrt\(/u);
  assert.match(graph, /maskedmerge/u);
  assert.equal(portraitFilterGraph([], 40, { bodies, areas: ['legs'] }), null);
  assert.equal(portraitFilterGraph([], 40, { bodies, areas: ['hips', 'thighs', 'calves'] }), null);
  assert.throws(() => portraitFilterGraph([], 40, { bodies, areas: ['hands'] }));
  const faceExcluded = portraitFilterGraph(
    [{ x: 0.2, y: 0.1, width: 0.2, height: 0.2 }], 40, { bodies, areas: ['arms'] },
  );
  assert.match(faceExcluded, /\*\(1-clip\(/u);
});

test('uses neck and root as a conservative torso fallback when hips are missing', () => {
  const bodies = [{ joints: {
    neck: { x: 0.5, y: 0.25, confidence: 0.9 },
    root: { x: 0.5, y: 0.55, confidence: 0.9 },
    leftShoulder: { x: 0.4, y: 0.3, confidence: 0.9 },
    rightShoulder: { x: 0.6, y: 0.3, confidence: 0.9 },
  } }];
  const graph = portraitFilterGraph([], 40, { bodies, areas: ['torso'] });
  assert.match(graph, /clip\(\(1-/u);
  assert.match(graph, /maskedmerge/u);
});

test('bounds the derived face cache by removing the oldest JSON entries', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lr-film-portrait-cache-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  for (let index = 0; index < 3; index += 1) {
    const filePath = path.join(directory, `${index}.json`);
    await writeFile(filePath, '{}');
    await writeFile(path.join(directory, `${index}-person.png`), 'mask');
    await utimes(filePath, new Date(1_000 + index * 1_000), new Date(1_000 + index * 1_000));
  }
  assert.equal(await prunePortraitFaceCache(directory, 2), 1);
  assert.deepEqual((await readdir(directory)).sort(), [
    '1-person.png', '1.json', '2-person.png', '2.json',
  ]);
});
