import path from 'node:path';
import { recipeXmpAttributes } from './xmp-recipes.js';

const COLOR_LABELS = Object.freeze({
  none: '', red: 'Red', yellow: 'Yellow', green: 'Green', blue: 'Blue', purple: 'Purple',
});
const FLAG_PICK = Object.freeze({ none: 0, pick: 1, reject: -1 });

function xmlAttribute(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\r', '&#xD;')
    .replaceAll('\n', '&#xA;');
}

function normalizedGeneratedAt(value) {
  const date = new Date(value ?? Date.now());
  if (Number.isNaN(date.getTime())) throw new TypeError('generatedAt must be a valid date');
  return date.toISOString();
}

function normalizedMarker(marker = {}) {
  const flag = ['none', 'pick', 'reject'].includes(marker.flag) ? marker.flag : 'none';
  const rating = Number(marker.rating);
  const color = Object.hasOwn(COLOR_LABELS, marker.color) ? marker.color : 'none';
  return {
    flag,
    rating: Number.isSafeInteger(rating) && rating >= 0 && rating <= 5 ? rating : 0,
    color,
    versions: {
      flag: Number(marker.versions?.flag ?? 0),
      rating: Number(marker.versions?.rating ?? 0),
      color: Number(marker.versions?.color ?? 0),
    },
    updatedAt: marker.updatedAt ?? null,
  };
}

export function sidecarNameFor(asset) {
  if (!asset || asset.mediaType === 'video') return null;
  return `${asset.stem || path.parse(asset.name || 'photo').name}.xmp`;
}

export function markerXmp(asset, markerInput, { generatedAt, recipe = null } = {}) {
  if (!asset || asset.mediaType === 'video') throw new TypeError('XMP sidecars are only generated for photos');
  const marker = normalizedMarker(markerInput);
  const timestamp = normalizedGeneratedAt(generatedAt);
  const label = COLOR_LABELS[marker.color];
  const pick = FLAG_PICK[marker.flag];
  const keeper = marker.flag === 'pick' ? '\n   xmpDM:good="True"'
    : marker.flag === 'reject' ? '\n   xmpDM:good="False"' : '';
  const extension = String(asset.format ?? path.extname(asset.name ?? '').slice(1)).toUpperCase();
  const recipeLines = Object.entries(recipeXmpAttributes(recipe))
    .map(([name, value]) => `\n   ${name}="${xmlAttribute(value)}"`).join('');
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="LR film 0.1.0">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
   xmlns:xmp="http://ns.adobe.com/xap/1.0/"
   xmlns:xmpDM="http://ns.adobe.com/xmp/1.0/DynamicMedia/"
   xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/"
   xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
   xmlns:lrfilm="https://lr-film.local/ns/1.0/"
   xmp:CreatorTool="LR film 0.1.0"
   xmp:MetadataDate="${xmlAttribute(timestamp)}"
   xmp:Rating="${marker.rating}"
   xmp:Label="${xmlAttribute(label)}"
   xmpDM:pick="${pick}"${keeper}
   photoshop:SidecarForExtension="${xmlAttribute(extension)}"
   lrfilm:MediaId="${xmlAttribute(asset.id)}"
   lrfilm:SourceRelativePath="${xmlAttribute(asset.relativePath ?? asset.name)}"
   lrfilm:Flag="${marker.flag}"
   lrfilm:FlagRevision="${marker.versions.flag}"
   lrfilm:RatingRevision="${marker.versions.rating}"
   lrfilm:ColorRevision="${marker.versions.color}"${recipeLines}/>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
`;
}

const HSL_BANDS = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta'];
const OWNED_XMP_ATTRIBUTES = Object.freeze([
  'xmp:CreatorTool', 'xmp:MetadataDate', 'xmp:Rating', 'xmp:Label',
  'xmpDM:pick', 'xmpDM:good', 'photoshop:SidecarForExtension',
  'lrfilm:MediaId', 'lrfilm:SourceRelativePath', 'lrfilm:Flag',
  'lrfilm:FlagRevision', 'lrfilm:RatingRevision', 'lrfilm:ColorRevision',
  'lrfilm:Recipe', 'lrfilm:CropInterop',
  'crs:ProcessVersion', 'crs:CameraProfile', 'crs:WhiteBalance', 'crs:Temperature', 'crs:Tint',
  'crs:Exposure2012', 'crs:Contrast2012', 'crs:Highlights2012', 'crs:Shadows2012',
  'crs:Whites2012', 'crs:Blacks2012', 'crs:Vibrance', 'crs:Saturation', 'crs:Sharpness',
  'crs:LuminanceSmoothing', 'crs:LuminanceNoiseReductionDetail', 'crs:ColorNoiseReduction',
  'crs:LensProfileEnable', 'crs:AutoLateralCA', 'crs:HasSettings', 'crs:AlreadyApplied', 'crs:HasCrop',
  ...['Hue', 'Saturation', 'Luminance'].flatMap((kind) =>
    HSL_BANDS.map((band) => `crs:${kind}Adjustment${band}`)),
]);

function escapedPattern(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

export function mergePortableXmp(existingXmp, generatedXmp) {
  const generatedDescription = String(generatedXmp).match(/<rdf:Description\b([\s\S]*?)\/>/u);
  const existingDescription = String(existingXmp).match(/<rdf:Description\b([\s\S]*?)>/u);
  if (!generatedDescription || !existingDescription) throw new TypeError('Cannot merge malformed XMP');
  const generatedAttributes = {};
  for (const match of generatedDescription[1].matchAll(/([A-Za-z_][\w.-]*:[A-Za-z_][\w.-]*)="([^"]*)"/gu)) {
    generatedAttributes[match[1]] = match[2];
  }
  let opening = existingDescription[0];
  // A marker-only handoff must not erase an existing Adobe/LR film edit.
  // Recipe exports still clear absent owned fields (for example custom WB).
  const includesRecipe = Object.hasOwn(generatedAttributes, 'lrfilm:Recipe');
  for (const name of OWNED_XMP_ATTRIBUTES) {
    if (!includesRecipe && (name.startsWith('crs:')
        || name === 'lrfilm:Recipe' || name === 'lrfilm:CropInterop')) continue;
    opening = opening.replace(new RegExp(`\\s+${escapedPattern(name)}="[^"]*"`, 'gu'), '');
  }
  for (const namespace of ['xmlns:xmp', 'xmlns:xmpDM', 'xmlns:photoshop', 'xmlns:crs', 'xmlns:lrfilm']) {
    if (generatedAttributes[namespace] !== undefined
        && !new RegExp(`\\s+${escapedPattern(namespace)}="`, 'u').test(opening)) {
      opening = opening.replace(/\s*\/?>$/u, `\n   ${namespace}="${generatedAttributes[namespace]}"$&`);
    }
  }
  for (const name of OWNED_XMP_ATTRIBUTES) {
    if (generatedAttributes[name] !== undefined) {
      opening = opening.replace(/\s*\/?>$/u, `\n   ${name}="${generatedAttributes[name]}"$&`);
    }
  }
  return String(existingXmp).replace(existingDescription[0], opening);
}

