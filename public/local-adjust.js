// AI 局部遮罩 (D-108)：遮罩規格、羽化、沿邊修整與遮罩內調整的公式。
// 伺服器（成品 JPEG）與瀏覽器（即時預覽；look-preview.js 的著色器照抄同一套公式）共用，
// 讓預覽和輸出一致。所有運算都在顯示用 sRGB 值（0–1）上進行，接在整張照片的調整之後。
// 第二期第 1 批 (D-110)：一個遮罩由最多 4 塊組成（加入／減去／交集），可點選單一人物或物件，
// 另有線性與放射漸層。點與漸層都記在「即時預覽的 RAW 底圖」座標（未裁切、未旋轉，0–1）。
import { FULL_CROP, fitCropToRotation, hasCropRect, recipeCropRect } from './geometry-tools.js?v=2';

// AI 偵測的種類（伺服器路由與偵測器只認這兩種）。
export const LOCAL_MASK_KINDS = Object.freeze({
  person: '人物',
  subject: '主體',
  face: '臉部',
});
// 臉部五官 (D-111)，依顯示順序；偵測器以 face:<部位,…> 指定。
export const FACE_PARTS = Object.freeze({
  skin: '皮膚', brows: '眉毛', eyes: '眼睛', sclera: '眼白', iris: '虹膜', lips: '嘴唇', teeth: '牙齒',
});
// Below this share of the frame a mask counts as empty (a mouth in a
// full-length shot is about 0.01 %).
export const MASK_EMPTY_COVERAGE = 0.00001;
export const MASK_COMPONENT_KINDS = Object.freeze({
  ...LOCAL_MASK_KINDS,
  linear: '線性漸層',
  radial: '放射漸層',
});
export const MASK_COMPONENT_MODES = Object.freeze({ add: '加入', subtract: '減去', intersect: '交集' });
export const LOCAL_MASK_LIMIT = 3;
export const MASK_COMPONENT_LIMIT = 4;
export const LOCAL_MASK_VERSION = 2;

export function isAiComponent(component) {
  return Object.hasOwn(LOCAL_MASK_KINDS, component?.kind);
}

// [最小, 最大, 預設]
export const LOCAL_ADJUST_FIELDS = Object.freeze({
  exposure: Object.freeze([-3, 3, 0]),
  contrast: Object.freeze([-100, 100, 0]),
  highlights: Object.freeze([-100, 100, 0]),
  shadows: Object.freeze([-100, 100, 0]),
  temperature: Object.freeze([-100, 100, 0]),
  tint: Object.freeze([-100, 100, 0]),
  saturation: Object.freeze([-100, 100, 0]),
  clarity: Object.freeze([-100, 100, 0]),
});
export const LOCAL_ADJUST_LABELS = Object.freeze({
  exposure: '曝光', contrast: '對比', highlights: '亮部', shadows: '陰影',
  temperature: '色溫', tint: '色調', saturation: '飽和度', clarity: '清晰度',
});
export const DEFAULT_FEATHER = 20;

function bounded(value, field, minimum, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < minimum || number > maximum) {
    throw new TypeError(`masks.${field} must be between ${minimum} and ${maximum}`);
  }
  return number;
}

export function newMaskComponent(kind, mode = 'add') {
  const shape = kind === 'linear'
    ? { x1: 0.5, y1: 0.3, x2: 0.5, y2: 0.7 }
    : kind === 'radial' ? { cx: 0.5, cy: 0.5, rx: 0.25, ry: 0.25 }
      : kind === 'face' ? { pick: null, parts: ['skin'] } : { pick: null };
  return normalizeMaskComponent({ kind, mode, ...shape }, mode === 'add' ? 0 : 1);
}

export function newLocalMask(kind, id) {
  // Face parts are small: a lighter default feather keeps lips and eyes crisp.
  return normalizeLocalMask({ id, components: [newMaskComponent(kind)], ...(kind === 'face' ? { feather: 6 } : {}) });
}

/** The detector's name for an AI part: person, subject or face:skin,lips… */
export function detectorKind(component) {
  return component.kind === 'face' ? `face:${component.parts.join(',')}` : component.kind;
}

