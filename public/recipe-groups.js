// Groups of recipe fields for "paste only some settings". Copy keeps every
// non-geometry field; paste lets the user pick which groups to bring over.
// Fields not listed here (added later) fall into "other" so nothing is lost
// silently: they are pasted only when "其他" is ticked.

const GROUPS = [
  ['profile', '相機風格', ['profile']],
  ['light', '光線與影調', [
    'exposure', 'brightness', 'contrast', 'highlightCompression', 'shadowCompression', 'black',
    'toneContrast', 'highlights', 'shadows', 'whites', 'blacks',
  ]],
  ['whiteBalance', '白平衡', ['whiteBalance', 'temperature', 'tint']],
  ['color', '色彩（飽和度、HSL、分級）', ['vibrance', 'saturation', 'hslHue', 'hslSaturation', 'hslLuminance']],
  ['detail', '細節（降噪、銳化）', ['denoise', 'noiseLuminance', 'noiseDetail', 'noiseColor', 'sharpen']],
  ['lens', '鏡頭校正', ['lensCorrection', 'lensDistortion', 'lensVignette', 'lensChromaticAberration']],
  ['skin', '人物磨皮', ['skinSmoothing', 'skinSmoothingAreas']],
  ['masks', 'AI 遮罩（貼上後依新照片重新偵測）', ['masks']],
];

export const PASTE_GROUPS = Object.freeze([
  ...GROUPS.map(([id, label]) => Object.freeze({ id, label })),
  Object.freeze({ id: 'other', label: '其他' }),
]);

const FIELD_GROUP = new Map(GROUPS.flatMap(([id, , fields]) => fields.map((field) => [field, id])));

export function pasteGroupOf(field) {
  if (FIELD_GROUP.has(field)) return FIELD_GROUP.get(field);
  if (field.startsWith('grade')) return 'color';
  return 'other';
}

/** Groups that actually have fields in `recipe`, in display order. */
export function groupsInRecipe(recipe) {
  const present = new Set(Object.keys(recipe ?? {}).map(pasteGroupOf));
  return PASTE_GROUPS.filter((group) => present.has(group.id));
}

/** Only the fields of `recipe` that belong to one of `groupIds`. */
export function pickRecipeGroups(recipe, groupIds) {
  const wanted = new Set(groupIds);
  return Object.fromEntries(Object.entries(recipe ?? {}).filter(([field]) => wanted.has(pasteGroupOf(field))));
}
