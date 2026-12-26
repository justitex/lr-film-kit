// Collage layouts for 隨機回憶. The 2–4 photo templates, canvas ratios,
// spacing and overlay frames follow the crop room page
// (LR-film-handoff/[相片裁切] crop-room.html); 5 and 6 photo layouts are new.
// Cells are fractions of the canvas; overlay cells sit on top with a frame.

export const COLLAGE_TEMPLATES = Object.freeze([
  { key: 's1', name: '滿版', cells: [{ x: 0, y: 0, w: 1, h: 1 }] },
  // One photo across a 2 or 3 picture carousel; choosing it also picks the
  // matching size (ratio).
  { key: 'pano2', name: '超寬・2 張連拼', ratio: '8:5', cells: [{ x: 0, y: 0, w: 1, h: 1 }] },
  { key: 'pano3', name: '超寬・3 張連拼', ratio: '12:5', cells: [{ x: 0, y: 0, w: 1, h: 1 }] },
  { key: 't8', name: '大留白・單圖', cells: [{ x: 0.1, y: 0.14, w: 0.8, h: 0.6 }] },
  { key: 't11', name: '雙拼・並排', cells: [{ x: 0, y: 0, w: 0.5, h: 1 }, { x: 0.5, y: 0, w: 0.5, h: 1 }] },
  { key: 't12', name: '雙拼・上下', cells: [{ x: 0, y: 0, w: 1, h: 0.5 }, { x: 0, y: 0.5, w: 1, h: 0.5 }] },
  { key: 't5', name: '子母・角落疊圖', cells: [{ x: 0, y: 0, w: 1, h: 1 }, { x: 0.6, y: 0.62, w: 0.34, h: 0.34, overlay: true }] },
  { key: 't9', name: '大留白・對角', cells: [{ x: 0.08, y: 0.1, w: 0.38, h: 0.36 }, { x: 0.54, y: 0.5, w: 0.38, h: 0.36 }] },
  { key: 't10', name: '大留白・居中直欄', cells: [{ x: 0.3, y: 0.06, w: 0.4, h: 0.4 }, { x: 0.3, y: 0.52, w: 0.4, h: 0.4 }] },
  { key: 't4', name: '一大二小', cells: [{ x: 0, y: 0, w: 0.62, h: 1 }, { x: 0.62, y: 0, w: 0.38, h: 0.5 }, { x: 0.62, y: 0.5, w: 0.38, h: 0.5 }] },
  { key: 'm3', name: '三連・直欄', cells: [{ x: 0, y: 0, w: 1 / 3, h: 1 }, { x: 1 / 3, y: 0, w: 1 / 3, h: 1 }, { x: 2 / 3, y: 0, w: 1 / 3, h: 1 }] },
  { key: 't6', name: '子母・中央疊圖', cells: [{ x: 0, y: 0, w: 0.5, h: 1 }, { x: 0.5, y: 0, w: 0.5, h: 1 }, { x: 0.3, y: 0.32, w: 0.4, h: 0.4, overlay: true }] },
  { key: 't7', name: '子母・跨縫疊圖', cells: [{ x: 0, y: 0, w: 1, h: 0.5 }, { x: 0, y: 0.5, w: 1, h: 0.5 }, { x: 0.56, y: 0.3, w: 0.36, h: 0.4, overlay: true }] },
  { key: 't1', name: '一大三小・右直排', cells: [{ x: 0, y: 0, w: 0.66, h: 1 }, { x: 0.66, y: 0, w: 0.34, h: 1 / 3 }, { x: 0.66, y: 1 / 3, w: 0.34, h: 1 / 3 }, { x: 0.66, y: 2 / 3, w: 0.34, h: 1 / 3 }] },
  { key: 't2', name: '一大三小・下橫排', cells: [{ x: 0, y: 0, w: 1, h: 0.66 }, { x: 0, y: 0.66, w: 1 / 3, h: 0.34 }, { x: 1 / 3, y: 0.66, w: 1 / 3, h: 0.34 }, { x: 2 / 3, y: 0.66, w: 1 / 3, h: 0.34 }] },
  { key: 't3', name: '田字・四宮格', cells: [{ x: 0, y: 0, w: 0.5, h: 0.5 }, { x: 0.5, y: 0, w: 0.5, h: 0.5 }, { x: 0, y: 0.5, w: 0.5, h: 0.5 }, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 }] },
  { key: 'm5a', name: '二上三下', cells: [{ x: 0, y: 0, w: 0.5, h: 0.56 }, { x: 0.5, y: 0, w: 0.5, h: 0.56 }, { x: 0, y: 0.56, w: 1 / 3, h: 0.44 }, { x: 1 / 3, y: 0.56, w: 1 / 3, h: 0.44 }, { x: 2 / 3, y: 0.56, w: 1 / 3, h: 0.44 }] },
  { key: 'm5b', name: '一大四小', cells: [{ x: 0, y: 0, w: 0.5, h: 1 }, { x: 0.5, y: 0, w: 0.25, h: 0.5 }, { x: 0.75, y: 0, w: 0.25, h: 0.5 }, { x: 0.5, y: 0.5, w: 0.25, h: 0.5 }, { x: 0.75, y: 0.5, w: 0.25, h: 0.5 }] },
  { key: 'm6a', name: '六宮格・三欄', cells: [0, 1].flatMap((row) => [0, 1, 2].map((col) => ({ x: col / 3, y: row / 2, w: 1 / 3, h: 1 / 2 }))) },
  { key: 'm6b', name: '六宮格・兩欄', cells: [0, 1, 2].flatMap((row) => [0, 1].map((col) => ({ x: col / 2, y: row / 3, w: 1 / 2, h: 1 / 3 }))) },
  { key: 'm6c', name: '一大五小', cells: [
    { x: 0, y: 0, w: 2 / 3, h: 2 / 3 }, { x: 2 / 3, y: 0, w: 1 / 3, h: 1 / 3 }, { x: 2 / 3, y: 1 / 3, w: 1 / 3, h: 1 / 3 },
    { x: 0, y: 2 / 3, w: 1 / 3, h: 1 / 3 }, { x: 1 / 3, y: 2 / 3, w: 1 / 3, h: 1 / 3 }, { x: 2 / 3, y: 2 / 3, w: 1 / 3, h: 1 / 3 },
  ] },
]);

