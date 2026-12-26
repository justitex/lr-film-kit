// Auto-pick scoring, shared by the server (tests, burst groups) and the browser
// (live re-ranking while the weight sliders move). The Mac stores raw analysis
// per photo; every score below is derived from it here, so weights, the
// close-up mode and the framing rules can change without re-analysing.
//
// Stage 1 signals: focus/sharpness, exposure, composition (shot type from body
// pose joints, joint cuts, eye line, placement) and burst ranking.

export const AUTO_PICK_ANALYSIS_VERSION = 1;

// 正臉 (faceFront) and 眼神 (eyeContact) start at 0 (off) so existing picks do
// not change until asked for.
export const DEFAULT_AUTO_PICK_WEIGHTS = Object.freeze({ focus: 45, exposure: 25, composition: 30, faceFront: 0, eyeContact: 0 });
// v2: head pose and eyes measured again on a 4000 px crop of each face, eyes
// along the corner-to-corner line in pixels. Analyses with faces but an older
// (or no) eye record are refreshed in the background.
export const EYE_CONTACT_VERSION = 2;
// Below this 眼神 score a photo counts as not looking into the lens (the
// 只推薦看鏡頭 switch).
export const EYE_CONTACT_PASS = 50;
export const DEFAULT_BURST_STRENGTH = 50;
export const AUTO_PICK_COMPONENTS = Object.freeze(['focus', 'exposure', 'composition', 'faceFront', 'eyeContact']);

export const SHOT_LABELS = Object.freeze({
  full: '全身', threeQuarter: '七分身', half: '半身', bust: '頭胸', face: '臉部特寫', detail: '局部', none: '無人物',
});

// Base composition score per shot type. Close-up mode favours tight framing,
// including body details without a face (hips, chest and similar crops).
const SHOT_BASE = Object.freeze({
  normal: { full: 85, threeQuarter: 85, half: 82, bust: 75, face: 65, detail: 35 },
  closeUp: { full: 40, threeQuarter: 60, half: 85, bust: 92, face: 90, detail: 90 },
});

const JOINT_CONFIDENCE = 0.3;
const EDGE = 0.035;
const CUT_JOINTS = Object.freeze({
  leftKnee: '膝', rightKnee: '膝', leftAnkle: '腳踝', rightAnkle: '腳踝',
  leftElbow: '手肘', rightElbow: '手肘', leftWrist: '手腕', rightWrist: '手腕',
});

const clamp = (value, minimum = 0, maximum = 100) => Math.min(maximum, Math.max(minimum, value));
const round = (value) => Math.round(value * 10) / 10;

function confident(body, name) {
  const joint = body?.joints?.[name];
  return joint && joint.confidence >= JOINT_CONFIDENCE ? joint : null;
}

function bodyBox(body) {
  const points = Object.values(body?.joints ?? {}).filter((joint) => joint.confidence >= JOINT_CONFIDENCE);
  if (points.length < 2) return null;
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys), count: points.length };
}

function largestFace(faces = []) {
  return faces.reduce((best, face) => (!best || face.width * face.height > best.width * best.height ? face : best), null);
}

// The body nearest the main face, else the one with the most joints.
function mainBody(bodies = [], face = null) {
  const boxes = bodies.map((body) => ({ body, box: bodyBox(body) })).filter((entry) => entry.box);
  if (!boxes.length) return null;
  if (face) {
    const fx = face.x + face.width / 2;
    const fy = face.y + face.height / 2;
    const near = boxes.map((entry) => {
      const nose = confident(entry.body, 'nose') ?? confident(entry.body, 'neck');
      const distance = nose ? Math.hypot(nose.x - fx, nose.y - fy) : Infinity;
      return { ...entry, distance };
    }).sort((left, right) => left.distance - right.distance)[0];
    if (near.distance < 0.25) return near.body;
  }
  return boxes.sort((left, right) => right.box.count - left.box.count)[0].body;
}

