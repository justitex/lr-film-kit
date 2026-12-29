import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { cacheArtifactIsFresh, catalogValidationEpoch } from './cache-freshness.js';

const execFileAsync = promisify(execFile);
const allowedSizes = new Set([320, 640, 1600]);
const inFlight = new Map();
const PREVIEW_VERSION = 2;

// sips applies -r and -f in the reverse of the order they are given (checked on
// macOS: `-r 90 -f horizontal` flips first, then rotates). Orientation 5
// (transpose) is "rotate 90° clockwise, then mirror", 7 (transverse) is
// "rotate 270°, then mirror", so the mirror is written first.
export function sipsOrientationArgs(orientation) {
  const value = Number(orientation ?? 1);
  if (value === 2) return ['-f', 'horizontal'];
  if (value === 3) return ['-r', '180'];
  if (value === 4) return ['-f', 'vertical'];
  if (value === 5) return ['-f', 'horizontal', '-r', '90'];
  if (value === 6) return ['-r', '90'];
  if (value === 7) return ['-f', 'horizontal', '-r', '270'];
  if (value === 8) return ['-r', '270'];
  return [];
}

async function sourceOrientation(source) {
  const { stdout } = await execFileAsync('/opt/homebrew/bin/exiftool', ['-s3', '-n', '-Orientation', source], {
    encoding: 'utf8', maxBuffer: 1024 * 1024,
  });
  const orientation = Number.parseInt(stdout.trim(), 10);
  return Number.isInteger(orientation) ? orientation : 1;
}

export function embeddedJpegTagsForSize(size) {
  // Sony RAW files commonly contain both a compact PreviewImage and a much
  // larger JpgFromRaw.  Reading the 7 MB full-size JPEG over NAS just to make
  // a 320/640 px gallery tile is needlessly expensive; keep it for the 1600 px
  // viewer where the extra resolution is useful.
  return Number(size) <= 640
    ? ['-PreviewImage', '-JpgFromRaw']
    : ['-JpgFromRaw', '-PreviewImage'];
}

async function extractEmbeddedJpeg(source, destination, size) {
  for (const tag of embeddedJpegTagsForSize(size)) {
    try {
      const { stdout } = await execFileAsync('/opt/homebrew/bin/exiftool', ['-b', tag, source], {
        encoding: 'buffer',
        maxBuffer: 64 * 1024 * 1024,
      });
      if (stdout.length > 1024) {
        await writeFile(destination, stdout, { flag: 'wx' });
        return;
      }
    } catch (error) {
      if (error.code !== 1) throw error;
    }
  }
  throw new Error('RAW file has no usable embedded JPEG preview');
}

export async function ensurePreview(catalog, item, cacheRoot, requestedSize) {
  const size = Number(requestedSize);
  if (!allowedSizes.has(size)) throw new Error('Unsupported preview size');
  if (item.mediaType === 'video') throw new Error('Video thumbnail generation is not available yet');

  const source = catalog.sourcePath(item);
  const outputDirectory = path.join(cacheRoot, 'previews');
  const output = path.join(outputDirectory, `${item.id}-${size}-v${PREVIEW_VERSION}.jpg`);
  const key = `${item.id}:${size}`;

  const validatedAfter = catalogValidationEpoch(catalog);
  if (await cacheArtifactIsFresh(output, source, { validatedAfter })) return output;
  if (inFlight.has(key)) return inFlight.get(key);

  const work = (async () => {
    // A request may have waited behind another validation/build for this key.
    if (await cacheArtifactIsFresh(output, source, { validatedAfter })) return output;
    await mkdir(outputDirectory, { recursive: true });
    const token = randomUUID();
    const extracted = path.join(outputDirectory, `.${token}-source.jpg`);
    const temporaryOutput = path.join(outputDirectory, `.${token}-preview.jpg`);
    try {
      const extension = path.extname(source).toLowerCase();
      const resizeSource = extension === '.jpg' || extension === '.jpeg' ? source : extracted;
      if (resizeSource === extracted) await extractEmbeddedJpeg(source, extracted, size);
      const orientationArgs = sipsOrientationArgs(await sourceOrientation(source));
      await execFileAsync('/usr/bin/sips', [
        ...orientationArgs, '-s', 'format', 'jpeg', '-s', 'formatOptions', '88',
        '-Z', String(size), resizeSource, '--out', temporaryOutput,
      ]);
      await rename(temporaryOutput, output);
      return output;
    } finally {
      await Promise.allSettled([rm(extracted, { force: true }), rm(temporaryOutput, { force: true })]);
    }
  })();

  inFlight.set(key, work);
  try {
    return await work;
  } finally {
    inFlight.delete(key);
  }
}