// Output sizes for the popular feeds. split: cut into equal pieces that post
// as a seamless carousel (兩張連拼).
export const COLLAGE_RATIOS = Object.freeze({
  '4:5': { label: '4:5', width: 1080, height: 1350 },
  '3:4': { label: '3:4', width: 1080, height: 1440 },
  '1:1': { label: '1:1', width: 1080, height: 1080 },
  '9:16': { label: '9:16', width: 1080, height: 1920 },
  '191:100': { label: '1.91:1', width: 1200, height: 630 },
  '16:9': { label: '16:9', width: 1600, height: 900 },
  '8:5': { label: '4:5×2', width: 2160, height: 1350, split: 2 },
  '2:1': { label: '1:1×2', width: 2160, height: 1080, split: 2 },
  '12:5': { label: '4:5×3', width: 3240, height: 1350, split: 3 },
  '3:1': { label: '1:1×3', width: 3240, height: 1080, split: 3 },
});

// Sizes grouped by app, recommended first. Feed layouts change; these follow
// what each app shows uncropped in the feed as of late 2026.
export const SHARE_PLATFORMS = Object.freeze([
  { key: 'fb', name: 'FB', presets: [
    { ratio: '4:5', name: '貼文直式', note: '動態消息佔最大版面，最推薦', recommended: true },
    { ratio: '1:1', name: '貼文方形', note: '通用，電腦版也完整' },
    { ratio: '9:16', name: '限時動態／Reels', note: '全螢幕，上下各留約 250px 給介面' },
    { ratio: '191:100', name: '橫式', note: '連結分享與橫幅常用' },
  ] },
  { key: 'ig', name: 'IG', presets: [
    { ratio: '4:5', name: '貼文直式', note: '動態消息完整顯示，最推薦', recommended: true },
    { ratio: '3:4', name: '貼文 3:4', note: '個人檔案格線為 3:4，格線不裁切' },
    { ratio: '8:5', name: '輪播連拼（4:5×2）', note: '切成兩張，左右滑接成一張' },
    { ratio: '12:5', name: '輪播連拼（4:5×3）', note: '切成三張，適合超寬全景' },
    { ratio: '1:1', name: '貼文方形', note: '格線會裁成 3:4' },
    { ratio: '9:16', name: '限時動態／Reels', note: '全螢幕，上下各留約 250px 給介面' },
  ] },
  { key: 'x', name: 'X', presets: [
    { ratio: '16:9', name: '單張橫式', note: '時間軸不裁切，最推薦', recommended: true },
    { ratio: '4:5', name: '單張直式', note: '手機版完整顯示，電腦版較窄' },
    { ratio: '1:1', name: '單張方形', note: '各裝置都完整' },
  ] },
  { key: 'threads', name: 'Threads', presets: [
    { ratio: '4:5', name: '貼文直式', note: '版面最大，最推薦', recommended: true },
    { ratio: '8:5', name: '輪播連拼（4:5×2）', note: '切成兩張，左右滑接成一張' },
    { ratio: '2:1', name: '輪播連拼（1:1×2）', note: '切成兩張方形' },
    { ratio: '12:5', name: '輪播連拼（4:5×3）', note: '切成三張，適合超寬全景' },
    { ratio: '3:1', name: '輪播連拼（1:1×3）', note: '切成三張方形' },
    { ratio: '1:1', name: '貼文方形', note: '通用' },
  ] },
]);

