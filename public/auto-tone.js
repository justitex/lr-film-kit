// 自動修正 (D-107): a conservative first pass for 光線 and 自然飽和度, worked
// out from the photo's as-shot camera preview so pressing it twice gives the
// same answer. White balance is left alone (the camera's as-shot value is
// usually closer than a grey-world guess on people and sunsets).

const toLinear = (value) => {
  const v = value / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const toSrgb = (linear) => {
  const v = Math.max(0, Math.min(1, linear));
  return 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
};
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

// RGBA pixels (canvas ImageData.data) → luminance percentiles and mean chroma.
export function analyzePixels(data) {
  const bins = new Uint32Array(256);
  let chroma = 0;
  let pixels = 0;
  for (let index = 0; index + 3 < data.length; index += 4) {
    const r = data[index];
    const g = data[index + 1];
    const b = data[index + 2];
    bins[Math.min(255, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b))] += 1;
    const maximum = Math.max(r, g, b);
    chroma += maximum === 0 ? 0 : (maximum - Math.min(r, g, b)) / maximum;
    pixels += 1;
  }
  if (!pixels) throw new TypeError('No pixels to analyse');
  const percentile = (fraction) => {
    const target = fraction * pixels;
    let seen = 0;
    for (let value = 0; value < 256; value += 1) {
      seen += bins[value];
      if (seen >= target) return value;
    }
    return 255;
  };
  return {
    p005: percentile(0.005), p02: percentile(0.02), p50: percentile(0.5),
    p98: percentile(0.98), p995: percentile(0.995),
    meanChroma: chroma / pixels,
  };
}

export const AUTO_TONE_FIELDS = Object.freeze(['exposure', 'toneContrast', 'highlights', 'shadows', 'whites', 'blacks', 'vibrance']);

// Stats from analyzePixels → slider values (absolute, from an unedited start).
export function autoToneFromStats(stats) {
  // A median anywhere in 100–140 counts as well exposed; outside it, move to the nearest edge.
  const goal = clamp(stats.p50, 100, 140);
  let exposure = Math.log2(toLinear(goal) / Math.max(toLinear(Math.max(stats.p50, 1)), 1e-4));
  // Do not brighten so far that the top 2 % would clip hard; 亮部 recovers the rest.
  const headroom = Math.log2(1 / Math.max(toLinear(Math.max(stats.p98, 1)), 1e-4)) + 0.7;
  exposure = clamp(Math.min(exposure, headroom), -1.5, 1.5);
  if (Math.abs(exposure) < 0.1) exposure = 0;
  exposure = Math.round(exposure * 20) / 20;
  const after = (value) => toSrgb(toLinear(value) * 2 ** exposure);
  const p005 = after(stats.p005);
  const p02 = after(stats.p02);
  const p98 = after(stats.p98);
  const p995 = after(stats.p995);
  const highlights = -Math.round(clamp((p98 - 215) / 40 * 50, 0, 50));
  const shadows = Math.round(clamp((35 - p02) / 35 * 40, 0, 40));
  const whites = Math.round(clamp((246 - p995) / 2, -30, 30));
  const blacks = -Math.round(clamp((p005 - 6) * 1.2, 0, 25));
  const spread = p98 - p02;
  const toneContrast = Math.round(clamp((175 - spread) / 4, 0, 25));
  const vibrance = Math.round(clamp((0.32 - stats.meanChroma) * 60, 0, 15));
  return { exposure, toneContrast, highlights, shadows, whites, blacks, vibrance };
}

// strength 0 → the values before pressing, 1 → the full suggestion.
export function blendAutoTone(before, target, strength) {
  const s = clamp(Number(strength) || 0, 0, 1);
  return Object.fromEntries(AUTO_TONE_FIELDS.map((field) => {
    const start = Number(before[field] ?? 0);
    const value = start + (Number(target[field] ?? 0) - start) * s;
    return [field, field === 'exposure' ? Math.round(value * 20) / 20 : Math.round(value)];
  }));
}
