import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, symlink } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createLookTransform, displayLuminanceP99 } from '../public/color-pipeline.js';
import { CameraLookCatalog, CameraLookError } from './camera-looks.js';
import { appDataBackupHealth } from './appdata-backup.js';
import { Catalog, LIBRARY_SORTS } from './catalog.js';
import { config } from './config.js';
import { ExportJobStore } from './export-jobs.js';
import { ExportWorker, RawTherapeeExporter } from './export-worker.js';
import { IphoneExportJobStore, sourceIdentityFor } from './iphone-export-jobs.js';
import { IphonePhotoExporter } from './iphone-export-worker.js';
import { IPHONE_BATCH_LIMIT, normalizeBatchIds, planIphoneBatch } from './iphone-export-batch.js';
import {
  applyAutomaticLensDefaults,
  effectiveLensRecipe,
  LensfunProfileCatalog,
} from './lens-profiles.js';
import { libraryStatus, messageFor } from './library-status.js';
import { VolumeProbe, withTimeout } from './fs-watchdog.js';
import { LocationStore } from './locations.js';
import { MAX_LAYOUT_PIECES, MAX_PIECE_BYTES, MemoryLayoutStore } from './memory-layouts.js';
import { EDITED_THUMB_SIZES, EditedThumbs } from './edited-thumbs.js';
import { faceFocus, normalizeIdList, normalizePickCount, pickOutfit, pickRandomDay, pickRandomMemories } from './random-picks.js';
import { planTimeCorrection } from './time-correction-plan.js';
import { TimeCorrectionStore } from './time-corrections.js';
import { ensurePreview, pruneJpegCaches, readMetadata, withAnalysisImage, withEyeImage } from './media.js';
import {
  AutoPickAnalyzer, AutoPickStore, analyzeImage, autoPickBursts, colorProxySize, colorSignature, ffmpegGray, ffmpegRgb,
  primaryCaptures,
} from './auto-pick.js';
import { captureMetadataFor, indexMetadataBatch } from './metadata-indexer.js';
import { MarkerConflictError, MarkerStore } from './markers.js';
import { NavigationCheckpointStore } from './navigation-checkpoints.js';
import { SmartCollectionStore } from './smart-collections.js';
import { isInside, resolveInside } from './path-policy.js';
import { markerXmp, portabilityManifest, sidecarNameFor } from './portability.js';
import { PortraitSmoother, PortraitSmoothingError } from './portrait-smoothing.js';
import { grayPng, LocalMasker, LocalMaskError, validDetectorKind } from './local-masks.js';
import { PortabilityJobStore } from './portability-jobs.js';
import { PortabilityPackageBuilder } from './portability-worker.js';
import {
  groupBurstCandidates, limitGroupsToReference, refineGroupsByVisualSimilarity,
} from './similar-groups.js';
import {
  extractSimilarityFeature, previewIdentity, SimilarityFeatureStore,
} from './similarity-features.js';
import { SimilarityAnalysisWorker, SimilarityJobStore } from './similarity-jobs.js';
import {
  adobeBaselineExposure, dcpPathFor, PROFILE_FILES, PrecisePreviewError, PrecisePreviewRenderer, supportsCameraProfile,
} from './precise-preview.js';
import {
  asShotProfile, DEFAULT_RECIPE, normalizeRecipe, RecipeConflictError, RecipeStore,
} from './recipes.js';
import { authorizeRequest } from './request-access.js';
import { createShareHandler, ShareImageCache } from './share-server.js';
import { normalizeShareRequest, ShareStore } from './shares.js';
import { StyleInbox } from './style-inbox.js';
import { MAX_PREVIEW_INPUT_BYTES, renderStylePreview, StylePreviewError } from './style-preview.js';
import { StyleNotFoundError, StyleStore, styleFromXmp, styleToXmp } from './styles.js';
import { brandedStatic } from './branding.js';
import { assertWritableFoldersOutsideLibraries } from './library-guard.js';
import { PreferencesStore } from './preferences.js';
import { scanLrcXmp, applyLrcImport, undoLrcImport, latestImport, MAX_SCAN_AGE_MS } from './lrc-xmp.js';
import { buildTrashList } from './trash-list.js';
import { applyStyleToRecipe, normalizeStyleAmount } from '../public/style-merge.js';
import { parseByteRange, pruneVideoCache, VideoProxyManager } from './video-proxy.js';
import {
  createSessionToken, FailureLimiter, loginPage, PasswordStore, readCookie, SESSION_COOKIE,
  sessionCookie, validatePassword, verifyPassword, verifySessionToken,
} from './password-gate.js';
import { VideoExportJobStore } from './video-export-jobs.js';
import { VideoExporter } from './video-export-worker.js';
import { MAX_XMP_IMPORT_BYTES, previewRecipeImport } from './xmp-recipes.js';

const publicRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
// Originals are read-only; refuse to start if a folder LR film prunes could reach them.
assertWritableFoldersOutsideLibraries(config);

await mkdir(config.dataRoot, { recursive: true });
const MIB = 1024 * 1024;
// Recipes can carry brush strokes (D-112): up to 12 brush parts of 6000 points each.
const RECIPE_BODY_BYTES = 2 * MIB;
const preferences = new PreferencesStore(config.dataRoot, {
  cacheMaxMb: Math.round(config.cacheMaxBytes / MIB),
  videoCacheMaxMb: Math.round(config.videoCacheMaxBytes / MIB),
});
const packageVersion = JSON.parse(await readFile(path.join(config.projectRoot, 'package.json'), 'utf8')).version;
if (config.cacheRoot !== config.dataRoot) {
  // An external cache disk must already be mounted. Stop instead of letting
  // recursive mkdir recreate the path on the internal disk.
  const cacheStat = await stat(config.cacheRoot).catch(() => null);
  if (!cacheStat?.isDirectory()) {
    console.error(`LR_FILM_CACHE_ROOT is not available: ${config.cacheRoot}`);
    process.exit(78);
  }
}
// Last-known responsiveness of the volumes LR film depends on, refreshed in
// the background so /api/health never waits on a stuck disk.
const volumeProbe = new VolumeProbe([
  { name: 'library', path: config.libraryRoot },
  ...config.extraSources.map((source) => ({ name: `library:${source.label}`, path: source.path })),
  { name: 'cache', path: config.cacheRoot },
  { name: 'data', path: config.dataRoot },
]);
const catalog = new Catalog(config.libraryRoot, {
  maxFiles: config.maxCatalogFiles,
  maxDepth: config.maxScanDepth,
  databasePath: path.join(config.dataRoot, 'catalog.sqlite'),
  extraSources: config.extraSources,
});

// Status of the source a media item is read from (library root or an extra source).
function sourceStatusFor(item) {
  return libraryStatus(item?.relativePath ? catalog.sourceFor(item.relativePath).root : config.libraryRoot);
}

async function extraSourceStatuses() {
  return Promise.all(catalog.extraSources.map(async (source) => ({
    label: source.label, ...(await libraryStatus(source.root)),
  })));
}

// Any source offline: a failure may only mean that source is unreachable.
async function allSourcesOnline() {
  const statuses = await Promise.all(catalog.roots.map((root) => libraryStatus(root)));
  return statuses.every((status) => status.online);
}
const recipes = new RecipeStore(path.join(config.dataRoot, 'recipes.sqlite'));
const mediaIdMigrations = catalog.recipeIdMigrations();
recipes.migratePhotoIds(mediaIdMigrations);
const markers = new MarkerStore(path.join(config.dataRoot, 'markers.sqlite'));
const lrcXmp = { state: 'idle', progress: null, error: null, scan: null };
const navigationCheckpoints = new NavigationCheckpointStore(path.join(config.dataRoot, 'navigation.sqlite'));
const smartCollections = new SmartCollectionStore(path.join(config.dataRoot, 'navigation.sqlite'));
const locations = new LocationStore(path.join(config.dataRoot, 'locations.sqlite'));
// Camera clock corrections: the store is authoritative, the catalog follows it.
const timeCorrections = new TimeCorrectionStore(path.join(config.dataRoot, 'time-corrections.sqlite'));
const memoryLayouts = new MemoryLayoutStore(
  path.join(config.dataRoot, 'memory-layouts.sqlite'), path.join(config.dataRoot, 'memory-layouts'),
);
timeCorrections.migrateMediaIds(mediaIdMigrations);
catalog.syncCaptureOffsets(timeCorrections.all());
const styles = new StyleStore(path.join(config.dataRoot, 'styles.sqlite'));
const styleInbox = new StyleInbox(config.styleInboxRoot, styles);

async function scanStyleInbox(options) {
  try {
    const result = await styleInbox.scan(options);
    for (const entry of result.imported) console.log(`Style inbox: imported ${entry.file} as "${entry.name}"`);
    for (const entry of result.updated) console.log(`Style inbox: updated "${entry.name}" from ${entry.file}`);
    return result;
  } catch (error) {
    console.error(`Style inbox scan failed: ${messageFor(error)}`);
    return { imported: [], updated: [], errors: [{ file: '', error: messageFor(error) }] };
  }
}
const similarityFeatures = new SimilarityFeatureStore(path.join(config.dataRoot, 'similarity-features.sqlite'));
const similarityJobs = new SimilarityJobStore(path.join(config.dataRoot, 'similarity-jobs.sqlite'));
markers.migrateMediaIds(mediaIdMigrations);
const lensProfiles = new LensfunProfileCatalog(config.lensfunRoot, {
  lcpRoot: config.adobeLensProfileRoot,
});
const profileRoot = path.join(config.projectRoot, 'LR-film-handoff', 'local-profiles');
const cameraLooks = new CameraLookCatalog({
  resolveDcpPath: (model, profile) => dcpPathFor(profileRoot, model, profile),
  readDcp: (dcpPath) => readFile(dcpPath),
  exposureOffsetFor: adobeBaselineExposure,
  ffmpegPath: config.ffmpegPath,
});
// Whites adapts to the photo's display p99 (D-068); measured on its look base
// only when Whites is positive, and cached per photo, profile and exposure.
const execFileAsync = promisify(execFile);
const toneP99Cache = new Map();
const toneP99Pending = new Map();
async function toneP99For(photoId, recipe, metadata) {
  if (!(Number(recipe?.whites) > 0) || !photoId) return undefined;
  const item = catalog.get(photoId);
  if (!item?.raw || !supportsCameraProfile(metadata.Model)) return undefined;
  const key = JSON.stringify([photoId, recipe.profile, Number(recipe.exposure ?? 0)]);
  if (toneP99Cache.has(key)) return toneP99Cache.get(key);
  // Concurrent renders of the same photo share one measurement.
  if (!toneP99Pending.has(key)) {
    const work = (async () => {
      const base = await precisePreviews.renderLookBase(catalog, item, metadata);
      const { stdout } = await execFileAsync(config.ffmpegPath ?? '/opt/homebrew/bin/ffmpeg', [
        '-v', 'error', '-i', base, '-vf', 'scale=128:-2:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
      ], { encoding: 'buffer', maxBuffer: 1 << 20 });
      const profile = await cameraLooks.profile(metadata.Model, recipe.profile);
      const transform = createLookTransform(profile, { exposureOffset: adobeBaselineExposure(metadata.Model) });
      const p99 = displayLuminanceP99(stdout, transform, { gain: 2 ** (Number(recipe.exposure ?? 0) + 1) });
      if (toneP99Cache.size > 500) toneP99Cache.clear();
      toneP99Cache.set(key, p99);
      return p99;
    })();
    toneP99Pending.set(key, work);
    work.catch(() => {}).finally(() => toneP99Pending.delete(key));
  }
  return toneP99Pending.get(key);
}
const colorLayer = async (recipe, metadata, options = {}) => {
  // Callers inside lookQueue (100% detail) pass a toneP99 measured beforehand.
  const toneP99 = 'toneP99' in options ? options.toneP99
    : await toneP99For(options.photoId, recipe, metadata).catch(() => undefined);
  return cameraLooks.renderLayer(recipe, metadata, { ...options, toneP99 });
};

// Library filters from the query string, shared by /api/photos, /api/facets
// and /api/folders so counts always describe the same intersection as the list.
// Quarantined ("deleted") media are hidden unless flag=quarantined asks for them.
// 依星等 sort: ratings live in the marker store, so order the whole scope
// here (stars high to low, then newest, then name) and fetch one page of it.
function ratingSortedPage(filters, offsetValue, limitValue) {
  const offset = Math.max(0, Number.parseInt(offsetValue, 10) || 0);
  const limit = Math.min(10_000, Math.max(1, Number.parseInt(limitValue, 10) || 120));
  const rows = catalog.orderingRows(filters);
  const ratings = markers.getMany(rows.map((row) => row.id));
  rows.sort((left, right) => (ratings.get(right.id)?.rating ?? 0) - (ratings.get(left.id)?.rating ?? 0)
    || String(right.capturedAt ?? '').localeCompare(String(left.capturedAt ?? ''))
    || String(left.name).localeCompare(String(right.name)) || left.id.localeCompare(right.id));
  const pageIds = rows.slice(offset, offset + limit).map((row) => row.id);
  const counts = catalog.list({ ...filters, sort: '', offset: 0, limit: 1 });
  const listed = pageIds.length ? catalog.list({ ...filters, sort: '', mediaIds: pageIds, offset: 0, limit: pageIds.length }) : { photos: [] };
  const byId = new Map(listed.photos.map((photo) => [photo.id, photo]));
  const photos = pageIds.map((id) => byId.get(id)).filter(Boolean);
  return { ...counts, photos, total: rows.length, offset, limit, hasMore: offset + photos.length < rows.length };
}