export function platformPresets(platformKey) {
  return (SHARE_PLATFORMS.find((platform) => platform.key === platformKey) ?? SHARE_PLATFORMS[0]).presets;
}

export const COLLAGE_GUTTERS = Object.freeze({ none: 0, thin: 12, album: 32 });
export const COLLAGE_BACKGROUNDS = Object.freeze({ white: '#ffffff', black: '#000000', kraft: '#e7dfcc' });
export const OVERLAY_FRAME = 20;

export function templatesFor(count) {
  return COLLAGE_TEMPLATES.filter((template) => template.cells.length === count);
}

// Cell rectangles in output pixels, in template order. Half the gutter is kept
// on every side, so the outer margin is half the spacing between photos (the
// crop room's look).
export function collageCells(template, ratioKey, gutterKey = 'thin') {
  const ratio = COLLAGE_RATIOS[ratioKey] ?? COLLAGE_RATIOS['1:1'];
  const gutter = COLLAGE_GUTTERS[gutterKey] ?? COLLAGE_GUTTERS.thin;
  return template.cells.map((cell) => {
    const x = cell.x * ratio.width + gutter / 2;
    const y = cell.y * ratio.height + gutter / 2;
    return {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.max(4, Math.round(cell.w * ratio.width - gutter)),
      height: Math.max(4, Math.round(cell.h * ratio.height - gutter)),
      overlay: Boolean(cell.overlay),
    };
  });
}