function point(value, field) {
  return bounded(value, field, -1, 2);
}

export function normalizeMaskComponent(input, index = 0) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Each mask part must be an object');
  const kind = String(input.kind ?? '');
  if (!Object.hasOwn(MASK_COMPONENT_KINDS, kind)) throw new TypeError(`masks.components.kind must be one of: ${Object.keys(MASK_COMPONENT_KINDS).join(', ')}`);
  // The first part is what the others add to, cut from or intersect with.
  const mode = index === 0 ? 'add' : String(input.mode ?? 'add');
  if (!Object.hasOwn(MASK_COMPONENT_MODES, mode)) throw new TypeError('masks.components.mode must be add, subtract or intersect');
  if (kind === 'linear') {
    const shape = { x1: point(input.x1, 'x1'), y1: point(input.y1, 'y1'), x2: point(input.x2, 'x2'), y2: point(input.y2, 'y2') };
    if (Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1) < 0.005) throw new TypeError('線性漸層太短');
    return { kind, mode, ...shape };
  }
  if (kind === 'radial') {
    return {
      kind, mode, cx: point(input.cx, 'cx'), cy: point(input.cy, 'cy'),
      rx: bounded(input.rx, 'rx', 0.005, 3), ry: bounded(input.ry, 'ry', 0.005, 3),
    };
  }
  const pick = input.pick === null || input.pick === undefined
    ? null
    : { x: bounded(input.pick?.x, 'pick.x', 0, 1), y: bounded(input.pick?.y, 'pick.y', 0, 1) };
  if (kind === 'face') {
    const requested = new Set((Array.isArray(input.parts) ? input.parts : ['skin']).map(String));
    for (const part of requested) if (!Object.hasOwn(FACE_PARTS, part)) throw new TypeError(`masks.components.parts must be among: ${Object.keys(FACE_PARTS).join(', ')}`);
    const parts = Object.keys(FACE_PARTS).filter((part) => requested.has(part));
    if (!parts.length) throw new TypeError('臉部遮罩至少要選一個部位');
    return { kind, mode, pick, parts };
  }
  return { kind, mode, pick };
}

export function normalizeLocalMask(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Each mask must be an object');
  const id = String(input.id ?? '');
  if (!/^[a-z0-9]{1,12}$/u.test(id)) throw new TypeError('masks.id must be 1–12 lowercase letters or digits');
  // 第一期的遮罩只有 kind：轉成一塊「加入」。
  const parts = Array.isArray(input.components) ? input.components
    : input.kind !== undefined ? [{ kind: input.kind, mode: 'add', pick: null }] : null;
  if (!parts?.length) throw new TypeError('A mask needs at least one part');
  if (parts.length > MASK_COMPONENT_LIMIT) throw new TypeError(`每個遮罩最多 ${MASK_COMPONENT_LIMIT} 塊`);
  return {
    id,
    components: parts.map(normalizeMaskComponent),
    enabled: input.enabled === undefined ? true : Boolean(input.enabled),
    invert: Boolean(input.invert),
    feather: bounded(input.feather ?? DEFAULT_FEATHER, 'feather', 0, 100),
    ...Object.fromEntries(Object.entries(LOCAL_ADJUST_FIELDS).map(([field, [minimum, maximum, fallback]]) => (
      [field, bounded(input[field] ?? fallback, field, minimum, maximum)]))),
  };
}

export function normalizeLocalMasks(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new TypeError('masks must be a list');
  if (input.length > LOCAL_MASK_LIMIT) throw new TypeError(`每張照片最多 ${LOCAL_MASK_LIMIT} 個遮罩`);
  const masks = input.map(normalizeLocalMask);
  if (new Set(masks.map((mask) => mask.id)).size !== masks.length) throw new TypeError('masks.id must be unique');
  return masks;
}

export function localMaskHasEffect(mask) {
  return Boolean(mask?.enabled) && Object.keys(LOCAL_ADJUST_FIELDS).some((field) => Number(mask[field]) !== 0);
}

