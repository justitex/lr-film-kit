// Single-variable Lightroom calibration sets: each variant changes exactly one
// colour or tone control (the two tone-mix variants change several) from a neutral base, so Lightroom's reference export and LR
// film's render of the same settings can be compared slider by slider.
// The XMP written for Lightroom is the same crs:* mapping LR film imports
// (recipeXmpAttributes / recipeFromXmp), so both sides read identical numbers.

import { createHash } from 'node:crypto';
import { DEFAULT_RECIPE, normalizeRecipe } from './recipes.js';
import { recipeXmpAttributes, XMP_HSL_BANDS } from './xmp-recipes.js';

const signed = (value) => (value > 0 ? `+${value}` : String(value));

// Lightroom controls that LR film does not model, pinned to neutral so the
// reference export contains only the variable under test.
const NEUTRAL_EXTRAS = Object.freeze({
  'crs:Texture': '0',
  'crs:Clarity2012': '0',
  'crs:Dehaze': '0',
  'crs:ShadowTint': '0',
  'crs:SharpenRadius': '+1.0',
  'crs:SharpenDetail': '25',
  'crs:ColorNoiseReductionDetail': '50',
  'crs:VignetteAmount': '0',
  'crs:PostCropVignetteAmount': '0',
  'crs:GrainAmount': '0',
  'crs:DefringePurpleAmount': '0',
  'crs:DefringeGreenAmount': '0',
  'crs:LensManualDistortionAmount': '0',
  'crs:ToneCurveName2012': 'Linear',
});

function hslVariants(kind, field, group) {
  return ['sat', 'hue', 'lum'].includes(kind) ? XMP_HSL_BANDS.flatMap((band, index) => [-100, 100].map((value) => {
    const values = [0, 0, 0, 0, 0, 0, 0, 0];
    values[index] = value;
    return {
      id: `hsl-${band.toLowerCase()}-${kind}${signed(value)}`,
      group,
      band: index,
      settings: { [field]: values },
    };
  })) : [];
}

export const CALIBRATION_GROUPS = Object.freeze([
  { id: 'base', label: '0 基準' },
  { id: 'wb', label: '1 白平衡' },
  { id: 'hsl-sat', label: '2 HSL 飽和度' },
  { id: 'hsl-hue', label: '3 HSL 色相' },
  { id: 'hsl-lum', label: '4 HSL 明亮度' },
  { id: 'global', label: '5 自然飽和度與飽和度' },
  { id: 'tone', label: '6 影調' },
  { id: 'grade', label: '7 顏色分級' },
  { id: 'vibrance-fine', label: '8 自然飽和度細項' },
  { id: 'grade-extra', label: '9 顏色分級補充' },
]);

export const CALIBRATION_VARIANTS = Object.freeze([
  { id: 'base', group: 'base', settings: {} },
  ...[3000, 4000, 5500, 7500].map((temperature) => ({
    id: `wb-t${temperature}`,
    group: 'wb',
    settings: { whiteBalance: 'custom', temperature, tint: 0 },
  })),
  ...[-30, 30].map((tint) => ({
    id: `wb-t5500-tint${signed(tint)}`,
    group: 'wb',
    settings: { whiteBalance: 'custom', temperature: 5500, tint },
  })),
  ...hslVariants('sat', 'hslSaturation', 'hsl-sat'),
  ...hslVariants('hue', 'hslHue', 'hsl-hue'),
  ...hslVariants('lum', 'hslLuminance', 'hsl-lum'),
  ...['vibrance', 'saturation'].flatMap((field) => [-100, -50, 50, 100].map((value) => ({
    id: `${field}${signed(value)}`,
    group: 'global',
    settings: { [field]: value },
  }))),
  // Tone (Basic panel): one slider each, plus two mixes because LR film models
  // these as one global curve while Lightroom adapts them locally.
  ...[-2, -1, 1, 2].map((exposure) => ({ id: `exposure${signed(exposure)}`, group: 'tone', settings: { exposure } })),
  ...[['contrast', 'toneContrast'], ['highlights', 'highlights'], ['shadows', 'shadows'], ['whites', 'whites'], ['blacks', 'blacks']]
    .flatMap(([name, field]) => [-100, -50, 50, 100].map((value) => ({
      id: `${name}${signed(value)}`,
      group: 'tone',
      settings: { [field]: value },
    }))),
  { id: 'tone-mix-faded', group: 'tone', settings: { exposure: 0.45, toneContrast: -17, highlights: -60, shadows: 46, whites: 54, blacks: 57 } },
  { id: 'tone-mix-punchy', group: 'tone', settings: { toneContrast: 40, highlights: -40, shadows: 40, whites: 30, blacks: -30 } },
  // Color Grading: each wheel with a warm (40°) and a cool (220°) tint, the
  // midtone luminance, and a split tone across Blending and Balance.
  ...['Shadow', 'Midtone', 'Highlight'].flatMap((zone) => [40, 220].map((hue) => ({
    id: `grade-${zone.toLowerCase()}-h${hue}`,
    group: 'grade',
    settings: { [`grade${zone}Hue`]: hue, [`grade${zone}Sat`]: 50 },
  }))),
  { id: 'grade-global-h40', group: 'grade', settings: { gradeGlobalHue: 40, gradeGlobalSat: 30 } },
  ...[-50, 50].map((lum) => ({ id: `grade-midtone-lum${signed(lum)}`, group: 'grade', settings: { gradeMidtoneLum: lum } })),
  ...[[0, 0], [100, 0], [50, -50], [50, 50]].map(([gradeBlending, gradeBalance]) => ({
    id: `grade-split-blend${gradeBlending}-bal${signed(gradeBalance)}`,
    group: 'grade',
    settings: { gradeShadowHue: 220, gradeShadowSat: 50, gradeHighlightHue: 40, gradeHighlightSat: 50, gradeBlending, gradeBalance },
  })),
  // Batch 3: small Vibrance values (most edits and styles use 0–50) and one
  // more positive point; Color Grading at Saturation 100 and the zone
  // Luminance controls that batch 2 did not measure.
  ...[-25, -10, 10, 25, 75].map((value) => ({ id: `vibrance${signed(value)}`, group: 'vibrance-fine', settings: { vibrance: value } })),
  ...['Shadow', 'Midtone', 'Highlight'].map((zone) => ({
    id: `grade-${zone.toLowerCase()}-h40-s100`,
    group: 'grade-extra',
    settings: { [`grade${zone}Hue`]: 40, [`grade${zone}Sat`]: 100 },
  })),
  ...['Shadow', 'Highlight', 'Global'].flatMap((zone) => [-50, 50].map((lum) => ({
    id: `grade-${zone.toLowerCase()}-lum${signed(lum)}`,
    group: 'grade-extra',
    settings: { [`grade${zone}Lum`]: lum },
  }))),
].map((variant) => Object.freeze(variant)));

