import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  FULL_CROP, fitCropToRotation, hasCropRect, isFullCrop, recipeCropRect, renderedImageSize,
} from '../public/geometry-tools.js';
import { cacheArtifactIsFresh, catalogValidationEpoch } from './cache-freshness.js';
import { activeLocalMasks } from '../public/local-adjust.js';

const execFileAsync = promisify(execFile);
const inFlight = new Map();

// Resolves with `promise`, or rejects as soon as `signal` aborts.
function untilAborted(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}
const RENDER_VERSION = 18;
const LOOK_BASE_VERSION = 1;
const DETAIL_VERSION = 9;
const DETAIL_SIZE = 720;
const PRECISE_PREVIEW_SIZE = 2048;
// A 60 MP RAW with colour noise reduction can legitimately take longer than
// two minutes even though the preview is resized to 2048 px: RawTherapee runs
// the expensive denoise stage before resizing. Keep this aligned with full
// photo exports so a valid high-resolution recipe is not killed mid-render.
const PRECISE_PREVIEW_TIMEOUT_MS = 10 * 60_000;
const LOOK_BASE_PROFILE = 'ST';

// The macOS app's `rawtherapee-cli` is a launcher.  Under launchd/sandboxed
// processes that launcher aborts before delegating, while the bundled CLI
// binary is the actual headless renderer and honours RT_SETTINGS/RT_CACHE.
export const DEFAULT_RAWTHERAPEE_EXECUTABLE = '/Applications/RawTherapee.app/Contents/MacOS/rawtherapee-cli-bin';

export const PROFILE_FILES = Object.freeze({
  'ILCE-7CR': Object.freeze({
    BW: '08-Sony-ILCE-7CR-Camera-BW.pp3',
    PT: '09-Sony-ILCE-7CR-Camera-PT.pp3',
    FL: '14-Sony-ILCE-7CR-Camera-FL.pp3',
    FL2: '01-Sony-ILCE-7CR-Camera-FL2.pp3',
    FL3: '02-Sony-ILCE-7CR-Camera-FL3.pp3',
    IN: '10-Sony-ILCE-7CR-Camera-IN.pp3',
    NT: '15-Sony-ILCE-7CR-Camera-NT.pp3',
    SH: '16-Sony-ILCE-7CR-Camera-SH.pp3',
    ST: '17-Sony-ILCE-7CR-Camera-ST.pp3',
    VV: '18-Sony-ILCE-7CR-Camera-VV.pp3',
    VV2: '19-Sony-ILCE-7CR-Camera-VV2.pp3',
  }),
  'ILCE-7CM2': Object.freeze({
    BW: '11-Sony-ILCE-7CM2-Camera-BW.pp3',
    PT: '12-Sony-ILCE-7CM2-Camera-PT.pp3',
    FL: '20-Sony-ILCE-7CM2-Camera-FL.pp3',
    FL2: '04-Sony-ILCE-7CM2-Camera-FL2.pp3',
    FL3: '03-Sony-ILCE-7CM2-Camera-FL3.pp3',
    IN: '13-Sony-ILCE-7CM2-Camera-IN.pp3',
    NT: '21-Sony-ILCE-7CM2-Camera-NT.pp3',
    SH: '22-Sony-ILCE-7CM2-Camera-SH.pp3',
    ST: '23-Sony-ILCE-7CM2-Camera-ST.pp3',
    VV: '24-Sony-ILCE-7CM2-Camera-VV.pp3',
    VV2: '25-Sony-ILCE-7CM2-Camera-VV2.pp3',
  }),
});

export class PrecisePreviewError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PrecisePreviewError';
  }
}

// Exposure Lightroom adds for these bodies on top of the DCP, which RawTherapee
// does not know about for ARW files. Measured on DSC03180.ARW against a
// Lightroom Camera FL3 export: +0.35 EV fits mid-tones and highlights (+0.39
// best overall). It cancels the Camera Matching profiles' BaselineExposureOffset
// of -0.35. ILCE-7CM2 is assumed to match until an Adobe reference is compared.
const ADOBE_BASELINE_EXPOSURE = Object.freeze({ 'ILCE-7CR': 0.35, 'ILCE-7CM2': 0.35 });

