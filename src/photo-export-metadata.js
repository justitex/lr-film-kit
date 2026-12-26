import { exifLocalTimestamp } from './capture-time.js';

export const SRGB_PROFILE = '/System/Library/ColorSync/Profiles/sRGB Profile.icc';

export const CAMERA_EXIF_FIELDS = Object.freeze([
  'Make', 'Model', 'LensMake', 'LensInfo', 'LensModel', 'FocalLength', 'FocalLengthIn35mmFormat',
  'ExposureTime', 'FNumber', 'ISO', 'ExposureCompensation', 'ExposureProgram',
  'MeteringMode', 'Flash', 'WhiteBalance', 'ExposureMode',
]);

const REQUIRED_EXIF_FIELDS = Object.freeze([
  'ExifVersion', 'ComponentsConfiguration', 'ExifImageWidth', 'ExifImageHeight',
  'YCbCrPositioning', 'FlashpixVersion', 'InteropIndex', 'InteropVersion',
]);

export function gpsArguments(location) {
  if (!location) return ['-GPS:GPSLatitude=', '-GPS:GPSLongitude=', '-GPS:GPSLatitudeRef=', '-GPS:GPSLongitudeRef='];
  const latitude = Number(location.latitude);
  const longitude = Number(location.longitude);
  return [
    `-GPS:GPSLatitude#=${Math.abs(latitude)}`,
    `-GPS:GPSLongitude#=${Math.abs(longitude)}`,
    `-GPS:GPSLatitudeRef=${latitude < 0 ? 'S' : 'N'}`,
    `-GPS:GPSLongitudeRef=${longitude < 0 ? 'W' : 'E'}`,
  ];
}

export function iphoneMetadataArguments(source, location) {
  return [
    '-overwrite_original', '-TagsFromFile', source,
    '-EXIF:DateTimeOriginal', '-EXIF:CreateDate', '-EXIF:OffsetTimeOriginal',
    '-EXIF:OffsetTimeDigitized', '-EXIF:Make', '-EXIF:Model', '-EXIF:LensModel',
    '-EXIF:LensMake', '-EXIF:LensInfo', '-EXIF:FocalLength', '-EXIF:FocalLengthIn35mmFormat',
    '-EXIF:ExposureTime', '-EXIF:FNumber', '-EXIF:ISO', '-EXIF:ExposureCompensation',
    '-EXIF:ExposureProgram', '-EXIF:MeteringMode', '-EXIF:Flash',
    '-EXIF:WhiteBalance', '-EXIF:ExposureMode',
    '-XMP-exif:DateTimeOriginal', '-XMP-xmp:CreateDate', '-EXIF:Orientation#=1',
    '-EXIF:ColorSpace#=1', `-ICC_Profile<=${SRGB_PROFILE}`,
    ...gpsArguments(location),
  ];
}

async function readOutputMetadata(exiftoolPath, output, runner) {
  const { stdout } = await runner(exiftoolPath, [
    '-j', '-n', '-DateTimeOriginal', '-CreateDate', '-OffsetTimeOriginal',
    '-Orientation', '-GPSLatitude', '-GPSLongitude', '-ColorSpace', '-ICC_Profile:ProfileDescription',
    '-ImageWidth', '-ImageHeight', '-validate',
    ...CAMERA_EXIF_FIELDS.map((field) => `-${field}`),
    ...REQUIRED_EXIF_FIELDS.map((field) => `-${field}`), output,
  ], { maxBuffer: 4 * 1024 * 1024, timeout: 30_000 });
  return JSON.parse(stdout)[0] ?? {};
}

function sameMetadataValue(expected, actual) {
  if (typeof expected === 'number' || typeof actual === 'number') {
    return Number.isFinite(Number(expected)) && Number.isFinite(Number(actual))
      && Math.abs(Number(expected) - Number(actual)) < 0.000001;
  }
  return String(expected).trim() === String(actual ?? '').trim();
}

