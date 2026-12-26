import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySegments, autoPickSegments, burstAdjustment, classifyFraming, colorDistance, combineScore, compositionScore, exposureScore,
  focusScores, rankAutoPick, segmentBonus, selectAutoPicks,
} from '../public/auto-pick-score.js';

const j = (x, y, confidence = 0.9) => ({ x, y, confidence });
const face = (x, y, size) => ({ x, y, width: size, height: size, confidence: 0.95 });
const body = (joints) => ({ joints });
const upper = { nose: j(0.5, 0.25), neck: j(0.5, 0.33), leftShoulder: j(0.42, 0.36), rightShoulder: j(0.58, 0.36) };
const hips = { leftHip: j(0.45, 0.62), rightHip: j(0.55, 0.62), root: j(0.5, 0.62) };

const fullBody = { faces: [face(0.47, 0.1, 0.06)], bodies: [body({ ...upper, ...hips, leftKnee: j(0.46, 0.78), rightKnee: j(0.54, 0.78), leftAnkle: j(0.46, 0.93), rightAnkle: j(0.54, 0.93) })] };
const halfBody = { faces: [face(0.44, 0.15, 0.12)], bodies: [body({ ...upper, ...hips })] };
const bust = { faces: [face(0.4, 0.15, 0.22)], bodies: [body(upper)] };
const detail = { faces: [], bodies: [body({ ...hips, leftKnee: j(0.4, 0.95, 0.4) })], person: { coverage: 0.6, box: { x: 0.1, y: 0, width: 0.8, height: 1 } } };

test('shot type follows which joints are in frame', () => {
  assert.equal(classifyFraming(fullBody).shot, 'full');
  assert.equal(classifyFraming(halfBody).shot, 'half');
  assert.equal(classifyFraming(bust).shot, 'bust');
  assert.equal(classifyFraming({ faces: [face(0.3, 0.2, 0.45)], bodies: [] }).shot, 'face');
  assert.equal(classifyFraming(detail).shot, 'detail', 'no face, body filling the frame');
  assert.equal(classifyFraming({ faces: [], bodies: [], person: { coverage: 0.02 } }).shot, 'none');
});

test('close-up mode turns the ranking of framings around', () => {
  const normal = (analysis) => compositionScore(classifyFraming(analysis));
  const close = (analysis) => compositionScore(classifyFraming(analysis), { closeUp: true });
  assert.ok(normal(fullBody) > normal(bust));
  assert.ok(normal(halfBody) > normal(detail));
  assert.ok(close(bust) > close(fullBody));
  assert.ok(close(detail) > close(fullBody), 'hip/chest details score up in close-up mode');
  assert.ok(close(detail) - normal(detail) >= 40);
  assert.equal(compositionScore(classifyFraming({ faces: [], bodies: [] })), null, 'nobody to frame');
});

test('cutting through a joint costs, cutting between joints does not', () => {
  const atKnee = { faces: halfBody.faces, bodies: [body({ ...upper, ...hips, leftKnee: j(0.46, 0.985), rightKnee: j(0.54, 0.985) })] };
  const kneesInside = { faces: halfBody.faces, bodies: [body({ ...upper, ...hips, leftKnee: j(0.46, 0.85), rightKnee: j(0.54, 0.85) })] };
  const framing = classifyFraming(atKnee);
  assert.deepEqual(framing.cuts, ['膝']);
  assert.deepEqual(classifyFraming(kneesInside).cuts, []);
  assert.equal(compositionScore(classifyFraming(kneesInside)) - compositionScore(framing), 12);
  assert.deepEqual(classifyFraming(halfBody).cuts, [], 'a mid-thigh crop has no joint on the edge');
});

test('head cut matters only outside close-up; a face cut at the side always costs', () => {
  const topCut = { faces: [face(0.44, 0, 0.12)], bodies: [body({ ...upper, ...hips })] };
  assert.ok(compositionScore(classifyFraming(topCut)) < compositionScore(classifyFraming(halfBody)));
  const sideCut = { faces: [face(0.9, 0.15, 0.12)], bodies: [] };
  assert.equal(classifyFraming(sideCut).faceSideCut, true);
});

test('exposure penalises clipping but allows high-key and low-key looks', () => {
  assert.equal(exposureScore({ brightClip: 0, darkClip: 0, meanLuma: 118 }), 100);
  assert.ok(exposureScore({ brightClip: 0.002, darkClip: 0, meanLuma: 165 }) >= 95, 'bright but not clipped');
  assert.ok(exposureScore({ brightClip: 0.06, darkClip: 0, meanLuma: 200 }) < 50);
  assert.ok(exposureScore({ brightClip: 0, darkClip: 0.12, meanLuma: 40 }) < 70);
});