/**
 * Shot type and the framing facts the score needs, from stored analysis
 * ({ faces, bodies, person: { coverage, box } }). Coordinates are normalised
 * with a top-left origin.
 */
export function classifyFraming(analysis) {
  const face = largestFace((analysis?.faces ?? []).filter((item) => item.confidence >= 0.5 && item.height >= 0.03));
  const body = mainBody(analysis?.bodies ?? [], face);
  const coverage = Number(analysis?.person?.coverage ?? 0);
  const any = (...names) => names.some((name) => confident(body, name));
  const hasHead = Boolean(face) || any('nose');
  const has = {
    shoulders: any('leftShoulder', 'rightShoulder', 'neck'),
    hips: any('leftHip', 'rightHip', 'root'),
    knees: any('leftKnee', 'rightKnee'),
    ankles: any('leftAnkle', 'rightAnkle'),
  };
  let shot;
  if (!hasHead) {
    // A body part filling the frame without a face: a detail crop.
    shot = coverage >= 0.3 || (body && (has.shoulders || has.hips)) ? 'detail' : 'none';
  } else if (face && face.height >= 0.33) shot = 'face';
  else if (has.ankles) shot = 'full';
  else if (has.knees) shot = 'threeQuarter';
  else if (has.hips) shot = 'half';
  else shot = 'bust';

  const cuts = [];
  if (body) {
    for (const [name, label] of Object.entries(CUT_JOINTS)) {
      const joint = confident(body, name);
      if (!joint) continue;
      if (joint.y >= 1 - EDGE || joint.x <= EDGE || joint.x >= 1 - EDGE) cuts.push(label);
    }
  }
  const subject = face ?? bodyBox(body) ?? analysis?.person?.box ?? null;
  return {
    shot,
    hasPerson: shot !== 'none',
    faceHeight: face ? round(face.height * 100) / 100 : null,
    // Eyes sit roughly 40% down a Vision face box.
    eyeY: face ? face.y + face.height * 0.4 : null,
    headTopCut: Boolean(face && face.y <= 0.01),
    faceSideCut: Boolean(face && (face.x <= 0.01 || face.x + face.width >= 0.99)),
    subjectX: subject ? subject.x + subject.width / 2 : null,
    cuts: [...new Set(cuts)],
  };
}

/** 0–100 composition score, or null when there is nobody to frame. */
export function compositionScore(framing, { closeUp = false } = {}) {
  if (!framing?.hasPerson) return null;
  const mode = closeUp ? 'closeUp' : 'normal';
  let score = SHOT_BASE[mode][framing.shot] ?? 60;
  // Cutting through a knee, ankle, elbow or wrist is the classic framing
  // mistake; cutting mid-thigh or mid-arm is fine and not penalised.
  score -= Math.min(24, framing.cuts.length * 12);
  if (framing.faceSideCut) score -= 10;
  if (framing.headTopCut && !closeUp && framing.shot !== 'face') score -= 10;
  if (framing.eyeY !== null && !['face', 'detail'].includes(framing.shot)) {
    if (Math.abs(framing.eyeY - 1 / 3) <= 0.08) score += 6;
    else if (framing.eyeY > 0.6) score -= 6;
  }
  if (framing.subjectX !== null) {
    const x = framing.subjectX;
    if ([1 / 3, 1 / 2, 2 / 3].some((line) => Math.abs(x - line) <= 0.08)) score += 4;
    else if (x < 0.12 || x > 0.88) score -= 8;
  }
  return clamp(score);
}

/** 0–100 exposure score from clipping and mean brightness of the analysis proxy. */
const clamp01 = (value) => Math.min(1, Math.max(0, value));
const ramp = (value, from, to) => clamp01((value - from) / (to - from));

/**
 * 正臉 0–100: is the main (largest) face turned to the camera? Turned up to
 * 10° or tipped up to 12° counts as facing; 0 at 40°. null without a face or
 * head pose.
 */
