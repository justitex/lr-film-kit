import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { readMetadata } from './media.js';
import { exifLocalTimestamp } from './capture-time.js';
import { resolveInside } from './path-policy.js';
import { assertOutputOutsideLibraries, sha256File } from './portability-worker.js';
import { DEFAULT_RAWTHERAPEE_EXECUTABLE, profileFileFor, recipeToPp3 } from './precise-preview.js';
import { exportResizeLayer } from './export-worker.js';
import { activeLocalMasks } from '../public/local-adjust.js';
import { compareSourceIdentity, sourceIdentityFor } from './iphone-export-jobs.js';
import {
  CAMERA_EXIF_FIELDS, gpsArguments, iphoneMetadataArguments, SRGB_PROFILE,
  writeAndVerifyPhotoMetadata,
} from './photo-export-metadata.js';

const execFileAsync = promisify(execFile);

export class IphonePhotoExporter {
  constructor({
    catalog, projectRoot, dataRoot, cacheRoot = dataRoot, outputRoot,
    rawTherapeePath = DEFAULT_RAWTHERAPEE_EXECUTABLE,
    exiftoolPath = '/opt/homebrew/bin/exiftool', sipsPath = '/usr/bin/sips', runner = execFileAsync,
    colorLayer = async () => ({ pp3: '', files: [] }),
    portraitSmoother = null,
    localMasker = null,
    warn = (message) => console.warn(message),
  }) {
    this.catalog = catalog;
    this.localMasker = localMasker;
    this.warn = warn;
    this.colorLayer = colorLayer;
    this.portraitSmoother = portraitSmoother;
    this.profileRoot = path.join(projectRoot, 'LR-film-handoff', 'local-profiles');
    this.settingsRoot = path.join(dataRoot, 'rawtherapee-settings');
    this.cacheRoot = path.join(cacheRoot, 'rawtherapee-cache');
    this.outputRoot = path.join(outputRoot, 'photo');
    this.rawTherapeePath = rawTherapeePath;
    this.exiftoolPath = exiftoolPath;
    this.sipsPath = sipsPath;
    this.runner = runner;
  }

  outputPath(job) { return resolveInside(this.outputRoot, job.outputRelativePath); }
  manifestPath(job) { return resolveInside(this.outputRoot, job.manifestRelativePath); }