/** Masks that change pixels, in order. */
export function activeLocalMasks(masks) {
  return (Array.isArray(masks) ? masks : []).filter(localMaskHasEffect);
}

// ---- 影像工具（單通道 Float32Array，0–1） ----

/** Box blur with radius r (pixels), separable, edges clamped. */
export function boxBlur(source, width, height, radius) {
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return Float32Array.from(source);
  const temp = new Float32Array(width * height);
  const out = new Float32Array(width * height);
  const span = 2 * r + 1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    for (let k = -r; k <= r; k += 1) sum += source[row + Math.min(width - 1, Math.max(0, k))];
    for (let x = 0; x < width; x += 1) {
      temp[row + x] = sum / span;
      sum += source[row + Math.min(width - 1, x + r + 1)] - source[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let k = -r; k <= r; k += 1) sum += temp[Math.min(height - 1, Math.max(0, k)) * width + x];
    for (let y = 0; y < height; y += 1) {
      out[y * width + x] = sum / span;
      sum += temp[Math.min(height - 1, y + r + 1) * width + x] - temp[Math.max(0, y - r) * width + x];
    }
  }
  return out;
}

/**
 * Guided filter (He et al.): the rough mask p follows the edges of guide I.
 * Used once on the Vision mask so its outline sits on the photo's own edges.
 */
export function guidedFilter(guide, mask, width, height, radius, epsilon = 1e-3) {
  const n = width * height;
  const ip = new Float32Array(n);
  const ii = new Float32Array(n);
  for (let i = 0; i < n; i += 1) { ip[i] = guide[i] * mask[i]; ii[i] = guide[i] * guide[i]; }
  const meanI = boxBlur(guide, width, height, radius);
  const meanP = boxBlur(mask, width, height, radius);
  const meanIp = boxBlur(ip, width, height, radius);
  const meanII = boxBlur(ii, width, height, radius);
  const a = new Float32Array(n);
  const b = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const variance = meanII[i] - meanI[i] * meanI[i];
    a[i] = (meanIp[i] - meanI[i] * meanP[i]) / (variance + epsilon);
    b[i] = meanP[i] - a[i] * meanI[i];
  }
  const meanA = boxBlur(a, width, height, radius);
  const meanB = boxBlur(b, width, height, radius);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = Math.min(1, Math.max(0, meanA[i] * guide[i] + meanB[i]));
  return out;
}

/** Rough Vision mask (0–255) refined against the photo's luma (0–255). */
export function refineMask(maskBytes, lumaBytes, width, height) {
  const n = width * height;
  const mask = new Float32Array(n);
  const guide = new Float32Array(n);
  for (let i = 0; i < n; i += 1) { mask[i] = maskBytes[i] / 255; guide[i] = lumaBytes[i] / 255; }
  const radius = Math.max(2, Math.round(Math.min(width, height) / 300));
  const refined = guidedFilter(guide, mask, width, height, radius, 4e-4);
  const out = new Uint8Array(n);
  let total = 0;
  for (let i = 0; i < n; i += 1) { out[i] = Math.round(refined[i] * 255); total += refined[i]; }
  return { mask: out, coverage: n ? total / n : 0 };
}

/** Feather radius in pixels for a mask of this size. */
export function featherRadius(feather, width, height) {
  return Math.round((Math.max(0, Math.min(100, Number(feather) || 0)) / 100) * Math.min(width, height) * 0.03);
}

/** Feathered (and possibly inverted) weights 0–1 for one mask. */
export function maskWeights(maskBytes, width, height, options = {}) {
  const weights = new Float32Array(width * height);
  for (let i = 0; i < weights.length; i += 1) weights[i] = maskBytes[i] / 255;
  return finishWeights(weights, width, height, options);
}

/** Feather, then invert, combined weights (0–1) in place-safe fashion. */
export function finishWeights(input, width, height, { feather = DEFAULT_FEATHER, invert = false } = {}) {
  const n = width * height;
  let weights = input;
  const radius = featherRadius(feather, width, height);
  if (radius > 0) weights = boxBlur(boxBlur(weights, width, height, Math.ceil(radius / 2)), width, height, Math.floor(radius / 2));
  if (invert) for (let i = 0; i < n; i += 1) weights[i] = 1 - weights[i];
  return weights;
}

