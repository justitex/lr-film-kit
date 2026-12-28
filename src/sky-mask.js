// 天空遮罩 (D-113)：用規則從照片找出天空，不靠模型，所以不限 Mac 的 Vision。
// 天空的特徵：平滑（沒有紋理）、偏亮、偏藍或中性灰白，而且從畫面上緣連下來。
// 先從上緣（或使用者點的位置）取種子，沿平滑、顏色連續的像素長出去；再把同色、
// 在地平線以上、被樹枝隔開的小塊補進來。前景（人物／主體）一律排除。輸出 0/255
// 的粗遮罩，之後和其他 AI 遮罩一樣用 guided filter 沿邊修整。
import { boxBlur, resampleMask } from '../public/local-adjust.js';

const SEED_BAND = 0.12; // top share of rows that seeds come from
const MIN_COVERAGE = 0.01; // less than this is not a sky
const SKY_LABELS = ['sky', 'blue_sky', 'cloudy', 'sunset_sunrise', 'rainbow'];
const INDOOR_LABELS = ['window', 'curtain', 'interior_room', 'bedroom', 'housewares', 'interior_shop', 'kitchen', 'bathroom'];
/** Vision scene labels the detector reports (confidence 0–1). */
export const SKY_SCENE_LABELS = Object.freeze(['outdoor', 'foliage', 'tree', ...SKY_LABELS, ...INDOOR_LABELS]);

/**
 * Whether Vision's scene labels allow looking for a sky at all (without a
 * picked point). White walls, curtains and windows look like an overcast sky
 * to the rules, so indoor scenes are ruled out first.
 */
export function skySceneAllowed(labels = {}) {
  const score = (name) => Number(labels[name]) || 0;
  const outdoor = Math.max(
    score('outdoor'),
    2 * SKY_LABELS.reduce((total, name) => total + score(name), 0),
    0.5 * score('foliage'),
    0.5 * score('tree'),
  );
  const indoor = Math.max(...INDOOR_LABELS.map(score));
  return outdoor >= 0.15 && indoor < Math.max(0.25, outdoor);
}

/**
 * Rough sky mask of an RGB24 image. `foreground` (0–255 per pixel, optional)
 * is never sky; `pick` {x, y} (0–1) grows from that point instead of the top
 * and skips the scene and brightness checks (the user said it is sky).
 * `labels` are Vision's scene labels (see skySceneAllowed).
 * Returns { mask (0/255), coverage, found, reason }.
 */
