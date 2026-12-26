import { COLOR_GRADE_FIELDS } from './color-pipeline.js';

// Style library: a named, partial set of "look" settings that can be applied to
// any RAW recipe. Shared by the server (validation, batch apply) and the browser
// (load a style into the editor before saving).
//
// A style only carries colour/tone fields. Crop, rotation, lens corrections,
// noise reduction, sharpening and skin smoothing always stay with the photo.
// Fields that a style does not mention are left unchanged; HSL is merged per
// band, so a style that only touches Red and Blue keeps the photo's other bands.

export const STYLE_PROFILE_VALUES = Object.freeze([
  'ST', 'PT', 'NT', 'VV', 'VV2', 'FL', 'FL2', 'FL3', 'SH', 'IN', 'BW',
]);

export const STYLE_SCALAR_RANGES = Object.freeze({
  exposure: [-5, 5],
  toneContrast: [-100, 100],
  highlights: [-100, 100],
  shadows: [-100, 100],
  whites: [-100, 100],
  blacks: [-100, 100],
  vibrance: [-100, 100],
  saturation: [-100, 100],
  ...Object.fromEntries(Object.entries(COLOR_GRADE_FIELDS).map(([field, spec]) => [field, [spec.min, spec.max]])),
});

export const STYLE_HSL_FIELDS = Object.freeze(['hslHue', 'hslSaturation', 'hslLuminance']);
export const HSL_BAND_COUNT = 8;

export const STYLE_FIELD_LABELS = Object.freeze({
  profile: '相機風格', exposure: '曝光度', toneContrast: '對比', highlights: '亮部', shadows: '陰影',
  whites: '白色', blacks: '黑色', vibrance: '自然飽和度', saturation: '飽和度',
  whiteBalance: '白平衡', hslHue: 'HSL 色相', hslSaturation: 'HSL 飽和度', hslLuminance: 'HSL 明亮度',
  gradeShadowHue: '分級陰影', gradeShadowSat: '分級陰影', gradeShadowLum: '分級陰影',
  gradeMidtoneHue: '分級中間調', gradeMidtoneSat: '分級中間調', gradeMidtoneLum: '分級中間調',
  gradeHighlightHue: '分級亮部', gradeHighlightSat: '分級亮部', gradeHighlightLum: '分級亮部',
  gradeGlobalHue: '分級整體', gradeGlobalSat: '分級整體', gradeGlobalLum: '分級整體',
  gradeBlending: '分級混合', gradeBalance: '分級平衡',
});

function rangedNumber(value, field, minimum, maximum) {
  const number = Number(value);
  if (value === null || value === '' || !Number.isFinite(number) || number < minimum || number > maximum) {
    throw new TypeError(`${field} must be between ${minimum} and ${maximum}`);
  }
  return number;
}

/** Validate a partial style. Unknown keys are rejected so typos never silently do nothing. */
export function normalizeStyleSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Style settings must be an object');
  }
  const allowed = new Set(['profile', 'whiteBalance', 'temperature', 'tint',
    ...Object.keys(STYLE_SCALAR_RANGES), ...STYLE_HSL_FIELDS]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) throw new TypeError(`Unsupported style field: ${key}`);
  }
  const settings = {};
  if (input.profile !== undefined) {
    const profile = String(input.profile);
    if (!STYLE_PROFILE_VALUES.includes(profile)) throw new TypeError(`Unsupported camera profile: ${profile}`);
    settings.profile = profile;
  }
  for (const [field, [minimum, maximum]] of Object.entries(STYLE_SCALAR_RANGES)) {
    if (input[field] !== undefined) settings[field] = rangedNumber(input[field], field, minimum, maximum);
  }
  if (input.whiteBalance !== undefined) {
    if (input.whiteBalance !== 'custom') throw new TypeError('A style can only set a custom white balance');
    settings.whiteBalance = 'custom';
    settings.temperature = rangedNumber(input.temperature, 'temperature', 2000, 50000);
    settings.tint = rangedNumber(input.tint ?? 0, 'tint', -150, 150);
  } else if (input.temperature !== undefined || input.tint !== undefined) {
    throw new TypeError('temperature and tint require whiteBalance: custom');
  }
  for (const field of STYLE_HSL_FIELDS) {
    if (input[field] === undefined) continue;
    const bands = input[field];
    if (!Array.isArray(bands) || bands.length !== HSL_BAND_COUNT) {
      throw new TypeError(`${field} must contain ${HSL_BAND_COUNT} values`);
    }
    const values = bands.map((value) => (value === null ? null : rangedNumber(value, field, -100, 100)));
    if (values.some((value) => value !== null)) settings[field] = values;
  }
  if (Object.keys(settings).length === 0) throw new TypeError('A style must contain at least one setting');
  return settings;
}

/** Normalise a style strength: a fraction 0–1, from a number 0–100 (percent). */
export function normalizeStyleAmount(percent = 100) {
  const value = Number(percent);
  if (percent === null || percent === '' || !Number.isFinite(value) || value < 0 || value > 100) {
    throw new TypeError('Style amount must be between 0 and 100');
  }
  return value / 100;
}

const kelvinToMired = (kelvin) => 1e6 / kelvin;

