// Canonical, user-facing areas in display order.
export const SKIN_AREA_VALUES = Object.freeze(['face', 'arms', 'torso', 'hips', 'thighs', 'calves']);
// Storage bit positions. Never reorder: index 2 is the pre-024 combined
// 'legs' area that old recipes still carry.
export const SKIN_AREA_BITS = Object.freeze(['face', 'arms', 'legs', 'torso', 'hips', 'thighs', 'calves']);
// Old 'legs' covered hip→knee→ankle, which is exactly thighs + calves now;
// hips stay off so old recipes never widen.
const LEGACY_SKIN_AREAS = Object.freeze({ legs: Object.freeze(['thighs', 'calves']) });
// 0.2 chosen from 56 real poses: below it the hips are usually out of frame.
const HIP_CONFIDENCE = 0.2;

const MAX_FACES = 8;
const MAX_BODIES = 4;
const MAX_ELLIPSES = 24;
const MAX_SEGMENTS = 24;

function finitePoint(point, minimumConfidence = 0.25) {
  const x = Number(point?.x);
  const y = Number(point?.y);
  const confidence = Number(point?.confidence ?? 1);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(confidence)
    || x < 0 || x > 1 || y < 0 || y > 1 || confidence < minimumConfidence) return null;
  return { x, y, confidence };
}

function distance(left, right) {
  return Math.hypot(left.x - right.x, left.y - right.y);
}

function midpoint(left, right) {
  return { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 };
}

function clamp(value, minimum = 0, maximum = 1) {
  return Math.max(minimum, Math.min(maximum, value));
}

export function normalizeSkinAreas(input, fallback = ['face']) {
  if (input === undefined || input === null) return [...fallback];
  if (!Array.isArray(input)) throw new TypeError('skinSmoothingAreas must be an array');
  const requested = new Set();
  for (const value of input.map(String)) {
    if (LEGACY_SKIN_AREAS[value]) {
      for (const area of LEGACY_SKIN_AREAS[value]) requested.add(area);
    } else if (SKIN_AREA_VALUES.includes(value)) {
      requested.add(value);
    } else {
      throw new TypeError(`skinSmoothingAreas must contain only: ${SKIN_AREA_VALUES.join(', ')}`);
    }
  }
  return SKIN_AREA_VALUES.filter((value) => requested.has(value));
}

export function normalizeBodies(input) {
  if (!Array.isArray(input)) return [];
  return input.slice(0, MAX_BODIES).map((body) => {
    const joints = {};
    for (const [name, value] of Object.entries(body?.joints ?? {})) {
      const point = finitePoint(value, 0.15);
      if (point) joints[name] = point;
    }
    return { joints };
  }).filter((body) => Object.keys(body.joints).length > 0);
}

// Hip/buttock band: a capsule across both hips, pushed down along the body
// axis. Needs both hips with good confidence plus a direction (shoulders or
// knees); otherwise nothing is guessed.
export function hipRegion(body, shoulders = null, scale = 0) {
  const leftHip = finitePoint(body?.joints?.leftHip, HIP_CONFIDENCE);
  const rightHip = finitePoint(body?.joints?.rightHip, HIP_CONFIDENCE);
  if (!leftHip || !rightHip) return null;
  const hipWidth = distance(leftHip, rightHip);
  if (hipWidth < 0.02) return null;
  const center = midpoint(leftHip, rightHip);
  let axis = null;
  if (shoulders && distance(shoulders, center) >= 0.025) {
    axis = { x: center.x - shoulders.x, y: center.y - shoulders.y };
  } else {
    const knees = ['leftKnee', 'rightKnee'].map((name) => finitePoint(body.joints[name])).filter(Boolean);
    if (knees.length) {
      const knee = knees.reduce((sum, point) => ({ x: sum.x + point.x / knees.length, y: sum.y + point.y / knees.length }), { x: 0, y: 0 });
      if (distance(knee, center) >= 0.025) axis = { x: knee.x - center.x, y: knee.y - center.y };
    }
  }
  if (!axis) return null;
  const length = Math.hypot(axis.x, axis.y);
  const shift = hipWidth * 0.35;
  const offset = { x: (axis.x / length) * shift, y: (axis.y / length) * shift };
  // Widen past the joints: hip joints sit inside the body outline.
  const spread = 0.35;
  const along = { x: (rightHip.x - leftHip.x) * spread, y: (rightHip.y - leftHip.y) * spread };
  return {
    start: { x: clamp(leftHip.x - along.x + offset.x), y: clamp(leftHip.y - along.y + offset.y) },
    end: { x: clamp(rightHip.x + along.x + offset.x), y: clamp(rightHip.y + along.y + offset.y) },
    // Side and rear views collapse the hip joints together, so keep a floor
    // tied to body size; the person mask and skin test still bound it.
    radius: clamp(Math.max(hipWidth * 0.55, scale * 0.2), 0.012, 0.1),
  };
}