export function skyMask(rgb, width, height, { foreground = null, pick = null, labels = null } = {}) {
  const empty = (reason) => ({ mask: new Uint8Array(width * height), coverage: 0, found: false, reason });
  if (!pick && labels && !skySceneAllowed(labels)) return empty('indoor');
  const n = width * height;
  const luma = new Float32Array(n);
  const blueRed = new Float32Array(n);
  const blueGreen = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const r = rgb[i * 3] / 255; const g = rgb[i * 3 + 1] / 255; const b = rgb[i * 3 + 2] / 255;
    luma[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    blueRed[i] = b - r;
    blueGreen[i] = b - g;
  }
  // Texture: mean gradient around each pixel (sky is smooth; leaves, walls with detail are not).
  const gradient = new Float32Array(n);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const dx = luma[y * width + Math.min(width - 1, x + 1)] - luma[y * width + Math.max(0, x - 1)];
      const dy = luma[Math.min(height - 1, y + 1) * width + x] - luma[Math.max(0, y - 1) * width + x];
      gradient[i] = Math.abs(dx) + Math.abs(dy);
    }
  }
  const scale = Math.max(1, Math.round(Math.min(width, height) / 200));
  const texture = boxBlur(gradient, width, height, scale);
  const smoothLimit = 0.028; // mean |∇luma| per pixel; images are sampled at about 512 px
  const candidate = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    if (foreground && foreground[i] > 96) continue;
    const neutralOrBlue = blueRed[i] > -0.05 && blueGreen[i] > -0.07;
    if (texture[i] < smoothLimit && neutralOrBlue && luma[i] > 0.28) candidate[i] = 1;
  }
  // Seeds.
  const seeds = [];
  if (pick) {
    const px = Math.min(width - 1, Math.max(0, Math.floor(pick.x * width)));
    const py = Math.min(height - 1, Math.max(0, Math.floor(pick.y * height)));
    const reach = Math.max(2, Math.round(Math.min(width, height) * 0.015));
    for (let y = Math.max(0, py - reach); y <= Math.min(height - 1, py + reach); y += 1) {
      for (let x = Math.max(0, px - reach); x <= Math.min(width - 1, px + reach); x += 1) {
        const i = y * width + x;
        if (candidate[i] && Math.hypot(x - px, y - py) <= reach) seeds.push(i);
      }
    }
  } else {
    const band = Math.max(1, Math.round(height * SEED_BAND));
    for (let i = 0; i < band * width; i += 1) if (candidate[i]) seeds.push(i);
  }
  const mask = new Uint8Array(n);
  if (!seeds.length) return empty('no-seed');
  // Grow through candidates whose brightness and colour change smoothly.
  const queue = new Int32Array(n);
  let head = 0; let tail = 0;
  for (const i of seeds) { mask[i] = 255; queue[tail++] = i; }
  while (head < tail) {
    const i = queue[head++];
    const x = i % width; const y = (i - x) / width;
    const visit = (j) => {
      if (mask[j] || !candidate[j]) return;
      if (Math.abs(luma[j] - luma[i]) > 0.035 || Math.abs(blueRed[j] - blueRed[i]) > 0.03) return;
      mask[j] = 255; queue[tail++] = j;
    };
    if (x > 0) visit(i - 1);
    if (x < width - 1) visit(i + 1);
    if (y > 0) visit(i - width);
    if (y < height - 1) visit(i + width);
  }
  // Colour of the grown sky, and how low it reaches.
  let count = 0; let sumY = 0; let sumY2 = 0; let sumBR = 0; let sumBR2 = 0;
  const rows = new Int32Array(height);
  for (let i = 0; i < n; i += 1) {
    if (!mask[i]) continue;
    count += 1; sumY += luma[i]; sumY2 += luma[i] ** 2; sumBR += blueRed[i]; sumBR2 += blueRed[i] ** 2;
    rows[Math.floor(i / width)] += 1;
  }
  if (count / n < MIN_COVERAGE * 0.5) return empty('small');
  if (!pick) {
    // A sky is one of the brightest parts of the frame and reaches the top
    // edge across a good part of the width (a blue wall or a tunnel is not).
    const sorted = Float32Array.from(luma).sort();
    if (sumY / count < sorted[Math.floor(n * 0.7)]) return empty('dark');
    const top = Math.max(1, Math.round(height * 0.03));
    let touching = 0;
    for (let i = 0; i < top * width; i += 1) if (mask[i]) touching += 1;
    if (touching / (top * width) < 0.1) return empty('not-top');
  }
  const meanY = sumY / count; const sdY = Math.sqrt(Math.max(0, sumY2 / count - meanY ** 2));
  const meanBR = sumBR / count; const sdBR = Math.sqrt(Math.max(0, sumBR2 / count - meanBR ** 2));
  let reach = 0; let seen = 0;
  for (let y = 0; y < height; y += 1) { seen += rows[y]; if (seen <= count * 0.98) reach = y; }
  // Sky seen through branches: same colour, smooth, above the horizon, not connected.
  for (let y = 0; y <= reach; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      if (mask[i] || !candidate[i]) continue;
      if (Math.abs(luma[i] - meanY) < 2 * sdY + 0.04 && Math.abs(blueRed[i] - meanBR) < 2 * sdBR + 0.02) mask[i] = 255;
    }
  }
  // Edges: the texture window marks a band along every outline as "not smooth",
  // which would leave a bright halo once the sky is darkened. Grow back into
  // that band wherever the colour is still the sky's (hair, leaves, walls are not).
  const band = Math.max(2, Math.round(scale * 2));
  for (let step = 0; step < band; step += 1) {
    const added = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = y * width + x;
        if (mask[i] || (foreground && foreground[i] > 160)) continue;
        const near = (x > 0 && mask[i - 1]) || (x < width - 1 && mask[i + 1]) || (y > 0 && mask[i - width]) || (y < height - 1 && mask[i + width]);
        if (!near) continue;
        if (Math.abs(luma[i] - meanY) < 2.5 * sdY + 0.06 && Math.abs(blueRed[i] - meanBR) < 2.5 * sdBR + 0.03 && blueGreen[i] > -0.09) added.push(i);
      }
    }
    if (!added.length) break;
    for (const i of added) mask[i] = 255;
  }
  let total = 0;
  for (let i = 0; i < n; i += 1) if (mask[i]) total += 1;
  const coverage = total / n;
  return coverage >= MIN_COVERAGE ? { mask, coverage, found: true, reason: 'sky' } : empty('small');
}

/** Box-averaged copy of an interleaved buffer with `channels` per pixel. */
function shrink(source, width, height, channels, smallWidth, smallHeight) {
  const out = new Uint8Array(smallWidth * smallHeight * channels);
  for (let y = 0; y < smallHeight; y += 1) {
    const y0 = Math.floor((y * height) / smallHeight); const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / smallHeight));
    for (let x = 0; x < smallWidth; x += 1) {
      const x0 = Math.floor((x * width) / smallWidth); const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / smallWidth));
      for (let c = 0; c < channels; c += 1) {
        let total = 0;
        for (let yy = y0; yy < y1; yy += 1) for (let xx = x0; xx < x1; xx += 1) total += source[(yy * width + xx) * channels + c];
        out[(y * smallWidth + x) * channels + c] = Math.round(total / ((y1 - y0) * (x1 - x0)));
      }
    }
  }
  return out;
}

/**
 * Sky mask at full size from the detector's RGB and foreground: the rules run
 * at about 512 px (their thresholds are tuned there), the result is scaled
 * back up bilinearly. Returns { mask (0–255), found, reason }.
 */
export function detectSky(rgb, foreground, width, height, options = {}) {
  const scale = Math.min(1, 512 / Math.max(width, height));
  const smallWidth = Math.max(1, Math.round(width * scale));
  const smallHeight = Math.max(1, Math.round(height * scale));
  const small = scale < 1 ? shrink(rgb, width, height, 3, smallWidth, smallHeight) : rgb;
  const smallForeground = foreground && (scale < 1 ? shrink(foreground, width, height, 1, smallWidth, smallHeight) : foreground);
  const result = skyMask(small, smallWidth, smallHeight, { ...options, foreground: smallForeground });
  if (!result.found) return { mask: new Uint8Array(width * height), found: false, reason: result.reason };
  const weights = resampleMask(result.mask, smallWidth, smallHeight, width, height);
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i += 1) mask[i] = Math.round(weights[i] * 255);
  return { mask, found: true, reason: result.reason };
}
