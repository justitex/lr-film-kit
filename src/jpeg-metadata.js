import { execFile } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { recipeXmpAttributes } from './xmp-recipes.js';

const execFileAsync = promisify(execFile);
const LABELS = Object.freeze({
  none: '', red: 'Red', yellow: 'Yellow', green: 'Green', blue: 'Blue', purple: 'Purple',
});
const PICKS = Object.freeze({ none: 0, pick: 1, reject: -1 });

function normalizeMarker(marker = {}) {
  const rating = Number(marker.rating);
  const flag = Object.hasOwn(PICKS, marker.flag) ? marker.flag : 'none';
  const color = Object.hasOwn(LABELS, marker.color) ? marker.color : 'none';
  return {
    rating: Number.isSafeInteger(rating) && rating >= 0 && rating <= 5 ? rating : 0,
    flag,
    color,
  };
}

function recipeArguments(recipeInput) {
  return Object.entries(recipeXmpAttributes(recipeInput))
    .filter(([name]) => name.startsWith('crs:'))
    .map(([name, value]) => `-XMP-crs:${name.slice(4) === 'Temperature' ? 'ColorTemperature' : name.slice(4)}=${value}`);
}

export function jpegMetadataArguments(markerInput, recipeInput = null) {
  const marker = normalizeMarker(markerInput);
  const good = marker.flag === 'pick'
    ? '-XMP-xmpDM:Good=True'
    : marker.flag === 'reject'
      ? '-XMP-xmpDM:Good=False'
      : '-XMP-xmpDM:Good=';
  return [
    '-overwrite_original',
    `-XMP-xmp:Rating=${marker.rating}`,
    `-XMP-xmp:Label=${LABELS[marker.color]}`,
    `-XMP-xmpDM:Pick=${PICKS[marker.flag]}`,
    good,
    ...recipeArguments(recipeInput),
  ];
}

function sameRecipeValue(expected, actual) {
  if (expected === 'True' || expected === 'False') return Boolean(actual) === (expected === 'True');
  if (expected !== '' && Number.isFinite(Number(expected))) return Number(actual) === Number(expected);
  return String(actual ?? '') === expected;
}

export class ExifToolJpegMetadataEmbedder {
  constructor(executable = '/opt/homebrew/bin/exiftool') {
    this.executable = executable;
  }

  async embed(filePath, markerInput, recipeInput = null) {
    const destination = path.resolve(filePath);
    const file = await lstat(destination);
    if (!file.isFile() || file.nlink !== 1) {
      throw new Error('JPEG metadata target must be a regular file with no shared hard links');
    }
    const marker = normalizeMarker(markerInput);
    const recipeAttributes = Object.fromEntries(Object.entries(recipeXmpAttributes(recipeInput))
      .filter(([name]) => name.startsWith('crs:'))
      .map(([name, value]) => [name.slice(4) === 'Temperature' ? 'ColorTemperature' : name.slice(4), value]));
    await execFileAsync(this.executable, [...jpegMetadataArguments(marker, recipeInput), destination], {
      maxBuffer: 4 * 1024 * 1024,
      timeout: 30_000,
    });
    const { stdout } = await execFileAsync(this.executable, [
      '-j', '-n', '-XMP-xmp:Rating', '-XMP-xmp:Label',
      '-XMP-xmpDM:Good', '-XMP-xmpDM:Pick',
      ...Object.keys(recipeAttributes).map((name) => `-XMP-crs:${name}`), destination,
    ], { maxBuffer: 4 * 1024 * 1024, timeout: 30_000 });
    const [metadata = {}] = JSON.parse(stdout);
    const expectedLabel = LABELS[marker.color];
    const expectedPick = PICKS[marker.flag];
    if (Number(metadata.Rating) !== marker.rating
        || Number(metadata.Pick) !== expectedPick
        || String(metadata.Label ?? '') !== expectedLabel) {
      throw new Error('Embedded JPEG rating, label, or flag verification failed');
    }
    if (marker.flag === 'pick' && metadata.Good !== true) {
      throw new Error('Embedded JPEG keeper verification failed');
    }
    if (marker.flag === 'reject' && metadata.Good !== false) {
      throw new Error('Embedded JPEG reject verification failed');
    }
    if (marker.flag === 'none' && metadata.Good !== undefined) {
      throw new Error('Embedded JPEG unflagged verification failed');
    }
    const mismatchedRecipe = Object.entries(recipeAttributes)
      .filter(([name, expected]) => !sameRecipeValue(expected, metadata[name]))
      .map(([name]) => name);
    if (mismatchedRecipe.length > 0) {
      throw new Error(`Embedded JPEG Camera Raw verification failed: ${mismatchedRecipe.join(', ')}`);
    }
    return {
      rating: marker.rating,
      label: expectedLabel,
      pick: expectedPick,
      good: metadata.Good,
    };
  }
}