export function buildPortraitRegions(facesInput, bodiesInput, areasInput = ['face']) {
  const areas = new Set(normalizeSkinAreas(areasInput));
  const ellipses = [];
  const exclusions = [];
  const segments = [];
  const addEllipse = (cx, cy, rx, ry) => {
    if (ellipses.length >= MAX_ELLIPSES) return;
    if (![cx, cy, rx, ry].every(Number.isFinite) || rx <= 0 || ry <= 0) return;
    ellipses.push({ cx: clamp(cx), cy: clamp(cy), rx: clamp(rx, 0.004, 0.5), ry: clamp(ry, 0.004, 0.5) });
  };
  const addExclusion = (cx, cy, rx, ry) => {
    if (exclusions.length >= MAX_FACES) return;
    if (![cx, cy, rx, ry].every(Number.isFinite) || rx <= 0 || ry <= 0) return;
    exclusions.push({ cx: clamp(cx), cy: clamp(cy), rx: clamp(rx, 0.004, 0.5), ry: clamp(ry, 0.004, 0.5) });
  };
  const addSegment = (start, end, radius, extendEnd = 0) => {
    if (segments.length >= MAX_SEGMENTS || !start || !end || distance(start, end) < 0.005) return;
    const extended = {
      x: clamp(end.x + (end.x - start.x) * extendEnd),
      y: clamp(end.y + (end.y - start.y) * extendEnd),
    };
    segments.push({ x1: start.x, y1: start.y, x2: extended.x, y2: extended.y, radius: clamp(radius, 0.006, 0.1) });
  };

  for (const face of (Array.isArray(facesInput) ? facesInput : []).slice(0, MAX_FACES)) {
    const x = Number(face?.x); const y = Number(face?.y);
    const width = Number(face?.width); const height = Number(face?.height);
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue;
    const values = [x + width * 0.5, y + height * 0.53, width * 0.58, height * 0.68];
    if (areas.has('face')) addEllipse(...values);
    else addExclusion(...values);
  }

  for (const body of normalizeBodies(bodiesInput)) {
    const joint = (name) => finitePoint(body.joints[name]);
    const leftShoulder = joint('leftShoulder'); const rightShoulder = joint('rightShoulder');
    const leftHip = joint('leftHip'); const rightHip = joint('rightHip');
    const neck = joint('neck'); const root = joint('root');
    const shoulders = leftShoulder && rightShoulder ? midpoint(leftShoulder, rightShoulder) : neck;
    const hips = leftHip && rightHip ? midpoint(leftHip, rightHip) : root;
    const shoulderWidth = leftShoulder && rightShoulder ? distance(leftShoulder, rightShoulder) : 0;
    const torsoHeight = shoulders && hips ? distance(shoulders, hips) : 0;
    const scale = clamp(Math.max(shoulderWidth, torsoHeight, 0.08), 0.08, 0.45);

    if (areas.has('arms')) {
      for (const side of ['left', 'right']) {
        const shoulder = joint(`${side}Shoulder`);
        const elbow = joint(`${side}Elbow`);
        const wrist = joint(`${side}Wrist`);
        addSegment(shoulder, elbow, scale * 0.105);
        addSegment(elbow, wrist, scale * 0.085, 0.18);
        if (wrist) addEllipse(wrist.x, wrist.y, scale * 0.105, scale * 0.105);
      }
    }
    // Thighs and calves keep the exact geometry of the old combined 'legs'.
    for (const side of ['left', 'right']) {
      const hip = joint(`${side}Hip`);
      const knee = joint(`${side}Knee`);
      const ankle = joint(`${side}Ankle`);
      if (areas.has('thighs')) addSegment(hip, knee, scale * 0.13);
      if (areas.has('calves')) {
        addSegment(knee, ankle, scale * 0.1, 0.12);
        if (ankle) addEllipse(ankle.x, ankle.y, scale * 0.13, scale * 0.09);
      }
    }
    if (areas.has('hips')) {
      const hipBand = hipRegion(body, shoulders, scale);
      if (hipBand) addSegment(hipBand.start, hipBand.end, hipBand.radius);
    }
    if (areas.has('torso') && shoulders && hips && torsoHeight >= 0.025) {
      const center = midpoint(shoulders, hips);
      addEllipse(center.x, center.y, Math.max(shoulderWidth * 0.58, scale * 0.4), Math.max(torsoHeight * 0.6, scale * 0.45));
    }
  }

  return { ellipses, segments, exclusions };
}