export function adobeBaselineExposure(model) {
  return ADOBE_BASELINE_EXPOSURE[model] ?? 0;
}

export function profileFileFor(model, profile) {
  const file = PROFILE_FILES[model]?.[profile];
  if (!file) throw new PrecisePreviewError(`尚未支援 ${model || '未知相機'} 的 ${profile} 精準預覽`);
  return file;
}

export function supportsCameraProfile(model) {
  return Boolean(PROFILE_FILES[model]);
}

// Returns the RawTherapee crop in output pixels, or null when the full frame is
// kept. The stored rectangle is re-fitted to the straighten angle here as well,
// so even an old or hand-edited recipe can never render empty corners.
//
// `autoFill` mirrors the PP3 AutoFill flag. With it RawTherapee enlarges the
// straightened image about the centre until the frame is filled, so the crop
// (expressed in the unscaled straightened frame) is scaled by the same factor.
export function cropRectangle(recipe, metadata = {}, { autoFill = false } = {}) {
  const straighten = Number(recipe.straighten ?? 0);
  if (!recipe.cropEnabled && !hasCropRect(recipe) && straighten === 0) return null;
  const size = renderedImageSize(metadata, recipe.coarseRotation ?? 0);
  if (!size) throw new PrecisePreviewError('裁切需要有效的來源影像尺寸');
  const { width, height } = size;
  const aspect = width / height;
  let rect = recipeCropRect(recipe, aspect);
  if (straighten !== 0) {
    rect = fitCropToRotation(rect, straighten, aspect);
    if (autoFill) {
      const filled = fitCropToRotation(FULL_CROP, straighten, aspect);
      const scale = 1 / (filled.right - filled.left);
      const grow = (value) => Math.min(1, Math.max(0, 0.5 + (value - 0.5) * scale));
      rect = { left: grow(rect.left), top: grow(rect.top), right: grow(rect.right), bottom: grow(rect.bottom) };
    }
  }
  if (isFullCrop(rect)) return null;
  const x = Math.round(rect.left * width);
  const y = Math.round(rect.top * height);
  return {
    x,
    y,
    width: Math.max(1, Math.min(width - x, Math.round(rect.right * width) - x)),
    height: Math.max(1, Math.min(height - y, Math.round(rect.bottom * height) - y)),
    normalized: { x: rect.left, y: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top },
  };
}

// Lightroom-style noise reduction mapped onto RawTherapee's wavelet denoiser.
// Chrominance must use C2Method=MANU: with the legacy CMethod alone RawTherapee
// ignores the Chroma amount (verified on an ISO 6400 A7CR file). The median
// filter of the first generation is no longer used: slow and smeary.
export function denoiseLayer(recipe) {
  const legacy = { auto: 25, high: 50 }[recipe.denoise] ?? 0;
  const luminance = Number(recipe.noiseLuminance ?? legacy);
  const detail = Number(recipe.noiseDetail ?? 50);
  const color = Number(recipe.noiseColor ?? 0);
  if (!(luminance > 0 || color > 0)) return 'Enabled=false\n';
  return `Enabled=true
Enhance=false
Median=false
Luma=${luminance}
Ldetail=${detail}
Chroma=${color}
CMethod=MAN
C2Method=MANU
Redchro=0
Bluechro=0
Method=Lab
LMethod=SLI
SMethod=shal
Gamma=1.7
Passes=1
`;
}