// Largest source rectangle with the cell's shape, then the person's own
// framing: adjust = { zoom ≥ 1, cx, cy } with the centre as a share of the
// photo (null = automatic: centred, portrait photos lean up where heads
// usually are). The result always stays inside the photo.
export const MAX_CELL_ZOOM = 4;
// focus: the faces' box { x, y, width, height } (0–1, top-left), used when
// the person has not framed the cell: faces sit about 38% down the crop.
export const FACE_LINE = 0.38;
export function coverCrop(sourceWidth, sourceHeight, cellWidth, cellHeight, adjust = null, focus = null) {
  const cellRatio = cellWidth / cellHeight;
  let width = sourceWidth;
  let height = width / cellRatio;
  if (height > sourceHeight) {
    height = sourceHeight;
    width = height * cellRatio;
  }
  const zoom = Math.min(MAX_CELL_ZOOM, Math.max(1, Number(adjust?.zoom) || 1));
  width /= zoom;
  height /= zoom;
  const faceX = focus ? (focus.x + focus.width / 2) * sourceWidth : null;
  const faceY = focus ? (focus.y + focus.height / 2) * sourceHeight : null;
  const centreX = Number.isFinite(adjust?.cx) ? adjust.cx * sourceWidth : faceX ?? sourceWidth / 2;
  const centreY = Number.isFinite(adjust?.cy) ? adjust.cy * sourceHeight
    : faceY !== null ? faceY + (0.5 - FACE_LINE) * height
      : sourceHeight * (sourceHeight > sourceWidth ? 0.4 : 0.5);
  const x = Math.min(sourceWidth - width, Math.max(0, centreX - width / 2));
  const y = Math.min(sourceHeight - height, Math.max(0, centreY - height / 2));
  return { x, y, width, height };
}

// Framing after dragging by (dx, dy) output pixels inside a cell: the photo
// follows the finger. Returns the new adjust, clamped to the photo.
export function panAdjust(adjust, sourceWidth, sourceHeight, cell, dx, dy, focus = null) {
  const crop = coverCrop(sourceWidth, sourceHeight, cell.width, cell.height, adjust, focus);
  const perPixel = crop.width / cell.width;
  const centreX = crop.x + crop.width / 2 - dx * perPixel;
  const centreY = crop.y + crop.height / 2 - dy * perPixel;
  const next = { zoom: Math.min(MAX_CELL_ZOOM, Math.max(1, Number(adjust?.zoom) || 1)), cx: centreX / sourceWidth, cy: centreY / sourceHeight };
  // Store the clamped centre so a later zoom starts from what is shown.
  const shown = coverCrop(sourceWidth, sourceHeight, cell.width, cell.height, next, focus);
  return { ...next, cx: (shown.x + shown.width / 2) / sourceWidth, cy: (shown.y + shown.height / 2) / sourceHeight };
}

// Which cell a point (in output pixels) falls in; overlays win.
export function cellAt(cells, x, y) {
  const inside = (cell) => x >= cell.x && x < cell.x + cell.width && y >= cell.y && y < cell.y + cell.height;
  for (let index = cells.length - 1; index >= 0; index -= 1) if (cells[index].overlay && inside(cells[index])) return index;
  return cells.findIndex((cell) => !cell.overlay && inside(cell));
}

// images[i]: something drawImage accepts with naturalWidth/naturalHeight (or
// width/height), or null for a cell still loading.
// adjusts[i]: the framing for cell i (see coverCrop), or null.
export function drawCollage(context, { template, ratioKey, gutterKey, backgroundKey, scale = 1, adjusts = [], focuses = [] }, images) {
  const ratio = COLLAGE_RATIOS[ratioKey] ?? COLLAGE_RATIOS['1:1'];
  const background = COLLAGE_BACKGROUNDS[backgroundKey] ?? COLLAGE_BACKGROUNDS.white;
  const cells = collageCells(template, ratioKey, gutterKey);
  context.save();
  context.scale(scale, scale);
  context.fillStyle = background;
  context.fillRect(0, 0, ratio.width, ratio.height);
  const draw = (cell, index) => {
    if (cell.overlay) {
      context.save();
      context.shadowColor = 'rgba(0,0,0,0.5)';
      context.shadowBlur = 34;
      context.shadowOffsetY = 14;
      context.fillStyle = background;
      context.fillRect(cell.x - OVERLAY_FRAME, cell.y - OVERLAY_FRAME, cell.width + OVERLAY_FRAME * 2, cell.height + OVERLAY_FRAME * 2);
      context.restore();
    }
    const image = images[index];
    if (!image) {
      context.fillStyle = background === '#000000' ? '#26231f' : '#d8d2c6';
      context.fillRect(cell.x, cell.y, cell.width, cell.height);
      return;
    }
    const sourceWidth = image.naturalWidth || image.width;
    const sourceHeight = image.naturalHeight || image.height;
    const crop = coverCrop(sourceWidth, sourceHeight, cell.width, cell.height, adjusts[index] ?? null, focuses[index] ?? null);
    context.drawImage(image, crop.x, crop.y, crop.width, crop.height, cell.x, cell.y, cell.width, cell.height);
  };
  cells.forEach((cell, index) => { if (!cell.overlay) draw(cell, index); });
  cells.forEach((cell, index) => { if (cell.overlay) draw(cell, index); });
  context.restore();
  return cells;
}

