import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Catalog } from '../src/catalog.js';
import { normalizeIdList, normalizePickCount, pickRandomMemories } from '../src/random-picks.js';
import {
  COLLAGE_RATIOS, COLLAGE_TEMPLATES, SHARE_PLATFORMS, cellAt, collageCells, coverCrop, platformPresets, splitPieces, templatesFor,
} from '../public/memory-collage.js';

function seeded(seed = 7) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

function shoot(size) {
  return Array.from({ length: size }, (_, index) => ({
    id: `photo-${String(index).padStart(4, '0')}`,
    capturedAt: new Date(Date.UTC(2026, 10, 20, 6, 0, index * 10)).toISOString(),
    captureGroupId: `group-${index}`,
    isEdited: index % 10 === 0,
    flag: 'none',
    rating: 0,
  }));
}

test('a draw spreads across the shoot and comes back in shooting order', () => {
  const pool = shoot(600);
  const { ids, poolSize } = pickRandomMemories(pool, { count: 6, random: seeded() });
  assert.equal(poolSize, 600);
  assert.equal(ids.length, 6);
  const indexes = ids.map((id) => Number(id.slice(-4)));
  assert.deepEqual([...indexes].sort((a, b) => a - b), indexes, 'shooting order');
  indexes.forEach((index, part) => {
    assert.ok(index >= part * 100 && index < (part + 1) * 100, `pick ${part + 1} from its own sixth (${index})`);
  });
});

test('kept photos stay, recent ones are avoided, pairs count once', () => {
  const pool = shoot(40);
  const keep = ['photo-0003'];
  const exclude = pool.slice(0, 30).map((item) => item.id).filter((id) => id !== 'photo-0003');
  const { ids, kept, reused } = pickRandomMemories(pool, { count: 4, keep, exclude, random: seeded(3) });
  assert.deepEqual(kept, ['photo-0003']);
  assert.ok(ids.includes('photo-0003'));
  assert.equal(ids.filter((id) => !keep.includes(id)).every((id) => !exclude.includes(id)), true);
  assert.equal(reused, false);

  // Too few fresh photos: recent ones may come back, and the result says so.
  const small = pickRandomMemories(shoot(5), { count: 4, exclude: shoot(5).map((item) => item.id), random: seeded() });
  assert.equal(small.ids.length, 4);
  assert.equal(small.reused, true);

  const pair = [
    { id: 'raw-00000001', captureGroupId: 'g1', capturedAt: '2026-01-01T00:00:00Z', isEdited: true },
    { id: 'jpg-00000001', captureGroupId: 'g1', capturedAt: '2026-01-01T00:00:00Z', isEdited: false },
    { id: 'raw-00000002', captureGroupId: 'g2', capturedAt: '2026-01-01T00:01:00Z', isEdited: false },
  ];
  assert.deepEqual(pickRandomMemories(pair, { count: 2 }).ids, ['raw-00000001', 'raw-00000002']);
});

test('preferences: edited-only filters, best weights picks and stars', () => {
  const pool = shoot(200);
  const edited = pickRandomMemories(pool, { count: 5, preference: 'edited', random: seeded(11) });
  assert.ok(edited.ids.every((id) => Number(id.slice(-4)) % 10 === 0));
  assert.equal(edited.poolSize, 20);

  const starred = shoot(100).map((item, index) => (index % 25 === 7 ? { ...item, flag: 'pick', rating: 5 } : item));
  let hits = 0;
  let total = 0;
  for (let seed = 1; seed < 200; seed += 1) {
    const { ids } = pickRandomMemories(starred, { count: 4, random: seeded(seed) });
    total += ids.length;
    hits += ids.filter((id) => Number(id.slice(-4)) % 25 === 7).length;
  }
  // 4 of 100 photos, each worth 8× a plain one: ~25% of draws instead of 4%.
  assert.ok(hits / total > 0.15, `starred share ${hits / total}`);

  assert.throws(() => normalizePickCount(7), /1–6/u);
  assert.equal(normalizePickCount(1), 1);
  assert.throws(() => normalizePickCount('x'), /1–6/u);
  assert.deepEqual(normalizeIdList('a1,a1,,b2'), ['a1', 'b2']);
  assert.throws(() => normalizeIdList('bad id'), /格式/u);
});