export function faceFrontScore(analysis) {
  const face = analysis?.faces?.[0];
  if (!face || !Number.isFinite(face.yaw)) return null;
  const pitch = Math.abs(Number.isFinite(face.pitch) ? face.pitch : 0);
  return clamp(100 * ramp(40 - Math.abs(face.yaw), 0, 30) * ramp(40 - pitch, 0, 28));
}

/**
 * 眼神 0–100: are the main face's eyes open and on the lens? Needs the v2
 * eye measurement. Three parts multiply:
 *  - open: corner-to-corner eye height ratio (closed ≈ 0.1, looking down or a
 *    wink ≈ 0.2, open ≈ 0.3+);
 *  - aim: someone looking into the lens with the head turned rolls the eyes
 *    back, so the gaze is head yaw + 80° × mean pupil offset (fitted on
 *    labelled frames); within 15° counts, 0 at 35°;
 *  - not down: pupils sitting low in the eye (mean dy above −0.17).
 * Calibrated on 65 hand-labelled frames of one shoot: 58 right. Open eyes
 * glancing slightly down are the usual miss.
 */
export function eyeContactScore(analysis) {
  const face = analysis?.faces?.[0];
  if (!face || !Number.isFinite(face.yaw) || !Array.isArray(face.eyes) || !face.eyes.length) return null;
  if (!(analysis.eyes?.v >= 2) || (Number.isFinite(face.eyePixels) && face.eyePixels < 20)) return null;
  const mean = (key) => face.eyes.reduce((sum, eye) => sum + eye[key], 0) / face.eyes.length;
  const lowest = Math.min(...face.eyes.map((eye) => eye.open));
  const open = ramp(mean('open'), 0.2, 0.26) * ramp(lowest, 0.17, 0.23);
  const aim = 1 - ramp(Math.abs(face.yaw + 80 * mean('dx')), 15, 35);
  const notDown = 1 - ramp(mean('dy'), -0.17, -0.05);
  return clamp(100 * open * aim * notDown);
}

export function exposureScore(global) {
  if (!global) return null;
  const bright = Number(global.brightClip ?? 0) * 100;
  const dark = Number(global.darkClip ?? 0) * 100;
  const luma = Number(global.meanLuma ?? 118);
  let score = 100;
  score -= Math.min(50, Math.max(0, bright - 0.3) * 8);
  score -= Math.min(35, Math.max(0, dark - 1) * 4);
  // High-key and low-key looks are allowed; only extreme averages cost.
  score -= Math.max(0, Math.abs(luma - 118) - 55) * 0.8;
  return clamp(score);
}

export function sharpnessValue(analysis) {
  const value = analysis?.subject?.sharpness ?? analysis?.global?.sharpness;
  return Number.isFinite(value) ? Math.log10(1 + Math.max(0, value)) : null;
}

/**
 * Focus scores for a set of photos: 60% rank within the set (scenes differ in
 * texture, so relative sharpness matters) and 40% absolute (an all-blurry set
 * should not look sharp). Returns Map mediaId -> 0–100.
 */
export function focusScores(items) {
  const values = items.map((item) => [item.mediaId, sharpnessValue(item.analysis)]).filter(([, value]) => value !== null);
  const sorted = values.map(([, value]) => value).sort((left, right) => left - right);
  const scores = new Map();
  for (const [mediaId, value] of values) {
    let below = 0;
    while (below < sorted.length && sorted[below] < value) below += 1;
    const percentile = sorted.length > 1 ? (below / (sorted.length - 1)) * 100 : 70;
    // log10 Laplacian variance on a 512px proxy (face/body crop when found):
    // measured ~2.0–3.1 on sharp portraits; below ~1.8 is soft.
    const absolute = clamp(((value - 1.8) / 1.2) * 100);
    scores.set(mediaId, clamp(percentile * 0.6 + absolute * 0.4));
  }
  return scores;
}

export function normalizeWeights(weights = {}) {
  return Object.fromEntries(AUTO_PICK_COMPONENTS.map((key) => {
    const value = Number(weights[key] ?? DEFAULT_AUTO_PICK_WEIGHTS[key]);
    return [key, Number.isFinite(value) ? clamp(value) : DEFAULT_AUTO_PICK_WEIGHTS[key]];
  }));
}