// Image for background analysis (auto-pick): the cached 1600px viewer proxy
// when it is fresh, otherwise a throwaway copy built from the RAW's compact
// PreviewImage (~1.6k px on Sony bodies) so a library-wide pass neither reads
// the 7 MB JpgFromRaw over the NAS nor evicts the viewer's preview cache.
export async function withAnalysisImage(catalog, item, cacheRoot, task) {
  if (item.mediaType === 'video') throw new Error('Video is not analysed');
  const source = catalog.sourcePath(item);
  const cached = path.join(cacheRoot, 'previews', `${item.id}-1600-v${PREVIEW_VERSION}.jpg`);
  if (await cacheArtifactIsFresh(cached, source, { validatedAfter: catalogValidationEpoch(catalog) })) {
    return task(cached);
  }
  const directory = path.join(cacheRoot, 'auto-pick-work');
  await mkdir(directory, { recursive: true });
  const token = randomUUID();
  const extracted = path.join(directory, `.${token}-source.jpg`);
  const output = path.join(directory, `.${token}-analysis.jpg`);
  try {
    const extension = path.extname(source).toLowerCase();
    const resizeSource = extension === '.jpg' || extension === '.jpeg' ? source : extracted;
    if (resizeSource === extracted) await extractEmbeddedJpeg(source, extracted, 640);
    await execFileAsync('/usr/bin/sips', [
      ...sipsOrientationArgs(await sourceOrientation(source)), '-s', 'format', 'jpeg', '-s', 'formatOptions', '85',
      '-Z', '1600', resizeSource, '--out', output,
    ]);
    return await task(output);
  } finally {
    await Promise.allSettled([rm(extracted, { force: true }), rm(output, { force: true })]);
  }
}

// The same picture as the analysis image, but up to 4000 px: the camera's
// full-size embedded JPEG (JpgFromRaw) for RAW files, turned upright the same
// way. Used to measure eyes on a large crop of each face.
export async function withEyeImage(catalog, item, cacheRoot, task) {
  if (item.mediaType === 'video') throw new Error('Video is not analysed');
  const source = catalog.sourcePath(item);
  const directory = path.join(cacheRoot, 'auto-pick-work');
  await mkdir(directory, { recursive: true });
  const token = randomUUID();
  const extracted = path.join(directory, `.${token}-full.jpg`);
  const output = path.join(directory, `.${token}-eyes.jpg`);
  try {
    const extension = path.extname(source).toLowerCase();
    const resizeSource = extension === '.jpg' || extension === '.jpeg' ? source : extracted;
    if (resizeSource === extracted) await extractEmbeddedJpeg(source, extracted, 1600);
    await execFileAsync('/usr/bin/sips', [
      ...sipsOrientationArgs(await sourceOrientation(source)), '-s', 'format', 'jpeg', '-s', 'formatOptions', '90',
      '-Z', '4000', resizeSource, '--out', output,
    ]);
    return await task(output);
  } finally {
    await Promise.allSettled([rm(extracted, { force: true }), rm(output, { force: true })]);
  }
}

export async function pruneJpegCaches(directories, maxBytes, keepPath = null) {
  const files = [];
  for (const outputDirectory of directories) {
    let entries;
    try {
      entries = await readdir(outputDirectory, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.') || !entry.name.endsWith('.jpg')) continue;
      const filePath = path.join(outputDirectory, entry.name);
      const fileStat = await stat(filePath);
      files.push({ filePath, size: fileStat.size, mtimeMs: fileStat.mtimeMs });
    }
  }

  let totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  let removed = 0;
  if (totalBytes <= maxBytes) return { totalBytes, removed };

  files.sort((a, b) => a.mtimeMs - b.mtimeMs);
  for (const file of files) {
    if (totalBytes <= maxBytes) break;
    if (keepPath && path.resolve(file.filePath) === path.resolve(keepPath)) continue;
    await rm(file.filePath, { force: true });
    totalBytes -= file.size;
    removed += 1;
  }
  return { totalBytes, removed };
}

export async function prunePreviewCache(cacheRoot, maxBytes, keepPath = null) {
  return pruneJpegCaches([path.join(cacheRoot, 'previews')], maxBytes, keepPath);
}

export async function readMetadata(catalog, item) {
  const source = catalog.sourcePath(item);
  const tags = [
    '-json', '-DateTimeOriginal', '-OffsetTimeOriginal', '-CreateDate',
    '-MediaCreateDate', '-TrackCreateDate', '-FileModifyDate',
    '-Make', '-Model', '-LensMake', '-LensModel', '-LensID', '-FocalLength', '-FocalLengthIn35mmFormat', '-ExposureTime',
    '-FNumber', '-ISO', '-ImageWidth', '-ImageHeight', '-SonyRawImageSize', '-Orientation#', '-FileType',
    '-Sony:CreativeStyle', '-WB_RGGBLevels', '-WB_RGBLevelsDaylight',
  ];
  const { stdout } = await execFileAsync('/opt/homebrew/bin/exiftool', [...tags, source], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
  const [metadata = {}] = JSON.parse(stdout);
  delete metadata.SourceFile;
  return metadata;
}
