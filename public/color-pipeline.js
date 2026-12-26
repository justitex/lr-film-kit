// Colour pipeline shared by the server (RawTherapee renders) and the browser
// (live WebGL preview), so both apply exactly the same maths.
//
// Order, matching RawTherapee and Adobe's DNG reference pipeline:
//   neutral base (linear ProPhoto, as-shot white balance)
//   → white balance matrix        (RT: Channel Mixer, before the DCP look)
//   → exposure + baseline offsets
//   → DCP LookTable, with HSL / vibrance / saturation composed into it
//   → DCP tone curve → sRGB
//
// White balance follows the DNG colour model: Temperature/Tint ↔ xy uses
// Robertson's isotemperature lines like the DNG SDK, and xy ↔ camera neutral
// uses the DCP ColorMatrix interpolated by inverse temperature.

// ---------------------------------------------------------------------------
// Small linear algebra helpers (row-major 3×3).
// ---------------------------------------------------------------------------

export function invert3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
    B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
    C / det, -(a * h - b * g) / det, (a * e - b * d) / det,
  ];
}

export function multiply3(l, r) {
  const out = new Array(9);
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      out[row * 3 + column] = l[row * 3] * r[column] + l[row * 3 + 1] * r[3 + column] + l[row * 3 + 2] * r[6 + column];
    }
  }
  return out;
}