test('focus mixes rank within the folder with an absolute floor', () => {
  const items = [1.5, 2.2, 2.8].map((log, index) => ({ mediaId: `m${index}`, analysis: { subject: { sharpness: 10 ** log - 1 } } }));
  const scores = focusScores(items);
  assert.ok(scores.get('m0') < 10, 'soft and lowest');
  assert.ok(scores.get('m2') > 85);
  const allSoft = focusScores(items.map((item) => ({ ...item, analysis: { global: { sharpness: 30 } } })));
  assert.ok([...allSoft.values()].every((value) => value <= 60), 'an all-soft set is not called sharp');
});

test('missing components give their weight away; zero weight drops a component', () => {
  assert.equal(combineScore({ focus: 80, exposure: 60, composition: null }, { focus: 50, exposure: 50, composition: 50 }), 70);
  assert.equal(combineScore({ focus: 80, exposure: 60, composition: 0 }, { focus: 100, exposure: 0, composition: 0 }), 80);
});

test('burst: the best frame gains, the rest lose more the further down they are', () => {
  assert.equal(burstAdjustment(0, 1), 0, 'no burst');
  assert.ok(burstAdjustment(0, 3, 100) > 0);
  assert.ok(burstAdjustment(2, 3, 100) < burstAdjustment(1, 3, 100));
  assert.equal(burstAdjustment(1, 3, 0), -0, 'strength 0 turns it off');
  // Exposure only, so the base scores are easy to follow: 100, ~95, ~93.
  const analysis = (brightClip) => ({ global: { sharpness: 300, brightClip, darkClip: 0, meanLuma: 118 } });
  const items = [
    { mediaId: 'a1', analysis: analysis(0) }, { mediaId: 'a2', analysis: analysis(0.009) },
    { mediaId: 'b', analysis: analysis(0.0115) },
  ];
  const weights = { focus: 0, exposure: 100, composition: 0 };
  const ranked = rankAutoPick(items, { weights, bursts: [['a1', 'a2']], burstStrength: 100 });
  assert.deepEqual(ranked.map((item) => item.mediaId), ['a1', 'b', 'a2'], 'the burst twin drops below an independent shot');
  assert.deepEqual(ranked[0].burst, { size: 2, rank: 0 });
  const independent = rankAutoPick(items, { weights, bursts: [['a1', 'a2']], burstStrength: 0 });
  assert.deepEqual(independent.map((item) => item.mediaId), ['a1', 'a2', 'b']);
});

const hist = (hueBin, share = 0.8) => {
  const values = new Array(15).fill(0);
  values[hueBin] = share;
  values[13] = 1 - share;
  return values;
};
const shot = (id, minute, outfit, scene = hist(7)) => ({
  mediaId: id, capturedAt: new Date(Date.UTC(2026, 10, 20, 2, 0) + minute * 60_000).toISOString(),
  analysis: { color: { v: 1, scene, outfit } },
});

test('segments split on a long pause, or a shorter pause with a colour change', () => {
  const red = hist(0);
  const blue = hist(7);
  const items = [
    ...[0, 1, 2, 3, 4, 5].map((minute, index) => shot(`a${index}`, minute, red)),
    // 3 minutes later in another outfit: new segment.
    ...[8, 9, 10, 11, 12, 13].map((minute, index) => shot(`b${index}`, minute, blue)),
    // Same outfit after a 2-minute pause: same segment.
    ...[15, 16].map((minute, index) => shot(`b${index + 6}`, minute, blue)),
    // A 40-minute break, same look: one theme unless it is far apart.
    ...[56, 57, 58, 59].map((minute, index) => shot(`c${index}`, minute, red, hist(3))),
  ];
  const segments = autoPickSegments(items);
  assert.deepEqual(segments.map((segment) => segment.ids.length), [6, 8, 4]);
  assert.equal(segments[1].ids[0], 'b0');
  assert.ok(colorDistance(red, blue) > 0.7);
});

test('a few stray frames fold into the closest neighbour instead of forming a theme', () => {
  const red = hist(0);
  const items = [
    ...Array.from({ length: 30 }, (_, index) => shot(`a${index}`, index * 0.2, red)),
    shot('odd', 9, hist(4)),
    ...Array.from({ length: 30 }, (_, index) => shot(`b${index}`, 12 + index * 0.2, red)),
  ];
  assert.equal(autoPickSegments(items).length, 1);
  assert.equal(autoPickSegments([]).length, 0);
});

test('segment rank bonus: 1st +10, 2nd +9 … 11th +0, scaled by strength', () => {
  assert.equal(segmentBonus(0), 10);
  assert.equal(segmentBonus(1), 9);
  assert.equal(segmentBonus(10), 0);
  assert.equal(segmentBonus(0, 50), 5);
  const ranked = [{ mediaId: 'a', score: 90 }, { mediaId: 'b', score: 85 }, { mediaId: 'c', score: 70 }];
  applySegments(ranked, [{ index: 0, ids: ['a', 'b'] }, { index: 1, ids: ['c'] }]);
  assert.deepEqual(ranked.map((item) => [item.mediaId, item.score]), [['a', 100], ['b', 94], ['c', 80]]);
  assert.deepEqual(ranked[1].segment, { index: 0, rank: 1, size: 2, bonus: 9 });
});