/** Weighted mean of the components that exist; missing ones give their weight away. */
export function combineScore(components, weights) {
  let total = 0;
  let weight = 0;
  for (const key of AUTO_PICK_COMPONENTS) {
    const value = components[key];
    if (value === null || value === undefined || !weights[key]) continue;
    total += value * weights[key];
    weight += weights[key];
  }
  return weight ? total / weight : null;
}

/** Burst adjustment for the photo ranked `rank` (0 = best) in its group. */
export function burstAdjustment(rank, size, strength = DEFAULT_BURST_STRENGTH) {
  if (size < 2) return 0;
  const amount = clamp(Number(strength)) / 100;
  if (rank === 0) return 8 * amount;
  return -Math.min(35, 10 + 5 * (rank - 1)) * amount;
}

/**
 * Scores and ranks `items` ({ mediaId, analysis }) with `bursts` (arrays of
 * mediaIds shot together). Returns items sorted best first with
 * { score, base, components, framing, burst: { size, rank } }.
 */
export function rankAutoPick(items, { weights = DEFAULT_AUTO_PICK_WEIGHTS, closeUp = false, burstStrength = DEFAULT_BURST_STRENGTH, bursts = [] } = {}) {
  const cleanWeights = normalizeWeights(weights);
  const focus = focusScores(items);
  const scored = items.map((item) => {
    const framing = classifyFraming(item.analysis);
    const components = {
      focus: focus.get(item.mediaId) ?? null,
      exposure: exposureScore(item.analysis?.global),
      composition: compositionScore(framing, { closeUp }),
      faceFront: faceFrontScore(item.analysis),
      eyeContact: eyeContactScore(item.analysis),
    };
    const base = combineScore(components, cleanWeights);
    return { ...item, framing, components, base, score: base, burst: null };
  }).filter((item) => item.base !== null);
  const byId = new Map(scored.map((item) => [item.mediaId, item]));
  for (const group of bursts) {
    const members = group.map((id) => byId.get(id)).filter(Boolean).sort((left, right) => right.base - left.base);
    members.forEach((member, rank) => {
      member.burst = { size: members.length, rank };
      member.score = clamp(member.base + burstAdjustment(rank, members.length, burstStrength));
    });
  }
  return scored.sort((left, right) => right.score - left.score || String(left.mediaId).localeCompare(String(right.mediaId)));
}

// ---------------------------------------------------------------------------
// Time / scene segments. A shoot with several themes (outfits, locations)
// usually splits in time too: a break between consecutive frames plus a change
// in colour (background or clothing) starts a new segment. Segments then give
// each theme a guaranteed share of the picks and a rank bonus inside it, so a
// short scene's best frames are not crowded out by a long, strong one.
//
// analysis.color = { v, scene: [15], outfit: [15] | null }: colour histograms
// of the background (outside the person box) and of the clothing (person box
// below the face): 12 hue bins weighted by saturation plus dark / mid / light
// neutral bins, each summing to 1.

export const COLOR_SIGNATURE_VERSION = 1;
export const COLOR_BINS = 15;
export const DEFAULT_SEGMENT_GUARANTEE = 50;
export const DEFAULT_SEGMENT_BONUS = 100;

const SEGMENT_RULES = Object.freeze({
  breakMinutes: 20, // always a new segment after this long a pause
  colorGapMinutes: 2, // a colour change only counts after a pause this long
  sceneChange: 0.35,
  outfitChange: 0.4,
  mergeSimilar: 0.18, // neighbours this alike (and < 60 min apart) are one theme
  minimumShare: 0.04, // smaller segments fold into their closest neighbour
  minimumSize: 3,
});

/** Half the L1 distance of two histograms: 0 identical … 1 disjoint. */
export function colorDistance(left, right) {
  if (!left || !right || left.length !== right.length) return null;
  let sum = 0;
  for (let index = 0; index < left.length; index += 1) sum += Math.abs(left[index] - right[index]);
  return sum / 2;
}