export function apply3(m, [x, y, z]) {
  return [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
}

const diagonal = ([x, y, z]) => [x, 0, 0, 0, y, 0, 0, 0, z];
export const IDENTITY3 = Object.freeze([1, 0, 0, 0, 1, 0, 0, 0, 1]);

// RawTherapee's RTv4_Large (ProPhoto) and RTv4_sRGB colourants, D50 PCS.
export const PROPHOTO_TO_XYZ = Object.freeze([
  0.79771, 0.13516, 0.03133,
  0.28806, 0.71187, 0.00008,
  0, 0.00002, 0.82489,
]);
const SRGB_TO_XYZ = [0.43604, 0.38512, 0.14305, 0.22249, 0.7169, 0.06061, 0.01392, 0.09706, 0.71391];
export const PROPHOTO_TO_SRGB = Object.freeze(multiply3(invert3(SRGB_TO_XYZ), PROPHOTO_TO_XYZ));

export function srgbEncode(value) {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
}

export function srgbDecode(value) {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

// ---------------------------------------------------------------------------
// White balance (DNG colour model).
// ---------------------------------------------------------------------------

// Robertson isotemperature lines: [reciprocal megakelvin, u, v, slope].
const TEMPERATURE_TABLE = [
  [0, 0.18006, 0.26352, -0.24341], [10, 0.18066, 0.26589, -0.25479], [20, 0.18133, 0.26846, -0.26876],
  [30, 0.18208, 0.27119, -0.28539], [40, 0.18293, 0.27407, -0.30470], [50, 0.18388, 0.27709, -0.32675],
  [60, 0.18494, 0.28021, -0.35156], [70, 0.18611, 0.28342, -0.37915], [80, 0.18740, 0.28668, -0.40955],
  [90, 0.18880, 0.28997, -0.44278], [100, 0.19032, 0.29326, -0.47888], [125, 0.19462, 0.30141, -0.58204],
  [150, 0.19962, 0.30921, -0.70471], [175, 0.20525, 0.31647, -0.84901], [200, 0.21142, 0.32312, -1.0182],
  [225, 0.21807, 0.32909, -1.2168], [250, 0.22511, 0.33439, -1.4512], [275, 0.23247, 0.33904, -1.7298],
  [300, 0.24010, 0.34308, -2.0637], [325, 0.24702, 0.34655, -2.4681], [350, 0.25591, 0.34951, -2.9641],
  [375, 0.26400, 0.35200, -3.5814], [400, 0.27218, 0.35407, -4.3633], [425, 0.28039, 0.35577, -5.3762],
  [450, 0.28863, 0.35714, -6.7262], [475, 0.29685, 0.35823, -8.5955], [500, 0.30505, 0.35907, -11.324],
  [525, 0.31320, 0.35968, -15.628], [550, 0.32129, 0.36011, -23.325], [575, 0.32931, 0.36038, -40.770],
  [600, 0.33724, 0.36051, -116.45],
];
const TINT_SCALE = -3000;

export function xyToTemperatureTint(x, y) {
  const u = (2 * x) / (1.5 - x + 6 * y);
  const v = (3 * y) / (1.5 - x + 6 * y);
  let lastDt = 0;
  let lastDu = 0;
  let lastDv = 0;
  for (let index = 1; index <= 30; index += 1) {
    const line = TEMPERATURE_TABLE[index];
    const previous = TEMPERATURE_TABLE[index - 1];
    let du = 1;
    let dv = line[3];
    const length = Math.hypot(du, dv);
    du /= length;
    dv /= length;
    let uu = u - line[1];
    let vv = v - line[2];
    let dt = -uu * dv + vv * du;
    if (dt <= 0 || index === 30) {
      if (dt > 0) dt = 0;
      dt = -dt;
      const f = index === 1 ? 0 : dt / (lastDt + dt);
      const temperature = 1e6 / (previous[0] * f + line[0] * (1 - f));
      uu = u - (previous[1] * f + line[1] * (1 - f));
      vv = v - (previous[2] * f + line[2] * (1 - f));
      du = du * (1 - f) + lastDu * f;
      dv = dv * (1 - f) + lastDv * f;
      const slopeLength = Math.hypot(du, dv);
      return { temperature, tint: ((uu * du + vv * dv) / slopeLength) * TINT_SCALE };
    }
    lastDt = dt;
    lastDu = du;
    lastDv = dv;
  }
  return null;
}

export function temperatureTintToXy(temperature, tint) {
  const r = 1e6 / temperature;
  const offset = tint / TINT_SCALE;
  for (let index = 0; index <= 29; index += 1) {
    const a = TEMPERATURE_TABLE[index];
    const b = TEMPERATURE_TABLE[index + 1];
    if (r < b[0] || index === 29) {
      const f = (b[0] - r) / (b[0] - a[0]);
      let u = a[1] * f + b[1] * (1 - f);
      let v = a[2] * f + b[2] * (1 - f);
      const l1 = Math.hypot(1, a[3]);
      const l2 = Math.hypot(1, b[3]);
      let du = (1 / l1) * f + (1 / l2) * (1 - f);
      let dv = (a[3] / l1) * f + (b[3] / l2) * (1 - f);
      const l3 = Math.hypot(du, dv);
      du /= l3;
      dv /= l3;
      u += du * offset;
      v += dv * offset;
      return [(1.5 * u) / (u - 4 * v + 2), v / (u - 4 * v + 2)];
    }
  }
  return null;
}

// EXIF LightSource codes used as DCP calibration illuminants → kelvin.
const ILLUMINANT_TEMPERATURE = {
  1: 5500, 2: 3800, 3: 2850, 4: 5500, 9: 5500, 10: 6500, 11: 7500, 12: 6400, 13: 5000,
  14: 4150, 15: 3450, 17: 2856, 18: 4874, 19: 6774, 20: 5503, 21: 6504, 22: 7504, 23: 5003, 24: 3200,
};

export function illuminantTemperature(code) {
  return ILLUMINANT_TEMPERATURE[code] ?? 5000;
}

function interpolationWeight(temperature, color) {
  const t1 = illuminantTemperature(color.illuminant1);
  const t2 = illuminantTemperature(color.illuminant2);
  if (!color.colorMatrix2 || t1 === t2) return 1;
  const [low, high] = t1 < t2 ? [t1, t2] : [t2, t1];
  const weightLow = Math.min(1, Math.max(0, (1 / temperature - 1 / high) / (1 / low - 1 / high)));
  return t1 < t2 ? weightLow : 1 - weightLow;
}

function interpolate(m1, m2, weight) {
  return m2 ? m1.map((value, index) => value * weight + m2[index] * (1 - weight)) : m1;
}

function xyToXyz([x, y]) {
  return [x / y, 1, (1 - x - y) / y];
}

/** Reference camera neutral (green = 1) → white xy, iterating like the DNG SDK. */
export function neutralToXy(neutral, color) {
  let xy = [0.3457, 0.3585];
  for (let pass = 0; pass < 30; pass += 1) {
    const temperature = xyToTemperatureTint(...xy).temperature;
    const colorMatrix = interpolate(color.colorMatrix1, color.colorMatrix2, interpolationWeight(temperature, color));
    const [X, Y, Z] = apply3(invert3(colorMatrix), neutral);
    const next = [X / (X + Y + Z), Y / (X + Y + Z)];
    const done = Math.abs(next[0] - xy[0]) + Math.abs(next[1] - xy[1]) < 1e-10;
    xy = next;
    if (done) break;
  }
  return xy;
}

export function xyToNeutral(xy, color) {
  const temperature = xyToTemperatureTint(...xy).temperature;
  const colorMatrix = interpolate(color.colorMatrix1, color.colorMatrix2, interpolationWeight(temperature, color));
  const neutral = apply3(colorMatrix, xyToXyz(xy));
  return neutral.map((value) => value / neutral[1]);
}

/** Sony WB_RGGBLevels ("R G G B" gains) → camera neutral with green = 1. */
export function neutralFromLevels(levels) {
  const values = String(levels ?? '').trim().split(/\s+/).map(Number);
  if (values.length < 3 || values.some((value) => !(value > 0))) return null;
  const [red, green1, green2 = green1, blue = values[2]] = values.length === 4 ? values : [values[0], values[1], values[1], values[2]];
  const green = (green1 + green2) / 2;
  return [green / red, 1, green / blue];
}

// Lightroom's Temperature/Tint for Sony bodies follow the per-lens daylight
// white balance the camera stores in each RAW (WB_RGBLevelsDaylight): the
// reference neutral is K × daylight levels × file neutral, with one K per
// model. Fitted on 4 ILCE-7CR (two lenses) and 2 ILCE-7CM2 (two lenses)
// photos, where K was stable to ±0.5% (A4, D-061). Bodies without the tag,
// or other models, use the fixed per-model calibration given as fallback.
export const DAYLIGHT_NEUTRAL_CALIBRATION = Object.freeze({
  'ILCE-7CR': Object.freeze([0.4218, 1, 0.572]),
  'ILCE-7CM2': Object.freeze([0.4247, 1, 0.6263]),
});

export function neutralCalibrationFor(metadata, fallback = [1, 1, 1]) {
  const k = DAYLIGHT_NEUTRAL_CALIBRATION[metadata?.Model];
  const levels = String(metadata?.WB_RGBLevelsDaylight ?? '').trim().split(/\s+/).map(Number);
  if (!k || levels.length !== 3 || levels.some((value) => !(value > 0))) return fallback;
  const [red, green, blue] = levels;
  return [k[0] * (red / green), 1, k[2] * (blue / green)];
}

export const WHITE_BALANCE_PRESETS = Object.freeze({
  daylight: { temperature: 5500, tint: 10 },
  cloudy: { temperature: 6500, tint: 10 },
  shade: { temperature: 7500, tint: 10 },
  tungsten: { temperature: 2850, tint: 0 },
  fluorescent: { temperature: 3800, tint: 21 },
  flash: { temperature: 5500, tint: 0 },
});

/**
 * White balance for a recipe. `calibration` is the per-camera diagonal that
 * makes Temperature/Tint numbers agree with Lightroom's ("reference neutral =
 * calibration × file neutral"). Returns the as-shot and effective
 * Temperature/Tint plus the 3×3 matrix to apply to the linear ProPhoto base.
 */
export function whiteBalance({ color, asShotNeutral, calibration = [1, 1, 1], mode = 'asShot', temperature, tint }) {
  const toReference = (neutral) => {
    const scaled = neutral.map((value, index) => value * calibration[index]);
    return scaled.map((value) => value / scaled[1]);
  };
  const fromReference = (neutral) => {
    const scaled = neutral.map((value, index) => value / calibration[index]);
    return scaled.map((value) => value / scaled[1]);
  };
  const asShotReference = toReference(asShotNeutral);
  const asShot = xyToTemperatureTint(...neutralToXy(asShotReference, color));
  if (mode !== 'custom' || !(temperature > 0)) {
    return { asShot, temperature: asShot.temperature, tint: asShot.tint, matrix: [...IDENTITY3] };
  }
  const xy = temperatureTintToXy(temperature, tint ?? 0);
  const targetNeutral = fromReference(xyToNeutral(xy, color));
  // Diagonal white balance in camera space, carried into ProPhoto by the
  // forward matrix (equal to ProPhoto for Camera Matching profiles).
  const gains = asShotNeutral.map((value, index) => value / targetNeutral[index]);
  const forward = color.forwardMatrix ?? PROPHOTO_TO_XYZ;
  const toCamera = multiply3(invert3(forward), PROPHOTO_TO_XYZ);
  const matrix = multiply3(invert3(toCamera), multiply3(diagonal(gains), toCamera));
  return { asShot, temperature, tint: tint ?? 0, matrix };
}

// ---------------------------------------------------------------------------
// DCP look (LookTable + tone curve), DNG reference algorithms.
// ---------------------------------------------------------------------------

export function rgbToHsv(r, g, b) {
  const v = Math.max(r, g, b);
  const gap = v - Math.min(r, g, b);
  if (gap <= 0) return [0, 0, v];
  let h;
  if (r === v) {
    h = (g - b) / gap;
    if (h < 0) h += 6;
  } else if (g === v) {
    h = 2 + (b - r) / gap;
  } else {
    h = 4 + (r - g) / gap;
  }
  return [h, gap / v, v];
}

export function hsvToRgb(h, s, v) {
  if (s <= 0) return [v, v, v];
  let hue = h;
  while (hue < 0) hue += 6;
  while (hue >= 6) hue -= 6;
  const sector = Math.floor(hue);
  const fraction = hue - sector;
  const p = v * (1 - s);
  const q = v * (1 - s * fraction);
  const t = v * (1 - s * (1 - fraction));
  return [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][sector];
}

function applyLookTable(table, r, g, b) {
  const { hueDivisions, satDivisions, valDivisions, data, srgbEncoded } = table;
  let [h, s, v] = rgbToHsv(r, g, b);
  const hScaled = h * (hueDivisions / 6);
  const sScaled = s * (satDivisions - 1);
  const vEncoded = srgbEncoded ? srgbEncode(v) : v;
  const vScaled = vEncoded * (valDivisions - 1);
  let h0 = Math.floor(hScaled);
  let h1 = h0 + 1;
  if (h0 >= hueDivisions - 1) {
    h0 = hueDivisions - 1;
    h1 = 0;
  }
  const s0 = Math.min(Math.floor(sScaled), satDivisions - 2);
  const v0 = valDivisions > 1 ? Math.max(0, Math.min(Math.floor(vScaled), valDivisions - 2)) : 0;
  const hf = hScaled - Math.floor(hScaled);
  const sf = sScaled - s0;
  const vf = valDivisions > 1 ? vScaled - v0 : 0;
  const hueStep = satDivisions;
  const valStep = hueDivisions * satDivisions;
  let hueShift = 0;
  let satScale = 0;
  let valScale = 0;
  for (const [vi, vw] of [[v0, 1 - vf], [v0 + 1, vf]]) {
    if (vw === 0) continue;
    for (const [hi, hw] of [[h0, 1 - hf], [h1, hf]]) {
      if (hw === 0) continue;
      for (const [si, sw] of [[s0, 1 - sf], [s0 + 1, sf]]) {
        const weight = vw * hw * sw;
        if (weight === 0) continue;
        const index = (vi * valStep + hi * hueStep + si) * 3;
        hueShift += weight * data[index];
        satScale += weight * data[index + 1];
        valScale += weight * data[index + 2];
      }
    }
  }
  h += hueShift * (6 / 360);
  s = Math.min(s * satScale, 1);
  v = srgbEncoded ? srgbDecode(Math.min(vEncoded * valScale, 1)) : Math.min(v * valScale, 1);
  return hsvToRgb(h, s, v);
}

function toneCurveTable(points, size = 4096) {
  const table = new Float32Array(size + 1);
  if (!points || points.length < 4) {
    for (let index = 0; index <= size; index += 1) table[index] = index / size;
    return table;
  }
  let segment = 0;
  const count = points.length / 2;
  for (let index = 0; index <= size; index += 1) {
    const x = index / size;
    while (segment < count - 2 && points[(segment + 1) * 2] < x) segment += 1;
    const x0 = points[segment * 2];
    const y0 = points[segment * 2 + 1];
    const x1 = points[(segment + 1) * 2];
    const y1 = points[(segment + 1) * 2 + 1];
    table[index] = x1 > x0 ? y0 + (y1 - y0) * Math.min(1, Math.max(0, (x - x0) / (x1 - x0))) : y1;
  }
  return table;
}

function curveAt(table, value) {
  const position = Math.min(1, Math.max(0, value)) * (table.length - 1);
  const index = Math.min(table.length - 2, Math.floor(position));
  return table[index] + (table[index + 1] - table[index]) * (position - index);
}

function applyToneCurve(table, r, g, b) {
  const tone = (high, middle, low) => {
    const highOut = curveAt(table, high);
    const lowOut = curveAt(table, low);
    return [highOut, lowOut + ((highOut - lowOut) * (middle - low)) / (high - low), lowOut];
  };
  if (r >= g) {
    if (g > b) return tone(r, g, b);
    if (b > r) { const [bb, rr, gg] = tone(b, r, g); return [rr, gg, bb]; }
    if (b > g) { const [rr, bb, gg] = tone(r, b, g); return [rr, gg, bb]; }
    const rr = curveAt(table, r);
    const gg = curveAt(table, g);
    return [rr, gg, gg];
  }
  if (r >= b) { const [gg, rr, bb] = tone(g, r, b); return [rr, gg, bb]; }
  if (b > g) { const [bb, gg, rr] = tone(b, g, r); return [rr, gg, bb]; }
  const [gg, bb, rr] = tone(g, b, r);
  return [rr, gg, bb];
}

/**
 * Linear ProPhoto (white balance and exposure already applied) → linear
 * ProPhoto after the baseline exposure offsets, look table and tone curve.
 */
export function createLookTransform(profile, {
  exposureOffset = 0, lookTable = profile.lookTable, toneCurve = profile.toneCurve,
} = {}) {
  const exposure = 2 ** (profile.baselineExposureOffset + exposureOffset);
  const curve = toneCurveTable(toneCurve);
  return (r, g, b) => {
    let rgb = [r * exposure, g * exposure, b * exposure].map((value) => Math.min(1, Math.max(0, value)));
    if (lookTable) rgb = applyLookTable(lookTable, ...rgb);
    if (toneCurve) rgb = applyToneCurve(curve, ...rgb);
    return rgb;
  };
}

/**
 * RGBA8 3D LUT (red fastest) addressed by sRGB-encoded linear ProPhoto,
 * returning sRGB-encoded sRGB. options.grade adds Color Grading on the sRGB
 * result, the same step the RAW output applies to RawTherapee's JPEG.
 */
export function buildPreviewLut(profile, size = 33, options = {}) {
  const transform = createLookTransform(profile, options);
  const grade = hasColorGrade(options.grade) ? options.grade : null;
  const lut = new Uint8Array(size * size * size * 4);
  const m = PROPHOTO_TO_SRGB;
  const axis = Float64Array.from({ length: size }, (_, index) => srgbDecode(index / (size - 1)));
  let offset = 0;
  for (let blue = 0; blue < size; blue += 1) {
    for (let green = 0; green < size; green += 1) {
      for (let red = 0; red < size; red += 1) {
        const [r, g, b] = transform(axis[red], axis[green], axis[blue]);
        let srgb = [m[0] * r + m[1] * g + m[2] * b, m[3] * r + m[4] * g + m[5] * b, m[6] * r + m[7] * g + m[8] * b]
          .map((value) => Math.min(1, Math.max(0, value)));
        if (grade) srgb = gradeLinearSrgb(srgb, grade);
        lut[offset] = Math.round(srgbEncode(srgb[0]) * 255);
        lut[offset + 1] = Math.round(srgbEncode(srgb[1]) * 255);
        lut[offset + 2] = Math.round(srgbEncode(srgb[2]) * 255);
        lut[offset + 3] = 255;
        offset += 4;
      }
    }
  }
  return lut;
}

// ---------------------------------------------------------------------------
// Lightroom-style colour adjustments, composed into the DCP LookTable.
// ---------------------------------------------------------------------------

export const HSL_COLORS = Object.freeze(['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta']);
const HSL_REFERENCES = [[1, 0, 0], [1, 0.5, 0], [1, 1, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1], [0.5, 0, 1], [1, 0, 1]];

const XYZ_D50_TO_D65 = [
  0.9555766, -0.0230393, 0.0631636,
  -0.0282895, 1.0099416, 0.0210077,
  0.0122982, -0.0204830, 1.3299098,
];
const XYZ_TO_LMS = [
  0.8189330101, 0.3618667424, -0.1288597137,
  0.0329845436, 0.9293118715, 0.0361456387,
  0.0482003018, 0.2643662691, 0.6338517070,
];
const LMS_TO_LAB = [
  0.2104542553, 0.7936177850, -0.0040720468,
  1.9779984951, -2.4285922050, 0.4505937099,
  0.0259040371, 0.7827717662, -0.8086757660,
];
const PROPHOTO_TO_LMS = multiply3(XYZ_TO_LMS, multiply3(XYZ_D50_TO_D65, PROPHOTO_TO_XYZ));
const LMS_TO_PROPHOTO = invert3(PROPHOTO_TO_LMS);
const LAB_TO_LMS = invert3(LMS_TO_LAB);
const SRGB_D50_TO_PROPHOTO = multiply3(invert3(PROPHOTO_TO_XYZ), SRGB_TO_XYZ);

// OKLab of linear ProPhoto (white balance already neutral, D50).
function proPhotoToOklab(rgb) {
  return apply3(LMS_TO_LAB, apply3(PROPHOTO_TO_LMS, rgb).map(Math.cbrt));
}

function oklabToProPhoto(lab) {
  return apply3(LMS_TO_PROPHOTO, apply3(LAB_TO_LMS, lab).map((value) => value ** 3));
}

const HSL_CENTERS = HSL_REFERENCES.map((srgb) => {
  const [, a, b] = proPhotoToOklab(apply3(SRGB_D50_TO_PROPHOTO, srgb));
  return ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
});

/** Weights of the eight colour bands for an OKLCh hue (degrees); they sum to 1. */
export function hslWeights(hue) {
  const weights = new Array(HSL_CENTERS.length).fill(0);
  for (let index = 0; index < HSL_CENTERS.length; index += 1) {
    const start = HSL_CENTERS[index];
    const end = HSL_CENTERS[(index + 1) % HSL_CENTERS.length];
    const span = (end - start + 360) % 360;
    const offset = (hue - start + 360) % 360;
    if (offset < span) {
      const t = offset / span;
      const near = 0.5 + 0.5 * Math.cos(Math.PI * t);
      weights[index] = near;
      weights[(index + 1) % HSL_CENTERS.length] = 1 - near;
      break;
    }
  }
  return weights;
}

export const NEUTRAL_COLOR_ADJUSTMENTS = Object.freeze({
  saturation: 0,
  vibrance: 0,
  hue: Object.freeze(new Array(8).fill(0)),
  hslSaturation: Object.freeze(new Array(8).fill(0)),
  luminance: Object.freeze(new Array(8).fill(0)),
});

// ---------------------------------------------------------------------------
// Color Grading (Lightroom's three wheels + Global, Blending, Balance).
// Recipes keep flat fields; colorGradeFromRecipe() groups them for the maths.
// ---------------------------------------------------------------------------

export const COLOR_GRADE_ZONES = Object.freeze(['Shadow', 'Midtone', 'Highlight', 'Global']);
export const COLOR_GRADE_FIELDS = Object.freeze(Object.fromEntries([
  ...COLOR_GRADE_ZONES.flatMap((zone) => [
    [`grade${zone}Hue`, Object.freeze({ min: 0, max: 360, default: 0 })],
    [`grade${zone}Sat`, Object.freeze({ min: 0, max: 100, default: 0 })],
    [`grade${zone}Lum`, Object.freeze({ min: -100, max: 100, default: 0 })],
  ]),
  ['gradeBlending', Object.freeze({ min: 0, max: 100, default: 50 })],
  ['gradeBalance', Object.freeze({ min: -100, max: 100, default: 0 })],
]));

/** The grade of a recipe (flat fields), or null when it changes nothing. */
export function colorGradeFromRecipe(recipe) {
  const value = (field) => Number(recipe?.[field] ?? COLOR_GRADE_FIELDS[field].default);
  const zone = (name) => ({ hue: value(`grade${name}Hue`), sat: value(`grade${name}Sat`), lum: value(`grade${name}Lum`) });
  const grade = {
    shadows: zone('Shadow'), midtones: zone('Midtone'), highlights: zone('Highlight'), global: zone('Global'),
    blending: value('gradeBlending'), balance: value('gradeBalance'),
  };
  return hasColorGrade(grade) ? grade : null;
}

export function hasColorGrade(grade) {
  return Boolean(grade) && ['shadows', 'midtones', 'highlights', 'global']
    .some((zone) => Number(grade[zone]?.sat ?? 0) !== 0 || Number(grade[zone]?.lum ?? 0) !== 0);
}

// Color Grading measured from Lightroom Classic exports (7 photos, A7CR and
// A7C II; D-064). It works in OKLab of linear sRGB (D65), the space it was
// measured in. Each wheel at Saturation 100 adds this much OKLab chroma along
// its hue, by the lightness of the pixel (21 knots over L 0–1).
// Lightroom's shadows wheel already reaches the darkest tones and fades out
// above mid-grey; midtones peak around L 0.6; highlights around L 0.85.
const GRADE_KNOTS = 21;
export const GRADE_CURVES = Object.freeze({
  shadows: Object.freeze([0.0232, 0.0232, 0.0343, 0.0429, 0.0508, 0.0582, 0.0604, 0.0582, 0.0519, 0.0438, 0.0382, 0.0343, 0.0287, 0.0233, 0.0174, 0.0127, 0.0089, 0.0056, 0.0026, 0.0011, 0.0002]),
  midtones: Object.freeze([0, 0, 0.0004, 0.001, 0.0032, 0.0075, 0.014, 0.0224, 0.0318, 0.0418, 0.0478, 0.0512, 0.0538, 0.053, 0.0498, 0.0411, 0.0306, 0.0197, 0.009, 0.0035, 0.0007]),
  highlights: Object.freeze([0, 0, 0.0001, 0.0003, 0.001, 0.0024, 0.0044, 0.007, 0.0099, 0.0136, 0.0178, 0.0212, 0.0258, 0.0313, 0.0398, 0.0488, 0.0547, 0.058, 0.0541, 0.0399, 0.0165]),
  global: Object.freeze([0.0119, 0.0119, 0.0176, 0.0225, 0.0296, 0.038, 0.0453, 0.0518, 0.0574, 0.0634, 0.067, 0.0675, 0.0684, 0.0682, 0.0681, 0.0647, 0.0584, 0.0504, 0.0387, 0.026, 0.0103]),
  // Shadows / Highlights / Global Luminance ±100: OKLab lightness added
  // (Up) or removed (Down), by lightness (calibration batch 3; D-066).
  shadowLumUp: Object.freeze([0.1868, 0.1868, 0.1505, 0.135, 0.1212, 0.1081, 0.0945, 0.0801, 0.065, 0.051, 0.039, 0.0307, 0.0233, 0.0175, 0.0134, 0.0101, 0.007, 0.0042, 0.0021, 0.0009, 0.0002]),
  shadowLumDown: Object.freeze([0.0324, 0.0324, 0.0454, 0.0552, 0.068, 0.0766, 0.0774, 0.0727, 0.0637, 0.0524, 0.0422, 0.0352, 0.0281, 0.0221, 0.0174, 0.0132, 0.0092, 0.0057, 0.0028, 0.0013, 0.0003]),
  highlightLumUp: Object.freeze([0, 0, 0.0001, 0.0003, 0.0011, 0.0023, 0.0043, 0.0068, 0.01, 0.0135, 0.018, 0.023, 0.0292, 0.0366, 0.0456, 0.0554, 0.064, 0.0685, 0.0641, 0.0486, 0.0216]),
  highlightLumDown: Object.freeze([0, 0, 0, 0.0002, 0.0008, 0.0018, 0.0033, 0.0053, 0.0077, 0.0103, 0.0139, 0.0185, 0.0239, 0.0311, 0.0407, 0.0531, 0.0668, 0.0793, 0.0889, 0.0914, 0.0893]),
  globalLumUp: Object.freeze([0.0133, 0.0133, 0.0183, 0.0236, 0.0319, 0.0395, 0.0463, 0.0525, 0.0581, 0.0627, 0.0661, 0.0679, 0.069, 0.0687, 0.0663, 0.0615, 0.0546, 0.0462, 0.0352, 0.024, 0.0098]),
  globalLumDown: Object.freeze([0.0123, 0.0123, 0.0173, 0.0218, 0.0294, 0.0367, 0.0434, 0.0495, 0.0553, 0.0602, 0.0641, 0.0665, 0.0686, 0.0694, 0.0683, 0.0648, 0.0592, 0.0516, 0.0407, 0.0284, 0.012]),
  // Midtones Luminance +100: OKLab lightness added, by lightness.
  midtoneLum: Object.freeze([0, 0, 0.0003, 0.0008, 0.0029, 0.0067, 0.0129, 0.021, 0.0311, 0.0418, 0.0505, 0.0551, 0.0581, 0.057, 0.0514, 0.0416, 0.0301, 0.0189, 0.0089, 0.0037, 0.0007]),
});
// Tinting also changes lightness (warm hues brighter, cool hues darker):
// lightness += chroma added · (a, b) · GRADE_LIGHTNESS.
const GRADE_LIGHTNESS = Object.freeze([0.925, -0.125]);
// Blending and Balance move where the three wheels act (lightness remapped
// around 0.5) and Balance also shifts strength between shadows and highlights.
const GRADE_BLEND = -0.04;
const GRADE_BALANCE_SHIFT = Object.freeze({ up: 0.1075, down: 0.29 });
const GRADE_BALANCE_STRENGTH = Object.freeze({ up: 0.9438, down: 0.275 });

const SRGB_TO_LMS = [0.4122214708, 0.5363325363, 0.0514459929, 0.2119034982, 0.6806995451, 0.1073969566, 0.0883024619, 0.2817188376, 0.6299787005];
const LMS_TO_OKLAB = [0.2104542553, 0.7936177850, -0.0040720468, 1.9779984951, -2.4285922050, 0.4505937099, 0.0259040371, 0.7827717662, -0.8086757660];
const OKLAB_TO_LMS = invert3(LMS_TO_OKLAB);
const LMS_TO_SRGB = invert3(SRGB_TO_LMS);
const linearSrgbToOklabD65 = (rgb) => apply3(LMS_TO_OKLAB, apply3(SRGB_TO_LMS, rgb).map(Math.cbrt));
const oklabD65ToLinearSrgb = (lab) => apply3(LMS_TO_SRGB, apply3(OKLAB_TO_LMS, lab).map((value) => value ** 3));

// OKLab direction of each wheel hue: the hue of the fully saturated sRGB colour
// at that position, so 60 means the same yellow as on Lightroom's wheel.
const GRADE_DIRECTIONS = Array.from({ length: 361 }, (_, degrees) => {
  const [, a, b] = linearSrgbToOklabD65(hsvToRgb(degrees / 60, 1, 1).map(srgbDecode));
  const length = Math.hypot(a, b);
  return [a / length, b / length];
});

function gradeCurveAt(knots, lightness) {
  const position = Math.min(GRADE_KNOTS - 1.0001, Math.max(0, lightness * (GRADE_KNOTS - 1)));
  const index = Math.floor(position);
  return knots[index] + (knots[index + 1] - knots[index]) * (position - index);
}

/** Strength of each wheel (chroma at Saturation 100) at an OKLab lightness. */
export function colorGradeWeights(lightness, blending = 50, balance = 0) {
  const amount = balance / 100;
  const shift = (amount >= 0 ? GRADE_BALANCE_SHIFT.up : GRADE_BALANCE_SHIFT.down) * amount;
  const toward = (amount >= 0 ? GRADE_BALANCE_STRENGTH.up : GRADE_BALANCE_STRENGTH.down) * amount;
  const scale = Math.exp((GRADE_BLEND * (50 - blending)) / 50);
  const zoned = Math.min(1, Math.max(0, 0.5 + (lightness - 0.5 + shift) * scale));
  return {
    shadows: Math.max(0, 1 - toward) * gradeCurveAt(GRADE_CURVES.shadows, zoned),
    midtones: gradeCurveAt(GRADE_CURVES.midtones, zoned),
    highlights: Math.max(0, 1 + toward) * gradeCurveAt(GRADE_CURVES.highlights, zoned),
    global: gradeCurveAt(GRADE_CURVES.global, lightness),
    midtoneLum: gradeCurveAt(GRADE_CURVES.midtoneLum, zoned),
    zoned,
  };
}

function applyColorGrade([L, a, b], grade) {
  const weights = colorGradeWeights(L, grade.blending, grade.balance);
  // Pure black stays black.
  const black = Math.min(1, L / 0.02);
  let lightness = L;
  let [da, db] = [0, 0];
  for (const zone of ['shadows', 'midtones', 'highlights', 'global']) {
    const { hue = 0, sat = 0, lum = 0 } = grade[zone] ?? {};
    const [ua, ub] = GRADE_DIRECTIONS[Math.round(((hue % 360) + 360) % 360)];
    const chroma = (sat / 100) * weights[zone] * black;
    da += ua * chroma;
    db += ub * chroma;
    lightness += chroma * (ua * GRADE_LIGHTNESS[0] + ub * GRADE_LIGHTNESS[1]);
    if (lum) {
      const prefix = { shadows: 'shadowLum', highlights: 'highlightLum', global: 'globalLum' }[zone];
      const change = prefix
        ? gradeCurveAt(GRADE_CURVES[`${prefix}${lum > 0 ? 'Up' : 'Down'}`], zone === 'global' ? L : weights.zoned)
        : weights.midtoneLum;
      lightness += (lum / 100) * change * black;
    }
  }
  return [Math.max(0, lightness), a + da, b + db];
}

/**
 * Color Grading on a display-referred colour: linear sRGB (0–1) in and out.
 * It runs after the tone curve, so the zones follow the brightness the user sees.
 * It is kept out of the DCP LookTable on purpose: an HSV LookTable cannot add
 * colour to neutral pixels, and tints of near-neutrals wrap around the hue
 * circle between cells, which interpolation turns into speckles.
 */
export function gradeLinearSrgb(rgb, grade) {
  if (!hasColorGrade(grade)) return rgb;
  const clamped = rgb.map((value) => Math.min(1, Math.max(0, value)));
  const lab = applyColorGrade(linearSrgbToOklabD65(clamped), grade);
  return oklabD65ToLinearSrgb(lab).map((value) => Math.min(1, Math.max(0, value)));
}

/** Adobe/Resolve .cube 3D LUT of a grade, addressed and returning encoded sRGB (for FFmpeg lut3d). */
export function colorGradeCube(grade, size = 33) {
  const lines = ['TITLE "LR film color grading"', `LUT_3D_SIZE ${size}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1'];
  const axis = Array.from({ length: size }, (_, index) => srgbDecode(index / (size - 1)));
  for (let blue = 0; blue < size; blue += 1) {
    for (let green = 0; green < size; green += 1) {
      for (let red = 0; red < size; red += 1) {
        const out = gradeLinearSrgb([axis[red], axis[green], axis[blue]], grade);
        lines.push(out.map((value) => srgbEncode(value).toFixed(6)).join(' '));
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

/** Whether the colour adjustments (Saturation, Vibrance, HSL) change the LookTable. */
export function hasColorAdjustments(adjustments) {
  if (!adjustments) return false;
  return Boolean(adjustments.saturation || adjustments.vibrance)
    || ['hue', 'hslSaturation', 'luminance'].some((key) => (adjustments[key] ?? []).some((value) => value));
}

// HSL Luminance at ±100, as a fraction of OKLab L per band (red, orange,
// yellow, green, aqua, blue, purple, magenta), reaching full strength at
// chroma HSL_LUMINANCE_CHROMA. Fitted to Lightroom Classic 15.6 (Camera FL,
// 4 ILCE-7CR + 2 ILCE-7CM2; 2-fold held-out ΔE 1.39 → 0.44 / 1.40 → 0.39), yellow
// then set from RawTherapee renders so neither camera is worse than before
// (D-059). The previous 0.4 for every band was 2–6× stronger than Lightroom.
export const HSL_LUMINANCE_STRENGTH = Object.freeze([0.0625, 0.0375, 0.22, 0.0875, 0.0875, 0.225, 0.0875, 0.1]);
const HSL_LUMINANCE_CHROMA = 0.05;
// HSL Hue at ±100 in degrees per band, and HSL Saturation at +100 / −100 as a
// fraction of chroma (A2, D-060). Fitted on 6 photos with 2-fold held-out
// checks, then kept only where RawTherapee renders beat the previous 30° / ±1
// on both cameras; the other bands keep the previous values. Blue's hue shift
// was far too small (target-band ΔE 15.4 → 7.7).
export const HSL_HUE_DEGREES = Object.freeze([15, 30, 30, 27.5, 31.25, 87.5, 33.75, 30]);
// Chroma at which each band's hue shift reaches full strength (previous: 0.04).
const HSL_HUE_CHROMA = Object.freeze([0.0025, 0.04, 0.04, 0.0025, 0.0025, 0.0025, 0.0025, 0.04]);
export const HSL_SATURATION_UP = Object.freeze([0.25, 1, 1, 1, 0.53125, 0.875, 1, 1]);
export const HSL_SATURATION_DOWN = Object.freeze([0.525, 1, 1, 1, 0.6, 1, 1, 1]);

// Vibrance at ±100: strength, chroma where it fades out, fade shape, share
// removed on skin tones, and the slider→effect curve (exponent plus a quadratic
// share). − fitted to Lightroom Classic exports (D-065); + set from RawTherapee
// renders at +10/+25/+50/+75/+100 (D-066).
const VIBRANCE_UP = Object.freeze({ strength: 1.2, chroma: 0.2, falloff: 1, skin: 0.5, curve: 1, quadratic: 0.577 });
const VIBRANCE_DOWN = Object.freeze({ strength: 0.96875, chroma: 0.325, falloff: 0.97, skin: 0.15, curve: 0.75, quadratic: 0 });

/**
 * Lightroom-like Saturation, Vibrance and HSL in OKLCh. Neutral colours are
 * left alone; hue and luminance only act on coloured pixels. Color Grading is
 * separate (gradeLinearSrgb), after the tone curve.
 */
export function adjustColor(rgb, adjustments) {
  const input = rgb.map((value) => Math.max(0, value));
  let [L, a, b] = proPhotoToOklab(input);
  let chroma = Math.hypot(a, b);
  const chroma0 = chroma;
  // White-point rounding leaves neutrals with ~1e-4 chroma; treat them as gray.
  if (chroma < 1e-3) return rgb;
  let hue = (Math.atan2(b, a) * 180) / Math.PI;
  const weights = hslWeights((hue + 360) % 360);
  const banded = (values, scale) => (values ?? [])
    .reduce((sum, value, index) => sum + (value / 100) * weights[index] * scale(index, value), 0);
  hue += banded(adjustments.hue, (index) => HSL_HUE_DEGREES[index] * Math.min(1, chroma / HSL_HUE_CHROMA[index]));
  chroma *= Math.max(0, 1 + banded(adjustments.hslSaturation,
    (index, value) => (value >= 0 ? HSL_SATURATION_UP[index] : HSL_SATURATION_DOWN[index])));
  if (adjustments.vibrance) {
    // Lightroom's Vibrance differs by direction (A3, D-065/D-066): − mostly mutes
    // low and mid chroma and is already strong at −50; + keeps the previous
    // chroma shape but grows faster towards +100 (linear + quadratic in the slider).
    const shape = adjustments.vibrance >= 0 ? VIBRANCE_UP : VIBRANCE_DOWN;
    const skin = weights[0] * 0.5 + weights[1];
    const room = Math.max(0, 1 - chroma / shape.chroma) ** shape.falloff;
    const x = Math.abs(adjustments.vibrance) / 100;
    const amount = Math.sign(adjustments.vibrance) * shape.strength * ((1 - shape.quadratic) * x ** shape.curve + shape.quadratic * x * x);
    chroma *= Math.max(0, 1 + amount * room * (1 - shape.skin * skin));
  }
  chroma *= Math.max(0, 1 + (adjustments.saturation ?? 0) / 100);
  const luminance = banded(adjustments.luminance, (index) => HSL_LUMINANCE_STRENGTH[index]);
  L *= Math.max(0, 1 + luminance * Math.min(1, chroma0 / HSL_LUMINANCE_CHROMA));
  const radians = (hue * Math.PI) / 180;
  return oklabToProPhoto([L, chroma * Math.cos(radians), chroma * Math.sin(radians)])
    .map((value) => Math.max(0, value));
}

function wrapHue(delta) {
  let value = delta;
  while (value > 3) value -= 6;
  while (value < -3) value += 6;
  return value;
}

/**
 * Returns a new LookTable whose cells apply the profile look followed by the
 * colour adjustments. Exact at every grid point; RawTherapee and the preview
 * interpolate between cells identically.
 */
export function composeLookTable(table, adjustments) {
  if (!table || !hasColorAdjustments(adjustments)) return table;
  const { hueDivisions, satDivisions, valDivisions, data, srgbEncoded } = table;
  const composed = new Float32Array(data.length);
  for (let vi = 0; vi < valDivisions; vi += 1) {
    const vEncoded = valDivisions > 1 ? vi / (valDivisions - 1) : 1;
    // Value 0 is black; sample just above it so the cell still carries colour.
    const vSample = Math.max(vEncoded, 0.5 / Math.max(1, valDivisions - 1));
    const v = srgbEncoded ? srgbDecode(vSample) : vSample;
    for (let hi = 0; hi < hueDivisions; hi += 1) {
      const h = (hi * 6) / hueDivisions;
      for (let si = 0; si < satDivisions; si += 1) {
        const index = ((vi * hueDivisions + hi) * satDivisions + si) * 3;
        const s = si / (satDivisions - 1);
        const [hueShift, satScale, valScale] = [data[index], data[index + 1], data[index + 2]];
        composed[index] = hueShift;
        composed[index + 1] = satScale;
        composed[index + 2] = valScale;
        if (s === 0) continue;
        // Profile look at this grid point.
        const lookH = h + hueShift * (6 / 360);
        const lookS = Math.min(s * satScale, 1);
        const lookV = srgbEncoded ? srgbDecode(Math.min(srgbEncode(v) * valScale, 1)) : Math.min(v * valScale, 1);
        const adjusted = adjustColor(hsvToRgb(lookH, lookS, lookV), adjustments);
        const [outH, outS, outV] = rgbToHsv(...adjusted);
        if (outV <= 0) {
          composed[index + 2] = 0;
          continue;
        }
        composed[index] = outS > 0 ? (wrapHue(outH - h) * 360) / 6 : hueShift;
        composed[index + 1] = outS / s;
        composed[index + 2] = srgbEncoded ? srgbEncode(Math.min(outV, 1)) / srgbEncode(v) : Math.min(outV, 1) / v;
      }
    }
  }
  return { ...table, data: composed };
}

// ---------------------------------------------------------------------------
// Lightroom Basic panel tone (Contrast, Highlights, Shadows, Whites, Blacks),
// composed into the DCP ProfileToneCurve so RawTherapee and the preview apply
// the same curve. Adobe adapts these locally; across the measured photos the
// curves were consistent, so one global curve per slider follows them closely.
// ---------------------------------------------------------------------------

export const NEUTRAL_TONE = Object.freeze({ contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0 });

export function hasToneAdjustments(tone) {
  return Boolean(tone) && Object.keys(NEUTRAL_TONE).some((key) => Number(tone[key] ?? 0) !== 0);
}

// Lightroom's own Basic-panel tone curves, measured on 7 photos (A7CR, A7C II,
// Camera FL; D-063): for each slider at ±50 and ±100, the change in encoded
// luminance at 21 evenly spaced input levels. They are strongly
// non-linear in the slider value (Whites +50 / +100 lift midtones by about
// 0.06 / 0.32), so values in between interpolate between the measured curves.
// Sliders apply in sequence, which matched Lightroom's mixes better than a sum.
const TONE_KNOTS = 21;
const TONE_ORDER = Object.freeze(['contrast', 'highlights', 'shadows', 'whites', 'blacks']);
export const TONE_CURVES = Object.freeze({
  contrast: Object.freeze({
    '-100': Object.freeze([0.0235, 0.0631, 0.0753, 0.0769, 0.0717, 0.0634, 0.0506, 0.0363, 0.0192, 0.0023, -0.0169, -0.0357, -0.0509, -0.0621, -0.0685, -0.0758, -0.0788, -0.0757, -0.0668, -0.0441, -0.022]),
    '-50': Object.freeze([0.01, 0.0288, 0.0362, 0.038, 0.0363, 0.0326, 0.0264, 0.0191, 0.0102, 0.0013, -0.009, -0.019, -0.0269, -0.0323, -0.0349, -0.0379, -0.0385, -0.0359, -0.0308, -0.0196, -0.0098]),
    '+50': Object.freeze([-0.0124, -0.0249, -0.036, -0.0395, -0.0389, -0.0355, -0.0283, -0.0196, -0.0097, -0.0005, 0.0109, 0.0222, 0.0308, 0.0365, 0.0386, 0.041, 0.0407, 0.0369, 0.0308, 0.0193, 0.0096]),
    '+100': Object.freeze([-0.0203, -0.0407, -0.0659, -0.0755, -0.0751, -0.069, -0.0551, -0.038, -0.0185, -0.0003, 0.0223, 0.0446, 0.0619, 0.0731, 0.0772, 0.0821, 0.0814, 0.0738, 0.0616, 0.0425, 0.0213]),
  }),
  highlights: Object.freeze({
    '-100': Object.freeze([-0.0024, -0.0048, -0.0111, -0.0176, -0.0253, -0.032, -0.0395, -0.0487, -0.059, -0.0781, -0.0974, -0.1097, -0.1289, -0.1513, -0.1713, -0.1932, -0.2021, -0.196, -0.1722, -0.1775, -0.0887]),
    '-50': Object.freeze([-0.0012, -0.0025, -0.0057, -0.009, -0.0128, -0.0162, -0.02, -0.0246, -0.0298, -0.0391, -0.0488, -0.0544, -0.0634, -0.0736, -0.0816, -0.09, -0.0908, -0.0824, -0.0662, -0.0574, -0.0287]),
    '+50': Object.freeze([0.0007, 0.0026, 0.006, 0.0094, 0.0133, 0.0166, 0.0204, 0.025, 0.0299, 0.0386, 0.0475, 0.0519, 0.0589, 0.0659, 0.0686, 0.0695, 0.063, 0.0512, 0.0405, 0.0345, 0.0172]),
    '+100': Object.freeze([0.0013, 0.0054, 0.0123, 0.0192, 0.027, 0.0335, 0.041, 0.05, 0.0592, 0.0754, 0.0918, 0.0989, 0.1101, 0.1197, 0.119, 0.115, 0.1008, 0.0813, 0.0652, 0.0528, 0.0264]),
  }),
  shadows: Object.freeze({
    '-100': Object.freeze([-0.0184, -0.0369, -0.0506, -0.0551, -0.0576, -0.0575, -0.0541, -0.05, -0.0435, -0.0385, -0.0352, -0.0308, -0.0286, -0.0273, -0.0249, -0.0225, -0.017, -0.0103, -0.0045, -0.002, -0.001]),
    '-50': Object.freeze([-0.0122, -0.0244, -0.0298, -0.0313, -0.0319, -0.0312, -0.0286, -0.0261, -0.0225, -0.0197, -0.0179, -0.0155, -0.0143, -0.0136, -0.0124, -0.0111, -0.0083, -0.005, -0.0022, -0.001, -0.0005]),
    '+50': Object.freeze([0.0168, 0.0383, 0.042, 0.0407, 0.0392, 0.0364, 0.0321, 0.0284, 0.0238, 0.0206, 0.0184, 0.0158, 0.0144, 0.0136, 0.0122, 0.0108, 0.008, 0.0048, 0.0021, 0.0008, 0.0004]),
    '+100': Object.freeze([0.0493, 0.1046, 0.1032, 0.0943, 0.0877, 0.0791, 0.0681, 0.0593, 0.0492, 0.0423, 0.0374, 0.0319, 0.029, 0.0271, 0.0242, 0.0212, 0.0156, 0.0093, 0.0041, 0.0017, 0.0009]),
  }),
  whites: Object.freeze({
    '-100': Object.freeze([-0.0003, -0.0006, -0.0017, -0.0034, -0.0055, -0.0078, -0.0105, -0.0131, -0.0162, -0.0194, -0.0228, -0.0259, -0.0291, -0.0323, -0.0352, -0.0379, -0.0397, -0.0394, -0.0375, -0.035, -0.0175]),
    '-50': Object.freeze([-0.0003, -0.0005, -0.0016, -0.0031, -0.005, -0.0071, -0.0094, -0.0116, -0.0142, -0.0167, -0.0193, -0.0216, -0.0239, -0.026, -0.0274, -0.0286, -0.0287, -0.0265, -0.0228, -0.018, -0.009]),
    '+50': Object.freeze([0.0004, 0.0017, 0.0053, 0.0102, 0.0168, 0.0237, 0.0315, 0.0385, 0.0464, 0.0526, 0.0584, 0.0635, 0.0647, 0.0649, 0.0662, 0.0636, 0.059, 0.0499, 0.0426, 0.0367, 0.0183]),
    '+100': Object.freeze([0.0043, 0.0215, 0.0635, 0.119, 0.1793, 0.2299, 0.2732, 0.2992, 0.3189, 0.3189, 0.3122, 0.3012, 0.2794, 0.2542, 0.2298, 0.1994, 0.1703, 0.136, 0.1105, 0.1105, 0.0552]),
  }),
  blacks: Object.freeze({
    '-100': Object.freeze([-0.025, -0.0499, -0.0983, -0.1419, -0.1848, -0.2229, -0.2569, -0.2775, -0.2888, -0.2872, -0.2842, -0.2736, -0.2557, -0.2286, -0.1917, -0.1547, -0.1162, -0.0737, -0.0382, -0.0132, -0.0066]),
    '-50': Object.freeze([-0.0213, -0.0426, -0.0629, -0.0687, -0.0713, -0.073, -0.0726, -0.0706, -0.068, -0.0641, -0.0594, -0.0537, -0.0475, -0.0407, -0.0335, -0.0264, -0.0193, -0.0119, -0.0062, -0.0023, -0.0011]),
    '+50': Object.freeze([0.007, 0.0208, 0.0342, 0.0449, 0.0536, 0.0601, 0.0648, 0.0671, 0.067, 0.0644, 0.0614, 0.0575, 0.0524, 0.0464, 0.0391, 0.0317, 0.0235, 0.0144, 0.0074, 0.0026, 0.0013]),
    '+100': Object.freeze([0.0161, 0.0482, 0.078, 0.0998, 0.1156, 0.1265, 0.133, 0.1345, 0.1318, 0.1249, 0.1173, 0.1083, 0.0977, 0.0857, 0.0713, 0.057, 0.0418, 0.0254, 0.0131, 0.0045, 0.0023]),
  }),
});

// Strength per slider after rendering through RawTherapee: the measured curves
// came out about 20% weak for Contrast and Blacks, while Highlights needed
// opposite corrections on the two cameras and is kept near its old strength.
const TONE_GAIN = Object.freeze({ contrast: 1.3, highlights: 0.6, shadows: 1, whites: 1, blacks: 1.12 });

function toneCurveAt(knots, x) {
  const position = Math.min(TONE_KNOTS - 1.0001, Math.max(0, x * (TONE_KNOTS - 1)));
  const index = Math.floor(position);
  return knots[index] + (knots[index + 1] - knots[index]) * (position - index);
}

// Lightroom's Whites lifts less when the photo's brightest tones are already
// near white (017, D-068): its strength follows the 99th percentile of the
// display luminance (encoded, measured at 128 px wide) before Basic-panel tone.
// On 18 photos (RawTherapee renders against Lightroom) it is flat for p99
// 0.88–0.945 — reducing it there made those photos worse — falls steeply
// above (to about 0.2× at p99 1.0) and rises gently below. The flat band
// keeps D-063's measured curves for typical photos. Only positive Whites adapts.
const WHITES_HEADROOM = Object.freeze({ low: 0.88, high: 0.945, above: 14.5, below: 1 / 0.316, min: 0.15, max: 1.4 });

export function whitesHeadroomScale(p99) {
  // No measurement (style previews, non-RAW, not computed yet): the fixed curve.
  if (p99 === null || p99 === undefined || p99 === '') return 1;
  const value = Number(p99);
  if (!Number.isFinite(value)) return 1;
  const { low, high, above, below, min, max } = WHITES_HEADROOM;
  const scale = value > high ? 1 - above * (value - high) : value < low ? 1 + below * (low - value) : 1;
  return Math.min(max, Math.max(min, scale));
}

/**
 * 99th percentile of display luminance (sRGB-encoded) of a photo before
 * Basic-panel tone: `pixels` are sRGB-encoded linear-ProPhoto RGB triples
 * (0–255, e.g. a look base), `gain` the exposure applied before `transform`
 * (a createLookTransform of the profile without tone adjustments).
 */
export function displayLuminanceP99(pixels, transform, { gain = 1, stride = 3, step = 1 } = {}) {
  const m = PROPHOTO_TO_SRGB;
  const values = [];
  for (let index = 0; index + 2 < pixels.length; index += stride * step) {
    const [r, g, b] = transform(...[0, 1, 2].map((channel) => srgbDecode(pixels[index + channel] / 255) * gain));
    const y = 0.2126 * (m[0] * r + m[1] * g + m[2] * b) + 0.7152 * (m[3] * r + m[4] * g + m[5] * b) + 0.0722 * (m[6] * r + m[7] * g + m[8] * b);
    values.push(srgbEncode(Math.min(1, Math.max(0, y))));
  }
  if (!values.length) return null;
  values.sort((x, y) => x - y);
  return values[Math.min(values.length - 1, Math.floor(values.length * 0.99))];
}

function toneDelta(slider, value, x) {
  const amount = Math.abs(value);
  if (!amount) return 0;
  const curves = TONE_CURVES[slider];
  const half = curves[value > 0 ? '+50' : '-50'];
  const full = curves[value > 0 ? '+100' : '-100'];
  const atHalf = toneCurveAt(half, x);
  const delta = amount <= 50 ? atHalf * (amount / 50) : atHalf + (toneCurveAt(full, x) - atHalf) * ((Math.min(amount, 100) - 50) / 50);
  return delta * TONE_GAIN[slider];
}

/** Tone mapping in the display-encoded (sRGB curve) domain, 0–1 → 0–1. */
export function toneMap(encoded, tone) {
  let value = encoded;
  // The photo's p99, carried through the sliders applied before Whites: e.g.
  // Highlights −60 first pulls the brightest tones down, leaving Whites more room.
  const measured = tone.p99 === null || tone.p99 === undefined || tone.p99 === '' ? NaN : Number(tone.p99);
  let level = Number.isFinite(measured) ? measured : null;
  for (const slider of TONE_ORDER) {
    const amount = Number(tone[slider] ?? 0);
    const adapt = slider === 'whites' && amount > 0 ? whitesHeadroomScale(level) : 1;
    value = Math.min(1, Math.max(0, value + adapt * toneDelta(slider, amount, value)));
    if (level !== null && slider !== 'whites' && slider !== 'blacks') {
      level = Math.min(1, Math.max(0, level + toneDelta(slider, amount, level)));
    }
  }
  return value;
}

function curvePointAt(points, x) {
  const count = points.length / 2;
  if (x <= points[0]) return points[1];
  for (let index = 1; index < count; index += 1) {
    const x1 = points[index * 2];
    if (x <= x1) {
      const x0 = points[(index - 1) * 2];
      const y0 = points[(index - 1) * 2 + 1];
      const y1 = points[index * 2 + 1];
      return x1 > x0 ? y0 + ((y1 - y0) * (x - x0)) / (x1 - x0) : y1;
    }
  }
  return points[points.length - 1];
}

/**
 * The profile tone curve followed by the Basic-panel tone, resampled to the
 * same number of points (so it can replace the DCP tag in place). Points are
 * denser in the shadows, where linear values change fastest.
 */
export function composeToneCurve(points, tone) {
  if (!hasToneAdjustments(tone)) return points;
  const source = points && points.length >= 4 ? points : Float32Array.from([0, 0, 1, 1]);
  const count = Math.max(64, source.length / 2);
  const composed = new Float32Array(count * 2);
  let previous = 0;
  for (let index = 0; index < count; index += 1) {
    const x = (index / (count - 1)) ** 2;
    const y = srgbDecode(toneMap(srgbEncode(curvePointAt(source, x)), tone));
    previous = Math.max(previous, y); // keep the curve monotonic
    composed[index * 2] = x;
    composed[index * 2 + 1] = previous;
  }
  return composed;
}