// Saturation, Vibrance, HSL and custom white balance are not RawTherapee
// settings here: they arrive through the colour layer (camera-looks.js), which
// composes them into the DCP look exactly as the live preview does.
export function recipeToPp3(recipe, metadata = {}) {
  const legacyLensCorrection = Boolean(recipe.lensCorrection);
  const lensDistortion = recipe.lensDistortion ?? legacyLensCorrection;
  const lensVignette = recipe.lensVignette ?? legacyLensCorrection;
  const lensChromaticAberration = recipe.lensChromaticAberration ?? legacyLensCorrection;
  const useAdobeLcp = recipe.lensProfileSource === 'Adobe LCP' && Boolean(recipe.lensProfilePath);
  const lensMode = lensDistortion || lensVignette || lensChromaticAberration
    ? (useAdobeLcp ? 'lcp' : 'lfauto')
    : 'none';
  const lcpLine = useAdobeLcp ? `LCPFile=${recipe.lensProfilePath}\n` : '';
  const coarseRotation = recipe.coarseRotation ?? 0;
  // LR film's straighten is clockwise-positive (Lightroom, CSS); RawTherapee's
  // Rotation/Degree is counter-clockwise-positive. Without distortion
  // correction AutoFill stays off while straightening: the crop rectangle
  // already excludes the empty corners and maps 1:1 onto the output. Distortion
  // correction can pull the edges inward, so it keeps AutoFill on and the crop
  // is scaled to match.
  const straighten = Number(recipe.straighten ?? 0);
  const autoFill = Boolean(lensDistortion);
  const crop = cropRectangle(recipe, metadata, { autoFill });
  const cropLayer = crop ? `
[Crop]
Enabled=true
X=${crop.x}
Y=${crop.y}
W=${crop.width}
H=${crop.height}
FixedRatio=false
Ratio=As Image
Orientation=As Image
` : '\n[Crop]\nEnabled=false\n';
  return `[Version]
AppVersion=5.13
Version=352

[Exposure]
Auto=false
Compensation=${Math.round((Number(recipe.exposure) + adobeBaselineExposure(metadata.Model)) * 1e4) / 1e4}
Brightness=${recipe.brightness ?? 0}
Contrast=${recipe.contrast}
Black=${recipe.black ?? 0}
HighlightCompr=${recipe.highlightCompression ?? 0}
HighlightComprThreshold=0
ShadowCompr=${recipe.shadowCompression ?? 0}
Saturation=0

[Directional Pyramid Denoising]
${denoiseLayer(recipe)}
[PostDemosaicSharpening]
Enabled=${Boolean(recipe.sharpen)}

[LensProfile]
LcMode=${lensMode}
${lcpLine}UseDistortion=${Boolean(lensDistortion)}
UseVignette=${Boolean(lensVignette)}
UseCA=${Boolean(lensChromaticAberration)}

[Common Properties for Transformations]
AutoFill=${autoFill}

[Coarse Transformation]
Rotate=${coarseRotation}
HorizontalFlip=false
VerticalFlip=false

[Rotation]
Degree=${straighten === 0 ? 0 : -straighten}
${cropLayer}

[RAW]
CA=false
`;
}