export function weightsToBytes(weights) {
  const out = new Uint8Array(weights.length);
  for (let i = 0; i < weights.length; i += 1) out[i] = Math.round(Math.min(1, Math.max(0, weights[i])) * 255);
  return out;
}

/** Clarity base: blurred luma radius for an image of this size. */
export function clarityRadius(width, height) {
  return Math.max(2, Math.round(Math.min(width, height) * 0.012));
}

// ---- 調整公式（著色器 localAdjust() 照抄這裡） ----

function decode(value) {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}
function encode(value) {
  const v = Math.min(1, Math.max(0, value));
  return v <= 0.0031308 ? v * 12.92 : 1.055 * (v ** (1 / 2.4)) - 0.055;
}
function smoothstep(edge0, edge1, x) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * One pixel (sRGB 0–1) through one mask's adjustments. `blurLuma` is the
 * blurred luma at this pixel (for clarity). Returns [r, g, b] before mixing
 * with the mask weight.
 */
export function localAdjustPixel(r, g, b, adjust, blurLuma) {
  let lr = decode(r) * 2 ** adjust.exposure;
  let lg = decode(g) * 2 ** adjust.exposure;
  let lb = decode(b) * 2 ** adjust.exposure;
  const warm = adjust.temperature / 100 * 0.22;
  const magenta = adjust.tint / 100 * 0.18;
  lr *= 1 + warm; lb *= 1 - warm; lg *= 1 - magenta;
  let sr = encode(lr); let sg = encode(lg); let sb = encode(lb);
  const y0 = luma(sr, sg, sb);
  let y = y0;
  const sh = adjust.shadows / 100;
  const hi = adjust.highlights / 100;
  const shadowWeight = 1 - smoothstep(0.0, 0.55, y);
  const highlightWeight = smoothstep(0.45, 1.0, y);
  y += sh * 0.4 * shadowWeight * (sh > 0 ? 1 - y : y);
  y += hi * 0.4 * highlightWeight * (hi > 0 ? 1 - y : y);
  y = 0.5 + (y - 0.5) * (1 + adjust.contrast / 100 * 0.6);
  y += (adjust.clarity / 100) * 0.8 * (y0 - blurLuma) * 4 * y0 * (1 - y0);
  y = Math.min(1, Math.max(0, y));
  const ratio = y0 > 1e-4 ? y / y0 : 1;
  sr *= ratio; sg *= ratio; sb *= ratio;
  if (y0 <= 1e-4) { sr = y; sg = y; sb = y; }
  const yc = luma(sr, sg, sb);
  const s = 1 + adjust.saturation / 100;
  sr = yc + (sr - yc) * s; sg = yc + (sg - yc) * s; sb = yc + (sb - yc) * s;
  return [Math.min(1, Math.max(0, sr)), Math.min(1, Math.max(0, sg)), Math.min(1, Math.max(0, sb))];
}

function sampleBilinear(values, width, height, u, v) {
  const fx = Math.min(width - 1, Math.max(0, u * width - 0.5));
  const fy = Math.min(height - 1, Math.max(0, v * height - 0.5));
  const x0 = Math.floor(fx); const y0 = Math.floor(fy);
  const x1 = Math.min(width - 1, x0 + 1); const y1 = Math.min(height - 1, y0 + 1);
  const tx = fx - x0; const ty = fy - y0;
  const top = values[y0 * width + x0] * (1 - tx) + values[y0 * width + x1] * tx;
  const bottom = values[y1 * width + x0] * (1 - tx) + values[y1 * width + x1] * tx;
  return top * (1 - ty) + bottom * ty;
}

/**
 * Applies the masks to an RGB24 buffer in place. Each layer is
 * { adjust, weights, width, height } with weights at its own (smaller)
 * size, sampled bilinearly; `blur` is { values, width, height } blurred luma
 * of the same image (0–1) at a small size.
 */