export async function writeAndVerifyPhotoMetadata(
  exiftoolPath, source, output, location, fallbackCapturedAt, runner,
  { stripLocation = false, correctedCaptureTime = null, captureTimezone = null } = {},
) {
  const sourceMetadata = await readOutputMetadata(exiftoolPath, source, runner);
  await runner(exiftoolPath, [...iphoneMetadataArguments(source, location), output], {
    maxBuffer: 4 * 1024 * 1024, timeout: 30_000,
  });
  if (correctedCaptureTime) {
    // The camera clock was corrected in LR film: the JPEG carries the
    // corrected local time (OffsetTimeOriginal stays the source's zone).
    await runner(exiftoolPath, [
      '-overwrite_original', `-EXIF:DateTimeOriginal=${correctedCaptureTime}`, `-EXIF:CreateDate=${correctedCaptureTime}`,
      `-XMP-exif:DateTimeOriginal=${correctedCaptureTime}`, `-XMP-xmp:CreateDate=${correctedCaptureTime}`, output,
    ], { maxBuffer: 4 * 1024 * 1024, timeout: 30_000 });
  }
  if (stripLocation) {
    // RawTherapee copies the RAW's EXIF, so clear every GPS tag in every group,
    // not only the four coordinates the normal path rewrites.
    await runner(exiftoolPath, ['-overwrite_original', '-gps:all=', '-xmp:GPS*=', output], {
      maxBuffer: 4 * 1024 * 1024, timeout: 30_000,
    });
  }
  let metadata = await readOutputMetadata(exiftoolPath, output, runner);
  const imageWidth = Number(metadata.ImageWidth);
  const imageHeight = Number(metadata.ImageHeight);
  if (!Number.isInteger(imageWidth) || imageWidth <= 0 || !Number.isInteger(imageHeight) || imageHeight <= 0) {
    throw new Error('JPEG export has no valid dimensions');
  }
  await runner(exiftoolPath, [
    '-overwrite_original', '-ExifVersion=0232', '-ComponentsConfiguration=Y, Cb, Cr, -',
    `-ExifImageWidth=${imageWidth}`, `-ExifImageHeight=${imageHeight}`, '-YCbCrPositioning#=2',
    '-FlashpixVersion=0100', '-InteropIndex=R98', '-InteropVersion=0100', output,
  ], { maxBuffer: 4 * 1024 * 1024, timeout: 30_000 });
  metadata = await readOutputMetadata(exiftoolPath, output, runner);
  const fallback = exifLocalTimestamp(fallbackCapturedAt, captureTimezone);
  if (!metadata.DateTimeOriginal && !metadata.CreateDate && fallback) {
    await runner(exiftoolPath, ['-overwrite_original', `-DateTimeOriginal=${fallback}`, `-CreateDate=${fallback}`, output], {
      maxBuffer: 4 * 1024 * 1024, timeout: 30_000,
    });
    metadata = await readOutputMetadata(exiftoolPath, output, runner);
  }
  if (!metadata.DateTimeOriginal && !metadata.CreateDate) {
    throw new Error('JPEG export has no verified capture timestamp');
  }
  if (correctedCaptureTime && String(metadata.DateTimeOriginal ?? '').slice(0, 19) !== correctedCaptureTime) {
    throw new Error('JPEG export corrected capture time verification failed');
  }
  if (Number(metadata.Orientation ?? 1) !== 1) throw new Error('JPEG export orientation verification failed');
  if (Number(metadata.ColorSpace) !== 1 || !/sRGB/iu.test(String(metadata.ProfileDescription ?? ''))) {
    throw new Error('JPEG export sRGB verification failed');
  }
  if (Number(String(metadata.Validate ?? '').split(' ')[0]) !== 0
      || Number(metadata.ExifImageWidth) !== imageWidth || Number(metadata.ExifImageHeight) !== imageHeight
      || metadata.ExifVersion !== '0232' || Number(metadata.YCbCrPositioning) !== 2) {
    throw new Error('JPEG export has an invalid EXIF structure');
  }
  const missingExif = CAMERA_EXIF_FIELDS.filter((field) => sourceMetadata[field] !== undefined
    && sourceMetadata[field] !== '' && !sameMetadataValue(sourceMetadata[field], metadata[field]));
  if (missingExif.length > 0) {
    throw new Error(`JPEG export EXIF verification failed: ${missingExif.join(', ')}`);
  }
  if (stripLocation && (metadata.GPSLatitude !== undefined || metadata.GPSLongitude !== undefined)) {
    throw new Error('JPEG export still has GPS after removing location');
  }
  if (location && (Math.abs(Number(metadata.GPSLatitude) - Number(location.latitude)) > 0.000001
      || Math.abs(Number(metadata.GPSLongitude) - Number(location.longitude)) > 0.000001)) {
    throw new Error('JPEG export GPS verification failed');
  }
  return metadata;
}