function portableEntry(asset, markerStates, rejectReviews) {
  const marker = normalizedMarker(markerStates.get(asset.id));
  const rejectReview = rejectReviews.get(asset.id) ?? null;
  return {
    mediaId: asset.id,
    captureGroupId: asset.captureGroupId,
    sourceRelativePath: asset.relativePath,
    fileName: asset.name,
    folder: asset.folder,
    mediaType: asset.mediaType,
    format: asset.format,
    capturedAt: asset.capturedAt ?? null,
    capturedAtSource: asset.capturedAtSource ?? null,
    captureTimezone: asset.captureTimezone ?? null,
    camera: {
      make: asset.cameraMake ?? null,
      model: asset.cameraModel ?? null,
      lens: asset.lensModel ?? null,
      focalLength: asset.focalLength ?? null,
    },
    marker,
    rejectReview,
    portability: {
      xmpSidecarName: sidecarNameFor(asset),
      xmpAssociation: asset.mediaType === 'raw'
        ? 'adjacent-raw-sidecar'
        : asset.mediaType === 'jpeg'
          ? 'portable-record; embed into an export copy before Lightroom validation'
          : 'json-manifest-only',
      sourceSha256: null,
      checksumStatus: 'pending-package-build',
    },
  };
}

export function portabilityManifest({
  assets = [], markerStates = new Map(), rejectReviews = new Map(), scope = {}, generatedAt,
} = {}) {
  const timestamp = normalizedGeneratedAt(generatedAt);
  const entries = [...assets]
    .sort((left, right) => left.relativePath.localeCompare(right.relativePath, 'zh-Hant'))
    .map((asset) => portableEntry(asset, markerStates, rejectReviews));
  return {
    schema: 'https://lr-film.local/schema/portability-manifest/v1',
    schemaVersion: 1,
    generatedAt: timestamp,
    timezone: 'Asia/Taipei',
    tool: { name: 'LR film', version: '0.1.0' },
    scope,
    policy: {
      sourceFilesReadOnly: true,
      sourceFilesIncluded: false,
      sourceChecksumsComplete: false,
      permanentDeletionAvailableRemotely: false,
      note: 'This metadata snapshot does not modify or copy source media.',
    },
    counts: {
      total: entries.length,
      raw: entries.filter((entry) => entry.mediaType === 'raw').length,
      jpeg: entries.filter((entry) => entry.mediaType === 'jpeg').length,
      video: entries.filter((entry) => entry.mediaType === 'video').length,
      picked: entries.filter((entry) => entry.marker.flag === 'pick').length,
      rejected: entries.filter((entry) => entry.marker.flag === 'reject').length,
    },
    assets: entries,
  };
}

export const XMP_COLOR_LABELS = COLOR_LABELS;
export const XMP_FLAG_PICK = FLAG_PICK;
