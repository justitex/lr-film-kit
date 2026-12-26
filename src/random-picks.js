import { autoPickSegments } from '../public/auto-pick-score.js';

// "隨機回憶": a few photos drawn at random from a whole folder, spread across
// the shoot instead of clumped in one burst. The person can re-draw, keep the
// ones they like (keep) and avoid what they have just seen (exclude).

export const RANDOM_PICK_MIN = 1;
export const RANDOM_PICK_MAX = 6;
export const RANDOM_PICK_PREFERENCES = Object.freeze(['best', 'all', 'edited']);

const IDENTIFIER = /^[A-Za-z0-9_-]{1,128}$/u;

export function normalizeIdList(value, limit = 60) {
  const items = Array.isArray(value) ? value : String(value ?? '').split(',');
  const ids = [];
  for (const raw of items) {
    const id = String(raw).trim();
    if (!id) continue;
    if (!IDENTIFIER.test(id)) throw new TypeError('照片代號格式不正確');
    if (!ids.includes(id)) ids.push(id);
    if (ids.length >= limit) break;
  }
  return ids;
}

export function normalizePickCount(value) {
  const count = Number(value ?? 4);
  if (!Number.isSafeInteger(count) || count < RANDOM_PICK_MIN || count > RANDOM_PICK_MAX) {
    throw new TypeError(`張數須為 ${RANDOM_PICK_MIN}–${RANDOM_PICK_MAX}`);
  }
  return count;
}

// How much more likely a photo is to come up, by what the person already said
// about it. 'all' ignores markers; 'edited' only draws edited RAWs.
function weightFor(candidate, preference) {
  if (preference !== 'best') return 1;
  let weight = 1;
  if (candidate.flag === 'pick') weight += 3;
  if (candidate.rating >= 3) weight += candidate.rating - 1;
  if (candidate.isEdited) weight += 1;
  return weight;
}

function weightedChoice(items, weights, random) {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let target = random() * total;
  for (let index = 0; index < items.length; index += 1) {
    target -= weights[index];
    if (target < 0) return index;
  }
  return items.length - 1;
}

// candidates: [{ id, capturedAt, captureGroupId, isEdited, flag, rating }]
// Videos and rejected photos must already be out. One photo per capture group
// (RAW+JPEG pairs). The time-ordered pool is cut into as many equal parts as
// there are open slots and one photo is drawn from each part, so a long shoot
// gives a beginning, middle and end rather than five frames of one burst.
export function pickRandomMemories(candidates, {
  count = 4, preference = 'best', keep = [], exclude = [], random = Math.random,
} = {}) {
  const total = normalizePickCount(count);
  const mode = RANDOM_PICK_PREFERENCES.includes(preference) ? preference : 'best';
  const byGroup = new Map();
  for (const candidate of candidates) {
    if (mode === 'edited' && !candidate.isEdited) continue;
    const group = candidate.captureGroupId || candidate.id;
    const existing = byGroup.get(group);
    // Prefer the edited/RAW member of a pair.
    if (!existing || (candidate.isEdited && !existing.isEdited)) byGroup.set(group, candidate);
  }
  const pool = [...byGroup.values()].sort((a, b) => String(a.capturedAt ?? '').localeCompare(String(b.capturedAt ?? ''))
    || a.id.localeCompare(b.id));
  const poolIds = new Set(pool.map((item) => item.id));
  const kept = normalizeIdList(keep, RANDOM_PICK_MAX).filter((id) => poolIds.has(id)).slice(0, total);
  const keptGroups = new Set(pool.filter((item) => kept.includes(item.id)).map((item) => item.captureGroupId || item.id));
  const excluded = new Set(normalizeIdList(exclude, 60));

  const open = pool.filter((item) => !keptGroups.has(item.captureGroupId || item.id));
  // Skip what was just shown, unless that would leave too few to fill the slots.
  const fresh = open.filter((item) => !excluded.has(item.id));
  const slots = total - kept.length;
  const source = fresh.length >= slots ? fresh : open;

  const drawn = [];
  if (slots > 0 && source.length) {
    const parts = Math.min(slots, source.length);
    for (let part = 0; part < parts; part += 1) {
      const start = Math.floor((part * source.length) / parts);
      const end = Math.floor(((part + 1) * source.length) / parts);
      const segment = source.slice(start, Math.max(end, start + 1));
      const index = weightedChoice(segment, segment.map((item) => weightFor(item, mode)), random);
      drawn.push(segment[index].id);
    }
  }
  const chosen = new Set([...kept, ...drawn]);
  // Shown in shooting order, the way a memory is told.
  const ids = pool.filter((item) => chosen.has(item.id)).map((item) => item.id);
  return { ids, kept, poolSize: pool.length, reused: source === open && excluded.size > 0 && slots > 0 };
}