// Pieces of a split canvas, left to right, as { x, width } in output pixels.
export function splitPieces(ratioKey) {
  const ratio = COLLAGE_RATIOS[ratioKey] ?? COLLAGE_RATIOS['1:1'];
  const parts = ratio.split ?? 1;
  const width = ratio.width / parts;
  return Array.from({ length: parts }, (_, index) => ({ x: index * width, width, height: ratio.height }));
}

// Signature: a line of text or a small logo in a corner of the finished
// picture. Sizes are a share of the shorter side so a 1:1 and a 9:16 look alike.
export const SIGNATURE_FONTS = Object.freeze({
  sans: '600 {size}px -apple-system, "Helvetica Neue", "PingFang TC", sans-serif',
  serif: 'italic 500 {size}px "Didot", "Georgia", "Songti TC", serif',
  script: '400 {size}px "Snell Roundhand", "Apple Chancery", "Brush Script MT", cursive',
});
export const SIGNATURE_SIZES = Object.freeze({ small: 0.026, medium: 0.036, large: 0.05 });

export function normalizeSignature(value = {}) {
  return {
    enabled: Boolean(value.enabled),
    text: String(value.text ?? '').slice(0, 40),
    image: typeof value.image === 'string' && value.image.startsWith('data:image/') ? value.image : '',
    position: ['br', 'bl', 'bc', 'tr', 'tl'].includes(value.position) ? value.position : 'br',
    size: Object.hasOwn(SIGNATURE_SIZES, value.size) ? value.size : 'medium',
    font: Object.hasOwn(SIGNATURE_FONTS, value.font) ? value.font : 'serif',
    color: ['white', 'black', 'auto'].includes(value.color) ? value.color : 'white',
    photos: value.photos !== false,
  };
}

// Where the signature box goes: { x, y, width, height } in pixels, with the
// text baseline or logo fitted inside. measure(text, font) → text width.
export function signatureBox(width, height, signature, { measure, logo = null } = {}) {
  const short = Math.min(width, height);
  const size = Math.max(12, Math.round(short * SIGNATURE_SIZES[signature.size]));
  const margin = Math.max(16, Math.round(short * 0.035));
  let boxWidth;
  let boxHeight;
  if (logo) {
    boxHeight = Math.round(size * 1.8);
    boxWidth = Math.round(boxHeight * (logo.width / logo.height));
    const limit = Math.round(width * 0.4);
    if (boxWidth > limit) { boxHeight = Math.round(boxHeight * (limit / boxWidth)); boxWidth = limit; }
  } else {
    boxWidth = Math.ceil(measure(signature.text, SIGNATURE_FONTS[signature.font].replace('{size}', size)));
    boxHeight = size;
  }
  const x = signature.position.endsWith('l') ? margin
    : signature.position === 'bc' ? Math.round((width - boxWidth) / 2)
      : width - margin - boxWidth;
  const y = signature.position.startsWith('t') ? margin : height - margin - boxHeight;
  return { x, y, width: boxWidth, height: boxHeight, size };
}