const VARIANTS_BY_ID = new Map(CALIBRATION_VARIANTS.map((variant) => [variant.id, variant]));

export function calibrationVariant(id) {
  return VARIANTS_BY_ID.get(id) ?? null;
}

/** Variants in the given groups (all when none are named). */
export function selectVariants(groups = []) {
  if (!groups.length) return [...CALIBRATION_VARIANTS];
  const known = new Set(CALIBRATION_GROUPS.map((group) => group.id));
  for (const group of groups) {
    if (!known.has(group)) throw new TypeError(`Unknown calibration group: ${group}`);
  }
  const wanted = new Set(['base', ...groups]);
  return CALIBRATION_VARIANTS.filter((variant) => wanted.has(variant.group));
}

export function variantRecipe(variant, profile = DEFAULT_RECIPE.profile) {
  return normalizeRecipe({ ...DEFAULT_RECIPE, profile, ...variant.settings });
}

/** `DSC03180__hsl-red-sat+100.tif` → { stem: 'DSC03180', variant: 'hsl-red-sat+100' }. */
export function parseVariantFileName(fileName) {
  const base = String(fileName).replace(/\.[^.]+$/u, '');
  const split = base.lastIndexOf('__');
  if (split <= 0) return null;
  const variant = base.slice(split + 2);
  if (!VARIANTS_BY_ID.has(variant)) return null;
  return { stem: base.slice(0, split), variant };
}

function xmlEscape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function calibrationAttributes(recipe) {
  const attributes = { ...recipeXmpAttributes(recipe), ...NEUTRAL_EXTRAS };
  delete attributes['lrfilm:Recipe'];
  delete attributes['lrfilm:CropInterop'];
  return attributes;
}

function presetUuid(id) {
  return createHash('sha256').update(`lr-film-calibration:${id}`).digest('hex').slice(0, 32).toUpperCase();
}

function altText(tag, text) {
  return `   <crs:${tag}>\n    <rdf:Alt>\n     <rdf:li xml:lang="x-default">${xmlEscape(text)}</rdf:li>\n    </rdf:Alt>\n   </crs:${tag}>\n`;
}

/**
 * XMP for one variant: a Lightroom preset when `preset` is given
 * ({ name, group }), otherwise a RAW sidecar read on import.
 */
export function variantXmp(variant, { profile = DEFAULT_RECIPE.profile, preset = null } = {}) {
  const attributes = {
    ...(preset ? {
      'crs:PresetType': 'Normal',
      'crs:Cluster': '',
      'crs:UUID': presetUuid(variant.id),
      'crs:SupportsAmount': 'False',
      'crs:SupportsColor': 'True',
      'crs:SupportsMonochrome': 'True',
      'crs:SupportsHighDynamicRange': 'True',
      'crs:SupportsNormalDynamicRange': 'True',
      'crs:SupportsSceneReferred': 'True',
      'crs:SupportsOutputReferred': 'True',
      'crs:Version': '15.4',
    } : {}),
    ...calibrationAttributes(variantRecipe(variant, profile)),
  };
  const lines = Object.entries(attributes).map(([name, value]) => `   ${name}="${xmlEscape(value)}"`).join('\n');
  const children = preset ? altText('Name', preset.name) + altText('Group', preset.group) : '';
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="LR film calibration">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
${lines}${children ? `>\n${children}  </rdf:Description>` : '/>'}
 </rdf:RDF>
</x:xmpmeta>
`;
}