test('quota: a segment with 30% of the photos gets at least 15% of the picks at 50%', () => {
  // Segment A: 70 strong photos; segment B: 30 weaker ones.
  const ranked = [
    ...Array.from({ length: 70 }, (_, index) => ({ mediaId: `a${index}`, score: 95 - index * 0.1 })),
    ...Array.from({ length: 30 }, (_, index) => ({ mediaId: `b${index}`, score: 60 - index * 0.1 })),
  ];
  const segments = [{ index: 0, ids: ranked.slice(0, 70).map((item) => item.mediaId) }, { index: 1, ids: ranked.slice(70).map((item) => item.mediaId) }];
  const countB = (picks) => picks.filter((item) => item.mediaId.startsWith('b')).length;
  assert.equal(countB(selectAutoPicks(ranked, 40, segments, { guarantee: 0 })), 0, 'pure score ignores segment B');
  const picks = selectAutoPicks(ranked, 40, segments, { guarantee: 50 });
  assert.equal(picks.length, 40);
  assert.equal(countB(picks), 6, '30% × 50% of 40 = 6');
  assert.deepEqual(picks.filter((item) => item.mediaId.startsWith('b')).map((item) => item.mediaId), ['b0', 'b1', 'b2', 'b3', 'b4', 'b5'], 'its best first');
  assert.equal(countB(selectAutoPicks(ranked, 40, segments, { guarantee: 100 })), 12);
  assert.equal(selectAutoPicks(ranked.slice(0, 5), 40, segments).length, 5, 'never more than there are');
});

test('正臉 and 眼神: pose, open eyes, gaze toward the lens', async () => {
  const { eyeContactScore, faceFrontScore, rankAutoPick, DEFAULT_AUTO_PICK_WEIGHTS } = await import('../public/auto-pick-score.js');
  const eyes = (open, dx, dy = -0.3) => [{ open, dx, dy }, { open, dx, dy }];
  const analysis = (yaw, pitch, eyeList, v = 2) => ({ eyes: { v }, faces: [{ x: 0.4, y: 0.2, width: 0.15, height: 0.2, yaw, pitch, eyePixels: 90, eyes: eyeList }] });
  // Measured frames (v2, 4000 px crops).
  assert.ok(eyeContactScore(analysis(9, 8, [{ open: 0.33, dx: -0.19, dy: -0.34 }, { open: 0.35, dx: 0.03, dy: -0.41 }])) > 90, 'looking into the lens');
  assert.equal(eyeContactScore(analysis(16, 7, [{ open: 0.10, dx: -0.06, dy: -0.39 }, { open: 0.11, dx: 0.08, dy: -0.42 }])), 0, 'eyes closed');
  assert.ok(eyeContactScore(analysis(-16, 11, [{ open: 0.22, dx: -0.06, dy: -0.10 }, { open: 0.21, dx: -0.03, dy: -0.10 }])) < 30, 'looking down');
  assert.ok(eyeContactScore(analysis(-13, 5, [{ open: 0.21, dx: 0, dy: -0.19 }, { open: 0.16, dx: 0.08, dy: -0.18 }])) < 30, 'a wink');
  assert.ok(eyeContactScore(analysis(18, 8, [{ open: 0.33, dx: -0.28, dy: -0.31 }, { open: 0.31, dx: -0.08, dy: -0.31 }])) > 80,
    'head turned 18° with the eyes rolled back to the lens still counts');
  assert.ok(eyeContactScore(analysis(3, 3, [{ open: 0.27, dx: 0.30, dy: -0.16 }, { open: 0.27, dx: 0.38, dy: -0.16 }])) < 30, 'eyes off to the side');
  assert.equal(eyeContactScore(analysis(0, 0, eyes(0.33, 0), 1)), null, 'old v1 eye record waits for the refresh');
  assert.equal(eyeContactScore({ faces: [] }), null);

  assert.equal(faceFrontScore(analysis(5, 5, [])), 100);
  assert.ok(faceFrontScore(analysis(25, 0, [])) === 50);
  assert.equal(faceFrontScore(analysis(45, 0, [])), 0);
  assert.equal(faceFrontScore({ faces: [{ x: 0, y: 0, width: 0.1, height: 0.1 }] }), null);
  assert.equal(DEFAULT_AUTO_PICK_WEIGHTS.eyeContact, 0);
  assert.equal(DEFAULT_AUTO_PICK_WEIGHTS.faceFront, 0);

  const global = { sharpness: 2.5, meanLuma: 0.45, lumaStdDev: 0.2, darkClip: 0, brightClip: 0 };
  const items = [
    { mediaId: 'closed', analysis: { ...analysis(0, 0, eyes(0.1, 0)), global } },
    { mediaId: 'looking', analysis: { ...analysis(0, 0, eyes(0.34, 0)), global } },
  ];
  const ranked = rankAutoPick(items, { weights: { focus: 0, exposure: 0, composition: 0, faceFront: 0, eyeContact: 100 } });
  assert.deepEqual(ranked.map((item) => item.mediaId), ['looking', 'closed']);
});