export function drawSignature(context, width, height, signature, { logo = null, background = '#ffffff' } = {}) {
  const sig = normalizeSignature(signature);
  if (!sig.enabled || (!sig.text.trim() && !logo)) return null;
  const useLogo = logo && sig.image ? logo : null;
  const box = signatureBox(width, height, sig, {
    logo: useLogo, measure: (text, font) => { context.font = font; return context.measureText(text).width; },
  });
  context.save();
  if (useLogo) {
    context.globalAlpha = 0.92;
    context.drawImage(useLogo, box.x, box.y, box.width, box.height);
  } else {
    const color = sig.color === 'auto' ? (background === '#000000' ? '#ffffff' : '#1c1a17') : sig.color === 'black' ? '#1c1a17' : '#ffffff';
    context.font = SIGNATURE_FONTS[sig.font].replace('{size}', box.size);
    context.textBaseline = 'top';
    context.fillStyle = color;
    context.shadowColor = color === '#ffffff' ? 'rgba(0,0,0,.55)' : 'rgba(255,255,255,.4)';
    context.shadowBlur = Math.round(box.size * 0.35);
    context.globalAlpha = 0.9;
    context.fillText(sig.text, box.x, box.y);
  }
  context.restore();
  return box;
}

// --- 統一色調 ---------------------------------------------------------------
// Brings a set of photos toward a shared look: each colour channel's mean
// and spread move part of the way to the set's average (Reinhard-style
// transfer in display RGB). Gains are capped so one odd frame cannot be
// pushed far; strength 0 leaves every photo alone.

// pixels: RGBA bytes (ImageData.data). Returns { mean: [r,g,b], spread: [r,g,b] }.
export function channelStats(pixels) {
  const sum = [0, 0, 0];
  const squares = [0, 0, 0];
  let count = 0;
  for (let offset = 0; offset + 3 < pixels.length; offset += 4) {
    if (pixels[offset + 3] < 128) continue;
    for (let channel = 0; channel < 3; channel += 1) {
      const value = pixels[offset + channel];
      sum[channel] += value;
      squares[channel] += value * value;
    }
    count += 1;
  }
  if (!count) return null;
  const mean = sum.map((value) => value / count);
  const spread = squares.map((value, channel) => Math.sqrt(Math.max(1, value / count - mean[channel] ** 2)));
  return { mean, spread };
}

// stats: one channelStats per photo. Returns one { gain, offset } per photo,
// for out = in × gain + offset per channel.
export function harmonyParams(stats, { strength = 0.6, maxGain = 1.25 } = {}) {
  const present = stats.filter(Boolean);
  if (present.length < 2) return stats.map(() => null);
  const average = (key, channel) => present.reduce((sum, item) => sum + item[key][channel], 0) / present.length;
  const targetMean = [0, 1, 2].map((channel) => average('mean', channel));
  const targetSpread = [0, 1, 2].map((channel) => average('spread', channel));
  return stats.map((item) => {
    if (!item) return null;
    const gain = [];
    const offset = [];
    for (let channel = 0; channel < 3; channel += 1) {
      const full = Math.min(maxGain, Math.max(1 / maxGain, targetSpread[channel] / item.spread[channel]));
      const blended = 1 + strength * (full - 1);
      gain.push(blended);
      // Moves the mean `strength` of the way to the target.
      const shiftedMean = item.mean[channel] + strength * (targetMean[channel] - item.mean[channel]);
      offset.push(shiftedMean - item.mean[channel] * blended);
    }
    return { gain, offset };
  });
}

export function applyHarmony(pixels, params) {
  if (!params) return pixels;
  const [gr, gg, gb] = params.gain;
  const [or, og, ob] = params.offset;
  for (let offset = 0; offset + 3 < pixels.length; offset += 4) {
    pixels[offset] = pixels[offset] * gr + or;
    pixels[offset + 1] = pixels[offset + 1] * gg + og;
    pixels[offset + 2] = pixels[offset + 2] * gb + ob;
  }
  return pixels;
}