function meanHistogram(histograms) {
  const present = histograms.filter(Boolean);
  if (!present.length) return null;
  const mean = new Array(present[0].length).fill(0);
  for (const histogram of present) histogram.forEach((value, index) => { mean[index] += value / present.length; });
  return mean;
}

const timeOf = (item) => {
  const value = Date.parse(item.capturedAt ?? '');
  return Number.isFinite(value) ? value : null;
};

function describeSegment(members) {
  const times = members.map(timeOf).filter((value) => value !== null);
  return {
    ids: members.map((item) => item.mediaId),
    start: times.length ? new Date(Math.min(...times)).toISOString() : null,
    end: times.length ? new Date(Math.max(...times)).toISOString() : null,
    scene: meanHistogram(members.map((item) => item.analysis?.color?.scene)),
    outfit: meanHistogram(members.map((item) => item.analysis?.color?.outfit)),
  };
}

function segmentDistance(left, right) {
  const values = [colorDistance(left.scene, right.scene), colorDistance(left.outfit, right.outfit)].filter((value) => value !== null);
  return values.length ? Math.max(...values) : null;
}

const gapMinutes = (left, right) => {
  const end = Date.parse(left.end ?? '');
  const start = Date.parse(right.start ?? '');
  return Number.isFinite(end) && Number.isFinite(start) ? (start - end) / 60_000 : 0;
};

/**
 * Splits `items` ({ mediaId, capturedAt, analysis }) into time/scene segments,
 * in shooting order. Returns [{ ids, start, end, scene, outfit }].
 */
export function autoPickSegments(items, rules = SEGMENT_RULES) {
  const ordered = [...items].sort((left, right) => (timeOf(left) ?? 0) - (timeOf(right) ?? 0)
    || String(left.name ?? left.mediaId).localeCompare(String(right.name ?? right.mediaId)));
  if (!ordered.length) return [];
  // 1. Walk in time order against the running mean of the current segment.
  const raw = [];
  let members = [];
  let scene = [];
  let outfit = [];
  let lastTime = null;
  for (const item of ordered) {
    const time = timeOf(item);
    const gap = time !== null && lastTime !== null ? (time - lastTime) / 60_000 : 0;
    let split = false;
    if (members.length) {
      if (gap >= rules.breakMinutes) split = true;
      else if (gap >= rules.colorGapMinutes) {
        const color = item.analysis?.color;
        const sceneChange = colorDistance(color?.scene, meanHistogram(scene));
        const outfitChange = colorDistance(color?.outfit, meanHistogram(outfit));
        split = (sceneChange ?? 0) >= rules.sceneChange || (outfitChange ?? 0) >= rules.outfitChange;
      }
    }
    if (split) {
      raw.push(members);
      members = [];
      scene = [];
      outfit = [];
    }
    members.push(item);
    // Recent frames only, so a slow drift (sunset) does not pin the old look.
    scene = [...scene, item.analysis?.color?.scene].slice(-12);
    outfit = [...outfit, item.analysis?.color?.outfit].slice(-12);
    if (time !== null) lastTime = time;
  }
  raw.push(members);
  let segments = raw.map(describeSegment);
  // 2. Neighbours that look alike and are not far apart are one theme (a
  //    pause to change lens, not to change outfit). Again after step 3, as
  //    removing a stray frame can leave two alike neighbours side by side.
  const mergeAlike = () => {
    for (let index = 1; index < segments.length;) {
      const distance = segmentDistance(segments[index - 1], segments[index]);
      if (distance !== null && distance < rules.mergeSimilar && gapMinutes(segments[index - 1], segments[index]) < 60) {
        segments.splice(index - 1, 2, mergeSegments(segments[index - 1], segments[index], ordered));
      } else index += 1;
    }
  };
  mergeAlike();
  // 3. Tiny segments (a few stray frames) join the closer-looking neighbour.
  const minimum = Math.max(rules.minimumSize, Math.ceil(ordered.length * rules.minimumShare));
  for (;;) {
    if (segments.length < 2) break;
    const index = segments.findIndex((segment) => segment.ids.length < minimum);
    if (index < 0) break;
    const closeness = (other) => {
      const [first, second] = other < index ? [segments[other], segments[index]] : [segments[index], segments[other]];
      return [segmentDistance(first, second) ?? 1, Math.abs(gapMinutes(first, second))];
    };
    const target = [index - 1, index + 1].filter((other) => other >= 0 && other < segments.length)
      .map((other) => ({ other, key: closeness(other) }))
      .sort((left, right) => left.key[0] - right.key[0] || left.key[1] - right.key[1])[0].other;
    const [first, second] = [Math.min(index, target), Math.max(index, target)];
    segments.splice(first, 2, mergeSegments(segments[first], segments[second], ordered));
  }
  mergeAlike();
  return segments.map((segment, index) => ({ ...segment, index }));
}