function libraryFilters(url) {
  const params = url.searchParams;
  const flagFilter = params.get('flag') ?? '';
  const quarantined = markers.quarantinedIds();
  let excludeIds = quarantined;
  let mediaIds = markers.matchingIds({
    flag: flagFilter === 'quarantined' ? '' : flagFilter,
    minimumRating: params.get('minRating') ?? '',
    color: params.get('color') ?? '',
  });
  // Explicit ids (the auto-pick view), at most 200, combined with the rest.
  const ids = params.getAll('ids').filter((id) => /^[A-Za-z0-9_-]{1,128}$/u.test(id)).slice(0, 200);
  if (params.has('ids')) {
    const wanted = new Set(ids);
    mediaIds = mediaIds ? mediaIds.filter((id) => wanted.has(id)) : ids;
  }
  if (flagFilter === 'quarantined') {
    const allowed = mediaIds ? new Set(mediaIds) : null;
    mediaIds = allowed ? quarantined.filter((id) => allowed.has(id)) : quarantined;
    excludeIds = [];
  }
  return {
    query: params.get('q') ?? '',
    mediaType: params.get('type') ?? '',
    format: params.get('format') ?? '',
    cameraModel: params.get('camera') ?? '',
    focalRange: params.get('focal') ?? '',
    folder: params.get('folder') ?? '',
    folders: params.getAll('folders').filter(Boolean),
    includeSubfolders: params.get('subfolders') === '1',
    workflow: params.get('workflow') ?? '',
    capturedFrom: params.get('from') ?? '',
    capturedTo: params.get('to') ?? '',
    capturedRanges: params.getAll('range').map((value) => {
      const [from, to] = value.split('~');
      return { from, to };
    }),
    editState: params.get('editState') ?? '',
    sort: LIBRARY_SORTS.includes(params.get('sort') ?? '') ? params.get('sort') ?? '' : '',
    mediaIds,
    excludeIds,
  };
}
const portraitSmoother = new PortraitSmoother(config);
const localMasker = new LocalMasker(config);
const precisePreviews = new PrecisePreviewRenderer({
  ...config, colorLayer, portraitSmoother, localMasker,
  toneP99For: (_catalog, item, metadata, recipe) => toneP99For(item.id, recipe, metadata),
});
// Gallery thumbnails with the edit applied (crop, rotation, colour), made in
// the background from the 精準預覽 render after each save.
const editedThumbs = new EditedThumbs({
  cacheRoot: config.cacheRoot,
  render: async (mediaId) => {
    const item = catalog.get(mediaId);
    if (!item || item.mediaType !== 'raw') throw new Error('not an editable RAW');
    const inspection = await inspectItem(item);
    const recipe = await recipeForItem(item, inspection);
    if (!recipe.isEdited) throw new Error('no edit to show');
    const preview = await precisePreviews.render(catalog, item, effectiveLensRecipe(recipe, inspection.lensProfile), inspection.metadata);
    scheduleJpegCachePrune(preview);
    return { path: preview, revision: recipe.revision };
  },
  log: (message) => console.warn(message),
});
const exportJobs = new ExportJobStore(path.join(config.dataRoot, 'jobs.sqlite'));
exportJobs.migratePhotoIds(mediaIdMigrations);
const exporter = new RawTherapeeExporter({ ...config, catalog, colorLayer, portraitSmoother, localMasker });
const exportWorker = new ExportWorker(exportJobs, (job, store) => exporter.process(job, store));
const iphoneExportJobs = new IphoneExportJobStore(path.join(config.dataRoot, 'iphone-export-jobs.sqlite'));
const iphoneExporter = new IphonePhotoExporter({ ...config, catalog, colorLayer, portraitSmoother, localMasker });
const shares = new ShareStore(path.join(config.dataRoot, 'shares.sqlite'));
const shareImages = new ShareImageCache(path.join(config.cacheRoot, 'share-cache'));
const iphoneExportWorker = new ExportWorker(
  iphoneExportJobs,
  (job, store) => iphoneExporter.process(job, store),
);
const portabilityJobs = new PortabilityJobStore(path.join(config.dataRoot, 'portability-jobs.sqlite'));
const portabilityBuilder = new PortabilityPackageBuilder({
  catalog,
  markers,
  outputRoot: config.outputRoot,
  reserveBytes: config.portabilityReserveBytes,
  recipeProvider: (asset) => asset.mediaType === 'raw' ? recipeForItem(asset) : null,
});
const portabilityWorker = new ExportWorker(
  portabilityJobs,
  (job, store) => portabilityBuilder.process(job, store),
);
const videoProxies = new VideoProxyManager({ cacheRoot: config.cacheRoot, ffmpegPath: config.ffmpegPath });
const videoExportJobs = new VideoExportJobStore(path.join(config.dataRoot, 'video-export-jobs.sqlite'));
const videoExporter = new VideoExporter({ catalog, outputRoot: config.outputRoot,
  ffmpegPath: config.ffmpegPath, ffprobePath: config.ffprobePath });
const videoExportWorker = new ExportWorker(videoExportJobs, (job, store) => videoExporter.process(job, store));
let exportCleanupTimer = null;
let libraryRecoveryTimer = null;
let volumeProbeTimer = null;
let scanPromise = null;
let similarityAnalysisTail = Promise.resolve();
const JPEG_CACHE_PRUNE_INTERVAL_MS = 60_000;

async function featureForSimilarity(mediaId) {
  const item = catalog.get(mediaId);
  if (!item || item.mediaType === 'video') throw new Error('Similarity source photo was not found');
  const preview = await ensurePreview(catalog, item, config.cacheRoot, 320);
  const identity = await previewIdentity(preview);
  const cached = similarityFeatures.get(mediaId, identity);
  if (cached) return cached;
  const feature = await extractSimilarityFeature(preview, { ffmpegPath: config.ffmpegPath });
  return similarityFeatures.save(mediaId, identity, feature);
}

function serializeSimilarityAnalysis(task) {
  const work = similarityAnalysisTail.then(task, task);
  similarityAnalysisTail = work.catch(() => {});
  return work;
}

function similarityCandidates(body) {
  const folder = String(body.folder ?? '');
  const mediaIds = body.mediaIds ?? null;
  if (!folder && !Array.isArray(mediaIds)) {
    throw new TypeError('folder or mediaIds is required');
  }
  if (Array.isArray(mediaIds) && (mediaIds.length < 1 || mediaIds.length > 10_000)) {
    throw new TypeError('mediaIds must contain between 1 and 10000 items');
  }
  const hidden = new Set(markers.quarantinedIds());
  const reference = Array.isArray(mediaIds) && mediaIds.length === 1
    ? catalog.get(mediaIds[0])
    : null;
  if (Array.isArray(mediaIds) && mediaIds.length === 1 && !reference) {
    throw new HttpError(404, 'Reference photo not found');
  }
  const referenceTime = Date.parse(reference?.capturedAt);
  const referenceWindow = Number.isFinite(referenceTime) && reference?.mediaType !== 'video';
  const page = referenceWindow
    ? catalog.list({
        folder: reference.folder,
        capturedFrom: new Date(referenceTime - 120_000).toISOString(),
        capturedTo: new Date(referenceTime + 120_001).toISOString(),
        excludeIds: [...hidden],
        limit: 10_000,
      })
    : catalog.list({
        folder,
        includeSubfolders: body.includeSubfolders === true,
        mediaIds,
        excludeIds: [...hidden],
        limit: 10_000,
      });
  let result = groupBurstCandidates(page.photos, {
    maximumGapSeconds: body.maximumGapSeconds ?? undefined,
    maximumSpanSeconds: body.maximumSpanSeconds ?? undefined,
  });
  if (reference) result = limitGroupsToReference(result, reference.id);
  return { folder, mediaIds, reference, page, result };
}

function publicSimilarityResult(body, candidates, result) {
  const { folder, mediaIds, reference, page } = candidates;
  return {
    ...result,
    scope: reference ? {
      type: 'reference', mediaId: reference.id, folder: reference.folder,
    } : mediaIds ? { type: 'selection', requested: mediaIds.length } : {
      type: 'folder', folder, includeSubfolders: body.includeSubfolders === true,
    },
    sourceAssetCount: page.photos.length,
    truncated: page.hasMore,
    notice: body.visual === true
      ? '代理圖相似群組只供建議，不會自動刪除、隔離或修改旗標；最佳張評分尚待下一階段。'
      : '候選群組不會自動刪除、隔離或修改旗標；傳入 visual=true 可執行代理圖相似度，最佳張評分尚待下一階段。',
  };
}

async function analyzeSimilarity(body, controls = null) {
  const candidates = similarityCandidates(body);
  let { result } = candidates;
  if (body.visual === true && result.groups.length > 0) {
    const refined = await serializeSimilarityAnalysis(async () => {
      const captures = [...new Map(result.groups.flatMap((group) => group.captures)
        .map((capture) => [capture.primaryMediaId, capture])).values()];
      controls?.setPlan(captures.length);
      const features = new Map();
      for (let index = 0; index < captures.length; index += 1) {
        if (controls?.directive()) return null;
        const capture = captures[index];
        features.set(capture.primaryMediaId, await featureForSimilarity(capture.primaryMediaId));
        controls?.setProgress(index + 1, capture.primaryMediaId);
      }
      if (controls?.directive()) return null;
      return refineGroupsByVisualSimilarity(result, features, {
        maximumHammingDistance: body.maximumHammingDistance ?? undefined,
      });
    });
    if (!refined) return null;
    result = refined;
    if (candidates.reference) result = limitGroupsToReference(result, candidates.reference.id);
  } else {
    controls?.setPlan(0);
  }
  return publicSimilarityResult(body, candidates, result);
}

const similarityWorker = new SimilarityAnalysisWorker(
  similarityJobs,
  async (job, controls) => {
    try {
      return await analyzeSimilarity(job.request, controls);
    } catch (error) {
      if (!(await allSourcesOnline())) {
        const retryable = error instanceof Error ? error : new Error(messageFor(error));
        retryable.retryable = true;
        throw retryable;
      }
      throw error;
    }
  },
);

// Auto-pick background analysis (stage 1). Rebuildable data, not in backups.
const autoPickStore = new AutoPickStore(path.join(config.dataRoot, 'auto-pick.sqlite'));
const autoPickGray = ffmpegGray(config.ffmpegPath);
const autoPickRgb = ffmpegRgb(config.ffmpegPath);
const autoPick = new AutoPickAnalyzer({
  store: autoPickStore,
  catalog,
  excludedIds: () => markers.quarantinedIds(),
  pauseMs: 250,
  analyzeMedia: async (item) => {
    try {
      return await withAnalysisImage(catalog, item, config.cacheRoot, (imagePath) => analyzeImage(imagePath, {
        detect: (file, maskPath, eyesImagePath = null) => portraitSmoother.runDetector(file, {
          personMaskPath: maskPath, eyesImagePath,
        }),
        eyesImage: (task) => withEyeImage(catalog, item, config.cacheRoot, task),
        gray: autoPickGray,
        rgb: autoPickRgb,
        workRoot: path.join(config.cacheRoot, 'auto-pick-work'),
      }));
    } catch (error) {
      const source = await sourceStatusFor(item);
      if (!source.online) error.retryable = true;
      throw error;
    }
  },
  // Background / clothing colours for photos analysed before they existed;
  // no Vision run, only a 64px colour proxy.
  analyzeColor: async (item, analysis) => {
    try {
      return await withAnalysisImage(catalog, item, config.cacheRoot, async (imagePath) => {
        const [width, height] = colorProxySize(analysis?.width, analysis?.height);
        return colorSignature(await autoPickRgb(imagePath, width, height), width, height, analysis);
      });
    } catch (error) {
      const source = await sourceStatusFor(item);
      if (!source.online) error.retryable = true;
      throw error;
    }
  },
  // Yield to every user-started job and to library scans.
  canRun: async () => {
    if (scanPromise || exportWorker.running || iphoneExportWorker.running || portabilityWorker.running
      || videoExportWorker.running || similarityWorker.running) return false;
    return (await libraryStatus(config.libraryRoot)).online;
  },
});
let autoPickTimer = null;
let autoPickRescanTimer = null;

function autoPickScope(url) {
  const folders = url.searchParams.getAll('folders').filter(Boolean);
  const folder = url.searchParams.get('folder') ?? '';
  if (!folder && !folders.length) throw new TypeError('請先選擇資料夾');
  const page = catalog.list({
    folder, folders, includeSubfolders: url.searchParams.get('subfolders') === '1',
    excludeIds: markers.quarantinedIds(), limit: 10_000,
  });
  return { photos: page.photos, truncated: page.hasMore };
}

function autoPickStatus() {
  const counts = autoPickStore.count();
  const photos = catalog.countPhotoCaptures();
  return {
    enabled: autoPickStore.enabled,
    running: autoPick.running,
    analyzed: counts.analyzed,
    failed: counts.failed,
    colorPending: counts.colorPending,
    eyesPending: counts.eyesPending,
    libraryPhotos: photos,
    libraryPassDone: autoPick.libraryDone,
    current: autoPick.current,
    lastError: autoPick.lastError,
  };
}

async function kickSimilarityWorkerIfOnline() {
  const source = await libraryStatus(config.libraryRoot);
  if (source.online) similarityWorker.kick();
}

function mediaCacheDirectories() {
  return [
    path.join(config.cacheRoot, 'previews'), precisePreviews.outputRoot,
    precisePreviews.lookBaseRoot, precisePreviews.detailRoot,
  ];
}

function createCachePruneScheduler(prune, label) {
  let work = null;
  let timer = null;
  let lastRunAt = 0;
  let pendingKeepPath = null;

  const schedule = (keepPath) => {
    pendingKeepPath = keepPath ?? pendingKeepPath;
    if (work || timer) return;
    const delay = Math.max(0, JPEG_CACHE_PRUNE_INTERVAL_MS - (Date.now() - lastRunAt));
    const run = () => {
      timer = null;
      const keep = pendingKeepPath;
      pendingKeepPath = null;
      lastRunAt = Date.now();
      work = prune(keep)
        .catch((error) => console.error(`${label} cache cleanup failed:`, messageFor(error)))
        .finally(() => {
          work = null;
          // A burst may create more files while the previous directory walk is
          // running. Guarantee one trailing cleanup without delaying responses.
          if (pendingKeepPath) schedule(pendingKeepPath);
        });
    };
    if (delay === 0) run();
    else {
      timer = setTimeout(run, delay);
      timer.unref?.();
    }
  };
  return schedule;
}

const scheduleJpegCachePrune = createCachePruneScheduler(
  (keepPath) => pruneJpegCaches(mediaCacheDirectories(), preferences.get().cacheMaxMb * MIB, keepPath),
  'JPEG',
);
const scheduleVideoCachePrune = createCachePruneScheduler(
  (keepPath) => pruneVideoCache(videoProxies.outputRoot, preferences.get().videoCacheMaxMb * MIB, keepPath),
  'Video',
);

function publicJob(job) {
  if (!job) return null;
  const { command, ...safeJob } = job;
  return {
    ...safeJob,
    downloadUrl: job.status === 'completed' ? `/api/exports/${job.id}/file` : null,
  };
}

function publicPortabilityJob(job) {
  if (!job) return null;
  return {
    ...job,
    downloadUrl: job.status === 'completed' ? `/api/portability/packages/${job.id}/file` : null,
  };
}

function publicVideoExportJob(job) {
  if (!job) return null;
  const { command, ...safe } = job;
  return {
    ...safe,
    downloadUrl: job.status === 'completed' ? `/api/video-exports/${job.id}/file` : null,
    manifestUrl: job.status === 'completed' ? `/api/video-exports/${job.id}/manifest` : null,
  };
}

function publicIphoneExportJob(job) {
  if (!job) return null;
  const { command, recipe, sourceIdentity, contentKey, ...safe } = job;
  return {
    ...safe,
    downloadUrl: job.status === 'completed' ? `/api/iphone-exports/${job.id}/file` : null,
    manifestUrl: job.status === 'completed' ? `/api/iphone-exports/${job.id}/manifest` : null,
  };
}

async function cleanupExpiredVideoExports() {
  for (const job of videoExportJobs.expired()) {
    try { await videoExporter.cleanup(job, videoExportJobs); } catch (error) {
      console.error(`Video export cleanup skipped for ${job.id}: ${error.message}`);
    }
  }
}