  async recover(job, store) {
    try {
      const manifest = JSON.parse(await readFile(this.manifestPath(job), 'utf8'));
      const output = this.outputPath(job);
      const outputStat = await stat(output);
      const outputSha256 = await sha256File(output);
      if (manifest.jobId !== job.id || manifest.contentKey !== job.contentKey
          || !outputStat.isFile() || outputStat.size === 0 || outputSha256 !== manifest.output.sha256) {
        throw new Error('Published iPhone export does not match its manifest');
      }
      return store.complete(job.id, {
        sourceBytes: manifest.source.bytes, outputBytes: outputStat.size,
        sourceSha256: manifest.source.sha256, outputSha256,
        engine: manifest.engine, command: ['recovered-existing-output'],
      });
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async process(job, store) {
    const recovered = await this.recover(job, store);
    if (recovered) return recovered;
    const item = this.catalog.get(job.mediaId);
    if (!item || item.mediaType === 'video') throw new Error('Photo is no longer present in the catalog');
    if (item.mediaType === 'raw' && !job.recipe) throw new Error('RAW iPhone export requires a saved recipe snapshot');
    await assertOutputOutsideLibraries(this.catalog, this.outputRoot);
    const source = this.catalog.sourcePath(item);
    const sourceBefore = await stat(source, { bigint: true });
    if (!sourceBefore.isFile()) throw new Error('Photo source is not a regular file');
    const queued = compareSourceIdentity(job.sourceIdentity, sourceBefore);
    if (queued === 'changed') {
      throw new Error('Photo source changed after this iPhone export was queued; create a new version');
    }
    if (queued === 'ctime-only') {
      // Same file, size and modification time: let it run; the SHA-256 taken
      // below and again after the render guards the content.
      this.warn(`iPhone export ${job.id}: source change time differs from when it was queued; continuing (size and modification time unchanged)`);
    }
    const sourceSha256 = await sha256File(source);

    const output = this.outputPath(job);
    const finalDirectory = path.dirname(output);
    const outputParent = path.dirname(finalDirectory);
    const workDirectory = resolveInside(outputParent, `.${job.id}.partial`);
    const temporaryOutput = path.join(workDirectory, path.basename(output));
    const adjustment = path.join(workDirectory, `${job.id}.pp3`);
    await Promise.all([
      mkdir(outputParent, { recursive: true }),
      mkdir(this.settingsRoot, { recursive: true }), mkdir(this.cacheRoot, { recursive: true }),
    ]);
    await rm(workDirectory, { recursive: true, force: true });
    await mkdir(workDirectory);

    let command;
    let portrait = { applied: false };
    try {
      if (item.mediaType === 'raw') {
        const metadata = await readMetadata(this.catalog, item);
        const baseProfile = path.join(this.profileRoot, profileFileFor(metadata.Model, job.recipe.profile));
        const color = await this.colorLayer(job.recipe, metadata, { directory: workDirectory, token: job.id, photoId: job.mediaId });
        try {
          await writeFile(adjustment, recipeToPp3(job.recipe, metadata) + color.pp3 + exportResizeLayer(2560), { flag: 'wx' });
          const args = ['-q', '-Y', '-o', temporaryOutput, '-j85', '-p', baseProfile, '-p', adjustment, '-c', source];
          command = [this.rawTherapeePath, ...args];
          await this.runner(this.rawTherapeePath, args, {
            env: { ...process.env, RT_SETTINGS: this.settingsRoot, RT_CACHE: this.cacheRoot },
            maxBuffer: 4 * 1024 * 1024, timeout: 10 * 60_000,
          });
          await color.finish?.(temporaryOutput);
          if (this.portraitSmoother && Number(job.recipe.skinSmoothing) > 0) {
            portrait = await this.portraitSmoother.smoothJpeg(
              temporaryOutput, job.recipe.skinSmoothing, job.recipe.skinSmoothingAreas,
            );
          }
          if (this.localMasker && activeLocalMasks(job.recipe.masks).length) {
            await this.localMasker.applyJpeg(temporaryOutput, job.recipe.masks, { recipe: job.recipe, metadata });
          }
        } finally {
          // The work directory is published as-is, so never leave the DCP in it.
          await Promise.allSettled(color.files.map((file) => rm(file, { force: true })));
        }
      } else {
        const args = ['-m', SRGB_PROFILE, '-s', 'format', 'jpeg', '-s', 'formatOptions', '85',
          '-Z', '2560', source, '--out', temporaryOutput];
        command = [this.sipsPath, ...args];
        await this.runner(this.sipsPath, args, { maxBuffer: 4 * 1024 * 1024, timeout: 2 * 60_000 });
      }
      const embedded = await writeAndVerifyPhotoMetadata(
        this.exiftoolPath, source, temporaryOutput, job.location, item.capturedAt, this.runner, {
          captureTimezone: item.captureTimezone,
          correctedCaptureTime: item.captureOffsetSeconds ? exifLocalTimestamp(item.capturedAt, item.captureTimezone) : null,
        },
      );
      const sourceAfter = await stat(source, { bigint: true });
      const verifiedSourceSha256 = await sha256File(source);
      const sourceVerified = await stat(source, { bigint: true });
      if (sourceBefore.dev !== sourceVerified.dev || sourceBefore.ino !== sourceVerified.ino
          || sourceBefore.size !== sourceAfter.size || sourceBefore.mtimeNs !== sourceAfter.mtimeNs
          || sourceSha256 !== verifiedSourceSha256) {
        throw new Error('Photo source changed during iPhone export');
      }
      if (sourceBefore.ctimeNs !== sourceVerified.ctimeNs) {
        this.warn(`iPhone export ${job.id}: source change time moved during the render; content verified by SHA-256`);
      }
      const outputStat = await stat(temporaryOutput);
      const outputSha256 = await sha256File(temporaryOutput);
      const createdAt = new Date().toISOString();
      const expiresAt = new Date(new Date(job.startedAt).getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
      const body = {
        schemaVersion: 2, jobId: job.id, contentKey: job.contentKey, createdAt, expiresAt,
        source: { mediaId: item.id, relativePath: item.relativePath, name: item.name,
          format: job.sourceFormat, bytes: Number(sourceBefore.size), sha256: sourceSha256 },
        recipe: job.recipe, approvedLocation: job.location,
        output: { relativePath: job.outputRelativePath, bytes: outputStat.size, sha256: outputSha256,
          format: 'JPEG', longEdgeMaximum: 2560, quality: 85, colorSpace: 'sRGB',
          capturedAt: embedded.DateTimeOriginal ?? embedded.CreateDate,
          orientation: Number(embedded.Orientation ?? 1),
          exifStructure: { version: embedded.ExifVersion, width: Number(embedded.ExifImageWidth),
            height: Number(embedded.ExifImageHeight), validate: embedded.Validate },
          exif: Object.fromEntries(CAMERA_EXIF_FIELDS
            .filter((field) => embedded[field] !== undefined && embedded[field] !== '')
            .map((field) => [field, embedded[field]])),
          gps: job.location ? { latitude: Number(embedded.GPSLatitude), longitude: Number(embedded.GPSLongitude) } : null },
        engine: item.mediaType === 'raw'
          ? (portrait.applied ? 'RawTherapee 5.13 + FFmpeg portrait + ExifTool' : 'RawTherapee 5.13 + ExifTool')
          : 'sips + ExifTool',
      };
      await writeFile(path.join(workDirectory, path.basename(this.manifestPath(job))),
        `${JSON.stringify(body, null, 2)}\n`, { flag: 'wx' });
      await rename(workDirectory, finalDirectory);
      return store.complete(job.id, {
        sourceBytes: Number(sourceBefore.size), outputBytes: outputStat.size,
        sourceSha256, outputSha256, engine: body.engine, command,
      });
    } finally {
      await rm(workDirectory, { recursive: true, force: true });
    }
  }

  async cleanup(job, store, now = new Date()) {
    if (job.status !== 'completed' || !job.expiresAt || new Date(job.expiresAt) > now) return false;
    const output = this.outputPath(job);
    const manifestPath = this.manifestPath(job);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    if (manifest.jobId !== job.id || manifest.output.relativePath !== job.outputRelativePath
        || await sha256File(output) !== job.outputSha256) {
      throw new Error('Expired iPhone output does not match its registered manifest');
    }
    await rm(output);
    await rm(manifestPath);
    try { await rmdir(path.dirname(output)); } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
    }
    store.markCleaned(job.id, now);
    return true;
  }
}

export { gpsArguments, iphoneMetadataArguments, SRGB_PROFILE };