// --- One day from the whole library --------------------------------------

const dayFormatters = new Map();
// The shooting day on the camera's own clock, as YYYY-MM-DD (null without a
// capture time).
export function captureDay(capturedAt, timeZone) {
  if (!capturedAt) return null;
  const date = new Date(capturedAt);
  if (Number.isNaN(date.getTime())) return null;
  const key = timeZone || '';
  if (!dayFormatters.has(key)) {
    let formatter;
    try {
      formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || undefined, year: 'numeric', month: '2-digit', day: '2-digit' });
    } catch {
      formatter = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });
    }
    dayFormatters.set(key, formatter);
  }
  return dayFormatters.get(key).format(date);
}

// Picks the day a library-wide draw comes from: the day of the first kept
// photo, otherwise a random day with enough photos (each day equally likely,
// so a 4,000 photo shoot does not crowd out a 60 photo afternoon), avoiding
// recently shown days while others are left. Returns { day, candidates }.
export function pickRandomDay(candidates, {
  count = 4, preference = 'best', keep = [], avoidDays = [], random = Math.random,
} = {}) {
  const total = normalizePickCount(count);
  const usable = preference === 'edited' ? candidates.filter((item) => item.isEdited) : candidates;
  const byDay = new Map();
  for (const item of usable) {
    const day = captureDay(item.capturedAt, item.captureTimezone);
    if (!day) continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(item);
  }
  if (!byDay.size) return { day: null, candidates: [], days: 0 };
  const kept = normalizeIdList(keep, RANDOM_PICK_MAX);
  const keptItem = kept.length ? usable.find((item) => item.id === kept[0]) : null;
  let day = keptItem ? captureDay(keptItem.capturedAt, keptItem.captureTimezone) : null;
  if (!day || !byDay.has(day)) {
    const days = [...byDay.keys()].sort();
    const groups = (photos) => new Set(photos.map((item) => item.captureGroupId || item.id)).size;
    const enough = days.filter((key) => groups(byDay.get(key)) >= total);
    const pool = enough.length ? enough : days;
    const avoid = new Set(avoidDays);
    const fresh = pool.filter((key) => !avoid.has(key));
    const choices = fresh.length ? fresh : pool;
    day = choices[Math.min(choices.length - 1, Math.floor(random() * choices.length))];
  }
  return { day, candidates: byDay.get(day), days: byDay.size };
}

// --- Same outfit first ----------------------------------------------------

// Outfit groups of a shoot, in shooting order. A change of clothes means a
// pause, so the main cut is a gap of OUTFIT_BREAK_MINUTES or more between
// consecutive frames (on 20261014 the two 15-minute pauses are exactly the
// two changes). auto-pick's time/colour segments add their cuts too. The
// clothing colour histograms alone are not used to join or split: they mix
// in skin and the backdrop, and same and different outfits measured alike.
// Groups smaller than 3 frames join the neighbour closest in time.
export const OUTFIT_BREAK_MINUTES = 10;