export function applyLocalLayers(rgb, width, height, layers, blur) {
  if (!layers.length) return rgb;
  for (let y = 0; y < height; y += 1) {
    const v = (y + 0.5) / height;
    for (let x = 0; x < width; x += 1) {
      const u = (x + 0.5) / width;
      const index = (y * width + x) * 3;
      let r = rgb[index] / 255; let g = rgb[index + 1] / 255; let b = rgb[index + 2] / 255;
      const blurLuma = sampleBilinear(blur.values, blur.width, blur.height, u, v);
      for (const layer of layers) {
        const weight = sampleBilinear(layer.weights, layer.width, layer.height, u, v);
        if (weight <= 0.002) continue;
        const [ar, ag, ab] = localAdjustPixel(r, g, b, layer.adjust, blurLuma);
        r += (ar - r) * weight; g += (ag - g) * weight; b += (ab - b) * weight;
      }
      rgb[index] = Math.round(r * 255); rgb[index + 1] = Math.round(g * 255); rgb[index + 2] = Math.round(b * 255);
    }
  }
  return rgb;
}

/** Luma (0–1) of an RGB24 buffer. */
export function rgbLuma(rgb, width, height) {
  const out = new Float32Array(width * height);
  for (let i = 0; i < width * height; i += 1) out[i] = luma(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]) / 255;
  return out;
}

// ---- 組合多塊（D-110） ----

/** Bilinear resample of 8-bit mask bytes to a grid, as 0–1 weights. */
export function resampleMask(bytes, width, height, gridWidth, gridHeight) {
  const out = new Float32Array(gridWidth * gridHeight);
  if (width === gridWidth && height === gridHeight) {
    for (let i = 0; i < out.length; i += 1) out[i] = bytes[i] / 255;
    return out;
  }
  for (let y = 0; y < gridHeight; y += 1) {
    const fy = Math.min(height - 1, Math.max(0, ((y + 0.5) / gridHeight) * height - 0.5));
    const y0 = Math.floor(fy); const y1 = Math.min(height - 1, y0 + 1); const ty = fy - y0;
    for (let x = 0; x < gridWidth; x += 1) {
      const fx = Math.min(width - 1, Math.max(0, ((x + 0.5) / gridWidth) * width - 0.5));
      const x0 = Math.floor(fx); const x1 = Math.min(width - 1, x0 + 1); const tx = fx - x0;
      const top = bytes[y0 * width + x0] * (1 - tx) + bytes[y0 * width + x1] * tx;
      const bottom = bytes[y1 * width + x0] * (1 - tx) + bytes[y1 * width + x1] * tx;
      out[y * gridWidth + x] = (top * (1 - ty) + bottom * ty) / 255;
    }
  }
  return out;
}

/**
 * Gradient weight at base-image point (u, v). `aspect` is the base image's
 * width / height, so a radial drawn as a circle stays a circle. Linear: full
 * effect before the first point, none after the second (as in Lightroom).
 */
export function gradientWeight(component, u, v, aspect = 1) {
  if (component.kind === 'linear') {
    const dx = (component.x2 - component.x1) * aspect;
    const dy = component.y2 - component.y1;
    const t = (((u - component.x1) * aspect) * dx + (v - component.y1) * dy) / (dx * dx + dy * dy);
    return 1 - smoothstep(0, 1, t);
  }
  if (component.kind === 'radial') {
    const r = Math.hypot((u - component.cx) / component.rx, (v - component.cy) / component.ry);
    return 1 - smoothstep(0.5, 1, r);
  }
  return 0;
}

/**
 * Combines a mask's parts on a grid. `aiWeights[i]` is the grid weights of
 * part i when it is an AI part (null when not detected: counts as empty).
 * `toBase(u, v)` maps grid uv to base-image uv (identity for the preview).
 */
