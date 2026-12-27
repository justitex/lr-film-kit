import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { readMetadata } from './media.js';
import { exifLocalTimestamp } from './capture-time.js';
import { writeAndVerifyPhotoMetadata } from './photo-export-metadata.js';
import { DEFAULT_RAWTHERAPEE_EXECUTABLE, profileFileFor, recipeToPp3 } from './precise-preview.js';
import { activeLocalMasks } from '../public/local-adjust.js';

const execFileAsync = promisify(execFile);

export function exportResizeLayer(size) {
  if (size === 'full') return '\n[Resize]\nEnabled=false\n';
  return `
[Resize]
Enabled=true
Scale=1
AppliesTo=Full image
Method=Lanczos
DataSpecified=3
Width=${size}
Height=${size}
AllowUpscaling=false
`;
}

async function sha256(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

export class RawTherapeeExporter {
  constructor({
    catalog, projectRoot, dataRoot, cacheRoot = dataRoot, outputRoot,
    executable = DEFAULT_RAWTHERAPEE_EXECUTABLE,
    exiftoolPath = '/opt/homebrew/bin/exiftool', runner = execFileAsync,
    colorLayer = async () => ({ pp3: '', files: [] }),
    portraitSmoother = null,
    localMasker = null,
  }) {
    this.catalog = catalog;
    this.colorLayer = colorLayer;
    this.portraitSmoother = portraitSmoother;
    this.localMasker = localMasker;
    this.profileRoot = path.join(projectRoot, 'LR-film-handoff', 'local-profiles');
    this.workRoot = path.join(dataRoot, 'export-work');
    this.settingsRoot = path.join(dataRoot, 'rawtherapee-settings');
    this.cacheRoot = path.join(cacheRoot, 'rawtherapee-cache');
    this.outputRoot = outputRoot;
    this.executable = executable;
    this.exiftoolPath = exiftoolPath;
    this.runner = runner;
  }

  async process(job, store) {
    const item = this.catalog.get(job.photoId);
    if (!item) throw new Error('Photo is no longer present in the catalog');
    if (!item.raw) throw new Error('Photo has no RAW source');

    await Promise.all([
      mkdir(this.outputRoot, { recursive: true }),
      mkdir(this.workRoot, { recursive: true }),
      mkdir(this.settingsRoot, { recursive: true }),
      mkdir(this.cacheRoot, { recursive: true }),
    ]);
    const output = path.join(this.outputRoot, job.outputName);
    try {
      const existing = await stat(output);
      if (existing.isFile() && existing.size > 0) {
        return store.complete(job.id, {
          outputBytes: existing.size,
          sha256: await sha256(output),
          engine: 'RawTherapee 5.13',
          command: ['recovered-existing-output'],
        });
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    const source = this.catalog.sourcePath(item);
    const metadata = await readMetadata(this.catalog, item);
    const baseProfile = path.join(this.profileRoot, profileFileFor(metadata.Model, job.recipe.profile));
    const adjustment = path.join(this.workRoot, `${job.id}.pp3`);
    const temporary = path.join(this.outputRoot, `.${job.id}.jpg`);
    const args = [
      '-q', '-Y', '-o', temporary, `-j${job.options.quality}`,
      '-p', baseProfile, '-p', adjustment, '-c', source,
    ];

    let color = { pp3: '', files: [] };
    let portrait = { applied: false };
    try {
      color = await this.colorLayer(job.recipe, metadata, { directory: this.workRoot, token: job.id, photoId: job.photoId });
      await writeFile(adjustment, recipeToPp3(job.recipe, metadata) + color.pp3 + exportResizeLayer(job.options.size), { flag: 'wx' });
      await this.runner(this.executable, args, {
        env: { ...process.env, RT_SETTINGS: this.settingsRoot, RT_CACHE: this.cacheRoot },
        maxBuffer: 4 * 1024 * 1024,
        timeout: 10 * 60_000,
      });
      const graded = Boolean(await color.finish?.(temporary));
      if (this.portraitSmoother && Number(job.recipe.skinSmoothing) > 0) {
        portrait = await this.portraitSmoother.smoothJpeg(
          temporary, job.recipe.skinSmoothing, job.recipe.skinSmoothingAreas,
        );
      }
      let local = { applied: false };
      if (this.localMasker && activeLocalMasks(job.recipe.masks).length) {
        local = await this.localMasker.applyJpeg(temporary, job.recipe.masks, { recipe: job.recipe, metadata });
      }
      await writeAndVerifyPhotoMetadata(
        this.exiftoolPath, source, temporary, job.options.stripLocation ? null : item.sourceGps,
        item.capturedAt, this.runner, {
          stripLocation: Boolean(job.options.stripLocation),
          captureTimezone: item.captureTimezone,
          correctedCaptureTime: item.captureOffsetSeconds ? exifLocalTimestamp(item.capturedAt, item.captureTimezone) : null,
        },
      );
      await link(temporary, output);
      const outputStat = await stat(output);
      return store.complete(job.id, {
        outputBytes: outputStat.size,
        sha256: await sha256(output),
        engine: ['RawTherapee 5.13', graded && 'FFmpeg color grading', portrait.applied && 'FFmpeg portrait', local.applied && 'Vision local masks', 'ExifTool']
          .filter(Boolean).join(' + '),
        command: [this.executable, ...args],
      });
    } finally {
      await Promise.allSettled([
        rm(adjustment, { force: true }), rm(temporary, { force: true }),
        ...color.files.map((file) => rm(file, { force: true })),
      ]);
    }
  }
}

export class ExportWorker {
  constructor(store, processor) {
    this.store = store;
    this.processor = processor;
    this.loopPromise = null;
    this.stopping = false;
  }

  get running() {
    return Boolean(this.loopPromise);
  }

  kick() {
    if (this.loopPromise || this.stopping) return false;
    this.loopPromise = this.run().finally(() => { this.loopPromise = null; });
    return true;
  }

  async run() {
    while (!this.stopping) {
      const job = this.store.claimNext();
      if (!job) break;
      try {
        await this.processor(job, this.store);
      } catch (error) {
        this.store.fail(job.id, error);
      }
    }
  }

  async stop() {
    this.stopping = true;
    await this.loopPromise;
  }

  async waitForIdle() {
    await this.loopPromise;
  }
}