test('catalog pool leaves videos out and honours the folder scope', () => {
  const catalog = new Catalog('/nonexistent-library', { databasePath: ':memory:' });
  const insert = catalog.db.prepare(`
    INSERT INTO photos (root_key, id, capture_group_id, name, stem, folder, relative_path, media_type, extension, seen_generation)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'g')
  `);
  insert.run(catalog.rootKey, 'raw-cr-0001', 'raw-cr-0001', 'A.ARW', 'A', 'day/CR', 'day/CR/A.ARW', 'raw', '.arw');
  insert.run(catalog.rootKey, 'raw-c2-0001', 'raw-c2-0001', 'B.ARW', 'B', 'day/C2', 'day/C2/B.ARW', 'raw', '.arw');
  insert.run(catalog.rootKey, 'video-00001', 'video-00001', 'C.MP4', 'C', 'day/C2', 'day/C2/C.MP4', 'video', '.mp4');
  insert.run(catalog.rootKey, 'other-00001', 'other-00001', 'D.ARW', 'D', 'other', 'other/D.ARW', 'raw', '.arw');
  const ids = catalog.memoryCandidates({ folder: 'day', includeSubfolders: true }).map((item) => item.id).sort();
  assert.deepEqual(ids, ['raw-c2-0001', 'raw-cr-0001']);
  assert.deepEqual(catalog.memoryCandidates({ folder: 'day', includeSubfolders: true, excludeIds: ['raw-cr-0001'] })
    .map((item) => item.id), ['raw-c2-0001']);
  catalog.close();
});

test('every count from 2 to 6 has layouts, and cells stay on the canvas', () => {
  for (let count = 1; count <= 6; count += 1) assert.ok(templatesFor(count).length >= 2, `${count} photos`);
  for (const template of COLLAGE_TEMPLATES) {
    for (const ratioKey of Object.keys(COLLAGE_RATIOS)) {
      const ratio = COLLAGE_RATIOS[ratioKey];
      for (const cell of collageCells(template, ratioKey, 'album')) {
        assert.ok(cell.x >= 0 && cell.y >= 0, `${template.key} ${ratioKey}`);
        assert.ok(cell.x + cell.width <= ratio.width + 1 && cell.y + cell.height <= ratio.height + 1, `${template.key} ${ratioKey}`);
      }
    }
  }
  const cells = collageCells(templatesFor(4).find((template) => template.key === 't3'), '1:1', 'thin');
  assert.deepEqual(cells[0], { x: 6, y: 6, width: 528, height: 528, overlay: false });
  assert.equal(cells[1].x - (cells[0].x + cells[0].width), 12, 'thin gutter is 12 px between photos');
});

test('cover crop keeps the cell shape and leans up on portrait photos', () => {
  const landscape = coverCrop(6000, 4000, 500, 500);
  assert.deepEqual(landscape, { x: 1000, y: 0, width: 4000, height: 4000 });
  const portrait = coverCrop(4000, 6000, 1000, 500);
  assert.equal(portrait.width, 4000);
  assert.equal(portrait.height, 2000);
  assert.equal(portrait.y, 6000 * 0.4 - 1000);
  const overlay = collageCells(COLLAGE_TEMPLATES.find((template) => template.key === 't5'), '1:1', 'thin');
  assert.equal(cellAt(overlay, 800, 800), 1, 'the inset wins where it covers the base photo');
  assert.equal(cellAt(overlay, 100, 100), 0);
  assert.deepEqual(splitPieces('8:5').map((piece) => [piece.x, piece.width, piece.height]), [[0, 1080, 1350], [1080, 1080, 1350]]);
});