async function cleanupExpiredIphoneExports() {
  for (const job of iphoneExportJobs.expired()) {
    try { await iphoneExporter.cleanup(job, iphoneExportJobs); } catch (error) {
      console.error(`iPhone export cleanup skipped for ${job.id}: ${error.message}`);
    }
  }
}

async function cleanupExpiredExports() {
  await Promise.all([cleanupExpiredVideoExports(), cleanupExpiredIphoneExports()]);
}

async function inspectItem(item) {
  const metadata = await readMetadata(catalog, item);
  const lensProfile = await lensProfiles.match(metadata);
  return { metadata, lensProfile };
}

// Unedited RAW files start from what the camera was set to: its Creative Look
// becomes the profile (falling back to DEFAULT_RECIPE when unknown) and exact
// lens corrections are enabled.
function automaticDefaults(recipe, item, inspection) {
  const eligible = Boolean(item.raw) && supportsCameraProfile(inspection.metadata.Model);
  const profile = eligible ? asShotProfile(inspection.metadata) : null;
  return applyAutomaticLensDefaults(profile ? { ...recipe, profile } : recipe, {
    eligible,
    lensProfile: inspection.lensProfile,
  });
}

async function recipeForItem(item, inspection = null) {
  const recipe = recipes.get(item.id);
  if (recipe.revision !== 0 || !item.raw) return recipe;
  return automaticDefaults(recipe, item, inspection ?? await inspectItem(item));
}

async function enqueueIphoneExportFor(item) {
  const sourceStat = await stat(catalog.sourcePath(item), { bigint: true });
  const annotatedLocation = locations.getMany([item.id]).get(item.id) ?? null;
  const approvedLocation = annotatedLocation
    ? { ...annotatedLocation, source: 'lr-film-approved' }
    : item.sourceGps ? { ...item.sourceGps, name: '來源 EXIF GPS', source: 'source-exif' } : null;
  let recipe = null;
  if (item.mediaType === 'raw') {
    const inspection = await inspectItem(item);
    recipe = effectiveLensRecipe(await recipeForItem(item, inspection), inspection.lensProfile);
  }
  return iphoneExportJobs.enqueue({
    mediaId: item.id, mediaName: item.name, folder: item.folder,
    sourceFormat: item.format,
    sourceIdentity: sourceIdentityFor(sourceStat),
    recipe, location: approvedLocation,
    captureOffsetSeconds: item.captureOffsetSeconds,
  });
}

// 分享相簿：已編修的照片用「存到 iPhone」同一份算圖（完成後另存一份去除
// metadata 的 2048px 副本，算圖被清掉也不受影響）；其餘用 1600px 相機預覽。
async function resolveShareImage(share, entry) {
  const item = catalog.get(entry.mediaId);
  if (!item || item.mediaType === 'video') return { state: 'missing' };
  if (entry.exportJobId) {
    const job = iphoneExportJobs.get(entry.exportJobId);
    const rendered = { path: job ? iphoneExporter.outputPath(job) : '', resize: true, key: `iphone:${entry.exportJobId}` };
    if (await shareImages.has(rendered) || job?.status === 'completed') return { state: 'ready', source: rendered };
    if (job?.status === 'queued' || job?.status === 'running') return { state: 'pending' };
  }
  return { state: 'ready', source: { path: await ensurePreview(catalog, item, config.cacheRoot, 1600), resize: false } };
}

// Keep the shared copies of finished renders before export cleanup removes them.
async function warmShareImages() {
  for (const share of shares.list()) {
    if (share.state !== 'active') continue;
    for (const entry of share.items) {
      if (!entry.exportJobId) continue;
      try {
        const resolved = await resolveShareImage(share, entry);
        if (resolved.state === 'ready' && resolved.source.key) await shareImages.ensure(resolved.source);
      } catch (error) {
        console.error(`Share warm-up skipped ${share.id}#${entry.position}: ${messageFor(error)}`);
      }
    }
  }
}

function publicShare(share) {
  const url = config.shareBaseUrl ? `${config.shareBaseUrl}/s/${share.token}` : null;
  return {
    id: share.id, title: share.title, state: share.state, url: share.state === 'active' ? url : null,
    createdAt: share.createdAt, expiresAt: share.expiresAt, revokedAt: share.revokedAt, count: share.items.length,
  };
}

async function automaticDefaultForItem(item) {
  const inspection = await inspectItem(item);
  return automaticDefaults({
    photoId: item.id,
    revision: 0,
    updatedAt: null,
    ...DEFAULT_RECIPE,
  }, item, inspection);
}

