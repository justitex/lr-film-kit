import { DEFAULT_RECIPE, normalizeRecipe, PRIMARY_PROFILE_VALUES } from './recipes.js';

const HSL_BANDS = Object.freeze(['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta']);

// Lightroom stores the Shadows/Highlights wheels under the older Split Toning names.
export const XMP_COLOR_GRADE_ATTRIBUTES = Object.freeze({
  gradeShadowHue: 'crs:SplitToningShadowHue',
  gradeShadowSat: 'crs:SplitToningShadowSaturation',
  gradeShadowLum: 'crs:ColorGradeShadowLum',
  gradeMidtoneHue: 'crs:ColorGradeMidtoneHue',
  gradeMidtoneSat: 'crs:ColorGradeMidtoneSat',
  gradeMidtoneLum: 'crs:ColorGradeMidtoneLum',
  gradeHighlightHue: 'crs:SplitToningHighlightHue',
  gradeHighlightSat: 'crs:SplitToningHighlightSaturation',
  gradeHighlightLum: 'crs:ColorGradeHighlightLum',
  gradeGlobalHue: 'crs:ColorGradeGlobalHue',
  gradeGlobalSat: 'crs:ColorGradeGlobalSat',
  gradeGlobalLum: 'crs:ColorGradeGlobalLum',
  gradeBlending: 'crs:ColorGradeBlending',
  gradeBalance: 'crs:SplitToningBalance',
});
const PROFILES = new Set(PRIMARY_PROFILE_VALUES);
export const MAX_XMP_IMPORT_BYTES = 16 * 1024 * 1024;

function portableRecipe(input) {
  return normalizeRecipe({ ...DEFAULT_RECIPE, ...input });
}

function whole(value) {
  const number = Number(value ?? 0);
  return String(Number.isInteger(number) ? number : Number(number.toFixed(6)));
}

export function recipeXmpAttributes(input) {
  if (!input) return {};
  const recipe = portableRecipe(input);
  const attributes = {
    'crs:ProcessVersion': '15.4',
    'crs:CameraProfile': `Camera ${recipe.profile}`,
    'crs:WhiteBalance': recipe.whiteBalance === 'custom' ? 'Custom' : 'As Shot',
    'crs:Exposure2012': Number(recipe.exposure).toFixed(2),
    'crs:Contrast2012': whole(recipe.toneContrast),
    'crs:Highlights2012': whole(recipe.highlights),
    'crs:Shadows2012': whole(recipe.shadows),
    'crs:Whites2012': whole(recipe.whites),
    'crs:Blacks2012': whole(recipe.blacks),
    'crs:Vibrance': whole(recipe.vibrance),
    'crs:Saturation': whole(recipe.saturation),
    'crs:Sharpness': recipe.sharpen ? '40' : '0',
    'crs:LuminanceSmoothing': whole(recipe.noiseLuminance),
    'crs:LuminanceNoiseReductionDetail': whole(recipe.noiseDetail),
    'crs:ColorNoiseReduction': whole(recipe.noiseColor),
    'crs:LensProfileEnable': recipe.lensDistortion || recipe.lensVignette ? '1' : '0',
    'crs:AutoLateralCA': recipe.lensChromaticAberration ? '1' : '0',
    'crs:HasSettings': 'True',
    'crs:AlreadyApplied': 'False',
    'lrfilm:Recipe': JSON.stringify({ schemaVersion: 1, recipe }),
  };
  if (recipe.whiteBalance === 'custom') {
    attributes['crs:Temperature'] = whole(recipe.temperature);
    attributes['crs:Tint'] = whole(recipe.tint);
  }
  for (const [index, band] of HSL_BANDS.entries()) {
    attributes[`crs:HueAdjustment${band}`] = whole(recipe.hslHue[index]);
    attributes[`crs:SaturationAdjustment${band}`] = whole(recipe.hslSaturation[index]);
    attributes[`crs:LuminanceAdjustment${band}`] = whole(recipe.hslLuminance[index]);
  }
  for (const [field, attribute] of Object.entries(XMP_COLOR_GRADE_ATTRIBUTES)) attributes[attribute] = whole(recipe[field]);
  if (recipe.cropEnabled || recipe.coarseRotation !== 0 || recipe.straighten !== 0) {
    attributes['lrfilm:CropInterop'] = 'pending-lightroom-sample-validation';
  } else {
    attributes['crs:HasCrop'] = 'False';
  }
  return attributes;
}

function decodeXml(value) {
  return String(value)
    .replaceAll('&#xD;', '\r')
    .replaceAll('&#xA;', '\n')
    .replaceAll('&quot;', '"')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&');
}

export function descriptionAttributes(xmp) {
  const description = String(xmp).match(/<rdf:Description\b([\s\S]*?)>/u);
  if (!description) throw new TypeError('XMP has no rdf:Description');
  const attributes = {};
  const pattern = /([A-Za-z_][\w.-]*:[A-Za-z_][\w.-]*)="([^"]*)"/gu;
  for (const match of description[1].matchAll(pattern)) attributes[match[1]] = decodeXml(match[2]);
  return attributes;
}

function numberAttribute(attributes, name, fallback) {
  if (attributes[name] === undefined || attributes[name] === '') return fallback;
  const value = Number(attributes[name]);
  if (!Number.isFinite(value)) throw new TypeError(`${name} must be numeric`);
  return value;
}