export function composeMaskParts(components, gridWidth, gridHeight, aiWeights, { toBase = (u, v) => [u, v], aspect = 1 } = {}) {
  const n = gridWidth * gridHeight;
  const out = new Float32Array(n);
  const needsBase = components.some((component) => !isAiComponent(component));
  const baseU = needsBase ? new Float32Array(n) : null;
  const baseV = needsBase ? new Float32Array(n) : null;
  if (needsBase) {
    for (let y = 0; y < gridHeight; y += 1) {
      for (let x = 0; x < gridWidth; x += 1) {
        const [u, v] = toBase((x + 0.5) / gridWidth, (y + 0.5) / gridHeight);
        baseU[y * gridWidth + x] = u; baseV[y * gridWidth + x] = v;
      }
    }
  }
  components.forEach((component, index) => {
    const ai = isAiComponent(component) ? aiWeights[index] : null;
    for (let i = 0; i < n; i += 1) {
      const value = isAiComponent(component) ? (ai ? ai[i] : 0) : gradientWeight(component, baseU[i], baseV[i], aspect);
      if (index === 0 || component.mode === 'add') out[i] = Math.max(out[i], value);
      else if (component.mode === 'subtract') out[i] *= 1 - value;
      else out[i] *= value;
    }
  });
  return out;
}

/** Mean of weights (share of the frame a mask covers). */
export function weightCoverage(weights) {
  let total = 0;
  for (let i = 0; i < weights.length; i += 1) total += weights[i];
  return weights.length ? total / weights.length : 0;
}

/**
 * Maps between the live preview's base image (oriented, uncropped) and the
 * rendered output (after coarse rotation, straighten and crop), both as uv 0–1.
 * Same geometry as the viewer (CSS rotate by coarse + straighten, clockwise)
 * and precise-preview.js cropRectangle(). Lens correction is ignored (a few
 * pixels; only used for picked points and soft gradients).
 */
export function outputMapping(recipe, baseAspect) {
  const coarse = Number(recipe?.coarseRotation ?? 0);
  const straighten = Number(recipe?.straighten ?? 0);
  const quarter = coarse === 90 || coarse === 270;
  const frameWidth = quarter ? 1 : baseAspect;
  const frameHeight = quarter ? baseAspect : 1;
  const frameAspect = frameWidth / frameHeight;
  let rect = FULL_CROP;
  if (recipe && (recipe.cropEnabled || hasCropRect(recipe) || straighten !== 0)) {
    rect = recipeCropRect(recipe, frameAspect);
    if (straighten !== 0) rect = fitCropToRotation(rect, straighten, frameAspect);
  }
  const angle = ((coarse + straighten) * Math.PI) / 180;
  const cos = Math.cos(angle); const sin = Math.sin(angle);
  const rw = rect.right - rect.left; const rh = rect.bottom - rect.top;
  return {
    toOutput(u, v) {
      const xb = (u - 0.5) * baseAspect; const yb = v - 0.5;
      const xf = xb * cos - yb * sin; const yf = xb * sin + yb * cos;
      return [((xf / frameWidth + 0.5) - rect.left) / rw, ((yf / frameHeight + 0.5) - rect.top) / rh];
    },
    toBase(ou, ov) {
      const xf = (rect.left + ou * rw - 0.5) * frameWidth; const yf = (rect.top + ov * rh - 0.5) * frameHeight;
      const xb = xf * cos + yf * sin; const yb = -xf * sin + yf * cos;
      return [xb / baseAspect + 0.5, yb + 0.5];
    },
  };
}

/** Short Chinese label for a mask, e.g. 「主體 − 人物」. */
export function maskPartsLabel(mask) {
  const sign = { add: ' + ', subtract: ' − ', intersect: ' ∩ ' };
  return mask.components.map((component, index) => {
    const parts = component.kind === 'face' ? component.parts.map((part) => FACE_PARTS[part]).join('、') : '';
    const notes = [parts, isAiComponent(component) && component.pick ? '點選' : ''].filter(Boolean).join('，');
    const name = MASK_COMPONENT_KINDS[component.kind] + (notes ? `（${notes}）` : '');
    return index === 0 ? name : `${sign[component.mode]}${name}`;
  }).join('');
}