function blend(base, target, amount, digits = 0) {
  const factor = 10 ** digits;
  return Math.round((base + (target - base) * amount) * factor) / factor;
}

// Shortest way round the colour wheel, e.g. 350° → 10° passes through 0°.
function blendHue(base, target, amount) {
  const delta = ((((target - base) % 360) + 540) % 360) - 180;
  return Math.round((((base + delta * amount) % 360) + 360) % 360);
}

function fieldDefault(field) {
  return COLOR_GRADE_FIELDS[field]?.default ?? 0;
}

/**
 * Return a new recipe with the style's settings applied on top of `recipe`.
 *
 * `amount` (0–1) blends from the photo's own value toward the style's: sliders,
 * HSL bands and grading move proportionally, grading hues turn the short way
 * round (or take the style's hue when that zone had no tint), white balance
 * blends in mireds. The camera profile cannot be blended, so it switches as soon
 * as the amount is above 0, as does a custom white balance when the photo's own
 * as-shot temperature is unknown (pass `baseWhiteBalance` {temperature, tint}
 * to blend from it instead). amount 1 is exactly the full style.
 */
export function applyStyleToRecipe(recipe, style, { amount = 1, baseWhiteBalance = null } = {}) {
  const settings = normalizeStyleSettings(style);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1) throw new TypeError('Style amount must be between 0 and 1');
  const next = { ...recipe };
  if (amount === 0) return next;
  const full = amount === 1;
  if (settings.profile) next.profile = settings.profile;
  for (const field of Object.keys(STYLE_SCALAR_RANGES)) {
    if (settings[field] === undefined) continue;
    const base = Number(recipe[field] ?? fieldDefault(field));
    if (full) next[field] = settings[field];
    else if (/^grade.+Hue$/u.test(field)) {
      // A zone without tint has no meaningful hue: take the style's and let saturation fade in.
      const zoneSat = Number(recipe[field.replace(/Hue$/u, 'Sat')] ?? 0);
      next[field] = zoneSat === 0 ? settings[field] : blendHue(base, settings[field], amount);
    } else next[field] = blend(base, settings[field], amount, field === 'exposure' ? 2 : 0);
  }
  if (settings.whiteBalance) {
    const base = recipe.whiteBalance === 'custom' && Number.isFinite(Number(recipe.temperature))
      ? { temperature: Number(recipe.temperature), tint: Number(recipe.tint ?? 0) }
      : baseWhiteBalance;
    next.whiteBalance = 'custom';
    if (full || !base) {
      next.temperature = settings.temperature;
      next.tint = settings.tint;
    } else {
      const mired = blend(kelvinToMired(base.temperature), kelvinToMired(settings.temperature), amount, 4);
      next.temperature = Math.round(1e6 / mired);
      next.tint = blend(base.tint, settings.tint, amount);
    }
  }
  for (const field of STYLE_HSL_FIELDS) {
    if (!settings[field]) continue;
    const current = Array.isArray(recipe[field]) ? recipe[field] : new Array(HSL_BAND_COUNT).fill(0);
    next[field] = settings[field].map((value, index) => {
      const base = Number(current[index] ?? 0);
      if (value === null) return base;
      return full ? value : blend(base, value, amount);
    });
  }
  return next;
}

/** Capture the full look of an edited recipe (used by "save current settings as style"). */
export function styleSettingsFromRecipe(recipe, { includeProfile = true } = {}) {
  const settings = {};
  if (includeProfile && recipe.profile) settings.profile = recipe.profile;
  for (const field of Object.keys(STYLE_SCALAR_RANGES)) settings[field] = Number(recipe[field] ?? 0);
  if (recipe.whiteBalance === 'custom' && recipe.temperature !== null && recipe.temperature !== undefined) {
    settings.whiteBalance = 'custom';
    settings.temperature = Number(recipe.temperature);
    settings.tint = Number(recipe.tint ?? 0);
  }
  for (const field of STYLE_HSL_FIELDS) {
    const bands = Array.isArray(recipe[field]) ? recipe[field] : [];
    settings[field] = Array.from({ length: HSL_BAND_COUNT }, (_, index) => Number(bands[index] ?? 0));
  }
  return normalizeStyleSettings(settings);
}

// Every recipe field a style is allowed to change. "No style" restores exactly
// these from the snapshot taken before the first style was applied.
export const STYLE_LOOK_FIELDS = Object.freeze([
  'profile', 'whiteBalance', 'temperature', 'tint', ...Object.keys(STYLE_SCALAR_RANGES), ...STYLE_HSL_FIELDS,
]);

/** Copy of the look fields of `recipe` (arrays cloned), used as the "no style" baseline. */
export function styleLookFields(recipe) {
  const look = {};
  for (const field of STYLE_LOOK_FIELDS) {
    if (recipe?.[field] === undefined) continue;
    look[field] = Array.isArray(recipe[field]) ? [...recipe[field]] : recipe[field];
  }
  return look;
}

/** Human-readable list of the groups a style touches, e.g. ['曝光度', '對比', 'HSL 色相']. */
export function describeStyleSettings(settings) {
  const keys = Object.keys(settings ?? {}).filter((key) => key !== 'temperature' && key !== 'tint');
  return [...new Set(keys.map((key) => STYLE_FIELD_LABELS[key] ?? key))];
}