export function recipeFromXmp(xmp) {
  const attributes = descriptionAttributes(xmp);
  if (String(attributes['crs:AlreadyApplied']).toLowerCase() === 'true') {
    return { recipe: null, source: 'already-applied', warnings: ['Camera Raw settings are already applied'] };
  }
  if (attributes['lrfilm:Recipe']) {
    let payload;
    try {
      payload = JSON.parse(attributes['lrfilm:Recipe']);
    } catch {
      throw new TypeError('lrfilm:Recipe is not valid JSON');
    }
    if (payload?.schemaVersion !== 1 || !payload.recipe) {
      throw new TypeError('lrfilm:Recipe schema is not supported');
    }
    return { recipe: portableRecipe(payload.recipe), source: 'lrfilm', warnings: [] };
  }

  const warnings = [];
  const cameraProfile = String(attributes['crs:CameraProfile'] ?? '').replace(/^Camera\s+/u, '');
  const profile = PROFILES.has(cameraProfile) ? cameraProfile : DEFAULT_RECIPE.profile;
  if (attributes['crs:CameraProfile'] && profile !== cameraProfile) {
    warnings.push(`Unsupported Camera Raw profile: ${attributes['crs:CameraProfile']}`);
  }
  const whiteBalanceName = attributes['crs:WhiteBalance'] ?? 'As Shot';
  const hasCustomWhiteBalance = whiteBalanceName !== 'As Shot'
    && attributes['crs:Temperature'] !== undefined;
  if (whiteBalanceName !== 'As Shot' && !hasCustomWhiteBalance) {
    warnings.push(`White balance preset has no absolute temperature: ${whiteBalanceName}`);
  }
  const recipe = {
    ...DEFAULT_RECIPE,
    profile,
    exposure: numberAttribute(attributes, 'crs:Exposure2012', 0),
    toneContrast: numberAttribute(attributes, 'crs:Contrast2012', 0),
    highlights: numberAttribute(attributes, 'crs:Highlights2012', 0),
    shadows: numberAttribute(attributes, 'crs:Shadows2012', 0),
    whites: numberAttribute(attributes, 'crs:Whites2012', 0),
    blacks: numberAttribute(attributes, 'crs:Blacks2012', 0),
    vibrance: numberAttribute(attributes, 'crs:Vibrance', 0),
    saturation: numberAttribute(attributes, 'crs:Saturation', 0),
    sharpen: numberAttribute(attributes, 'crs:Sharpness', 0) > 0,
    noiseLuminance: numberAttribute(attributes, 'crs:LuminanceSmoothing', 0),
    noiseDetail: numberAttribute(attributes, 'crs:LuminanceNoiseReductionDetail', 50),
    noiseColor: numberAttribute(attributes, 'crs:ColorNoiseReduction', 0),
    lensDistortion: numberAttribute(attributes, 'crs:LensProfileEnable', 0) > 0,
    lensVignette: numberAttribute(attributes, 'crs:LensProfileEnable', 0) > 0,
    lensChromaticAberration: numberAttribute(attributes, 'crs:AutoLateralCA', 0) > 0,
    whiteBalance: hasCustomWhiteBalance ? 'custom' : 'asShot',
    temperature: hasCustomWhiteBalance ? numberAttribute(attributes, 'crs:Temperature', null) : null,
    tint: hasCustomWhiteBalance ? numberAttribute(attributes, 'crs:Tint', 0) : null,
    hslHue: HSL_BANDS.map((band) => numberAttribute(attributes, `crs:HueAdjustment${band}`, 0)),
    hslSaturation: HSL_BANDS.map((band) => numberAttribute(attributes, `crs:SaturationAdjustment${band}`, 0)),
    hslLuminance: HSL_BANDS.map((band) => numberAttribute(attributes, `crs:LuminanceAdjustment${band}`, 0)),
    ...Object.fromEntries(Object.entries(XMP_COLOR_GRADE_ATTRIBUTES).map(([field, attribute]) => (
      [field, numberAttribute(attributes, attribute, DEFAULT_RECIPE[field])]))),
  };
  recipe.lensCorrection = recipe.lensDistortion || recipe.lensVignette || recipe.lensChromaticAberration;
  if (String(attributes['crs:HasCrop']).toLowerCase() === 'true') {
    warnings.push('Lightroom crop was not imported because coordinate semantics are not validated');
  }
  return { recipe: portableRecipe(recipe), source: 'crs', warnings };
}

export function previewRecipeImport(currentInput, xmp) {
  if (typeof xmp !== 'string' || xmp.trim() === '') throw new TypeError('XMP content is required');
  if (Buffer.byteLength(xmp, 'utf8') > MAX_XMP_IMPORT_BYTES) {
    throw new TypeError('XMP file must not exceed 16 MiB');
  }
  const current = portableRecipe(currentInput);
  const parsed = recipeFromXmp(xmp);
  if (!parsed.recipe) {
    throw new RangeError('This XMP describes pixels with settings already applied and cannot be imported as RAW edits');
  }
  const changes = Object.keys(DEFAULT_RECIPE).flatMap((field) => {
    const before = current[field];
    const after = parsed.recipe[field];
    return JSON.stringify(before) === JSON.stringify(after) ? [] : [{ field, before, after }];
  });
  return { ...parsed, changes };
}

export const XMP_HSL_BANDS = HSL_BANDS;