test('phone sliders show their value centred in the plain right lane', () => {
  const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  const phone = css.slice(css.indexOf('/* Editing on a phone'), css.indexOf('/* Editing on a phone') + 8000);
  assert.doesNotMatch(phone, /--scroll-lane/u, 'the grey lane strip is gone');
  assert.match(phone, /\.editor input\[type="range"\] \{ width: calc\(100% - 4\.15rem\); \}/u);
  // 4.15rem lane + .85rem panel padding = 5rem wide, centred, on the 1.6rem slider line.
  assert.match(phone, /> span > output \{ position: absolute; right: -\.85rem; bottom: 0; display: grid; place-items: center; width: 5rem; height: 1\.6rem;/u);
  assert.match(phone, /\.editor \.control input\[type="range"\] \{ height: 1\.6rem; \}/u);
});

test('share sizes are grouped by app with the recommended size first', () => {
  assert.deepEqual(SHARE_PLATFORMS.map((platform) => platform.name), ['FB', 'IG', 'X', 'Threads']);
  for (const platform of SHARE_PLATFORMS) {
    assert.equal(platform.presets[0].recommended, true, platform.name);
    assert.equal(platform.presets.filter((preset) => preset.recommended).length, 1, platform.name);
    for (const preset of platform.presets) assert.ok(COLLAGE_RATIOS[preset.ratio], `${platform.name} ${preset.ratio}`);
  }
  assert.equal(platformPresets('x')[0].ratio, '16:9');
  assert.equal(platformPresets('nope')[0].ratio, '4:5', 'unknown app falls back to FB');
});

test('signature settings are cleaned up and placed inside the picture', async () => {
  const { normalizeSignature, signatureBox } = await import('../public/memory-collage.js');
  const clean = normalizeSignature({ enabled: 1, text: 'x'.repeat(60), image: 'javascript:alert(1)', position: 'zz', size: 'huge', font: 'comic' });
  assert.equal(clean.text.length, 40);
  assert.equal(clean.image, '', 'only data:image URLs are kept');
  assert.deepEqual([clean.position, clean.size, clean.font, clean.color, clean.photos], ['br', 'medium', 'serif', 'white', true]);
  const measure = (text) => text.length * 20;
  const box = signatureBox(1080, 1350, normalizeSignature({ text: '© LR' }), { measure });
  assert.equal(box.size, Math.round(1080 * 0.036));
  assert.equal(box.x + box.width, 1080 - Math.round(1080 * 0.035), 'right margin');
  assert.equal(box.y + box.height, 1350 - Math.round(1080 * 0.035), 'bottom margin');
  const left = signatureBox(1080, 1080, normalizeSignature({ text: 'a', position: 'tl' }), { measure });
  assert.deepEqual([left.x, left.y], [38, 38]);
  const logo = signatureBox(2160, 1350, normalizeSignature({ image: 'data:image/png;base64,AA', size: 'large' }), {
    measure, logo: { width: 4000, height: 400 },
  });
  assert.ok(logo.width <= 2160 * 0.4, 'a wide logo is capped at 40% of the width');
});

test('a cell can be zoomed and moved, and never shows past the photo edge', async () => {
  const { coverCrop, panAdjust, COLLAGE_TEMPLATES: templates, splitPieces: pieces, platformPresets: presets } = await import('../public/memory-collage.js');
  const auto = coverCrop(6000, 4000, 500, 500);
  const zoomed = coverCrop(6000, 4000, 500, 500, { zoom: 2 });
  assert.equal(zoomed.width, auto.width / 2);
  assert.equal(zoomed.x + zoomed.width / 2, 3000, 'zoom keeps the centre');
  const corner = coverCrop(6000, 4000, 500, 500, { zoom: 2, cx: 0, cy: 0 });
  assert.deepEqual([corner.x, corner.y], [0, 0], 'clamped inside the photo');
  assert.equal(coverCrop(6000, 4000, 500, 500, { zoom: 99 }).width, auto.width / 4, 'zoom tops out at 4×');

  const cell = { x: 0, y: 0, width: 500, height: 500 };
  // Dragging right by 100 cell pixels moves the view left in the photo.
  const moved = panAdjust({ zoom: 2 }, 6000, 4000, cell, 100, 0);
  const after = coverCrop(6000, 4000, 500, 500, moved);
  assert.equal(Math.round(after.x), Math.round(zoomed.x - 100 * (zoomed.width / 500)));
  const far = panAdjust({ zoom: 1 }, 6000, 4000, cell, -99999, 0);
  assert.equal(Math.round(coverCrop(6000, 4000, 500, 500, far).x), 2000, 'stops at the right edge');

  const pano = templates.find((template) => template.key === 'pano3');
  assert.equal(pano.ratio, '12:5');
  assert.deepEqual(pieces('12:5').map((piece) => piece.x), [0, 1080, 2160]);
  assert.ok(presets('ig').some((preset) => preset.ratio === '12:5'));
  assert.ok(presets('threads').some((preset) => preset.ratio === '3:1'));
});

test('library draws come from one random day, kept photos hold the day', async () => {
  const { pickRandomDay, captureDay } = await import('../src/random-picks.js');
  const at = (day, hour, id, extra = {}) => ({ id, captureGroupId: id, capturedAt: `${day}T${String(hour).padStart(2, '0')}:00:00.000Z`, captureTimezone: 'Asia/Taipei', isEdited: false, ...extra });
  // 23:30 UTC on the 20th is the 21st in Taipei.
  assert.equal(captureDay('2026-11-20T23:30:00.000Z', 'Asia/Taipei'), '2026-11-21');
  const library = [
    ...Array.from({ length: 50 }, (_, k) => at('2026-07-21', 2 + (k % 8), `big-${String(k).padStart(4, '0')}`)),
    at('2026-10-16', 3, 'small-0001'), at('2026-10-16', 4, 'small-0002'), at('2026-10-16', 5, 'small-0003', { isEdited: true }),
    at('2026-11-20', 6, 'lone-00001'),
  ];
  const seen = new Map();
  for (let k = 0; k < 200; k += 1) {
    const { day } = pickRandomDay(library, { count: 3, random: () => (k + 0.5) / 200 });
    seen.set(day, (seen.get(day) ?? 0) + 1);
  }
  assert.deepEqual([...seen.keys()].sort(), ['2026-07-21', '2026-10-16'], 'days with too few photos are skipped');
  assert.equal(seen.get('2026-07-21'), seen.get('2026-10-16'), 'each day equally likely, however big');
  const { day, candidates } = pickRandomDay(library, { count: 2, keep: ['lone-00001'] });
  assert.equal(day, '2026-11-20');
  assert.deepEqual(candidates.map((item) => item.id), ['lone-00001']);
  assert.equal(pickRandomDay(library, { count: 2, avoidDays: ['2026-07-21'], random: () => 0 }).day, '2026-10-16', 'recent days are avoided');
  assert.equal(pickRandomDay(library, { count: 1, preference: 'edited' }).day, '2026-10-16', 'edited-only picks a day with edits');
  assert.equal(pickRandomDay([], { count: 2 }).day, null);
});

test('same outfit first: a pause of 10 minutes or more starts a new outfit', async () => {
  const { outfitGroups, pickOutfit } = await import('../src/random-picks.js');
  const item = (k, minute) => ({ id: `photo-${String(k).padStart(4, '0')}`, captureGroupId: `g${k}`, capturedAt: new Date(Date.UTC(2026, 9, 14, 1, 0) + minute * 60_000).toISOString(), isEdited: false });
  const candidates = [];
  // 10 frames, a 15 minute change, 10 frames, a 4 minute pause (same outfit),
  // 5 frames, a 15 minute change, 10 frames, then 2 stragglers after 12 more.
  let minute = 0;
  const add = (n, gapBefore) => { minute += gapBefore; for (let k = 0; k < n; k += 1) { candidates.push(item(candidates.length, minute)); minute += 0.5; } };
  add(10, 0); add(10, 15); add(5, 4); add(10, 15); add(2, 12);
  const groups = outfitGroups(candidates, new Map());
  assert.deepEqual(groups.map((ids) => ids.length), [10, 15, 12], 'short pauses stay, tiny groups join a neighbour');
  const held = pickOutfit(candidates, new Map(), { count: 4, keep: ['photo-0012'] });
  assert.equal(held.outfits, 3);
  assert.deepEqual(held.candidates.map((entry) => entry.id), groups[1]);
  const drawn = pickOutfit(candidates, new Map(), { count: 4, random: () => 0.99 });
  assert.deepEqual(drawn.candidates.map((entry) => entry.id), groups[2]);
  const single = candidates.slice(0, 10);
  assert.equal(pickOutfit(single, new Map(), { count: 4 }).candidates, single, 'one outfit: whole pool');
});

test('統一色調 pulls a set toward its average, within limits', async () => {
  const { channelStats, harmonyParams, applyHarmony } = await import('../public/memory-collage.js');
  const flat = (r, g, b, spread = 20) => {
    const pixels = new Uint8ClampedArray(4 * 64);
    for (let k = 0; k < 64; k += 1) {
      const wobble = (k % 2 ? 1 : -1) * spread;
      pixels.set([r + wobble, g + wobble, b + wobble, 255], k * 4);
    }
    return pixels;
  };
  const warm = flat(180, 120, 90);
  const cool = flat(100, 120, 170);
  const stats = [channelStats(warm), channelStats(cool)];
  assert.deepEqual(stats[0].mean.map(Math.round), [180, 120, 90]);
  const params = harmonyParams(stats, { strength: 0.6 });
  const after = [applyHarmony(Uint8ClampedArray.from(warm), params[0]), applyHarmony(Uint8ClampedArray.from(cool), params[1])].map(channelStats);
  const gap = (left, right) => Math.abs(left.mean[0] - right.mean[0]) + Math.abs(left.mean[2] - right.mean[2]);
  assert.ok(gap(after[0], after[1]) < gap(stats[0], stats[1]) * 0.45, 'red and blue gaps shrink by about 60%');
  assert.deepEqual(harmonyParams([stats[0]]), [null], 'one photo alone is left as it is');
  const contrasty = harmonyParams([channelStats(flat(128, 128, 128, 5)), channelStats(flat(128, 128, 128, 60))], { strength: 1 });
  assert.ok(contrasty[0].gain.every((gain) => gain <= 1.25), 'gain capped');
});

test('cells frame the faces when the person has not framed them', async () => {
  const { faceFocus } = await import('../src/random-picks.js');
  const { coverCrop, panAdjust, FACE_LINE } = await import('../public/memory-collage.js');
  assert.equal(faceFocus([]), null);
  assert.equal(faceFocus(undefined), null);
  // A big face and a small one in the background: only the big one counts.
  assert.deepEqual(faceFocus([{ x: 0.6, y: 0.1, width: 0.1, height: 0.12 }, { x: 0.05, y: 0.5, width: 0.02, height: 0.03 }]),
    { x: 0.6, y: 0.1, width: 0.1, height: 0.12 });
  // Two people of similar size: the box around both.
  assert.deepEqual(faceFocus([{ x: 0.2, y: 0.2, width: 0.1, height: 0.1 }, { x: 0.6, y: 0.25, width: 0.09, height: 0.1 }]),
    { x: 0.2, y: 0.2, width: 0.49, height: 0.15 });

  // A portrait photo (4000×6000) in a wide cell: the face at x=0.7 pulls the
  // crop right, and sits FACE_LINE down the crop.
  const focus = { x: 0.65, y: 0.2, width: 0.1, height: 0.07 };
  const crop = coverCrop(4000, 6000, 1000, 500, null, focus);
  const faceY = (focus.y + focus.height / 2) * 6000;
  assert.ok(Math.abs((faceY - crop.y) / crop.height - FACE_LINE) < 0.001);
  const wide = coverCrop(6000, 4000, 300, 500, null, focus);
  assert.ok(wide.x > (6000 - wide.width) / 2, 'moved toward the face');
  assert.ok(wide.x + wide.width <= 6000);
  // The person's own framing wins over the faces.
  const manual = coverCrop(4000, 6000, 1000, 500, { zoom: 1, cx: 0.5, cy: 0.9 }, focus);
  assert.ok(manual.y > crop.y);
  // Dragging starts from the face-framed view.
  const moved = panAdjust(null, 4000, 6000, { width: 1000, height: 500 }, 0, 0, focus);
  assert.ok(Math.abs(coverCrop(4000, 6000, 1000, 500, moved, focus).y - crop.y) < 1);
});