// Neutral base for the live colour preview: the camera DCP's matrices only (no
// look table, tone curve or baseline exposure offset), in linear ProPhoto with
// the sRGB curve, one stop darker to keep highlight headroom for the exposure
// slider. The browser applies each profile's look on top (camera-looks.js).
export function lookBasePp3(size = 1600) {
  return `[Version]
AppVersion=5.13
Version=352

[Exposure]
Auto=false
Compensation=-1

[Color Management]
ToneCurve=false
ApplyLookTable=false
ApplyBaselineExposureOffset=false
WorkingProfile=ProPhoto
OutputProfile=RTv4_Large

[Crop]
Enabled=false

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

export function precisePreviewResizeLayer(size = PRECISE_PREVIEW_SIZE) {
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

/**
 * Removes embedded ICC profiles (APP2 "ICC_PROFILE") from a JPEG so browsers
 * hand the raw ProPhoto code values to WebGL instead of colour-converting them.
 */
export function stripJpegIcc(jpeg) {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new PrecisePreviewError('不是 JPEG 檔案');
  const parts = [jpeg.subarray(0, 2)];
  let offset = 2;
  while (offset + 4 <= jpeg.length && jpeg[offset] === 0xff) {
    const marker = jpeg[offset + 1];
    if (marker === 0xda) break; // start of scan: the rest is entropy-coded data
    const length = jpeg.readUInt16BE(offset + 2);
    const isIcc = marker === 0xe2 && jpeg.toString('ascii', offset + 4, offset + 15) === 'ICC_PROFILE';
    if (!isIcc) parts.push(jpeg.subarray(offset, offset + 2 + length));
    offset += 2 + length;
  }
  parts.push(jpeg.subarray(offset));
  return Buffer.concat(parts);
}

/** Absolute DCP path used by a camera profile's RawTherapee base PP3. */
export async function dcpPathFor(profileRoot, model, profile) {
  const pp3 = await readFile(path.join(profileRoot, profileFileFor(model, profile)), 'utf8');
  const match = pp3.match(/^InputProfile=file:(.+\.dcp)\s*$/imu);
  if (!match) throw new PrecisePreviewError(`${model} 的 ${profile} 沒有設定 DCP`);
  return match[1];
}

export class PrecisePreviewRenderer {
  constructor({
    projectRoot, dataRoot, cacheRoot = dataRoot, executable = DEFAULT_RAWTHERAPEE_EXECUTABLE,
    colorLayer = async () => ({ pp3: '', files: [] }),
    toneP99For = async () => undefined,
    portraitSmoother = null,
    localMasker = null,
  }) {
    this.colorLayer = colorLayer;
    this.localMasker = localMasker;
    // Measured before entering lookQueue: it may itself need a look base, which
    // is rendered on that queue (doing it inside would wait on itself).
    this.toneP99For = toneP99For;
    this.portraitSmoother = portraitSmoother;
    this.profileRoot = path.join(projectRoot, 'LR-film-handoff', 'local-profiles');
    this.outputRoot = path.join(cacheRoot, 'precise-previews');
    this.lookBaseRoot = path.join(cacheRoot, 'look-bases');
    this.detailRoot = path.join(cacheRoot, 'detail-previews');
    this.lookQueue = Promise.resolve();
    this.lookJobs = new Map();
    this.settingsRoot = path.join(dataRoot, 'rawtherapee-settings');
    this.cacheRoot = path.join(cacheRoot, 'rawtherapee-cache');
    this.executable = executable;
  }

  /**
   * 100% crops around a point of the oriented image (normalized x, y), with
   * the recipe and with noise reduction off, for judging detail and noise.
   * Geometry is ignored so the crop is always a true 1:1 pixel view.
   */
  async renderDetail(catalog, item, recipe, metadata, { x, y }) {
    if (!item.raw) throw new PrecisePreviewError('這張照片沒有 RAW，無法產生 100% 預覽');
    const size = renderedImageSize(metadata, 0);
    if (!size) throw new PrecisePreviewError('缺少影像尺寸，無法產生 100% 預覽');
    const half = DETAIL_SIZE / 2;
    const centerX = Math.min(size.width - half, Math.max(half, x * size.width));
    const centerY = Math.min(size.height - half, Math.max(half, y * size.height));
    const crop = {
      cropEnabled: true,
      cropLeft: (centerX - half) / size.width,
      cropTop: (centerY - half) / size.height,
      cropRight: (centerX + half) / size.width,
      cropBottom: (centerY + half) / size.height,
    };
    const after = { ...recipe, ...crop, coarseRotation: 0, straighten: 0 };
    const before = { ...after, denoise: 'off', noiseLuminance: 0, noiseColor: 0 };
    const source = catalog.sourcePath(item);
    const validatedAfter = catalogValidationEpoch(catalog);
    const toneP99 = await this.toneP99For(catalog, item, metadata, recipe).catch(() => undefined);
    const [beforePath, afterPath] = await Promise.all([before, after].map(async (variant) => {
      const key = createHash('sha256')
        .update(JSON.stringify([item.id, DETAIL_VERSION, variant, metadata.Model]))
        .digest('hex').slice(0, 24);
      return this.renderDetailVariant(
        source, variant, metadata, path.join(this.detailRoot, `${item.id}-${key}.jpg`), validatedAfter, toneP99,
      );
    }));
    return { before: beforePath, after: afterPath, size: DETAIL_SIZE };
  }

  async renderDetailVariant(source, recipe, metadata, output, validatedAfter = 0, toneP99 = undefined) {
    if (await cacheArtifactIsFresh(output, source, { validatedAfter })) return output;
    if (inFlight.has(output)) return inFlight.get(output);
    const work = this.lookQueue.then(async () => {
      if (await cacheArtifactIsFresh(output, source, { validatedAfter })) return output;
      await Promise.all([
        mkdir(this.detailRoot, { recursive: true }),
        mkdir(this.settingsRoot, { recursive: true }),
        mkdir(this.cacheRoot, { recursive: true }),
      ]);
      const token = `${path.basename(output, '.jpg')}-${Date.now()}`;
      const adjustment = path.join(this.detailRoot, `.${token}.pp3`);
      const temporary = path.join(this.detailRoot, `.${token}.jpg`);
      const baseProfile = path.join(this.profileRoot, profileFileFor(metadata.Model, recipe.profile));
      let color = { pp3: '', files: [] };
      try {
        color = await this.colorLayer(recipe, metadata, { directory: this.detailRoot, token, toneP99 });
        await writeFile(adjustment, `${recipeToPp3(recipe, metadata)}${color.pp3}\n[Resize]\nEnabled=false\n`, { flag: 'wx' });
        await execFileAsync(this.executable, [
          '-q', '-Y', '-o', temporary, '-j92',
          '-p', baseProfile, '-p', adjustment, '-c', source,
        ], {
          env: { ...process.env, RT_SETTINGS: this.settingsRoot, RT_CACHE: this.cacheRoot },
          maxBuffer: 4 * 1024 * 1024,
          timeout: 180_000,
        });
        await color.finish?.(temporary);
        if (this.portraitSmoother && Number(recipe.skinSmoothing) > 0) {
          await this.portraitSmoother.smoothJpeg(temporary, recipe.skinSmoothing, recipe.skinSmoothingAreas);
        }
        await rename(temporary, output);
        return output;
      } finally {
        await Promise.allSettled([
          rm(adjustment, { force: true }), rm(temporary, { force: true }),
          ...color.files.map((file) => rm(file, { force: true })),
        ]);
      }
    });
    this.lookQueue = work.catch(() => {});
    inFlight.set(output, work);
    try {
      return await work;
    } finally {
      inFlight.delete(output);
    }
  }

  lookBasePath(photoId) {
    return path.join(this.lookBaseRoot, `${photoId}-v${LOOK_BASE_VERSION}.jpg`);
  }

  // One RawTherapee run per photo, shared by every profile. Renders are
  // serialised so flipping through photos cannot start many 60 MP decodes.
  // Concurrent requests share one job; when every requester has aborted
  // (the viewer moved on), a queued job is skipped and a running one killed,
  // so the photo the user stops on is not stuck behind stale renders.
  async renderLookBase(catalog, item, metadata, { signal } = {}) {
    if (!item.raw) throw new PrecisePreviewError('這張照片沒有 RAW，無法建立色彩預覽');
    signal?.throwIfAborted();
    const source = catalog.sourcePath(item);
    const output = this.lookBasePath(item.id);
    const validatedAfter = catalogValidationEpoch(catalog);
    if (await cacheArtifactIsFresh(output, source, { validatedAfter })) return output;
    signal?.throwIfAborted();
    const key = `look:${item.id}`;
    let job = this.lookJobs.get(key);
    if (!job) {
      job = { waiters: 0, controller: new AbortController(), promise: null };
      job.promise = this.#lookBaseJob(source, output, item, metadata, validatedAfter, job.controller.signal);
      job.promise.catch(() => {});
      this.lookJobs.set(key, job);
      job.promise.finally(() => {
        if (this.lookJobs.get(key) === job) this.lookJobs.delete(key);
      }).catch(() => {});
    }
    job.waiters += 1;
    try {
      return await untilAborted(job.promise, signal);
    } finally {
      job.waiters -= 1;
      if (job.waiters === 0 && signal?.aborted && !job.controller.signal.aborted) {
        // Nobody wants this render any more; a later request starts afresh.
        if (this.lookJobs.get(key) === job) this.lookJobs.delete(key);
        job.controller.abort(signal.reason);
      }
    }
  }

  #lookBaseJob(source, output, item, metadata, validatedAfter, jobSignal) {
    const work = this.lookQueue.then(async () => {
      jobSignal.throwIfAborted();
      if (await cacheArtifactIsFresh(output, source, { validatedAfter })) return output;
      await Promise.all([
        mkdir(this.lookBaseRoot, { recursive: true }),
        mkdir(this.settingsRoot, { recursive: true }),
        mkdir(this.cacheRoot, { recursive: true }),
      ]);
      const token = `${item.id}-look-${Date.now()}`;
      const adjustment = path.join(this.lookBaseRoot, `.${token}.pp3`);
      const temporary = path.join(this.lookBaseRoot, `.${token}.jpg`);
      const baseProfile = path.join(this.profileRoot, profileFileFor(metadata.Model, LOOK_BASE_PROFILE));
      try {
        await writeFile(adjustment, lookBasePp3(), { flag: 'wx' });
        await execFileAsync(this.executable, [
          '-q', '-Y', '-o', temporary, '-j92',
          '-p', baseProfile, '-p', adjustment, '-c', source,
        ], {
          env: { ...process.env, RT_SETTINGS: this.settingsRoot, RT_CACHE: this.cacheRoot },
          maxBuffer: 4 * 1024 * 1024,
          timeout: 120_000,
          signal: jobSignal,
        });
        jobSignal.throwIfAborted();
        await writeFile(temporary, stripJpegIcc(await readFile(temporary)));
        await rename(temporary, output);
        return output;
      } finally {
        await Promise.allSettled([rm(adjustment, { force: true }), rm(temporary, { force: true })]);
      }
    });
    this.lookQueue = work.catch(() => {});
    return work;
  }

  outputPath(photoId, revision) {
    if (!Number.isSafeInteger(revision) || revision < 0) throw new PrecisePreviewError('無效的配方版本');
    return path.join(this.outputRoot, `${photoId}-r${revision}-v${RENDER_VERSION}.jpg`);
  }

  async render(catalog, item, recipe, metadata) {
    if (!item.raw) throw new PrecisePreviewError('這張照片沒有 RAW，無法建立精準預覽');
    const source = catalog.sourcePath(item);
    const output = this.outputPath(item.id, recipe.revision);
    const validatedAfter = catalogValidationEpoch(catalog);
    if (await cacheArtifactIsFresh(output, source, { validatedAfter })) return output;

    const key = `${item.id}:${recipe.revision}`;
    if (inFlight.has(key)) return inFlight.get(key);
    const work = (async () => {
      if (await cacheArtifactIsFresh(output, source, { validatedAfter })) return output;
      await Promise.all([
        mkdir(this.outputRoot, { recursive: true }),
        mkdir(this.settingsRoot, { recursive: true }),
        mkdir(this.cacheRoot, { recursive: true }),
      ]);
      const token = `${item.id}-r${recipe.revision}-${Date.now()}`;
      const adjustment = path.join(this.outputRoot, `.${token}.pp3`);
      const temporary = path.join(this.outputRoot, `.${token}.jpg`);
      const baseProfile = path.join(this.profileRoot, profileFileFor(metadata.Model, recipe.profile));
      let color = { pp3: '', files: [] };
      try {
        color = await this.colorLayer(recipe, metadata, { directory: this.outputRoot, token, photoId: item.id });
        await writeFile(
          adjustment,
          recipeToPp3(recipe, metadata) + color.pp3 + precisePreviewResizeLayer(),
          { flag: 'wx' },
        );
        await execFileAsync(this.executable, [
          '-q', '-Y', '-o', temporary, '-j90',
          '-p', baseProfile, '-p', adjustment, '-c', source,
        ], {
          env: { ...process.env, RT_SETTINGS: this.settingsRoot, RT_CACHE: this.cacheRoot },
          maxBuffer: 4 * 1024 * 1024,
          timeout: PRECISE_PREVIEW_TIMEOUT_MS,
        });
        await color.finish?.(temporary);
        if (this.portraitSmoother && Number(recipe.skinSmoothing) > 0) {
          await this.portraitSmoother.smoothJpeg(temporary, recipe.skinSmoothing, recipe.skinSmoothingAreas);
        }
        // AI 遮罩 (D-108) 在成品上偵測再合成；100% 細節預覽只裁一小塊，不套遮罩。
        if (this.localMasker && activeLocalMasks(recipe.masks).length) {
          await this.localMasker.applyJpeg(temporary, recipe.masks, { recipe, metadata });
        }
        await rename(temporary, output);
        return output;
      } finally {
        await Promise.allSettled([
          rm(adjustment, { force: true }), rm(temporary, { force: true }),
          ...color.files.map((file) => rm(file, { force: true })),
        ]);
      }
    })();

    inFlight.set(key, work);
    try {
      return await work;
    } finally {
      inFlight.delete(key);
    }
  }
}