export function outfitGroups(candidates, analyses = new Map()) {
  const ordered = candidates.filter((item) => Number.isFinite(Date.parse(item.capturedAt ?? '')))
    .sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt));
  if (ordered.length < 2) return [];
  const cuts = new Set();
  const analysed = ordered.filter((item) => analyses.get(item.id))
    .map((item) => ({ mediaId: item.id, capturedAt: item.capturedAt, analysis: analyses.get(item.id) }));
  if (analysed.length >= 2) {
    for (const segment of autoPickSegments(analysed).slice(1)) cuts.add(segment.ids[0]);
  }
  const groups = [[ordered[0]]];
  for (let index = 1; index < ordered.length; index += 1) {
    const gap = (Date.parse(ordered[index].capturedAt) - Date.parse(ordered[index - 1].capturedAt)) / 60_000;
    if (gap >= OUTFIT_BREAK_MINUTES || cuts.has(ordered[index].id)) groups.push([]);
    groups.at(-1).push(ordered[index]);
  }
  const time = (item) => Date.parse(item.capturedAt);
  for (let index = groups.findIndex((group) => group.length < 3); index >= 0 && groups.length > 1;
    index = groups.findIndex((group) => group.length < 3)) {
    const before = index > 0 ? time(groups[index][0]) - time(groups[index - 1].at(-1)) : Infinity;
    const after = index < groups.length - 1 ? time(groups[index + 1][0]) - time(groups[index].at(-1)) : Infinity;
    const target = before <= after ? index - 1 : index + 1;
    groups[target] = target < index ? [...groups[target], ...groups[index]] : [...groups[index], ...groups[target]];
    groups.splice(index, 1);
  }
  return groups.map((group) => group.map((item) => item.id));
}

// Narrows the pool to one outfit: the kept photo's, otherwise a random outfit
// with enough photos (each equally likely). Returns { candidates, outfits }.
export function pickOutfit(candidates, analyses, { count = 4, keep = [], random = Math.random } = {}) {
  const groups = outfitGroups(candidates, analyses);
  if (groups.length < 2) return { candidates, outfits: groups.length };
  const byId = new Map(candidates.map((item) => [item.id, item]));
  const captures = (ids) => new Set(ids.map((id) => byId.get(id)?.captureGroupId || id)).size;
  const kept = normalizeIdList(keep, RANDOM_PICK_MAX);
  let chosen = kept.length ? groups.find((ids) => ids.includes(kept[0])) : null;
  if (!chosen) {
    const enough = groups.filter((ids) => captures(ids) >= normalizePickCount(count));
    if (!enough.length) return { candidates, outfits: groups.length };
    chosen = enough[Math.min(enough.length - 1, Math.floor(random() * enough.length))];
  }
  const wanted = new Set(chosen);
  // RAW+JPEG twins follow their partner into the group.
  const groupsWanted = new Set(chosen.map((id) => byId.get(id)?.captureGroupId || id));
  return {
    candidates: candidates.filter((item) => wanted.has(item.id) || groupsWanted.has(item.captureGroupId || item.id)),
    outfits: groups.length,
  };
}

// The box around the faces worth framing: the largest face and any other
// face at least a third of its size (people posing together), or null.
export function faceFocus(faces) {
  if (!Array.isArray(faces) || !faces.length) return null;
  const valid = faces.filter((face) => [face?.x, face?.y, face?.width, face?.height].every(Number.isFinite) && face.width > 0 && face.height > 0);
  if (!valid.length) return null;
  const area = (face) => face.width * face.height;
  const largest = Math.max(...valid.map(area));
  const group = valid.filter((face) => area(face) >= largest / 3);
  const left = Math.min(...group.map((face) => face.x));
  const top = Math.min(...group.map((face) => face.y));
  const right = Math.max(...group.map((face) => face.x + face.width));
  const bottom = Math.max(...group.map((face) => face.y + face.height));
  const round = (value) => Math.round(value * 10_000) / 10_000;
  return { x: round(left), y: round(top), width: round(right - left), height: round(bottom - top) };
}