async function reconcileCatalogEditStates() {
  for (const state of recipes.latestEditStates()) {
    const item = catalog.get(state.photoId);
    if (!item?.raw) continue;
    try {
      const defaultRecipe = await automaticDefaultForItem(item);
      catalog.setEditState(item.id, recipes.reconcileEditState(item.id, defaultRecipe));
    } catch (error) {
      console.error(`Edit state reconciliation skipped for ${state.photoId}: ${messageFor(error)}`);
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function saveRecipeForItem(item, input, expectedRevision) {
  const defaultRecipe = await automaticDefaultForItem(item);
  const recipe = recipes.save(item.id, input, expectedRevision, { defaultRecipe });
  catalog.setEditState(item.id, { isEdited: recipe.isEdited, updatedAt: recipe.updatedAt });
  if (recipe.isEdited) editedThumbs.request(item.id, recipe.revision);
  return recipe;
}

async function rollbackRecipeForItem(item, targetRevision, expectedRevision) {
  const defaultRecipe = await automaticDefaultForItem(item);
  const recipe = Number(targetRevision) === 0
    ? recipes.save(item.id, defaultRecipe, expectedRevision, { defaultRecipe })
    : recipes.rollback(item.id, targetRevision, expectedRevision, { defaultRecipe });
  catalog.setEditState(item.id, { isEdited: recipe.isEdited, updatedAt: recipe.updatedAt });
  if (recipe.isEdited) editedThumbs.request(item.id, recipe.revision);
  return recipe;
}

const securityHeaders = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
};

function json(response, statusCode, body) {
  response.writeHead(statusCode, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

function downloadText(response, contentType, filename, body) {
  const payload = Buffer.from(body, 'utf8');
  response.writeHead(200, {
    ...securityHeaders,
    'Content-Type': `${contentType}; charset=utf-8`,
    'Content-Length': payload.length,
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
  });
  response.end(payload);
}

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

async function readJson(request, maximumBytes = 16 * 1024) {
  if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'Content-Type must be application/json');
  }
  const declaredLength = Number(request.headers['content-length'] ?? 0);
  if (declaredLength > maximumBytes) throw new HttpError(413, 'Request body is too large');

  const chunks = [];
  let receivedBytes = 0;
  for await (const chunk of request) {
    receivedBytes += chunk.length;
    if (receivedBytes > maximumBytes) {
      request.resume();
      throw new HttpError(413, 'Request body is too large');
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Request body must contain valid JSON');
  }
}

function startBackgroundScan({ restart = false } = {}) {
  if (scanPromise) return false;
  scanPromise = (async () => {
    let state = await catalog.scanBatch({ restart });
    while (!state.complete) {
      if (state.removalHold) return;
      await new Promise((resolve) => setImmediate(resolve));
      state = await catalog.scanBatch();
    }
    while (catalog.state.metadataPending > 0) {
      const pending = catalog.pendingMetadata(100);
      if (pending.length === 0) break;
      await indexMetadataBatch(catalog, pending, { ffprobePath: config.ffprobePath });
      await new Promise((resolve) => setImmediate(resolve));
    }
    await reconcileCatalogEditStates();
    // Re-added files come back without their correction; put it back.
    catalog.syncCaptureOffsets(timeCorrections.all());
    similarityWorker.kick();
  })()
    .catch((error) => console.error(`Catalog scan paused: ${messageFor(error)}`))
    .finally(() => { scanPromise = null; });
  return true;
}

async function resumeScanAfterReconnect() {
  if (scanPromise) return;
  const state = catalog.state;
  if (state.complete && !state.error) {
    // An extra source that was offline during the last scan is indexed as
    // soon as it can be read again.
    if (!state.offlineSources.length) return;
    const statuses = await Promise.all(state.offlineSources.map((label) => (
      libraryStatus(catalog.extraSourceByLabel.get(label).root))));
    if (statuses.some((status) => status.online) && (await libraryStatus(config.libraryRoot)).online) {
      startBackgroundScan({ restart: true });
    }
    return;
  }
  const source = await libraryStatus(config.libraryRoot);
  if (!source.online) return;
  const hold = state.removalHold;
  if (!hold) {
    startBackgroundScan();
    return;
  }
  // An empty mount point is cheap to rescan and usually means SMB has not
  // reconnected yet; a partial-looking tree is retried far less often.
  const retryMs = hold.seen === 0 ? 60_000 : 30 * 60_000;
  if (Date.now() - Date.parse(hold.heldAt) >= retryMs) startBackgroundScan({ restart: true });
}

async function serveStatic(requestPath, response) {
  const requested = requestPath === '/' ? '/index.html' : requestPath;
  const filePath = path.resolve(publicRoot, `.${requested}`);
  if (!isInside(publicRoot, filePath)) return false;
  if ((config.appName !== 'LR film' || config.hubUrl) && (requested === '/index.html' || requested === '/manifest.webmanifest')) {
    try {
      const body = Buffer.from(brandedStatic(requested, await readFile(filePath, 'utf8'), config.appName, config.hubUrl), 'utf8');
      response.writeHead(200, {
        ...securityHeaders,
        'Content-Type': requested === '/index.html' ? 'text/html; charset=utf-8' : 'application/manifest+json; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      response.end(body);
      return true;
    } catch {
      return false;
    }
  }

  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) return false;
    const extension = path.extname(filePath);
    const types = {
      '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8', '.json': 'application/manifest+json; charset=utf-8',
      '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json; charset=utf-8',
    };
    response.writeHead(200, {
      ...securityHeaders,
      'Content-Type': types[extension] ?? 'application/octet-stream',
      'Cache-Control': extension === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    createReadStream(filePath).pipe(response);
    return true;
  } catch {
    return false;
  }
}

const passwordStore = new PasswordStore(config.dataRoot);
const loginLimiter = new FailureLimiter();
// Reachable before login: the login form, its stylesheet, and PWA plumbing.
const APP_ICONS = ['/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-192.png', '/icons/icon-maskable-512.png', '/icons/apple-touch-icon.png', '/icons/favicon-64.png', '/icons/icon.svg'];
const PUBLIC_PATHS = new Set(['/login', '/login.css', '/manifest.webmanifest', '/sw.js', '/video-placeholder.svg', ...APP_ICONS]);

async function readForm(request, maximumBytes = 4 * 1024) {
  const chunks = [];
  let receivedBytes = 0;
  for await (const chunk of request) {
    receivedBytes += chunk.length;
    if (receivedBytes > maximumBytes) throw new HttpError(413, 'Request body is too large');
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

function sendLoginPage(response, statusCode, options) {
  response.writeHead(statusCode, { ...securityHeaders, 'Content-Type': 'text/html; charset=utf-8' });
  response.end(loginPage(options));
}

async function handleLogin(request, response) {
  const record = await passwordStore.load();
  const form = await readForm(request);
  const password = form.get('password') ?? '';
  const wait = loginLimiter.retryAfterMs();
  if (wait > 0) {
    return sendLoginPage(response, 429, { setup: !record, message: `嘗試次數過多，請 ${Math.ceil(wait / 1000)} 秒後再試` });
  }
  if (!record) {
    const problem = validatePassword(password) ?? (password !== (form.get('confirm') ?? '') ? '兩次輸入的密碼不同' : null);
    if (problem) return sendLoginPage(response, 400, { setup: true, message: problem });
    const created = await passwordStore.set(password);
    response.writeHead(303, { ...securityHeaders, Location: '/', 'Set-Cookie': sessionCookie(createSessionToken(created)) });
    return response.end();
  }
  if (!(await verifyPassword(password, record))) {
    loginLimiter.fail();
    return sendLoginPage(response, 401, { message: '密碼不正確' });
  }
  loginLimiter.succeed();
  response.writeHead(303, { ...securityHeaders, Location: '/', 'Set-Cookie': sessionCookie(createSessionToken(record)) });
  return response.end();
}

// Returns true when the request was answered (login page, 401, or login POST).
async function passwordGate(request, response, url) {
  if (request.method === 'POST' && url.pathname === '/login') {
    await handleLogin(request, response);
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/logout') {
    response.writeHead(303, { ...securityHeaders, Location: '/', 'Set-Cookie': sessionCookie('', { maxAgeSeconds: 0 }) });
    response.end();
    return true;
  }
  const record = await passwordStore.load();
  if (record && verifySessionToken(readCookie(request.headers.cookie, SESSION_COOKIE), record)) return false;
  if (request.method === 'GET' && PUBLIC_PATHS.has(url.pathname) && url.pathname !== '/login') return false;
  if (url.pathname.startsWith('/api/')) {
    json(response, 401, { error: '請先輸入密碼', code: 'login-required' });
    return true;
  }
  if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/login' || url.pathname.endsWith('.html'))) {
    sendLoginPage(response, 200, { setup: !record });
    return true;
  }
  json(response, 401, { error: '請先輸入密碼', code: 'login-required' });
  return true;
}

async function handle(request, response) {
  const url = new URL(request.url, `http://${request.headers.host ?? 'localhost'}`);
  const access = authorizeRequest(request, config);
  if (!access.allowed) {
    return json(response, access.statusCode, { error: access.message });
  }
  // The remote entry always needs the password; the Mac's own 127.0.0.1
  // maintenance entry stays open like before.
  if (access.mode === 'tailscale-serve' && config.passwordGate && await passwordGate(request, response, url)) return;

  if (request.method === 'GET' && url.pathname === '/api/health') {
    const state = catalog.state;
    return json(response, 200, {
      service: 'LR film',
      ...(await libraryStatus(config.libraryRoot)),
      extraSources: await extraSourceStatuses(),
      lastScan: state.lastScan,
      count: state.count,
      scan: { ...state, running: Boolean(scanPromise) },
      workers: {
        rawExport: exportWorker.running,
        iphoneExport: iphoneExportWorker.running,
        portability: portabilityWorker.running,
        videoExport: videoExportWorker.running,
        similarity: similarityWorker.running,
        autoPick: autoPick.running,
      },
      access: { mode: access.mode, authenticated: access.authenticated, passwordGate: config.passwordGate },
      recovery: { libraryReconnectCheckSeconds: 60 },
      backup: await withTimeout(appDataBackupHealth(config.dataRoot, { configured: Boolean(config.backupRoot) }), 2500, '備份狀態')
        .catch((error) => ({ configured: Boolean(config.backupRoot), state: 'unknown', error: error.message })),
      volumes: volumeProbe.snapshot(),
    });
  }

  if (request.method === 'POST' && url.pathname === '/api/scan/confirm-removals') {
    const body = await readJson(request);
    if (scanPromise) throw new HttpError(409, '索引仍在掃描中');
    if (!catalog.confirmHeldRemovals(String(body?.generation ?? ''))) {
      throw new HttpError(409, '沒有待確認的索引移除，或掃描已更新');
    }
    return json(response, 200, { scan: { ...catalog.state, running: false } });
  }

  if (request.method === 'POST' && url.pathname === '/api/scan') {
    const started = startBackgroundScan({ restart: true });
    return json(response, started ? 202 : 200, {
      started,
      scan: { ...catalog.state, running: Boolean(scanPromise) },
    });
  }

  if (url.pathname === '/api/smart-collections') {
    if (request.method === 'GET') return json(response, 200, { collections: smartCollections.list() });
    if (request.method === 'POST') {
      try {
        const collection = smartCollections.create(await readJson(request));
        return json(response, 201, { collection });
      } catch (error) {
        if (error instanceof TypeError) return json(response, 400, { error: error.message });
        throw error;
      }
    }
  }
  if (url.pathname === '/api/auto-pick/status') {
    if (request.method === 'GET') return json(response, 200, autoPickStatus());
    if (request.method === 'PUT') {
      const body = await readJson(request);
      if (typeof body.enabled !== 'boolean') return json(response, 400, { error: 'enabled must be true or false' });
      autoPickStore.setEnabled(body.enabled);
      if (body.enabled) autoPick.rescan();
      return json(response, 200, autoPickStatus());
    }
  }
  if (url.pathname === '/api/auto-pick' && request.method === 'GET') {
    let scope;
    try {
      scope = autoPickScope(url);
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
    const captures = primaryCaptures(scope.photos);
    const ids = captures.map((photo) => photo.id);
    const stored = autoPickStore.getMany(ids);
    // Unanalysed photos of the folder the user is looking at go first.
    const queued = autoPickStore.enabled ? autoPick.prioritize(ids) : 0;
    const analyses = new Map([...stored].filter(([, row]) => row.analysis).map(([id, row]) => [id, row.analysis]));
    const items = captures.filter((photo) => analyses.has(photo.id)).map((photo) => ({
      mediaId: photo.id, name: photo.name, capturedAt: photo.capturedAt, analysis: analyses.get(photo.id),
    }));
    return json(response, 200, {
      captures: captures.length,
      analyzed: items.length,
      failed: [...stored.values()].filter((row) => row.error).length,
      queued,
      truncated: scope.truncated,
      items,
      bursts: autoPickBursts(captures, analyses),
      status: autoPickStatus(),
    });
  }

  const smartCollectionMatch = url.pathname.match(/^\/api\/smart-collections\/([a-f0-9]{16})$/u);
  if (smartCollectionMatch && request.method === 'PATCH') {
    try {
      const collection = smartCollections.update(smartCollectionMatch[1], await readJson(request));
      return collection
        ? json(response, 200, { collection })
        : json(response, 404, { error: 'Smart collection not found' });
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
  }
  if (smartCollectionMatch && request.method === 'DELETE') {
    return smartCollections.delete(smartCollectionMatch[1])
      ? json(response, 200, { deleted: true })
      : json(response, 404, { error: 'Smart collection not found' });
  }

  const checkpointMatch = url.pathname.match(/^\/api\/navigation-checkpoints\/([A-Za-z0-9_-]{8,128})$/u);
  if (checkpointMatch && request.method === 'GET') {
    const checkpoint = navigationCheckpoints.get(checkpointMatch[1]);
    return json(response, checkpoint ? 200 : 404, checkpoint
      ? { checkpoint }
      : { error: 'Navigation checkpoint not found' });
  }
  if (checkpointMatch && request.method === 'PUT') {
    try {
      const checkpoint = navigationCheckpoints.save(checkpointMatch[1], await readJson(request));
      return json(response, 200, { checkpoint });
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/photos') {
    let page;
    try {
      const filters = libraryFilters(url);
      page = filters.sort === 'rating'
        ? ratingSortedPage(filters, url.searchParams.get('offset') ?? 0, url.searchParams.get('limit') ?? 120)
        : catalog.list({
          ...filters,
          offset: url.searchParams.get('offset') ?? 0,
          limit: url.searchParams.get('limit') ?? 120,
        });
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
    const source = await libraryStatus(config.libraryRoot);
    const markerStates = markers.getMany(page.photos.map((photo) => photo.id));
    const locationStates = locations.getMany(page.photos.map((photo) => photo.id));
    return json(response, 200, {
      ...page,
      photos: page.photos.map((photo) => ({
        ...photo,
        marker: markerStates.get(photo.id),
        location: locationStates.get(photo.id) ?? null,
      })),
      source,
      scan: { ...catalog.state, running: Boolean(scanPromise) },
    });
  }

  const indexedPhotoMatch = url.pathname.match(/^\/api\/photos\/([A-Za-z0-9_-]+)$/u);
  if (request.method === 'GET' && indexedPhotoMatch) {
    const mediaId = indexedPhotoMatch[1];
    if (markers.quarantinedIds().includes(mediaId)) {
      return json(response, 404, { error: 'Photo not found; refresh the catalog first' });
    }
    const page = catalog.list({ mediaIds: [mediaId], limit: 1 });
    const photo = page.photos[0];
    if (!photo) return json(response, 404, { error: 'Photo not found; refresh the catalog first' });
    return json(response, 200, {
      photo: {
        ...photo,
        marker: markers.get(photo.id),
        location: locations.getMany([photo.id]).get(photo.id) ?? null,
      },
    });
  }

  // 隨機回憶: a few photos drawn from a whole folder (always with subfolders,
  // so a day split into one folder per camera is drawn as one shoot).
  // 工作中心: every kind of background work in one summary.
  if (request.method === 'GET' && url.pathname === '/api/activity') {
    const tally = (jobs) => ({
      running: jobs.filter((job) => job.status === 'running').length,
      queued: jobs.filter((job) => job.status === 'queued').length,
      failed: jobs.filter((job) => job.status === 'failed').length,
      current: jobs.find((job) => job.status === 'running')?.mediaName ?? jobs.find((job) => job.status === 'running')?.name ?? null,
    });
    const status = autoPickStatus();
    return json(response, 200, {
      autoPick: {
        running: status.running, enabled: status.enabled,
        pending: Math.max(0, status.libraryPhotos - status.analyzed) + status.colorPending + status.eyesPending,
        current: status.current?.name ?? null,
      },
      exports: tally(exportJobs.list(200)),
      iphone: tally(iphoneExportJobs.list(200)),
      videos: tally(videoExportJobs.list(100)),
      editedThumbs: { queued: editedThumbs.queue.size, running: Boolean(editedThumbs.running) },
      library: await libraryStatus(config.libraryRoot),
    });
  }

  // Which edited thumbnails are ready for the photos' current recipes.
  if (request.method === 'GET' && url.pathname === '/api/edited-thumbs') {
    let ids;
    try { ids = normalizeIdList(url.searchParams.get('ids') ?? '', 60); } catch (error) { return json(response, 400, { error: error.message }); }
    const ready = [];
    for (const id of ids) {
      const recipe = recipes.get(id);
      if (recipe.isEdited && await editedThumbs.ready(id, recipe.revision)) ready.push(id);
      else if (recipe.isEdited && catalog.get(id)?.mediaType === 'raw') editedThumbs.request(id, recipe.revision);
    }
    return json(response, 200, { ready });
  }

  // Face boxes for 隨機回憶 framing, from auto-pick's analysis: the box around
  // all faces found (top-left, 0–1 of the upright picture), or null.
  if (request.method === 'GET' && url.pathname === '/api/memory-faces') {
    let ids;
    try {
      ids = normalizeIdList(url.searchParams.get('ids') ?? '', 20);
    } catch (error) {
      return json(response, 400, { error: error.message });
    }
    const faces = {};
    for (const [id, row] of autoPickStore.getMany(ids)) faces[id] = faceFocus(row.analysis?.faces);
    return json(response, 200, { faces });
  }

  // Saved 隨機回憶 layouts: settings plus the finished JPEG pieces, kept on
  // the Mac for every device.
  if (url.pathname === '/api/memory-layouts') {
    try {
      if (request.method === 'GET') return json(response, 200, { layouts: memoryLayouts.list(url.searchParams.get('limit') ?? 60) });
      if (request.method === 'POST') {
        const body = await readJson(request, Math.ceil(MAX_LAYOUT_PIECES * MAX_PIECE_BYTES * 1.4) + 64 * 1024);
        const layout = await memoryLayouts.save(body);
        return json(response, 201, { layout });
      }
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
  }
  const memoryLayoutMatch = url.pathname.match(/^\/api\/memory-layouts\/([a-f0-9-]{36})(?:\/pieces\/([1-3]))?$/u);
  if (memoryLayoutMatch) {
    const [, layoutId, piece] = memoryLayoutMatch;
    if (piece && request.method === 'GET') {
      const bytes = await memoryLayouts.readPiece(layoutId, Number(piece) - 1).catch(() => null);
      if (!bytes) return json(response, 404, { error: '找不到這張排版圖' });
      response.writeHead(200, {
        ...securityHeaders,
        'Content-Type': 'image/jpeg',
        'Content-Length': bytes.length,
        // A saved layout never changes; a new save gets a new id.
        'Cache-Control': 'private, max-age=31536000, immutable',
      });
      return response.end(bytes);
    }
    if (!piece && request.method === 'GET') {
      const layout = memoryLayouts.get(layoutId);
      return layout ? json(response, 200, { layout }) : json(response, 404, { error: '找不到這個排版' });
    }
    if (!piece && request.method === 'DELETE') {
      return (await memoryLayouts.delete(layoutId)) ? json(response, 200, { deleted: layoutId }) : json(response, 404, { error: '找不到這個排版' });
    }
  }

  // 隨機回憶: a few photos drawn either from one random day of the whole
  // library (scope=library, the default) or from a folder with its subfolders
  // (a day split into one folder per camera is drawn as one shoot).
  if (request.method === 'GET' && url.pathname === '/api/random-picks') {
    try {
      const params = url.searchParams;
      const folder = params.get('folder') ?? '';
      const folders = params.getAll('folders').filter(Boolean);
      const library = params.get('scope') !== 'folder';
      if (!library && !folder && !folders.length) return json(response, 400, { error: '先選一個資料夾' });
      const count = normalizePickCount(params.get('count') ?? 4);
      const preference = params.get('prefer') ?? 'best';
      const keep = normalizeIdList(params.get('keep') ?? '');
      const pool = catalog.memoryCandidates(library
        ? { excludeIds: markers.quarantinedIds() }
        : { folder: folders.length ? '' : folder, folders, includeSubfolders: true, excludeIds: markers.quarantinedIds() });
      const states = markers.getMany(pool.map((item) => item.id));
      let candidates = [];
      for (const item of pool) {
        const state = states.get(item.id);
        if (state?.flag === 'reject') continue;
        candidates.push({ ...item, flag: state?.flag ?? 'none', rating: state?.rating ?? 0 });
      }
      let day = null;
      let days = null;
      if (library) {
        const avoidDays = (params.get('avoidDays') ?? '').split(',').filter((value) => /^\d{4}-\d{2}-\d{2}$/u.test(value)).slice(0, 20);
        ({ day, candidates, days } = pickRandomDay(candidates, { count, preference, keep, avoidDays }));
      }
      // Same outfit first (default): auto-pick's colour analysis groups the
      // shoot by clothing; one group is drawn from.
      let outfits = null;
      let outfitSize = null;
      if (params.get('outfit') !== '0' && candidates.length) {
        const analyses = new Map([...autoPickStore.getMany(candidates.map((item) => item.id))]
          .filter(([, row]) => row.analysis).map(([id, row]) => [id, row.analysis]));
        const usable = preference === 'edited' ? candidates.filter((item) => item.isEdited) : candidates;
        const narrowed = pickOutfit(usable, analyses, { count, keep });
        outfits = narrowed.outfits;
        if (narrowed.candidates !== usable) {
          candidates = narrowed.candidates;
          outfitSize = candidates.length;
        }
      }
      const result = pickRandomMemories(candidates, {
        count, preference, keep, exclude: normalizeIdList(params.get('exclude') ?? ''),
      });
      const edited = new Map(candidates.map((item) => [item.id, item.isEdited]));
      const markerStates = markers.getMany(result.ids);
      return json(response, 200, {
        photos: result.ids.map((id) => catalog.get(id)).filter(Boolean).map((photo) => ({
          ...photo, isEdited: Boolean(edited.get(photo.id)), marker: markerStates.get(photo.id),
        })),
        kept: result.kept,
        poolSize: result.poolSize,
        reused: result.reused,
        day,
        days,
        outfits,
        outfitSize,
      });
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/folders') {
    try {
      // ?scoped=1 counts each folder under the current non-folder filters.
      return json(response, 200, {
        folders: catalog.folders(url.searchParams.get('scoped') === '1' ? libraryFilters(url) : null),
      });
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/facets') {
    try {
      return json(response, 200, catalog.facets(libraryFilters(url)));
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/time-slices') {
    try {
      return json(response, 200, catalog.timeSlices(
        url.searchParams.get('folder') ?? '',
        url.searchParams.get('interval') ?? 60,
        { includeSubfolders: url.searchParams.get('subfolders') === '1' },
      ));
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
  }

  if (request.method === 'POST' && url.pathname === '/api/similar-groups') {
    try {
      return json(response, 200, await analyzeSimilarity(await readJson(request, 512 * 1024)));
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError) {
        return json(response, 400, { error: error.message });
      }
      throw error;
    }
  }

  if (url.pathname === '/api/similarity-jobs') {
    if (request.method === 'GET') {
      return json(response, 200, {
        jobs: similarityJobs.list(url.searchParams.get('limit') ?? 20),
        running: similarityWorker.running,
      });
    }
    if (request.method === 'POST') {
      try {
        const job = similarityJobs.enqueue(await readJson(request, 512 * 1024));
        await kickSimilarityWorkerIfOnline();
        return json(response, 202, { job: similarityJobs.get(job.id) });
      } catch (error) {
        if (error instanceof TypeError || error instanceof RangeError) {
          return json(response, 400, { error: error.message });
        }
        throw error;
      }
    }
  }

  const similarityJobMatch = url.pathname.match(
    /^\/api\/similarity-jobs\/([a-f0-9-]+)(?:\/(pause|resume|cancel|retry))?$/u,
  );
  if (similarityJobMatch) {
    const job = similarityJobs.get(similarityJobMatch[1]);
    if (!job) return json(response, 404, { error: 'Similarity job not found' });
    if (request.method === 'GET' && !similarityJobMatch[2]) {
      return json(response, 200, { job, running: similarityWorker.running });
    }
    if (request.method === 'POST' && similarityJobMatch[2]) {
      try {
        const action = similarityJobMatch[2];
        const updated = action === 'pause' ? similarityJobs.pause(job.id)
          : action === 'resume' ? similarityJobs.resume(job.id)
            : action === 'retry' ? similarityJobs.retry(job.id)
              : similarityJobs.cancel(job.id);
        if (action === 'resume' || action === 'retry') await kickSimilarityWorkerIfOnline();
        return json(response, 200, { job: updated });
      } catch (error) {
        if (error instanceof RangeError) return json(response, 409, { error: error.message });
        throw error;
      }
    }
  }

  if (url.pathname === '/api/time-corrections' || url.pathname === '/api/time-corrections/preview') {
    if (request.method === 'GET' && url.pathname === '/api/time-corrections') {
      return json(response, 200, { batches: timeCorrections.batches(url.searchParams.get('limit') ?? 10) });
    }
    if (request.method === 'POST') {
      try {
        const body = await readJson(request);
        const plan = planTimeCorrection(body, { catalog });
        const { mediaIds, ...summary } = plan;
        if (url.pathname.endsWith('/preview')) return json(response, 200, { plan: summary });
        if (Number(body.expectedCount) !== plan.count) {
          return json(response, 409, { error: '符合的照片數已變動，請重新預覽', plan: summary });
        }
        if (plan.count === 0) return json(response, 400, { error: '沒有可校正的照片' });
        const batch = timeCorrections.applyBatch({
          mediaIds,
          offsetSeconds: plan.offsetSeconds,
          cameraModel: plan.reference.cameraModel,
          scope: { mode: plan.scope, folder: plan.reference.folder },
          reference: {
            mediaId: plan.reference.id, name: plan.reference.name,
            cameraTime: plan.reference.cameraTime, referenceTime: plan.reference.referenceTime,
          },
        });
        catalog.setCaptureOffsets(mediaIds.map((id) => [id, plan.offsetSeconds]));
        return json(response, 200, { batch, plan: summary });
      } catch (error) {
        if (error instanceof TypeError) return json(response, 400, { error: error.message });
        if (error instanceof RangeError) return json(response, 404, { error: error.message });
        throw error;
      }
    }
  }

  const timeUndoMatch = url.pathname.match(/^\/api\/time-corrections\/([a-f0-9-]{36})\/undo$/);
  if (request.method === 'POST' && timeUndoMatch) {
    try {
      const result = timeCorrections.undo(timeUndoMatch[1]);
      const current = timeCorrections.getMany(result.restored);
      catalog.setCaptureOffsets(result.restored.map((id) => [id, current.get(id) ?? 0]));
      return json(response, 200, { batch: result.batch, restored: result.restored.length, kept: result.kept.length });
    } catch (error) {
      if (error instanceof RangeError) return json(response, /找不到/u.test(error.message) ? 404 : 409, { error: error.message });
      throw error;
    }
  }

  if (request.method === 'POST' && url.pathname === '/api/locations/batch') {
    try {
      const body = await readJson(request);
      if (!Array.isArray(body.mediaIds)) throw new TypeError('mediaIds must be an array');
      const assets = body.mediaIds.map((mediaId) => catalog.get(mediaId));
      if (assets.some((asset) => !asset)) return json(response, 404, { error: 'One or more media items were not found' });
      const protectedMediaIds = assets.filter((asset) => asset.sourceGps).map((asset) => asset.id);
      return json(response, 200, locations.applyBatch(body.mediaIds, body.location, {
        overwriteExisting: body.overwriteExisting === true,
        protectedMediaIds,
      }));
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
  }

  if (request.method === 'POST' && url.pathname === '/api/iphone-exports/batch') {
    try {
      const body = await readJson(request);
      const { accepted, skipped } = await planIphoneBatch(body.mediaIds, {
        getItem: (id) => catalog.get(id),
        isEdited: (item) => recipes.get(item.id).isEdited,
        includeUnedited: body.includeUnedited === true,
      });
      const jobs = [];
      for (const item of accepted) {
        try {
          jobs.push(publicIphoneExportJob(await enqueueIphoneExportFor(item)));
        } catch (error) {
          skipped.push({ mediaId: item.id, name: item.name, reason: 'error', message: `無法建立工作：${error.message}` });
        }
      }
      if (jobs.length) iphoneExportWorker.kick();
      return json(response, 202, { jobs, skipped, limit: IPHONE_BATCH_LIMIT });
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
  }

  if (url.pathname === '/api/shares') {
    if (request.method === 'GET') {
      return json(response, 200, {
        enabled: Boolean(config.sharePort && config.shareBaseUrl), shares: shares.list().map(publicShare),
      });
    }
    if (request.method === 'POST') {
      if (!config.sharePort || !config.shareBaseUrl) return json(response, 503, { error: '分享服務尚未設定' });
      try {
        const { days, ids, title } = normalizeShareRequest(await readJson(request));
        const items = [];
        const skipped = [];
        for (const id of ids) {
          const item = catalog.get(id);
          if (!item || item.mediaType === 'video') {
            skipped.push({ mediaId: id, name: item?.name ?? '', reason: item ? '影片不能分享' : '找不到照片' });
            continue;
          }
          let exportJobId = null;
          if (item.mediaType === 'raw' && recipes.get(item.id).isEdited) {
            try {
              exportJobId = (await enqueueIphoneExportFor(item)).id;
            } catch (error) {
              skipped.push({ mediaId: id, name: item.name, reason: `無法算圖，改用相機預覽：${messageFor(error)}` });
            }
          }
          items.push({ mediaId: item.id, name: item.name, exportJobId });
        }
        if (!items.length) return json(response, 400, { error: '選取的項目都不能分享', skipped });
        const share = shares.create({ title, days, items });
        if (items.some((item) => item.exportJobId)) iphoneExportWorker.kick();
        return json(response, 201, { share: publicShare(share), skipped });
      } catch (error) {
        if (error instanceof TypeError) return json(response, 400, { error: error.message });
        throw error;
      }
    }
  }

  const shareRevokeMatch = url.pathname.match(/^\/api\/shares\/([a-f0-9-]{36})\/revoke$/u);
  if (request.method === 'POST' && shareRevokeMatch) {
    const share = shares.revoke(shareRevokeMatch[1]);
    if (!share) return json(response, 404, { error: '找不到這個分享' });
    return json(response, 200, { share: publicShare(share) });
  }

  if (url.pathname === '/api/iphone-exports') {
    if (request.method === 'GET') {
      if (url.searchParams.has('ids')) {
        let ids;
        try {
          ids = normalizeBatchIds(url.searchParams.get('ids').split(','));
        } catch (error) {
          return json(response, 400, { error: error.message });
        }
        return json(response, 200, {
          jobs: ids.map((id) => iphoneExportJobs.get(id)).filter(Boolean).map(publicIphoneExportJob),
          running: iphoneExportWorker.running,
        });
      }
      return json(response, 200, {
        jobs: iphoneExportJobs.list(url.searchParams.get('limit') ?? 50).map(publicIphoneExportJob),
        running: iphoneExportWorker.running,
      });
    }
    if (request.method === 'POST') {
      try {
        const body = await readJson(request);
        const item = catalog.get(body.mediaId);
        if (!item || item.mediaType === 'video') return json(response, 404, { error: 'Photo not found' });
        const job = await enqueueIphoneExportFor(item);
        iphoneExportWorker.kick();
        return json(response, 202, { job: publicIphoneExportJob(job) });
      } catch (error) {
        if (error instanceof TypeError) return json(response, 400, { error: error.message });
        throw error;
      }
    }
  }

  const iphoneExportAction = url.pathname.match(/^\/api\/iphone-exports\/([a-f0-9-]+)\/(retry|cancel)$/u);
  if (request.method === 'POST' && iphoneExportAction) {
    const job = iphoneExportJobs.get(iphoneExportAction[1]);
    if (!job) return json(response, 404, { error: 'iPhone export job not found' });
    try {
      const updated = iphoneExportAction[2] === 'retry'
        ? iphoneExportJobs.retry(job.id) : iphoneExportJobs.cancel(job.id);
      if (iphoneExportAction[2] === 'retry') iphoneExportWorker.kick();
      return json(response, 200, { job: publicIphoneExportJob(updated) });
    } catch (error) {
      if (error instanceof RangeError) return json(response, 409, {
        error: error.message, job: publicIphoneExportJob(iphoneExportJobs.get(job.id)),
      });
      throw error;
    }
  }

  // Several finished album JPEGs in one download (desktop browsers share or
  // block a run of separate downloads). Stored, not compressed: they are JPEGs.
  if (request.method === 'GET' && url.pathname === '/api/iphone-exports/archive') {
    let ids;
    try {
      ids = normalizeBatchIds((url.searchParams.get('ids') ?? '').split(',').filter(Boolean));
    } catch (error) {
      return json(response, 400, { error: error.message });
    }
    const files = [];
    for (const id of ids) {
      const job = iphoneExportJobs.get(id);
      if (job?.status !== 'completed') continue;
      const filePath = iphoneExporter.outputPath(job);
      try { if ((await stat(filePath)).isFile()) files.push(filePath); } catch { /* cleaned up meanwhile */ }
    }
    if (!files.length) return json(response, 404, { error: '沒有可下載的成品' });
    const folder = path.join(config.cacheRoot, 'archive-work', randomUUID());
    await mkdir(folder, { recursive: true });
    const used = new Set();
    for (const filePath of files) {
      const parsed = path.parse(path.basename(filePath));
      let name = parsed.base;
      for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${parsed.name}-${n}${parsed.ext}`;
      used.add(name.toLowerCase());
      await symlink(filePath, path.join(folder, name));
    }
    const stamp = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    response.writeHead(200, {
      ...securityHeaders,
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`LR-Film-${stamp}-${files.length}張.zip`)}`,
      'Cache-Control': 'no-store',
    });
    const zip = spawn('/usr/bin/zip', ['-0', '-q', '-r', '-', '.'], { cwd: folder, stdio: ['ignore', 'pipe', 'ignore'] });
    const cleanup = () => rm(folder, { recursive: true, force: true }).catch(() => {});
    zip.on('close', cleanup);
    zip.on('error', () => { cleanup(); response.destroy(); });
    request.on('close', () => { if (zip.exitCode === null) zip.kill(); });
    return zip.stdout.pipe(response);
  }

  const iphoneExportFile = url.pathname.match(/^\/api\/iphone-exports\/([a-f0-9-]+)\/(file|manifest)$/u);
  if (request.method === 'GET' && iphoneExportFile) {
    const job = iphoneExportJobs.get(iphoneExportFile[1]);
    if (!job || job.status !== 'completed') return json(response, job?.status === 'cleaned' ? 410 : 404, {
      error: job?.status === 'cleaned' ? 'iPhone export was cleaned and can be recreated' : 'Completed iPhone export not found',
    });
    const manifest = iphoneExportFile[2] === 'manifest';
    const filePath = manifest ? iphoneExporter.manifestPath(job) : iphoneExporter.outputPath(job);
    try {
      const details = await stat(filePath);
      response.writeHead(200, {
        ...securityHeaders,
        'Content-Type': manifest ? 'application/json; charset=utf-8' : 'image/jpeg',
        'Content-Length': details.size,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(filePath))}`,
        'Cache-Control': 'private, max-age=86400',
      });
      return createReadStream(filePath).pipe(response);
    } catch (error) {
      if (error.code === 'ENOENT') return json(response, 404, { error: 'iPhone export file not found' });
      throw error;
    }
  }

  if (url.pathname === '/api/video-exports') {
    if (request.method === 'GET') {
      return json(response, 200, { jobs: videoExportJobs.list(url.searchParams.get('limit') ?? 50).map(publicVideoExportJob), running: videoExportWorker.running });
    }
    if (request.method === 'POST') {
      try {
        const body = await readJson(request);
        const item = catalog.get(body.mediaId);
        if (!item || item.mediaType !== 'video') return json(response, 404, { error: 'Video not found' });
        const job = videoExportJobs.enqueue({ mediaId: item.id, mediaName: item.name, folder: item.folder, mode: body.mode });
        videoExportWorker.kick();
        return json(response, 202, { job: publicVideoExportJob(job) });
      } catch (error) {
        if (error instanceof TypeError) return json(response, 400, { error: error.message });
        throw error;
      }
    }
  }

  const videoExportAction = url.pathname.match(/^\/api\/video-exports\/([a-f0-9-]+)\/(retry|cancel)$/u);
  if (request.method === 'POST' && videoExportAction) {
    const job = videoExportJobs.get(videoExportAction[1]);
    if (!job) return json(response, 404, { error: 'Video export job not found' });
    try {
      const updated = videoExportAction[2] === 'retry' ? videoExportJobs.retry(job.id) : videoExportJobs.cancel(job.id);
      if (videoExportAction[2] === 'retry') videoExportWorker.kick();
      return json(response, 200, { job: publicVideoExportJob(updated) });
    } catch (error) {
      if (error instanceof RangeError) return json(response, 409, { error: error.message, job: publicVideoExportJob(videoExportJobs.get(job.id)) });
      throw error;
    }
  }

  const videoExportFile = url.pathname.match(/^\/api\/video-exports\/([a-f0-9-]+)\/(file|manifest)$/u);
  if (request.method === 'GET' && videoExportFile) {
    const job = videoExportJobs.get(videoExportFile[1]);
    if (!job || job.status !== 'completed') return json(response, job?.status === 'cleaned' ? 410 : 404, { error: job?.status === 'cleaned' ? 'Video export was cleaned and can be recreated' : 'Completed video export not found' });
    const manifest = videoExportFile[2] === 'manifest';
    const filePath = manifest ? videoExporter.manifestPath(job) : videoExporter.outputPath(job);
    try {
      const details = await stat(filePath);
      response.writeHead(200, {
        ...securityHeaders,
        'Content-Type': manifest ? 'application/json; charset=utf-8' : 'video/mp4',
        'Content-Length': details.size,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(filePath))}`,
        'Cache-Control': 'private, max-age=86400',
      });
      return createReadStream(filePath).pipe(response);
    } catch (error) {
      if (error.code === 'ENOENT') return json(response, 404, { error: 'Video export file not found' });
      throw error;
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/portability/manifest') {
    try {
      const folder = url.searchParams.get('folder') ?? '';
      const assets = catalog.assetsForFolder(folder);
      if (assets.length === 0) return json(response, 404, { error: 'Folder has no indexed media' });
      const mediaIds = assets.map((asset) => asset.id);
      const manifest = portabilityManifest({
        assets,
        markerStates: markers.getMany(mediaIds),
        rejectReviews: markers.getRejectReviews(mediaIds),
        scope: { type: 'folder', folder },
      });
      const filename = `lr-film-${path.basename(folder)}-manifest.json`;
      return downloadText(response, 'application/json', filename, `${JSON.stringify(manifest, null, 2)}\n`);
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
  }

  if (url.pathname === '/api/portability/packages') {
    if (request.method === 'GET') {
      return json(response, 200, {
        jobs: portabilityJobs.list(url.searchParams.get('limit') ?? 20).map(publicPortabilityJob),
        running: portabilityWorker.running,
      });
    }
    if (request.method === 'POST') {
      try {
        const body = await readJson(request);
        const assets = catalog.assetsForFolder(body.folder);
        if (assets.length === 0) return json(response, 404, { error: 'Folder has no indexed media' });
        const job = portabilityJobs.enqueue(body);
        portabilityWorker.kick();
        return json(response, 202, { job: publicPortabilityJob(job) });
      } catch (error) {
        if (error instanceof TypeError) return json(response, 400, { error: error.message });
        throw error;
      }
    }
  }

  const portabilityActionMatch = url.pathname.match(
    /^\/api\/portability\/packages\/([a-f0-9-]+)\/(retry|cancel)$/,
  );
  if (request.method === 'POST' && portabilityActionMatch) {
    const job = portabilityJobs.get(portabilityActionMatch[1]);
    if (!job) return json(response, 404, { error: 'Portability job not found' });
    try {
      const updated = portabilityActionMatch[2] === 'retry'
        ? portabilityJobs.retry(job.id)
        : portabilityJobs.cancel(job.id);
      if (portabilityActionMatch[2] === 'retry') portabilityWorker.kick();
      return json(response, 200, { job: publicPortabilityJob(updated) });
    } catch (error) {
      if (error instanceof RangeError) {
        return json(response, 409, { error: error.message, job: publicPortabilityJob(portabilityJobs.get(job.id)) });
      }
      throw error;
    }
  }

  const portabilityFileMatch = url.pathname.match(
    /^\/api\/portability\/packages\/([a-f0-9-]+)\/file$/,
  );
  if (request.method === 'GET' && portabilityFileMatch) {
    const job = portabilityJobs.get(portabilityFileMatch[1]);
    if (!job || job.status !== 'completed') {
      return json(response, 404, { error: 'Completed portability package not found' });
    }
    const output = portabilityBuilder.outputPath(job);
    try {
      const outputStat = await stat(output);
      if (!outputStat.isFile()) return json(response, 404, { error: 'Portability package file not found' });
      response.writeHead(200, {
        ...securityHeaders,
        'Content-Type': 'application/zip',
        'Content-Length': outputStat.size,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(job.outputName)}`,
        'Cache-Control': 'private, max-age=86400, immutable',
      });
      return createReadStream(output).pipe(response);
    } catch (error) {
      if (error.code === 'ENOENT') return json(response, 404, { error: 'Portability package file not found' });
      throw error;
    }
  }

  const previewMatch = url.pathname.match(/^\/api\/photos\/([A-Za-z0-9_-]+)\/preview$/);
  if (request.method === 'GET' && previewMatch) {
    const item = catalog.get(previewMatch[1]);
    if (!item) return json(response, 404, { error: 'Photo not found; refresh the catalog first' });
    // ?edit=…: a gallery thumbnail of an edited RAW shows the edit once its
    // render is ready; meanwhile the camera preview, not to be kept.
    let editPending = false;
    const thumbSize = Number(url.searchParams.get('size'));
    if (url.searchParams.has('edit') && item.mediaType === 'raw' && EDITED_THUMB_SIZES.includes(thumbSize)) {
      const recipe = recipes.get(item.id);
      if (recipe.isEdited) {
        const edited = await editedThumbs.file(item.id, recipe.revision, thumbSize).catch(() => null);
        if (edited) {
          response.writeHead(200, {
            ...securityHeaders, 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable',
          });
          return createReadStream(edited).pipe(response);
        }
        editedThumbs.request(item.id, recipe.revision);
        editPending = true;
      }
    }
    try {
      const preview = item.mediaType === 'video'
        ? await videoProxies.ensurePoster(catalog, item, url.searchParams.get('size') ?? '320')
        : await ensurePreview(catalog, item, config.cacheRoot, url.searchParams.get('size') ?? '320');
      if (item.mediaType === 'video') {
        scheduleVideoCachePrune(preview);
      } else {
        // Cache cleanup used to walk and stat every cached image for every
        // thumbnail request. A gallery can issue dozens of requests at once,
        // so coalesce that work and keep image delivery off the cleanup path.
        scheduleJpegCachePrune(preview);
      }
      response.writeHead(200, {
        ...securityHeaders,
        'Content-Type': 'image/jpeg',
        'Cache-Control': editPending ? 'no-store' : 'private, max-age=86400',
      });
      return createReadStream(preview).pipe(response);
    } catch (error) {
      return json(response, 500, { error: messageFor(error) });
    }
  }

  const videoProxyMatch = url.pathname.match(/^\/api\/videos\/([A-Za-z0-9_-]+)\/proxy$/u);
  if (request.method === 'GET' && videoProxyMatch) {
    const item = catalog.get(videoProxyMatch[1]);
    if (!item || item.mediaType !== 'video') return json(response, 404, { error: 'Video not found; refresh the catalog first' });
    try {
      const proxy = await videoProxies.ensureProxy(catalog, item);
      scheduleVideoCachePrune(proxy);
      const details = await stat(proxy);
      let range;
      try {
        range = parseByteRange(request.headers.range, details.size);
      } catch {
        response.writeHead(416, {
          ...securityHeaders,
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes */${details.size}`,
        });
        return response.end();
      }
      const headers = {
        ...securityHeaders,
        'Content-Type': 'video/mp4',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=86400',
      };
      if (range) {
        response.writeHead(206, {
          ...headers,
          'Content-Length': range.length,
          'Content-Range': `bytes ${range.start}-${range.end}/${details.size}`,
        });
        return createReadStream(proxy, { start: range.start, end: range.end }).pipe(response);
      }
      response.writeHead(200, { ...headers, 'Content-Length': details.size });
      return createReadStream(proxy).pipe(response);
    } catch (error) {
      return json(response, 503, { error: messageFor(error) });
    }
  }

  const metadataMatch = url.pathname.match(/^\/api\/photos\/([A-Za-z0-9_-]+)\/metadata$/);
  if (request.method === 'GET' && metadataMatch) {
    const item = catalog.get(metadataMatch[1]);
    if (!item) return json(response, 404, { error: 'Photo not found; refresh the catalog first' });
    try {
      const inspection = await inspectItem(item);
      catalog.recordCaptureMetadata(item.id, captureMetadataFor(inspection.metadata, item.mediaType));
      return json(response, 200, { ...inspection, asShotProfile: asShotProfile(inspection.metadata) });
    } catch (error) {
      return json(response, 500, { error: messageFor(error) });
    }
  }

  const markerMatch = url.pathname.match(/^\/api\/photos\/([A-Za-z0-9_-]+)\/markers$/);
  if (request.method === 'GET' && markerMatch) {
    const item = catalog.get(markerMatch[1]);
    if (!item) return json(response, 404, { error: 'Media item not found; refresh the catalog first' });
    return json(response, 200, {
      marker: markers.get(item.id),
      rejectReview: markers.rejectReview(item.id),
    });
  }

  const xmpMatch = url.pathname.match(/^\/api\/photos\/([A-Za-z0-9_-]+)\/xmp$/);
  if (request.method === 'GET' && xmpMatch) {
    const item = catalog.get(xmpMatch[1]);
    if (!item) return json(response, 404, { error: 'Media item not found; refresh the catalog first' });
    if (item.mediaType === 'video') {
      return json(response, 400, { error: 'Video markers are preserved in the JSON manifest, not a photo XMP sidecar' });
    }
    return downloadText(
      response,
      'application/rdf+xml',
      sidecarNameFor(item),
      markerXmp(item, markers.get(item.id), {
        recipe: item.mediaType === 'raw' ? await recipeForItem(item) : null,
      }),
    );
  }

  if (request.method === 'POST' && url.pathname === '/api/marker-operations') {
    try {
      const body = await readJson(request);
      const item = catalog.get(body.mediaId);
      if (!item) return json(response, 404, { error: 'Media item not found; refresh the catalog first' });
      return json(response, 201, markers.apply(body));
    } catch (error) {
      if (error instanceof MarkerConflictError) {
        return json(response, 409, { error: error.message, ...error.result });
      }
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/marker-conflicts') {
    const mediaId = url.searchParams.get('mediaId');
    if (mediaId && !catalog.get(mediaId)) return json(response, 404, { error: 'Media item not found' });
    return json(response, 200, { conflicts: markers.conflicts(mediaId) });
  }

  // LRC 星等／色標匯入 (D-103): read-only scan of XMP, then an explicit apply
  // that only fills empty fields; every route refuses while the switch is off.
  if (url.pathname.startsWith('/api/lrc-xmp')) {
    const enabled = preferences.get().lrcXmpImport === true;
    const status = async () => ({
      enabled,
      state: lrcXmp.state,
      progress: lrcXmp.progress,
      error: lrcXmp.error,
      scan: lrcXmp.scan ? {
        scanId: lrcXmp.scan.scanId, scannedAt: lrcXmp.scan.scannedAt, summary: lrcXmp.scan.summary, changes: lrcXmp.scan.changes.length,
        // 套用只接受 1 小時內的掃描；先告訴畫面，免得按了套用才失敗。
        expired: Date.now() - Date.parse(lrcXmp.scan.scannedAt) > MAX_SCAN_AGE_MS,
      } : null,
      lastImport: await latestImport(config.dataRoot),
    });
    if (request.method === 'GET' && url.pathname === '/api/lrc-xmp') return json(response, 200, await status());
    if (request.method !== 'POST') return json(response, 405, { error: 'Method not allowed' });
    if (!enabled) return json(response, 409, { error: '請先在設定打開「讀取 LRC 的 XMP 星等與色標」' });
    if (lrcXmp.state === 'scanning' || lrcXmp.state === 'applying') return json(response, 409, { error: '上一個動作還在進行中' });
    if (url.pathname === '/api/lrc-xmp/scan') {
      const candidates = catalog.xmpCandidates();
      Object.assign(lrcXmp, { state: 'scanning', progress: { done: 0, total: candidates.length }, error: null, scan: null });
      scanLrcXmp({
        candidates,
        resolve: (item) => catalog.sourcePath(item),
        current: (ids) => markers.getMany(ids),
        onProgress: (done, total) => { lrcXmp.progress = { done, total }; },
      }).then((scan) => {
        Object.assign(lrcXmp, { state: 'ready', scan });
      }).catch((error) => {
        Object.assign(lrcXmp, { state: 'idle', error: error.message });
      });
      return json(response, 202, await status());
    }
    try {
      const body = await readJson(request, 4 * 1024);
      if (url.pathname === '/api/lrc-xmp/apply') {
        if (lrcXmp.state !== 'ready' || !lrcXmp.scan || body.scanId !== lrcXmp.scan.scanId) {
          return json(response, 409, { error: '掃描結果已變動，請重新掃描' });
        }
        lrcXmp.state = 'applying';
        try {
          const result = await applyLrcImport({ scan: lrcXmp.scan, markers, dataRoot: config.dataRoot });
          Object.assign(lrcXmp, { state: 'idle', scan: null });
          return json(response, 200, { ...result, status: await status() });
        } catch (error) {
          lrcXmp.state = 'ready';
          throw error;
        }
      }
      if (url.pathname === '/api/lrc-xmp/undo') {
        const result = await undoLrcImport({ importId: body.importId, markers, dataRoot: config.dataRoot });
        Object.assign(lrcXmp, { scan: null, state: 'idle' });
        return json(response, 200, { ...result, status: await status() });
      }
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
    return json(response, 404, { error: 'Not found' });
  }

  // 偏好設定: the few server settings that may change at run time, plus a
  // read-only view of what the .lr-film-*.env file decides.
  if (url.pathname === '/api/preferences' && (request.method === 'GET' || request.method === 'PUT')) {
    if (request.method === 'PUT') {
      try {
        await preferences.update(await readJson(request, 16 * 1024));
      } catch (error) {
        if (error instanceof TypeError) return json(response, 400, { error: error.message });
        throw error;
      }
    }
    let profileFiles = new Set();
    try {
      profileFiles = new Set(await readdir(profileRoot));
    } catch { /* no camera profiles yet */ }
    const cameraProfiles = Object.entries(PROFILE_FILES).map(([model, looks]) => ({
      model,
      available: Object.entries(looks).filter(([, file]) => profileFiles.has(file)).map(([look]) => look),
      missing: Object.entries(looks).filter(([, file]) => !profileFiles.has(file)).map(([look]) => look),
    }));
    const quarantined = markers.listRejectReviews('quarantined');
    return json(response, 200, {
      editable: preferences.get(),
      appName: config.appName,
      version: packageVersion,
      sources: await Promise.all([
        { name: '主要照片資料夾', path: config.libraryRoot },
        ...config.extraSources.map((source) => ({ name: source.label, path: source.path })),
      ].map(async (source) => ({ ...source, online: (await libraryStatus(source.path)).online }))),
      folders: {
        data: config.dataRoot, cache: config.cacheRoot, output: config.outputRoot,
        backup: config.backupRoot ?? null, styleInbox: config.styleInboxRoot,
      },
      access: {
        port: config.port,
        tailscale: Boolean(config.tailscaleHostname),
        allowedLogins: config.tailscaleAllowedLogins?.length ?? 0,
        passwordGate: config.passwordGate,
        shareLinks: Boolean(config.sharePort && config.shareBaseUrl),
      },
      cameraProfiles,
      rejects: {
        quarantined: quarantined.length,
        eligible: markers.listRejectReviews('eligible').length,
      },
    });
  }

  // 待刪清單: names the quarantined rejects for scripts/trash-rejected.js. LR film
  // itself never moves or deletes an original.
  if (request.method === 'GET' && url.pathname === '/api/reject-review/trash-list') {
    try {
      const list = await buildTrashList({
        reviews: markers.listRejectReviews('quarantined'),
        resolve: (mediaId) => {
          const item = catalog.get(mediaId);
          return item?.relativePath ? { item, path: catalog.sourcePath(item) } : null;
        },
        roots: [{ name: 'library', path: config.libraryRoot }, ...config.extraSources.map((source) => ({ name: source.label, path: source.path }))],
        scope: url.searchParams.get('scope') ?? 'eligible',
        appName: config.appName,
      });
      const body = Buffer.from(`${JSON.stringify(list, null, 2)}\n`, 'utf8');
      const stamp = list.createdAt.slice(0, 10).replaceAll('-', '');
      response.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': body.length,
        'Content-Disposition': `attachment; filename="lr-film-trash-list-${stamp}.json"`,
        'Cache-Control': 'no-store',
      });
      return response.end(body);
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
  }

  if (request.method === 'GET' && url.pathname === '/api/reject-review') {
    try {
      const status = url.searchParams.get('status') || 'pending_review';
      return json(response, 200, { reviews: markers.listRejectReviews(status) });
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
  }

  const rejectReviewMatch = url.pathname.match(
    /^\/api\/reject-review\/([A-Za-z0-9_-]+)\/(quarantine|restore|discard)$/,
  );
  if (request.method === 'POST' && rejectReviewMatch) {
    const item = catalog.get(rejectReviewMatch[1]);
    if (!item) return json(response, 404, { error: 'Media item not found; refresh the catalog first' });
    try {
      const body = await readJson(request);
      const action = rejectReviewMatch[2];
      const result = action === 'quarantine'
        ? markers.quarantineReject(item.id, body)
        : action === 'discard'
          ? markers.discard(item.id, body)
          : markers.restoreReject(item.id, body);
      return json(response, 200, result);
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      if (error instanceof RangeError) return json(response, 409, { error: error.message });
      throw error;
    }
  }

  const markerConflictMatch = url.pathname.match(/^\/api\/marker-conflicts\/([A-Za-z0-9_-]+)\/resolve$/);
  if (request.method === 'POST' && markerConflictMatch) {
    try {
      const body = await readJson(request);
      return json(response, 200, markers.resolveConflict(markerConflictMatch[1], body));
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      if (error instanceof RangeError) return json(response, 404, { error: error.message });
      throw error;
    }
  }

  // Render a style (or an XMP) onto an ordinary image, e.g. a "before" frame of
  // a colour-grading video, with LR film's colour maths. Used by Film Lab to
  // check whether a style reproduces the video's "after".
  // AI 助手：proposes slider values for the unsaved draft; never saves.
  if (request.method === 'POST' && url.pathname === '/api/style-preview') {
    try {
      const body = await readJson(request, Math.ceil(MAX_PREVIEW_INPUT_BYTES * 1.4) + MAX_XMP_IMPORT_BYTES);
      let settings;
      let ignored = [];
      if (body.styleId !== undefined) settings = styles.require(body.styleId).settings;
      else if (body.xmp !== undefined) ({ settings, ignored } = styleFromXmp(body.xmp));
      else settings = body.settings;
      const image = Buffer.from(String(body.image ?? ''), 'base64');
      const rendered = await renderStylePreview(image, settings, { ffmpegPath: config.ffmpegPath });
      return json(response, 200, {
        image: rendered.jpeg.toString('base64'), width: rendered.width, height: rendered.height,
        skipped: rendered.skipped, ignored,
      });
    } catch (error) {
      if (error instanceof StyleNotFoundError) return json(response, 404, { error: error.message });
      if (error instanceof RangeError) return json(response, 422, { error: error.message });
      if (error instanceof TypeError || error instanceof StylePreviewError) return json(response, 400, { error: error.message });
      throw error;
    }
  }

  if (url.pathname === '/api/styles') {
    if (request.method === 'GET') {
      const inbox = await scanStyleInbox({ force: url.searchParams.get('rescan') === '1' });
      return json(response, 200, {
        styles: styles.list(),
        inbox: { imported: inbox.imported, updated: inbox.updated, errors: inbox.errors },
      });
    }
    if (request.method === 'POST') {
      try {
        const body = await readJson(request, MAX_XMP_IMPORT_BYTES + (64 * 1024));
        let settings = body.settings;
        let source = body.source ?? {};
        let warnings = [];
        let name = body.name;
        if (body.xmp !== undefined) {
          const parsed = styleFromXmp(body.xmp);
          settings = parsed.settings;
          warnings = parsed.ignored.map((entry) => `LR film 尚不支援，已略過：${entry}`);
          source = { kind: 'xmp', ...source, ignored: parsed.ignored };
          if (!String(name ?? '').trim()) name = parsed.presetName;
        }
        const style = styles.create({ name, settings, source });
        return json(response, 201, { style, warnings });
      } catch (error) {
        if (error instanceof RangeError) return json(response, 422, { error: error.message });
        if (error instanceof TypeError) return json(response, 400, { error: error.message });
        throw error;
      }
    }
  }

  const styleApplyMatch = url.pathname.match(/^\/api\/styles\/([A-Za-z0-9_-]+)\/apply$/);
  if (request.method === 'POST' && styleApplyMatch) {
    const style = styles.get(styleApplyMatch[1]);
    if (!style) return json(response, 404, { error: 'Style not found' });
    let body;
    try {
      body = await readJson(request, 64 * 1024);
    } catch (error) {
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
    const photoIds = Array.isArray(body.photoIds) ? [...new Set(body.photoIds.map(String))] : [];
    if (photoIds.length === 0 || photoIds.length > 500) {
      return json(response, 400, { error: 'photoIds must list 1–500 photos' });
    }
    let amount;
    try {
      amount = normalizeStyleAmount(body.amount ?? 100);
    } catch (error) {
      return json(response, 400, { error: error.message });
    }
    const results = [];
    for (const photoId of photoIds) {
      const item = catalog.get(photoId);
      if (!item) {
        results.push({ photoId, ok: false, error: 'Photo not found' });
        continue;
      }
      if (item.mediaType !== 'raw') {
        results.push({ photoId, ok: false, error: 'Styles can only be applied to RAW photos' });
        continue;
      }
      try {
        const current = await recipeForItem(item);
        const { photoId: _id, revision, updatedAt: _updatedAt, ...fields } = current;
        // Partial strength on an as-shot photo blends from the camera's own white balance.
        let baseWhiteBalance = null;
        if (amount > 0 && amount < 1 && style.settings.whiteBalance && fields.whiteBalance !== 'custom') {
          const { metadata } = await inspectItem(item);
          baseWhiteBalance = await cameraLooks.asShotWhiteBalance(metadata, style.settings.profile ?? fields.profile)
            .catch(() => null);
        }
        const recipe = await saveRecipeForItem(item,
          applyStyleToRecipe(fields, style.settings, { amount, baseWhiteBalance }), revision);
        results.push({ photoId, ok: true, revision: recipe.revision, isEdited: recipe.isEdited, updatedAt: recipe.updatedAt });
      } catch (error) {
        results.push({ photoId, ok: false, error: messageFor(error) });
      }
    }
    return json(response, 200, {
      style: { id: style.id, name: style.name },
      amount: Math.round(amount * 100),
      applied: results.filter((result) => result.ok).length,
      results,
    });
  }

  const styleXmpMatch = url.pathname.match(/^\/api\/styles\/([A-Za-z0-9_-]+)\/xmp$/);
  if (request.method === 'GET' && styleXmpMatch) {
    const style = styles.get(styleXmpMatch[1]);
    if (!style) return json(response, 404, { error: 'Style not found' });
    const body = Buffer.from(styleToXmp(style), 'utf8');
    const fileName = `${style.name.replace(/[\\/:*?"<>|\u0000-\u001f]+/gu, '_').trim() || 'style'}.xmp`;
    response.writeHead(200, {
      'Content-Type': 'application/rdf+xml; charset=utf-8',
      'Content-Length': body.length,
      'Content-Disposition': `attachment; filename="style.xmp"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'Cache-Control': 'no-store',
    });
    return response.end(body);
  }

  const styleMatch = url.pathname.match(/^\/api\/styles\/([A-Za-z0-9_-]+)$/);
  if (styleMatch) {
    try {
      if (request.method === 'GET') return json(response, 200, { style: styles.require(styleMatch[1]) });
      if (request.method === 'PATCH') {
        const body = await readJson(request);
        return json(response, 200, { style: styles.rename(styleMatch[1], body.name) });
      }
      if (request.method === 'DELETE') {
        styles.delete(styleMatch[1]);
        return json(response, 200, { deleted: styleMatch[1] });
      }
    } catch (error) {
      if (error instanceof StyleNotFoundError) return json(response, 404, { error: error.message });
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
  }

  const recipeMatch = url.pathname.match(/^\/api\/photos\/([A-Za-z0-9_-]+)\/recipe$/);
  if (recipeMatch) {
    const item = catalog.get(recipeMatch[1]);
    if (!item) return json(response, 404, { error: 'Photo not found; refresh the catalog first' });
    if (request.method === 'GET') {
      // defaults: what an unedited photo starts from, so the editor can show
      // which sections were changed and switch a section off.
      const defaults = item.raw ? await automaticDefaultForItem(item).catch(() => null) : null;
      return json(response, 200, { recipe: await recipeForItem(item), defaults });
    }
    if (request.method === 'PUT') {
      try {
        const body = await readJson(request, RECIPE_BODY_BYTES);
        const recipe = await saveRecipeForItem(item, body.recipe, body.baseRevision);
        return json(response, 200, { recipe });
      } catch (error) {
        if (error instanceof RecipeConflictError) {
          return json(response, 409, { error: error.message, recipe: await recipeForItem(item) });
        }
        if (error instanceof TypeError) return json(response, 400, { error: error.message });
        throw error;
      }
    }
  }

  const recipeImportMatch = url.pathname.match(/^\/api\/photos\/([A-Za-z0-9_-]+)\/recipe\/import-xmp$/);
  if (request.method === 'POST' && recipeImportMatch) {
    const item = catalog.get(recipeImportMatch[1]);
    if (!item) return json(response, 404, { error: 'Photo not found; refresh the catalog first' });
    if (item.mediaType !== 'raw') {
      return json(response, 400, { error: 'Lightroom develop settings can only be imported for a RAW photo' });
    }
    try {
      const body = await readJson(request, MAX_XMP_IMPORT_BYTES + (64 * 1024));
      const current = await recipeForItem(item);
      const imported = previewRecipeImport(current, body.xmp);
      if (body.confirm !== true) {
        return json(response, 200, {
          import: imported,
          baseRevision: current.revision,
        });
      }
      const recipe = await saveRecipeForItem(item, imported.recipe, body.baseRevision);
      return json(response, 200, {
        recipe,
        import: { source: imported.source, warnings: imported.warnings, changes: imported.changes },
      });
    } catch (error) {
      if (error instanceof RecipeConflictError) {
        return json(response, 409, { error: error.message, recipe: await recipeForItem(item) });
      }
      if (error instanceof RangeError) return json(response, 422, { error: error.message });
      if (error instanceof TypeError) return json(response, 400, { error: error.message });
      throw error;
    }
  }

  const recipeHistoryMatch = url.pathname.match(/^\/api\/photos\/([A-Za-z0-9_-]+)\/recipe\/history$/);
  if (request.method === 'GET' && recipeHistoryMatch) {
    const item = catalog.get(recipeHistoryMatch[1]);
    if (!item) return json(response, 404, { error: 'Photo not found; refresh the catalog first' });
    return json(response, 200, { revisions: recipes.history(item.id) });
  }

  const recipeRollbackMatch = url.pathname.match(/^\/api\/photos\/([A-Za-z0-9_-]+)\/recipe\/rollback$/);
  if (request.method === 'POST' && recipeRollbackMatch) {
    const item = catalog.get(recipeRollbackMatch[1]);
    if (!item) return json(response, 404, { error: 'Photo not found; refresh the catalog first' });
    try {
      const body = await readJson(request);
      const targetRevision = Number(body.targetRevision);
      const recipe = await rollbackRecipeForItem(item, targetRevision, body.baseRevision);
      return json(response, 200, { recipe });
    } catch (error) {
      if (error instanceof RecipeConflictError) {
        return json(response, 409, { error: error.message, recipe: await recipeForItem(item) });
      }
      if (error instanceof TypeError || error instanceof RangeError) {
        return json(response, 400, { error: error.message });
      }
      throw error;
    }
  }

  // 快照 (D-107)：命名保存目前的草稿；還原只回傳配方，由畫面載入草稿、按儲存才生效。
  const snapshotMatch = url.pathname.match(/^\/api\/photos\/([A-Za-z0-9_-]+)\/recipe\/snapshots(?:\/([A-Za-z0-9-]{8,64}))?$/);
  if (snapshotMatch) {
    const item = catalog.get(snapshotMatch[1]);
    if (!item) return json(response, 404, { error: 'Photo not found; refresh the catalog first' });
    const snapshotId = snapshotMatch[2];
    if (request.method === 'GET' && !snapshotId) return json(response, 200, { snapshots: recipes.snapshots(item.id) });
    if (request.method === 'POST' && !snapshotId) {
      try {
        const body = await readJson(request, RECIPE_BODY_BYTES);
        const snapshot = recipes.createSnapshot(item.id, body.name, body.recipe);
        return json(response, 201, { snapshot, snapshots: recipes.snapshots(item.id) });
      } catch (error) {
        if (error instanceof TypeError || error instanceof RangeError) return json(response, 400, { error: error.message });
        throw error;
      }
    }
    if (request.method === 'DELETE' && snapshotId) {
      if (!recipes.deleteSnapshot(item.id, snapshotId)) return json(response, 404, { error: '找不到這個快照' });
      return json(response, 200, { snapshots: recipes.snapshots(item.id) });
    }
    return json(response, 405, { error: 'Method not allowed' });
  }

  const lookMatch = url.pathname.match(/^\/api\/camera-looks\/([A-Za-z0-9-]+)\/([A-Z0-9]+)$/u);
  if (request.method === 'GET' && lookMatch) {
    try {
      const data = await cameraLooks.profileData(lookMatch[1], lookMatch[2]);
      response.writeHead(200, {
        ...securityHeaders,
        'Content-Type': 'application/octet-stream',
        'Content-Length': data.length,
        'Cache-Control': 'private, max-age=86400',
      });
      return response.end(data);
    } catch (error) {
      if (error instanceof PrecisePreviewError || error instanceof CameraLookError) {
        return json(response, 404, { error: error.message });
      }
      throw error;
    }
  }

  const detailMatch = url.pathname.match(/^\/api\/photos\/([A-Za-z0-9_-]+)\/detail-preview$/u);
  if (detailMatch && request.method === 'POST') {
    const item = catalog.get(detailMatch[1]);
    if (!item) return json(response, 404, { error: 'Photo not found; refresh the catalog first' });
    try {
      const body = await readJson(request, RECIPE_BODY_BYTES);
      const x = Number(body.x);
      const y = Number(body.y);
      if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) throw new TypeError('x and y must be between 0 and 1');
      const inspection = await inspectItem(item);
      if (!supportsCameraProfile(inspection.metadata.Model)) {
        return json(response, 400, { error: `尚未支援 ${inspection.metadata.Model || '未知相機'} 的 100% 預覽` });
      }
      // The draft recipe (unsaved slider positions) is rendered as-is.
      const recipe = effectiveLensRecipe(normalizeRecipe(body.recipe), inspection.lensProfile);
      const started = Date.now();
      const detail = await precisePreviews.renderDetail(catalog, item, recipe, inspection.metadata, { x, y });
      scheduleJpegCachePrune(detail.after);
      const urlFor = (file) => `/api/photos/${item.id}/detail-preview?file=${encodeURIComponent(path.basename(file))}`;
      return json(response, 201, {
        detail: { before: urlFor(detail.before), after: urlFor(detail.after), size: detail.size, seconds: (Date.now() - started) / 1000 },
      });
    } catch (error) {
      if (error instanceof PrecisePreviewError || error instanceof CameraLookError || error instanceof TypeError) {
        return json(response, 400, { error: error.message });
      }
      throw error;
    }
  }
  if (detailMatch && request.method === 'GET') {
    const file = String(url.searchParams.get('file') ?? '');
    if (!/^[A-Za-z0-9_-]+-[0-9a-f]{24}\.jpg$/u.test(file) || !file.startsWith(`${detailMatch[1]}-`)) {
      return json(response, 400, { error: 'Invalid detail preview' });
    }
    try {
      const filePath = path.join(precisePreviews.detailRoot, file);
      await stat(filePath);
      response.writeHead(200, {
        ...securityHeaders,
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'private, max-age=86400, immutable',
      });
      return createReadStream(filePath).pipe(response);
    } catch (error) {
      if (error.code === 'ENOENT') return json(response, 404, { error: 'Detail preview not found' });
      throw error;
    }
  }

  const portraitFacesMatch = url.pathname.match(/^\/api\/photos\/([A-Za-z0-9_-]+)\/portrait-faces$/u);
  if (request.method === 'GET' && portraitFacesMatch) {
    const item = catalog.get(portraitFacesMatch[1]);
    if (!item || item.mediaType === 'video') return json(response, 404, { error: 'Photo not found' });
    try {
      const preview = await ensurePreview(catalog, item, config.cacheRoot, 1600);
      const detected = await portraitSmoother.detectFaces(preview);
      scheduleJpegCachePrune(preview);
      return json(response, 200, {
        faces: detected.faces, bodies: detected.bodies,
        width: detected.width, height: detected.height,
        personMaskUrl: detected.personMaskPath
          ? `/api/photos/${item.id}/portrait-mask?v=3`
          : null,
      });
    } catch (error) {
      if (error instanceof PortraitSmoothingError) return json(response, 503, { error: error.message });
      throw error;
    }
  }

  const portraitMaskMatch = url.pathname.match(/^\/api\/photos\/([A-Za-z0-9_-]+)\/portrait-mask$/u);
  if (request.method === 'GET' && portraitMaskMatch) {
    const item = catalog.get(portraitMaskMatch[1]);
    if (!item || item.mediaType === 'video') return json(response, 404, { error: 'Photo not found' });
    try {
      const preview = await ensurePreview(catalog, item, config.cacheRoot, 1600);
      const detected = await portraitSmoother.detectFaces(preview);
      scheduleJpegCachePrune(preview);
      if (!detected.personMaskPath) return json(response, 404, { error: 'Person mask not available' });
      const maskStat = await stat(detected.personMaskPath);
      response.writeHead(200, {
        ...securityHeaders,
        'Content-Type': 'image/png',
        'Content-Length': maskStat.size,
        'Cache-Control': 'private, no-cache',
      });
      return createReadStream(detected.personMaskPath).pipe(response);
    } catch (error) {
      if (error instanceof PortraitSmoothingError) return json(response, 503, { error: error.message });
      throw error;
    }
  }

  // AI 局部遮罩 (D-108)：即時預覽用的遮罩。在即時預覽的 RAW 底圖上偵測並快取：
  // 相機內嵌預覽已做過鏡頭校正，框幅和 RAW 底圖差幾個像素，不能拿來對位。
  const localMaskMatch = url.pathname.match(/^\/api\/photos\/([A-Za-z0-9_-]+)\/local-mask\/(person|subject|face|sky)$/u);
  if (localMaskMatch) {
    if (request.method !== 'GET') return json(response, 405, { error: 'Method not allowed' });
    const item = catalog.get(localMaskMatch[1]);
    if (!item || item.mediaType === 'video') return json(response, 404, { error: 'Photo not found' });
    if (!item.raw) return json(response, 400, { error: 'AI 遮罩只支援 RAW 照片' });
    try {
      const { metadata } = await inspectItem(item);
      if (!supportsCameraProfile(metadata.Model)) {
        return json(response, 400, { error: `尚未支援 ${metadata.Model || '未知相機'} 的即時預覽，無法使用 AI 遮罩` });
      }
      const base = await precisePreviews.renderLookBase(catalog, item, metadata);
      // 點選單一人物／物件 (D-110)：?x=&y= 是 RAW 底圖上的位置（0–1）。
      let pick = null;
      if (url.searchParams.has('x') || url.searchParams.has('y')) {
        const x = Number(url.searchParams.get('x'));
        const y = Number(url.searchParams.get('y'));
        if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return json(response, 400, { error: 'x and y must be between 0 and 1' });
        pick = { x, y };
      }
      // 臉部五官 (D-111)：?parts=skin,lips…
      let kind = localMaskMatch[2];
      if (kind === 'face') {
        kind = `face:${url.searchParams.get('parts') || 'skin'}`;
        if (!validDetectorKind(kind)) return json(response, 400, { error: 'Unknown face parts' });
      }
      const detected = await localMasker.previewMask(base, kind, pick);
      const png = grayPng(detected.mask, detected.width, detected.height);
      response.writeHead(200, {
        ...securityHeaders,
        'Content-Type': 'image/png',
        'Content-Length': png.length,
        'Cache-Control': 'private, no-cache',
        'X-Mask-Found': detected.found ? '1' : '0',
        'X-Mask-Coverage': detected.coverage.toPrecision(3),
        'X-Mask-Instances': String(detected.instances ?? 0),
      });
      return response.end(png);
    } catch (error) {
      if (error instanceof LocalMaskError) return json(response, 503, { error: error.message });
      if (error instanceof PrecisePreviewError) return json(response, 400, { error: error.message });
      throw error;
    }
  }

  const lookBaseMatch = url.pathname.match(/^\/api\/photos\/([A-Za-z0-9_-]+)\/look-base$/u);
  if (request.method === 'GET' && lookBaseMatch) {
    const item = catalog.get(lookBaseMatch[1]);
    if (!item) return json(response, 404, { error: 'Photo not found; refresh the catalog first' });
    // The viewer aborts this fetch when it moves to another photo; drop the
    // render if nobody else is still waiting for it.
    const disconnected = new AbortController();
    response.on('close', () => {
      if (!response.writableFinished) disconnected.abort(new Error('Client disconnected'));
    });
    try {
      const { metadata } = await inspectItem(item);
      if (!supportsCameraProfile(metadata.Model)) {
        return json(response, 404, { error: `尚未支援 ${metadata.Model || '未知相機'} 的色彩預覽` });
      }
      let base;
      try {
        base = await precisePreviews.renderLookBase(catalog, item, metadata, { signal: disconnected.signal });
      } catch (error) {
        if (disconnected.signal.aborted) return undefined;
        throw error;
      }
      scheduleJpegCachePrune(base);
      response.writeHead(200, {
        ...securityHeaders,
        'Content-Type': 'image/jpeg',
        'X-Camera-Model': metadata.Model,
        'Cache-Control': 'private, max-age=86400',
      });
      return createReadStream(base).pipe(response);
    } catch (error) {
      if (error instanceof PrecisePreviewError) return json(response, 400, { error: error.message });
      throw error;
    }
  }

  const preciseMatch = url.pathname.match(/^\/api\/photos\/([A-Za-z0-9_-]+)\/precise-preview$/);
  if (preciseMatch) {
    const item = catalog.get(preciseMatch[1]);
    if (!item) return json(response, 404, { error: 'Photo not found; refresh the catalog first' });
    if (request.method === 'POST') {
      try {
        const body = await readJson(request);
        const inspection = await inspectItem(item);
        const recipe = await recipeForItem(item, inspection);
        if (Number(body.baseRevision) !== recipe.revision) {
          return json(response, 409, { error: 'Recipe was updated by another client', recipe });
        }
        const renderRecipe = effectiveLensRecipe(recipe, inspection.lensProfile);
        const preview = await precisePreviews.render(catalog, item, renderRecipe, inspection.metadata);
        scheduleJpegCachePrune(preview);
        return json(response, 201, {
          preview: {
            revision: recipe.revision,
            profile: renderRecipe.profile,
            url: `/api/photos/${item.id}/precise-preview?revision=${recipe.revision}&v=6`,
          },
        });
      } catch (error) {
        if (error instanceof PrecisePreviewError || error instanceof CameraLookError || error instanceof TypeError) {
          return json(response, 400, { error: error.message });
        }
        if (error instanceof LocalMaskError) return json(response, 503, { error: error.message });
        throw error;
      }
    }
    if (request.method === 'GET') {
      try {
        const revision = Number(url.searchParams.get('revision'));
        const preview = precisePreviews.outputPath(item.id, revision);
        const previewStat = await stat(preview);
        if (!previewStat.isFile()) throw new Error('not a file');
        response.writeHead(200, {
          ...securityHeaders,
          'Content-Type': 'image/jpeg',
          'Cache-Control': 'private, max-age=86400, immutable',
        });
        return createReadStream(preview).pipe(response);
      } catch (error) {
        if (error instanceof PrecisePreviewError) return json(response, 400, { error: error.message });
        if (error.code === 'ENOENT') return json(response, 404, { error: 'Precise preview not found' });
        throw error;
      }
    }
  }

  if (url.pathname === '/api/exports') {
    if (request.method === 'GET') {
      return json(response, 200, {
        jobs: exportJobs.list(url.searchParams.get('limit') ?? 50).map(publicJob),
        running: exportWorker.running,
      });
    }
    if (request.method === 'POST') {
      try {
        const body = await readJson(request);
        const item = catalog.get(body.photoId);
        if (!item) return json(response, 404, { error: 'Photo not found; refresh the catalog first' });
        if (!item.raw) return json(response, 400, { error: 'Photo has no RAW source' });
        const inspection = await inspectItem(item);
        const job = exportJobs.enqueue({
          photoId: item.id,
          photoName: item.name,
          capturedAt: item.capturedAt,
          captureTimezone: item.captureTimezone,
          recipe: effectiveLensRecipe(
            await recipeForItem(item, inspection),
            inspection.lensProfile,
          ),
          options: body.options,
        });
        exportWorker.kick();
        return json(response, 202, { job: publicJob(job) });
      } catch (error) {
        if (error instanceof TypeError) return json(response, 400, { error: error.message });
        throw error;
      }
    }
  }

  const exportActionMatch = url.pathname.match(/^\/api\/exports\/([a-f0-9-]+)\/(retry|cancel)$/);
  if (request.method === 'POST' && exportActionMatch) {
    const job = exportJobs.get(exportActionMatch[1]);
    if (!job) return json(response, 404, { error: 'Export job not found' });
    try {
      const updated = exportActionMatch[2] === 'retry'
        ? exportJobs.retry(job.id)
        : exportJobs.cancel(job.id);
      if (exportActionMatch[2] === 'retry') exportWorker.kick();
      return json(response, 200, { job: publicJob(updated) });
    } catch (error) {
      if (error instanceof RangeError) return json(response, 409, { error: error.message, job: publicJob(exportJobs.get(job.id)) });
      throw error;
    }
  }

  const exportFileMatch = url.pathname.match(/^\/api\/exports\/([a-f0-9-]+)\/file$/);
  if (request.method === 'GET' && exportFileMatch) {
    const job = exportJobs.get(exportFileMatch[1]);
    if (!job || job.status !== 'completed') return json(response, 404, { error: 'Completed export not found' });
    const output = resolveInside(config.outputRoot, job.outputName);
    try {
      const outputStat = await stat(output);
      if (!outputStat.isFile()) return json(response, 404, { error: 'Export file not found' });
      response.writeHead(200, {
        ...securityHeaders,
        'Content-Type': 'image/jpeg',
        'Content-Length': outputStat.size,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(job.outputName)}`,
        'Cache-Control': 'private, max-age=86400, immutable',
      });
      return createReadStream(output).pipe(response);
    } catch (error) {
      if (error.code === 'ENOENT') return json(response, 404, { error: 'Export file not found' });
      throw error;
    }
  }

  if (request.method === 'GET' && await serveStatic(url.pathname, response)) return;
  return json(response, 404, { error: 'Not found' });
}

const server = http.createServer((request, response) => {
  handle(request, response).catch((error) => {
    json(response, error.statusCode ?? 500, { error: error.statusCode ? error.message : messageFor(error) });
  });
});

server.on('error', (error) => {
  console.error(`Unable to start LR film: ${messageFor(error)}`);
  process.exitCode = 1;
});

let shareServer = null;
if (config.sharePort) {
  const handleShare = createShareHandler({ shares, resolveImage: resolveShareImage, images: shareImages });
  shareServer = http.createServer((request, response) => {
    handleShare(request, response).catch((error) => {
      console.error(`Share request failed: ${messageFor(error)}`);
      if (!response.headersSent) response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Internal error');
    });
  });
  // Always loopback: the Cloudflare tunnel is the only way in from outside.
  shareServer.listen(config.sharePort, '127.0.0.1', () => {
    console.log(`Share service at http://127.0.0.1:${config.sharePort} (${config.shareBaseUrl || 'no public URL set'})`);
  });
  shares.prune();
  const shareTimer = setInterval(() => { shares.prune(); warmShareImages(); }, 60_000);
  shareTimer.unref();
}

server.listen(config.port, config.host, () => {
  console.log(`LR film running at http://${config.host}:${config.port}`);
  console.log(`Library root: ${config.libraryRoot}`);
  for (const source of config.extraSources) console.log(`Extra source: ${source.label} = ${source.path}`);
  startBackgroundScan({ restart: true });
  console.log(`Style inbox: ${config.styleInboxRoot}`);
  scanStyleInbox({ force: true });
  exportWorker.kick();
  iphoneExportWorker.kick();
  portabilityWorker.kick();
  videoExportWorker.kick();
  cleanupExpiredExports();
  exportCleanupTimer = setInterval(cleanupExpiredExports, 60 * 60_000);
  exportCleanupTimer.unref();
  libraryRecoveryTimer = setInterval(resumeScanAfterReconnect, 60_000);
  volumeProbe.probeAll().catch(() => {});
  volumeProbeTimer = setInterval(() => volumeProbe.probeAll().catch(() => {}), 30_000);
  volumeProbeTimer.unref?.();
  libraryRecoveryTimer.unref();
  autoPickTimer = setInterval(() => autoPick.kick(), 60_000);
  autoPickTimer.unref();
  // Pick up newly imported photos twice an hour.
  autoPickRescanTimer = setInterval(() => autoPick.rescan(), 30 * 60_000);
  autoPickRescanTimer.unref();
  setTimeout(() => autoPick.kick(), 2 * 60_000).unref();
});

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close();
    await exportWorker.stop();
    await iphoneExportWorker.stop();
    await portabilityWorker.stop();
    await videoExportWorker.stop();
    await similarityWorker.stop();
    await autoPick.stop();
    clearInterval(autoPickTimer);
    clearInterval(autoPickRescanTimer);
    clearInterval(exportCleanupTimer);
    clearInterval(libraryRecoveryTimer);
    clearInterval(volumeProbeTimer);
    catalog.close();
    recipes.close();
    markers.close();
    navigationCheckpoints.close();
    smartCollections.close();
    locations.close();
    styles.close();
    similarityFeatures.close();
    similarityJobs.close();
    autoPickStore.close();
    iphoneExportJobs.close();
    videoExportJobs.close();
    exportJobs.close();
    portabilityJobs.close();
    process.exit(0);
  });
}