function mergeSegments(left, right, ordered) {
  const ids = new Set([...left.ids, ...right.ids]);
  return describeSegment(ordered.filter((item) => ids.has(item.mediaId)));
}

/** Rank bonus inside a segment: 1st +10, 2nd +9 … 10th +1, scaled by strength 0–100. */
export function segmentBonus(rank, strength = DEFAULT_SEGMENT_BONUS) {
  return Math.max(0, 10 - rank) * (clamp(Number(strength)) / 100);
}

/**
 * Adds the segment rank bonus to ranked items in place and re-sorts them.
 * Sets item.segment = { index, rank, size, bonus }.
 */
export function applySegments(ranked, segments, { bonus = DEFAULT_SEGMENT_BONUS } = {}) {
  const byId = new Map(ranked.map((item) => [item.mediaId, item]));
  for (const segment of segments) {
    const members = segment.ids.map((id) => byId.get(id)).filter(Boolean).sort((left, right) => right.score - left.score);
    members.forEach((member, rank) => {
      const extra = segmentBonus(rank, bonus);
      member.segment = { index: segment.index, rank, size: members.length, bonus: extra };
      member.score += extra;
    });
  }
  return ranked.sort((left, right) => right.score - left.score || String(left.mediaId).localeCompare(String(right.mediaId)));
}

/**
 * Picks `count` items: first each segment's guaranteed minimum (its share of
 * the photos × `guarantee`%, e.g. 30% of the photos at 50% → at least 15% of
 * the picks), best first, then the rest by score. Returns items best first.
 */
export function selectAutoPicks(ranked, count, segments = [], { guarantee = DEFAULT_SEGMENT_GUARANTEE } = {}) {
  const wanted = Math.min(count, ranked.length);
  const chosen = new Set();
  const factor = clamp(Number(guarantee)) / 100;
  if (factor > 0 && segments.length > 1) {
    const available = new Set(ranked.map((item) => item.mediaId));
    const total = segments.reduce((sum, segment) => sum + segment.ids.filter((id) => available.has(id)).length, 0);
    const quotas = segments.map((segment) => {
      const size = segment.ids.filter((id) => available.has(id)).length;
      return { segment, quota: total ? Math.round((wanted * size * factor) / total) : 0 };
    });
    // Rounding up several segments can overshoot; trim the largest quotas.
    while (quotas.reduce((sum, entry) => sum + entry.quota, 0) > wanted) {
      quotas.sort((left, right) => right.quota - left.quota)[0].quota -= 1;
    }
    for (const { segment, quota } of quotas) {
      const ids = new Set(segment.ids);
      ranked.filter((item) => ids.has(item.mediaId)).slice(0, quota).forEach((item) => chosen.add(item.mediaId));
    }
  }
  for (const item of ranked) {
    if (chosen.size >= wanted) break;
    chosen.add(item.mediaId);
  }
  return ranked.filter((item) => chosen.has(item.mediaId));
}
