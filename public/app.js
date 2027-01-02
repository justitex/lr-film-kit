import {
  allOutbox,
  conflictsFor,
  deleteConflict,
  deleteOutboxIf,
  getMarker,
  getNavigation,
  offlineCounts,
  putConflict,
  putMarker,
  putNavigation,
  putOutbox,
  rebasePending,
} from './offline-store.js';
import {
  horizontalSwipe, neighborIndexes, viewerNavigationState,
} from './review-interactions.js';
import { ancestorsOf, buildFolderTree, countsFor, visibleFolderRows } from './folder-tree.js';
import {
  presentSimilarityResult, similarityGroupById, similaritySelectionKey,
} from './similar-review.js';
import {
  createSimilarityCompare, resetSimilarityCompare, selectSimilarityCompare,
  transformSimilarityCompare,
} from './similar-compare.js';
import {
  clampThumbSize, gridCellWidth, pinchSize, previewSizeForCell, stepThumbSize,
} from './grid-zoom.js';
import {
  canShareIphoneFiles, downloadIphoneExport, prepareIphoneShareFiles, shareIphoneExport, shareIphoneFiles, summarizeIphoneBatch,
} from './iphone-share.js';
import {
  COLLAGE_BACKGROUNDS, COLLAGE_RATIOS, MAX_CELL_ZOOM, applyHarmony, cellAt, channelStats, collageCells, coverCrop, drawCollage, drawSignature,
  harmonyParams, normalizeSignature, panAdjust, platformPresets, splitPieces, templatesFor,
} from './memory-collage.js';
import { LookPreview } from './look-preview.js?v=13';
import {
  BRUSH_POINT_LIMIT, BRUSH_RADIUS, BRUSH_STROKE_LIMIT, brushPointCount, composeMaskParts, DEFAULT_FEATHER, detectorKind, FACE_PARTS, finishWeights, isAiComponent, MASK_EMPTY_COVERAGE, LOCAL_ADJUST_FIELDS, LOCAL_ADJUST_LABELS,
  LOCAL_MASK_LIMIT, localMaskHasEffect, MASK_COMPONENT_KINDS, MASK_COMPONENT_LIMIT, MASK_COMPONENT_MODES,
  maskPartsLabel, newLocalMask, newMaskComponent, resampleMask, weightCoverage, weightsToBytes,
} from './local-adjust.js?v=5';
import { applyStyleToRecipe, describeStyleSettings, styleLookFields, styleSettingsFromRecipe } from './style-merge.js?v=2';
import { groupsInRecipe, pickRecipeGroups } from './recipe-groups.js';
import { AUTO_TONE_FIELDS, analyzePixels, autoToneFromStats, blendAutoTone } from './auto-tone.js?v=1';
import {
  DEFAULT_AUTO_PICK_WEIGHTS, EYE_CONTACT_PASS, EYE_CONTACT_VERSION, DEFAULT_BURST_STRENGTH, DEFAULT_SEGMENT_BONUS, DEFAULT_SEGMENT_GUARANTEE, SHOT_LABELS,
  applySegments, autoPickSegments, rankAutoPick, selectAutoPicks,
} from './auto-pick-score.js';
import {
  buildPreviewLut,
  COLOR_GRADE_FIELDS,
  colorGradeFromRecipe,
  composeLookTable,
  composeToneCurve,
  createLookTransform,
  displayLuminanceP99,
  HSL_COLORS,
  neutralCalibrationFor,
  neutralFromLevels,
  neutralToXy,
  WHITE_BALANCE_PRESETS,
  whiteBalance,
  xyToTemperatureTint,
} from './color-pipeline.js';
import {
  CROP_ASPECT_RATIOS,
  FULL_CROP,
  cropPixelRatio,
  estimateHorizon,
  fitCropToRotation,
  isFullCrop,
  largestCropForRatio,
  moveCrop,
  recipeCropRect,
  renderedImageSize,
  resizeCrop,
  rotateCropQuarter,
  straightenFromLine,
} from './geometry-tools.js?v=2';

const SHARE_LINK_LIMIT = 200; // 分享連結一次最多幾張（D-084，與伺服器相同）
const elements = {
  status: document.querySelector('#status'),
  syncStatus: document.querySelector('#sync-status'),
  summary: document.querySelector('#summary'),
  operationsStatus: document.querySelector('#operations-status'),
  refresh: document.querySelector('#refresh'),
  filter: document.querySelector('#filter'),
  workflowFilter: document.querySelector('#workflow-filter'),
  folderPanel: document.querySelector('#folder-panel'),
  toggleSidebar: document.querySelector('#toggle-sidebar'),
  thumbSize: document.querySelector('#thumb-size'),
  thumbSmaller: document.querySelector('#thumb-smaller'),
  thumbLarger: document.querySelector('#thumb-larger'),
  thumbFitContain: document.querySelector('#thumb-fit-contain'),
  thumbFitCover: document.querySelector('#thumb-fit-cover'),
  thumbInfo: document.querySelector('#thumb-info'),
  folderPanelCurrent: document.querySelector('#folder-panel-current'),
  folderTree: document.querySelector('#folder-tree'),
  includeSubfolders: document.querySelector('#include-subfolders'),
  formatFilter: document.querySelector('#format-filter'),
  cameraFilter: document.querySelector('#camera-filter'),
  focalFilter: document.querySelector('#focal-filter'),
  editStateFilter: document.querySelector('#edit-state-filter'),
  librarySort: document.querySelector('#library-sort'),
  flagFilter: document.querySelector('#flag-filter'),
  ratingFilter: document.querySelector('#rating-filter'),
  colorFilter: document.querySelector('#color-filter'),
  timeSliceControls: document.querySelector('#time-slice-controls'),
  libraryPanel: document.querySelector('#library-panel'),
  timeSliceInterval: document.querySelector('#time-slice-interval'),
  timeSlice: document.querySelector('#time-slice'),
  libraryPath: document.querySelector('#library-path'),
  notice: document.querySelector('#notice'),
  toggleSelection: document.querySelector('#toggle-selection'),
  openLocation: document.querySelector('#open-location'),
  openTimeCorrection: document.querySelector('#open-time-correction'),
  timePanel: document.querySelector('#time-panel'),
  timeReference: document.querySelector('#time-reference'),
  timePhone: document.querySelector('#time-phone'),
  timeOffset: document.querySelector('#time-offset'),
  timePreview: document.querySelector('#time-preview'),
  previewTime: document.querySelector('#preview-time'),
  applyTime: document.querySelector('#apply-time'),
  timeBatches: document.querySelector('#time-batches'),
  locationPanel: document.querySelector('#location-panel'),
  shareBatchIphone: document.querySelector('#share-batch-iphone'),
  iphoneBatchPanel: document.querySelector('#iphone-batch-panel'),
  iphoneBatchProgress: document.querySelector('#iphone-batch-progress'),
  iphoneBatchBar: document.querySelector('#iphone-batch-bar'),
  iphoneBatchSkipped: document.querySelector('#iphone-batch-skipped'),
  retryIphoneBatch: document.querySelector('#retry-iphone-batch'),
  saveIphoneBatch: document.querySelector('#save-iphone-batch'),
  locationExisting: document.querySelector('#location-existing'),
  locationName: document.querySelector('#location-name'),
  locationPrecision: document.querySelector('#location-precision'),
  locationLatitude: document.querySelector('#location-latitude'),
  locationLongitude: document.querySelector('#location-longitude'),
  locationOverwrite: document.querySelector('#location-overwrite'),
  applyLocation: document.querySelector('#apply-location'),
  downloadManifest: document.querySelector('#download-manifest'),
  createPortabilityPackage: document.querySelector('#create-portability-package'),
  portabilityPanel: document.querySelector('#portability-panel'),
  portabilityStatus: document.querySelector('#portability-status'),
  portabilityJobs: document.querySelector('#portability-jobs'),
  selectionCount: document.querySelector('#selection-count'),
  batchActions: document.querySelector('#batch-actions'),
  analyzeSimilar: document.querySelector('#analyze-similar'),
  similarReviewPanel: document.querySelector('#similar-review-panel'),
  similarReviewStatus: document.querySelector('#similar-review-status'),
  similarReviewNote: document.querySelector('#similar-review-note'),
  similarReviewGroups: document.querySelector('#similar-review-groups'),
  pauseSimilarReview: document.querySelector('#pause-similar-review'),
  resumeSimilarReview: document.querySelector('#resume-similar-review'),
  cancelSimilarReview: document.querySelector('#cancel-similar-review'),
  closeSimilarReview: document.querySelector('#close-similar-review'),
  batchFlag: document.querySelector('#batch-flag'),
  batchRating: document.querySelector('#batch-rating'),
  batchColor: document.querySelector('#batch-color'),
  applyBatch: document.querySelector('#apply-batch'),
  clearSelection: document.querySelector('#clear-selection'),
  selectAll: document.querySelector('#select-all'),
  gallery: document.querySelector('#gallery'),
  loadMore: document.querySelector('#load-more'),
  empty: document.querySelector('#empty'),
  viewer: document.querySelector('#viewer'),
  viewerStage: document.querySelector('#viewer-stage'),
  viewerScope: document.querySelector('#viewer-scope'),
  viewerFilmstrip: document.querySelector('#viewer-filmstrip'),
  viewerPosition: document.querySelector('#viewer-position'),
  previous: document.querySelector('#previous'),
  next: document.querySelector('#next'),
  toggleEditor: document.querySelector('#toggle-editor'),
  discardPhoto: document.querySelector('#discard-photo'),
  discardBatch: document.querySelector('#discard-batch'),
  undoToast: document.querySelector('#undo-toast'),
  undoToastMessage: document.querySelector('#undo-toast-message'),
  undoToastAction: document.querySelector('#undo-toast-action'),
  compareBadge: document.querySelector('#compare-badge'),
  compareToggle: document.querySelector('#compare-toggle'),
  splitToggle: document.querySelector('#split-toggle'),
  splitDivider: document.querySelector('#split-divider'),
  histogramToggle: document.querySelector('#histogram-toggle'),
  histogramPanel: document.querySelector('#histogram-panel'),
  histogramCanvas: document.querySelector('#histogram-canvas'),
  histogramStats: document.querySelector('#histogram-stats'),
  clippingToggle: document.querySelector('#clipping-toggle'),
  zoomReset: document.querySelector('#zoom-reset'),
  copyRecipe: document.querySelector('#copy-recipe'),
  undoStep: document.querySelector('#undo-step'),
  pasteDialog: document.querySelector('#paste-dialog'),
  pasteDialogDetail: document.querySelector('#paste-dialog-detail'),
  pasteGroups: document.querySelector('#paste-groups'),
  pasteDialogAll: document.querySelector('#paste-dialog-all'),
  pasteDialogConfirm: document.querySelector('#paste-dialog-confirm'),
  smartCollectionSelect: document.querySelector('#smart-collection-select'),
  autoPickOpen: document.querySelector('#auto-pick-open'),
  autoPickDialog: document.querySelector('#auto-pick-dialog'),
  autoPickScope: document.querySelector('#auto-pick-scope'),
  autoPickProgress: document.querySelector('#auto-pick-progress'),
  autoPickCount: document.querySelector('#auto-pick-count'),
  autoPickCountValue: document.querySelector('#auto-pick-count-value'),
  autoPickCloseup: document.querySelector('#auto-pick-closeup'),
  autoPickEyesOnly: document.querySelector('#auto-pick-eyes-only'),
  autoPickResults: document.querySelector('#auto-pick-results'),
  autoPickSegments: document.querySelector('#auto-pick-segments'),
  autoPickSort: document.querySelector('#auto-pick-sort'),
  autoPickBackground: document.querySelector('#auto-pick-background'),
  autoPickShow: document.querySelector('#auto-pick-show'),
  autoPickReset: document.querySelector('#auto-pick-reset'),
  autoPickBanner: document.querySelector('#auto-pick-banner'),
  autoPickBannerText: document.querySelector('#auto-pick-banner-text'),
  autoPickMark: document.querySelector('#auto-pick-mark'),
  autoPickAdjust: document.querySelector('#auto-pick-adjust'),
  autoPickExit: document.querySelector('#auto-pick-exit'),
  saveSmartCollection: document.querySelector('#save-smart-collection'),
  deleteSmartCollection: document.querySelector('#delete-smart-collection'),
  smartCollectionDialog: document.querySelector('#smart-collection-dialog'),
  smartCollectionName: document.querySelector('#smart-collection-name'),
  smartCollectionDetail: document.querySelector('#smart-collection-detail'),
  pasteRecipe: document.querySelector('#paste-recipe'),
  pasteBatch: document.querySelector('#paste-batch'),
  copyBatch: document.querySelector('#copy-batch'),
  importXmp: document.querySelector('#import-xmp'),
  xmpFile: document.querySelector('#xmp-file'),
  styleSelect: document.querySelector('#style-select'),
  styleAmount: document.querySelector('#style-amount'),
  styleAmountValue: document.querySelector('#style-amount-value'),
  styleAmountRow: document.querySelector('#style-amount-row'),
  batchStyleAmount: document.querySelector('#batch-style-amount'),
  styleList: document.querySelector('#style-list'),
  styleInboxSummary: document.querySelector('#style-inbox-summary'),
  refreshStyles: document.querySelector('#refresh-styles'),
  applyStyle: document.querySelector('#apply-style'),
  saveStyle: document.querySelector('#save-style'),
  importStyleXmp: document.querySelector('#import-style-xmp'),
  styleXmpFile: document.querySelector('#style-xmp-file'),
  exportStyleXmp: document.querySelector('#export-style-xmp'),
  renameStyle: document.querySelector('#rename-style'),
  deleteStyle: document.querySelector('#delete-style'),
  styleDetail: document.querySelector('#style-detail'),
  batchStyle: document.querySelector('#batch-style'),
  applyBatchStyle: document.querySelector('#apply-batch-style'),
  viewerTitle: document.querySelector('#viewer-title'),
  viewerFolder: document.querySelector('#viewer-folder'),
  viewerEditState: document.querySelector('#viewer-edit-state'),
  viewerImage: document.querySelector('#viewer-image'),
  viewerCanvas: document.querySelector('#viewer-canvas'),
  lookStatus: document.querySelector('#look-status'),
  wbPreset: document.querySelector('#wb-preset'),
  wbPicker: document.querySelector('#wb-picker'),
  recipeTemperature: document.querySelector('#recipe-temperature'),
  temperatureValue: document.querySelector('#temperature-value'),
  recipeTint: document.querySelector('#recipe-tint'),
  tintValue: document.querySelector('#tint-value'),
  wbStatus: document.querySelector('#wb-status'),
  recipeVibrance: document.querySelector('#recipe-vibrance'),
  vibranceValue: document.querySelector('#vibrance-value'),
  hslSliders: document.querySelector('#hsl-sliders'),
  resetHsl: document.querySelector('#reset-hsl'),
  gradeZoneControls: document.querySelector('#grade-zone-controls'),
  gradeBlending: document.querySelector('#grade-blending'),
  gradeBlendingValue: document.querySelector('#grade-blending-value'),
  gradeBalance: document.querySelector('#grade-balance'),
  gradeBalanceValue: document.querySelector('#grade-balance-value'),
  resetGrade: document.querySelector('#reset-grade'),
  cropViewport: document.querySelector('#crop-viewport'),
  cropFrame: document.querySelector('#crop-frame'),
  cropOverlay: document.querySelector('#crop-overlay'),
  cropBox: document.querySelector('#crop-box'),
  cropGuides: document.querySelector('#crop-guides'),
  cropBadge: document.querySelector('#crop-badge'),
  straightenLine: document.querySelector('#straighten-line'),
  cropToolbar: document.querySelector('#crop-toolbar'),
  cropToolbarAngle: document.querySelector('#crop-toolbar-angle'),
  cropToolbarAngleValue: document.querySelector('#crop-toolbar-angle-value'),
  viewerVideo: document.querySelector('#viewer-video'),
  videoStatus: document.querySelector('#video-status'),
  editor: document.querySelector('#editor'),
  editorTitle: document.querySelector('#editor-title'),
  showEditPanel: document.querySelector('#show-edit-panel'),
  showInfoPanel: document.querySelector('#show-info-panel'),
  metadata: document.querySelector('#metadata'),
  markerState: document.querySelector('#marker-state'),
  markerConflicts: document.querySelector('#marker-conflicts'),
  rejectReviewActions: document.querySelector('#reject-review-actions'),
  rejectReviewStatus: document.querySelector('#reject-review-status'),
  confirmQuarantine: document.querySelector('#confirm-quarantine'),
  restoreReject: document.querySelector('#restore-reject'),
  downloadXmp: document.querySelector('#download-xmp'),
  recipeProfile: document.querySelector('#recipe-profile'),
  profileControl: document.querySelector('#profile-control'),
  recipeExposure: document.querySelector('#recipe-exposure'),
  recipeBrightness: document.querySelector('#recipe-brightness'),
  recipeContrast: document.querySelector('#recipe-contrast'),
  recipeHighlights: document.querySelector('#recipe-highlights'),
  recipeShadows: document.querySelector('#recipe-shadows'),
  recipeBlack: document.querySelector('#recipe-black'),
  toneInputs: {
    toneContrast: document.querySelector('#tone-contrast'),
    highlights: document.querySelector('#tone-highlights'),
    shadows: document.querySelector('#tone-shadows'),
    whites: document.querySelector('#tone-whites'),
    blacks: document.querySelector('#tone-blacks'),
  },
  toneOutputs: {
    toneContrast: document.querySelector('#tone-contrast-value'),
    highlights: document.querySelector('#tone-highlights-value'),
    shadows: document.querySelector('#tone-shadows-value'),
    whites: document.querySelector('#tone-whites-value'),
    blacks: document.querySelector('#tone-blacks-value'),
  },
  legacyTone: document.querySelector('#legacy-tone'),
  clearLegacyTone: document.querySelector('#clear-legacy-tone'),
  recipeSaturation: document.querySelector('#recipe-saturation'),
  recipeNoiseLuminance: document.querySelector('#recipe-noise-luminance'),
  recipeNoiseDetail: document.querySelector('#recipe-noise-detail'),
  recipeNoiseColor: document.querySelector('#recipe-noise-color'),
  recipeSkinSmoothing: document.querySelector('#recipe-skin-smoothing'),
  skinAreaInputs: [...document.querySelectorAll('[data-skin-area]')],
  skinMaskOverlay: document.querySelector('#skin-mask-overlay'),
  noiseLuminanceValue: document.querySelector('#noise-luminance-value'),
  noiseDetailValue: document.querySelector('#noise-detail-value'),
  noiseColorValue: document.querySelector('#noise-color-value'),
  skinSmoothingValue: document.querySelector('#skin-smoothing-value'),
  skinSmoothingStatus: document.querySelector('#skin-smoothing-status'),
  noiseSuggest: document.querySelector('#noise-suggest'),
  detailPreview: document.querySelector('#detail-preview'),
  noiseStatus: document.querySelector('#noise-status'),
  detailPanel: document.querySelector('#detail-panel'),
  detailPanelState: document.querySelector('#detail-panel-state'),
  detailAfter: document.querySelector('#detail-after'),
  detailBefore: document.querySelector('#detail-before'),
  detailCompare: document.querySelector('#detail-compare'),
  detailClose: document.querySelector('#detail-close'),
  recipeSharpen: document.querySelector('#recipe-sharpen'),
  recipeLensCorrection: document.querySelector('#recipe-lens-correction'),
  recipeStraighten: document.querySelector('#recipe-straighten'),
  straightenValue: document.querySelector('#straighten-value'),
  rotationValue: document.querySelector('#rotation-value'),
  rotateLeft: document.querySelector('#rotate-left'),
  rotateRight: document.querySelector('#rotate-right'),
  detectHorizon: document.querySelector('#detect-horizon'),
  horizonStatus: document.querySelector('#horizon-status'),
  recipeCropAspect: document.querySelector('#recipe-crop-aspect'),
  toggleCropMode: document.querySelector('#toggle-crop-mode'),
  cropLock: document.querySelector('#crop-lock'),
  cropOrientation: document.querySelector('#crop-orientation'),
  cropOverlayMode: document.querySelector('#crop-overlay-mode'),
  straightenTool: document.querySelector('#straighten-tool'),
  cropDimensions: document.querySelector('#crop-dimensions'),
  resetGeometry: document.querySelector('#reset-geometry'),
  lensProfileStatus: document.querySelector('#lens-profile-status'),
  exposureValue: document.querySelector('#exposure-value'),
  brightnessValue: document.querySelector('#brightness-value'),
  contrastValue: document.querySelector('#contrast-value'),
  highlightsValue: document.querySelector('#highlights-value'),
  shadowsValue: document.querySelector('#shadows-value'),
  blackValue: document.querySelector('#black-value'),
  saturationValue: document.querySelector('#saturation-value'),
  recipeRevision: document.querySelector('#recipe-revision'),
  recipeStatus: document.querySelector('#recipe-status'),
  saveRecipe: document.querySelector('#save-recipe'),
  undoRecipe: document.querySelector('#undo-recipe'),
  adoptRemoteRecipe: document.querySelector('#adopt-remote-recipe'),
  showOriginal: document.querySelector('#show-original'),
  showApproximate: document.querySelector('#show-approximate'),
  makePrecise: document.querySelector('#make-precise'),
  exportSize: document.querySelector('#export-size'),
  exportQuality: document.querySelector('#export-quality'),
  exportQualityValue: document.querySelector('#export-quality-value'),
  exportStripLocation: document.querySelector('#export-strip-location'),
  exportNameTemplate: document.querySelector('#export-name-template'),
  exportPresets: [...document.querySelectorAll('[data-export-preset]')],
  queueExport: document.querySelector('#queue-export'),
  exportStatus: document.querySelector('#export-status'),
  exportJobs: document.querySelector('#export-jobs'),
  queueIphoneExport: document.querySelector('#queue-iphone-export'),
  iphoneExportStatus: document.querySelector('#iphone-export-status'),
  iphoneExportJobs: document.querySelector('#iphone-export-jobs'),
  photoExportPanel: document.querySelector('#photo-export-panel'),
  videoExportPanel: document.querySelector('#video-export-panel'),
  exportVideoOriginal: document.querySelector('#export-video-original'),
  exportVideoMobile: document.querySelector('#export-video-mobile'),
  videoExportStatus: document.querySelector('#video-export-status'),
  videoExportJobs: document.querySelector('#video-export-jobs'),
};

const PAGE_SIZE = 120;
const PREVIEW_VERSION = 2;
let photos = [];
let visiblePhotos = [];
let selectedIndex = -1;
let total = 0;
let hasMore = false;
let editCounts = { editable: 0, edited: 0, unedited: 0 };
let filterTimer = null;
let checkpointTimer = null;
let scanPollTimer = null;
let paginationPromise = null;
let currentRecipe = null;
let currentMarker = null;
let currentMarkerConflicts = [];
let currentRejectReview = null;
let currentLensProfile = null;
let currentMetadata = null;
let currentCameraSupported = false;
let styleLibrary = [];
// Look of the photo before the first style was tapped, so styles replace each
// other instead of stacking and "無風格" can return to it. Per photo only.
let styleBaseline = null; // { photoId, look }
let pageGeneration = 0; // bumped by every reset page request
let recipeSaving = false; // one PUT at a time; a second would 409 on its stale baseRevision
const STYLE_SOURCE_LABELS = Object.freeze({ 'film-lab': 'Film Lab', xmp: 'XMP', photo: '照片' });
let currentPreviewMode = 'approximate';
let precisePreview = null;
let jobPollTimer = null;
let iphoneExportPollTimer = null;
let portabilityPollTimer = null;
let videoExportPollTimer = null;
let folderRecords = [];
let folderTree = buildFolderTree([]);
let selectedFolder = '';
const SMART_FILTER_FIELDS = ['workflow', 'format', 'camera', 'focal', 'editState', 'flag', 'rating', 'color', 'query'];
let smartCollections = [];
// Auto-pick: the latest analysis for the dialog, and the picks shown in the
// gallery ({ ids in score order, scores Map, label }) while that view is on.
let autoPickData = null;
let autoPickView = null;
let autoPickPollTimer = null;
// Two or more ticked folders (Lightroom-style multi-select). One ticked folder
// is just `selectedFolder`, so folder-only tools keep working unchanged.
let checkedFolders = [];
let scopeCountsTimer = null;
let scopeCountsToken = 0;
const focalLabels = new Map();
let libraryTotal = null;
const expandedFolders = new Set(readStoredJson('lr-film-expanded-folders', []));
let thumbSize = 220;
let gridPreviewSize = 320;
let suppressCardClickUntil = 0;
let loadMoreObserver = null;
let foldersGeneration = null;
let syncingOutbox = false;
let selectionMode = false;
const selectedMediaIds = new Set();
const IPHONE_BATCH_LIMIT = 50;
const SELECTION_LIMIT = 200;
let iphoneBatch = null;
let iphoneBatchToken = 0;
let iphoneBatchPollTimer = null;
let similarityReview = null;
let similarityReviewSelectionKey = '';
let similarityReviewError = '';
let similarityAnalysisRunning = false;
let similarityAnalysisToken = 0;
let similaritySurveyGroupId = '';
let similarityCompare = null;
let similarityJob = null;
let similarityJobPollTimer = null;
let similarityViewerContext = null;
let swipeStart = null;
let viewerNavigationLoading = false;
let draftCoarseRotation = 0;
let draftStraighten = 0;
let draftCropAspect = 'original';
let draftCrop = { ...FULL_CROP };
// The crop as the user last shaped it; straightening re-fits from this so
// rotating back toward 0° grows the crop again, as in Lightroom.
let cropRotationBase = { ...FULL_CROP };
let cropMode = false;
let cropModeSnapshot = null;
let cropDrag = null;
let straightenToolActive = false;
let cropGuideFlip = 0;
// Live camera-profile preview (RAW neutral base + DCP look LUT, see look-preview.js).
const lookPreview = (() => {
  try {
    const preview = new LookPreview(elements.viewerCanvas);
    return preview.supported ? preview : null;
  } catch {
    return null;
  }
})();
const lookProfiles = new Map();
let lookProfileData = null;
// Pixels for the WB picker are read lazily: getImageData on a 1600 px base
// blocks the main thread, so it must not run on every navigation step.
let lookBaseBitmap = null;
let lookBasePixels = null;
// Aborted whenever the viewer moves, so stale metadata / look-base requests
// (and their server-side RawTherapee renders) are dropped.
let viewerRequests = null;
const lookBasePrefetches = new Map();
// Rapid arrow presses only pay for the image; per-photo requests start once
// the viewer settles on a photo for this long.
const VIEWER_SETTLE_MS = 150;
// Lightroom-style colour drafts (white balance and HSL / colour panel).
let draftWb = { mode: 'asShot', temperature: null, tint: null };
const emptyHsl = () => ({ hue: new Array(8).fill(0), saturation: new Array(8).fill(0), luminance: new Array(8).fill(0) });
let draftHsl = emptyHsl();
// Declared with the other draft state so early calls of draftRecipe() never hit the TDZ.
const neutralGrade = () => Object.fromEntries(Object.entries(COLOR_GRADE_FIELDS).map(([field, spec]) => [field, spec.default]));
let draftGrade = neutralGrade();
let gradeZone = 'Shadow';
let hslMode = 'hue';
let wbPicking = false;
const HSL_LABELS = ['紅色', '橙色', '黃色', '綠色', '水藍色', '藍色', '紫色', '洋紅色'];
const HSL_SWATCHES = ['#e0453a', '#ef8a2e', '#e8cf3a', '#4caf50', '#3ec4c9', '#3f6fe0', '#8e55d8', '#d64fb6'];
let lookBasePhotoId = null;
let lookModel = null;
let lookProfile = null;
let portraitFaces = [];
let portraitBodies = [];
let portraitFacesPhotoId = null;
let portraitPersonMask = false;
const portraitFaceRequests = new Map();
const CROP_OVERLAY_MODES = ['thirds', 'grid', 'golden-ratio', 'golden-spiral', 'diagonal', 'triangle', 'none'];
let cropOverlayMode = (() => {
  try {
    const stored = localStorage.getItem('lr-film-crop-overlay');
    return CROP_OVERLAY_MODES.includes(stored) ? stored : 'thirds';
  } catch {
    return 'thirds';
  }
})();

// Gallery-size (320/640) thumbnails of edited RAWs ask for the edited render
// (?edit=<saved time>, a new URL after every save). The 1600 px image stays
// the camera preview: the editor applies the recipe to it.
function previewUrl(mediaId, size, photo = null) {
  const base = `/api/photos/${mediaId}/preview?size=${size}&v=${PREVIEW_VERSION}`;
  const edited = photo ?? photos.find((item) => item.id === mediaId);
  if ((size === 320 || size === 640) && edited?.mediaType === 'raw' && edited.editState === 'edited' && edited.editedAt) {
    return `${base}&edit=${encodeURIComponent(edited.editedAt)}${editedThumbsReady.has(mediaId) ? '&ready=1' : ''}`;
  }
  return base;
}

// Edited thumbnails are rendered on the Mac after a save. Cards of edited
// photos whose render is not ready yet are polled and swapped in when done.
const editedThumbsReady = new Set();
const editedThumbsWaiting = new Map(); // mediaId → first asked (ms)
let editedThumbsTimer = null;
function watchEditedThumbs(ids) {
  const now = Date.now();
  for (const id of ids) if (!editedThumbsReady.has(id) && !editedThumbsWaiting.has(id)) editedThumbsWaiting.set(id, now);
  if (!editedThumbsTimer && editedThumbsWaiting.size) editedThumbsTimer = setTimeout(pollEditedThumbs, 2500);
}
async function pollEditedThumbs() {
  editedThumbsTimer = null;
  // Give up on a photo after 10 minutes (a long denoise render, or a failure).
  for (const [id, since] of editedThumbsWaiting) if (Date.now() - since > 10 * 60_000) editedThumbsWaiting.delete(id);
  const ids = [...editedThumbsWaiting.keys()].slice(0, 60);
  if (!ids.length || !navigator.onLine) return;
  try {
    const { ready } = await requestJson(`/api/edited-thumbs?ids=${encodeURIComponent(ids.join(','))}`);
    for (const id of ready) {
      editedThumbsWaiting.delete(id);
      editedThumbsReady.add(id);
      for (const image of document.querySelectorAll(`.card[data-id="${CSS.escape(id)}"] img, .viewer-filmstrip-item[data-id="${CSS.escape(id)}"] img`)) {
        const size = Number(image.dataset.previewSize ?? 320) === 640 ? 640 : 320;
        image.src = previewUrl(id, size);
      }
    }
  } catch { /* try again next round */ }
  if (editedThumbsWaiting.size) editedThumbsTimer = setTimeout(pollEditedThumbs, 4000);
}

const deviceId = (() => {
  const existing = localStorage.getItem('lr-film-device-id');
  if (existing) return existing;
  const created = `device-${crypto.randomUUID()}`;
  localStorage.setItem('lr-film-device-id', created);
  return created;
})();

function defaultMarker(mediaId) {
  return {
    mediaId, flag: 'none', rating: 0, color: 'none',
    versions: { flag: 0, rating: 0, color: 0 }, updatedAt: null,
  };
}

function navigationState(selectedMediaId = visiblePhotos[selectedIndex]?.id ?? null) {
  return {
    workflow: elements.workflowFilter.value,
    folder: selectedFolder,
    // Very large picks are not resumed rather than overflowing the checkpoint.
    folders: checkedFolders.join('\n').length <= 4096 ? checkedFolders.join('\n') : '',
    format: elements.formatFilter.value,
    camera: elements.cameraFilter.value,
    focal: elements.focalFilter.value,
    editState: elements.editStateFilter.value,
    flag: elements.flagFilter.value,
    rating: elements.ratingFilter.value,
    color: elements.colorFilter.value,
    query: elements.filter.value,
    interval: elements.timeSliceInterval.value,
    slice: selectedSlices().map((slice) => slice.start).join(','),
    selectedMediaId,
    savedAt: new Date().toISOString(),
  };
}

function syncNavigationCheckpoint(navigation) {
  clearTimeout(checkpointTimer);
  if (!navigator.onLine) return;
  checkpointTimer = setTimeout(() => {
    requestJson(`/api/navigation-checkpoints/${encodeURIComponent(deviceId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(navigation),
      keepalive: true,
    }).catch(() => {});
  }, 400);
}

function saveNavigation(selectedMediaId = visiblePhotos[selectedIndex]?.id ?? null) {
  const navigation = navigationState(selectedMediaId);
  putNavigation(navigation).catch(() => {});
  syncNavigationCheckpoint(navigation);
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { Accept: 'application/json', ...options.headers } });
  const body = await response.json();
  if (response.status === 401 && body.code === 'login-required') {
    // Session expired or password changed: show the lock screen again.
    window.location.reload();
  }
  if (!response.ok) {
    const error = new Error(body.error ?? `HTTP ${response.status}`);
    error.status = response.status;
    error.body = body;
    throw error;
  }
  return body;
}

function readStoredJson(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

function storeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* optional */ }
}

const STATUS_WARNING_PATTERN = /失敗|無法|錯誤|不支援|不可|不能|衝突|未完成|離線/u;

// Routine success is silent: callers pass '' when things went fine, and any
// remaining text that reads as a failure (or is flagged) gets the bright style.
function statusText(element, text = '', { warn } = {}) {
  const value = text == null ? '' : String(text);
  element.textContent = value;
  element.classList.toggle('is-warning', Boolean(value) && (warn ?? STATUS_WARNING_PATTERN.test(value)));
}

let toastTimer = null;
function showToast(message) {
  const toast = document.querySelector('#toast');
  if (!toast) return;
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 2600);
}

function setNotice(message = '', action = null) {
  elements.notice.hidden = !message;
  elements.notice.textContent = message;
  if (!message || !action) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'notice-action';
  button.textContent = action.label;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await action.run();
    } catch (error) {
      button.disabled = false;
      setNotice(error.message);
    }
  });
  elements.notice.append(' ', button);
}

async function confirmHeldRemovals(scan) {
  const message = `確定 NAS 已正確掛載，且 ${scan.removalHold.removed.toLocaleString()} 筆媒體確實已從來源移除？\n只會更新 LR film 索引，不會刪除任何 NAS 檔案、配方或標記。`;
  if (!window.confirm(message)) return;
  await requestJson('/api/scan/confirm-removals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ generation: scan.generation }),
  });
  foldersGeneration = null;
  await loadPage({ reset: true });
}

// Selected photos (not videos), in the order they were picked.
function selectionStills() {
  const byId = new Map(photos.map((photo) => [photo.id, photo]));
  return [...selectedMediaIds].filter((id) => byId.get(id)?.mediaType !== 'video');
}

function updateSelectionToolbar() {
  const count = selectedMediaIds.size;
  // Selection mode swaps the 多選 tile for a toolbar pinned under the top bar.
  document.querySelector('#batch-toolbar').hidden = !selectionMode;
  updateFilterDock();
  elements.selectionCount.textContent = selectionMode ? `已選 ${count}` : '';
  const drawerCount = document.querySelector('#batch-drawer-count');
  if (drawerCount) drawerCount.textContent = selectionMode ? `已選 ${count}` : '';
  if (!selectionMode) setBatchDrawerOpen(false);
  elements.selectionCount.title = selectionMode ? '一次最多 200 項' : '';
  elements.analyzeSimilar.disabled = count < 1 || !navigator.onLine || similarityAnalysisRunning;
  elements.analyzeSimilar.textContent = similarityAnalysisRunning ? '分析中…' : '尋找相似';
  elements.analyzeSimilar.title = count === 1
    ? '以這張照片為參考，在同資料夾的相近拍攝時間中尋找相似照片'
    : '在目前選取的照片中尋找相似群組';
  elements.applyBatch.disabled = count === 0;
  elements.discardBatch.disabled = count === 0 || !navigator.onLine;
  updateClipboardButtons();
  elements.discardBatch.textContent = elements.flagFilter.value === 'quarantined' ? '復原選取' : '刪除選取';
  elements.openLocation.disabled = count === 0 || !navigator.onLine;
  elements.openTimeCorrection.disabled = count === 0 || !navigator.onLine;
  const shareable = selectedPhotos().filter(isIphoneBatchCandidate).length;
  elements.shareBatchIphone.disabled = !navigator.onLine || shareable === 0 || shareable > IPHONE_BATCH_LIMIT
    || Boolean(iphoneBatch?.busy);
  elements.shareBatchIphone.textContent = shareable ? `分享到相簿（${shareable}）` : '分享到相簿';
  elements.shareBatchIphone.title = shareable > IPHONE_BATCH_LIMIT
    ? `已選 ${shareable} 張照片，一次最多 ${IPHONE_BATCH_LIMIT} 張`
    : `一次最多 ${IPHONE_BATCH_LIMIT} 張；已編修的套用編修，未編修的 RAW 用相機風格，影片會略過`;
  elements.clearSelection.disabled = count === 0;
  const shareLinkButton = document.querySelector('#share-link-selection');
  if (shareLinkButton) {
    const stills = selectionStills().length;
    shareLinkButton.disabled = !navigator.onLine || stills < 1 || stills > SHARE_LINK_LIMIT;
    shareLinkButton.textContent = stills ? `分享連結（${stills}）` : '分享連結';
  }
  const surveyButton = document.querySelector('#survey-selection');
  if (surveyButton) {
    const stills = selectionStills().length;
    surveyButton.disabled = stills < 2 || stills > 8;
    surveyButton.textContent = stills ? `比較（${stills}）` : '比較';
    surveyButton.title = stills > 8 ? '一次最多比較 8 張' : '把選取的 2–8 張並排比較、直接標記';
  }
  const collageButton = document.querySelector('#collage-selection');
  if (collageButton) {
    const stills = selectionStills().length;
    collageButton.disabled = !navigator.onLine || stills < 1 || stills > 6;
    collageButton.textContent = stills ? `做拼貼（${stills}）` : '做拼貼';
    collageButton.title = stills > 6 ? '拼貼一次最多 6 張' : '用選取的 1–6 張照片做拼貼（照選取順序）';
  }
  const selectable = photos.length ? Math.min(SELECTION_LIMIT, photos.length) : 0;
  elements.selectAll.disabled = selectable === 0 || photos.slice(0, selectable).every((photo) => selectedMediaIds.has(photo.id));
  const hasDirectMedia = (folderTree.nodes.get(selectedFolder)?.direct.count ?? 0) > 0 && Boolean(selectedFolder);
  elements.downloadManifest.disabled = !navigator.onLine || !hasDirectMedia;
  elements.createPortabilityPackage.disabled = !navigator.onLine || !hasDirectMedia;
}

function resetSimilarityReview() {
  similarityAnalysisToken += 1;
  clearTimeout(similarityJobPollTimer);
  similarityJobPollTimer = null;
  similarityAnalysisRunning = false;
  similarityJob = null;
  similarityReview = null;
  similarityReviewSelectionKey = '';
  similarityReviewError = '';
  similaritySurveyGroupId = '';
  similarityCompare = null;
  renderSimilarityReview();
}

function similaritySpanLabel(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '同一時刻';
  return `${new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 1 }).format(seconds)} 秒`;
}

function toggleSimilaritySurvey(groupId) {
  const group = similarityGroupById(similarityReview, groupId);
  if (!group) return;
  similaritySurveyGroupId = similaritySurveyGroupId === group.id ? '' : group.id;
  if (similaritySurveyGroupId) similarityCompare = null;
  renderSimilarityReview();
  if (!similaritySurveyGroupId) return;
  requestAnimationFrame(() => {
    document.querySelector(`[data-similar-survey="${CSS.escape(group.id)}"]`)
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
}

function toggleSimilarityCompare(groupId) {
  const group = similarityGroupById(similarityReview, groupId);
  if (!group || group.captures.length < 2) return;
  if (similarityCompare?.groupId === group.id) similarityCompare = null;
  else {
    similarityCompare = { groupId: group.id, ...createSimilarityCompare(group.captures.length) };
    similaritySurveyGroupId = '';
  }
  renderSimilarityReview();
  if (!similarityCompare) return;
  requestAnimationFrame(() => {
    document.querySelector(`[data-similar-compare="${CSS.escape(group.id)}"]`)
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
}

async function openSimilarityViewer(group, mediaId) {
  if (!group || similarityViewerContext) return;
  try {
    const groupPhotos = await Promise.all(group.captures.map(async (capture) => {
      const loaded = photos.find((photo) => photo.id === capture.mediaId);
      if (loaded) return loaded;
      return (await requestJson(`/api/photos/${capture.mediaId}`)).photo;
    }));
    similarityViewerContext = {
      photos, visiblePhotos, total, hasMore, selectedIndex, editCounts: { ...editCounts },
    };
    photos = groupPhotos;
    visiblePhotos = groupPhotos;
    total = groupPhotos.length;
    hasMore = false;
    selectedIndex = -1;
    openViewer(mediaId);
  } catch (error) {
    setNotice(`無法開啟相似照片：${error.message}`);
  }
}

function restoreSimilarityViewerContext() {
  if (!similarityViewerContext) return;
  ({ photos, visiblePhotos, total, hasMore, selectedIndex, editCounts } = similarityViewerContext);
  similarityViewerContext = null;
  render();
  saveNavigation(visiblePhotos[selectedIndex]?.id ?? null);
  loadPage({ reset: true, quiet: true });
}

function similarityCaptureCard(capture, group, { survey = false, position = 0, total = 0 } = {}) {
  const photo = photos.find((item) => item.id === capture.mediaId);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = survey ? 'similar-survey-card' : 'similar-capture';
  button.dataset.mediaId = capture.mediaId;
  const image = document.createElement('img');
  image.loading = 'lazy';
  image.decoding = 'async';
  image.src = previewUrl(capture.mediaId, survey ? 640 : 320);
  image.alt = capture.name || photo?.name || '相似照片';
  const copy = document.createElement('span');
  copy.className = survey ? 'similar-survey-copy' : 'similar-capture-copy';
  const difference = capture.visualDistanceFromPrevious === null
    ? '群組起點'
    : `與前張差異 ${capture.visualDistanceFromPrevious}`;
  copy.append(
    Object.assign(document.createElement('strong'), { textContent: capture.name || photo?.name || capture.mediaId }),
    Object.assign(document.createElement('span'), { textContent: captureTime(capture.capturedAt) || '無拍攝時間' }),
    Object.assign(document.createElement('span'), { textContent: survey ? `${position} / ${total} · ${difference}` : difference }),
  );
  button.append(image, copy);
  button.addEventListener('click', () => openSimilarityViewer(group, capture.mediaId));
  return button;
}

function similaritySurvey(group) {
  const section = document.createElement('section');
  section.className = 'similar-survey';
  section.dataset.similarSurvey = group.id;
  section.setAttribute('aria-label', `相似群組 ${group.number} 並排檢視`);
  const heading = document.createElement('div');
  heading.className = 'similar-survey-heading';
  const copy = document.createElement('div');
  copy.append(
    Object.assign(document.createElement('strong'), { textContent: `群組 ${group.number} · 放大比較` }),
    Object.assign(document.createElement('span'), { textContent: '依拍攝順序排列；點照片可進入單張檢視。' }),
  );
  const close = Object.assign(document.createElement('button'), { type: 'button', textContent: '收起' });
  close.addEventListener('click', () => toggleSimilaritySurvey(group.id));
  heading.append(copy, close);
  const grid = document.createElement('div');
  grid.className = 'similar-survey-grid';
  grid.append(...group.captures.map((capture, index) => similarityCaptureCard(capture, group, {
    survey: true, position: index + 1, total: group.captures.length,
  })));
  section.append(heading, grid);
  return section;
}

function similarityComparePanel(group) {
  const section = document.createElement('section');
  section.className = 'similar-compare';
  section.dataset.similarCompare = group.id;
  section.setAttribute('aria-label', `相似群組 ${group.number} 雙張同步比較`);

  const heading = document.createElement('div');
  heading.className = 'similar-compare-heading';
  const copy = document.createElement('div');
  copy.append(
    Object.assign(document.createElement('strong'), { textContent: `群組 ${group.number} · 雙張比較` }),
    Object.assign(document.createElement('span'), { textContent: '放大後拖曳任一張，兩邊會同步移動。' }),
  );
  const close = Object.assign(document.createElement('button'), { type: 'button', textContent: '收起' });
  close.addEventListener('click', () => toggleSimilarityCompare(group.id));
  heading.append(copy, close);

  const selectors = document.createElement('div');
  selectors.className = 'similar-compare-selectors';
  const stage = document.createElement('div');
  stage.className = 'similar-compare-stage';
  const paneRecords = [];

  const renderPanes = () => {
    for (const record of paneRecords) {
      const index = similarityCompare[`${record.side}Index`];
      const capture = group.captures[index];
      record.select.value = String(index);
      record.image.src = previewUrl(capture.mediaId, 1600);
      record.image.alt = capture.name || `${record.label}比較照片`;
      record.name.textContent = `${index + 1} / ${group.captures.length} · ${capture.name || capture.mediaId}`;
      record.open.onclick = () => openSimilarityViewer(group, capture.mediaId);
    }
  };

  const applyTransform = () => {
    const transform = `translate3d(${similarityCompare.x}px, ${similarityCompare.y}px, 0) scale(${similarityCompare.scale})`;
    for (const record of paneRecords) record.image.style.transform = transform;
    section.querySelector('.similar-compare-zoom-value').textContent = `${Math.round(similarityCompare.scale * 100)}%`;
    section.classList.toggle('zoomed', similarityCompare.scale > 1.001);
  };

  for (const [side, label] of [['left', '左圖'], ['right', '右圖']]) {
    const field = document.createElement('label');
    field.append(Object.assign(document.createElement('span'), { textContent: label }));
    const select = document.createElement('select');
    select.setAttribute('aria-label', `${label}照片`);
    select.append(...group.captures.map((capture, index) => Object.assign(document.createElement('option'), {
      value: String(index), textContent: `${index + 1}. ${capture.name || capture.mediaId}`,
    })));
    field.append(select);
    selectors.append(field);

    const pane = document.createElement('div');
    pane.className = 'similar-compare-pane';
    pane.dataset.side = side;
    const image = document.createElement('img');
    image.decoding = 'async';
    image.draggable = false;
    const name = document.createElement('span');
    name.className = 'similar-compare-name';
    pane.append(image, name);
    stage.append(pane);

    const open = Object.assign(document.createElement('button'), {
      type: 'button', className: 'similar-compare-open', textContent: `${label}單張檢視`,
    });
    paneRecords.push({ side, label, field, select, pane, image, name, open });
    select.addEventListener('change', () => {
      similarityCompare = {
        groupId: group.id,
        ...selectSimilarityCompare(similarityCompare, side, Number(select.value), group.captures.length),
      };
      renderPanes();
      applyTransform();
    });

    let drag = null;
    pane.addEventListener('pointerdown', (event) => {
      if (similarityCompare.scale <= 1.001 || event.button > 0) return;
      event.preventDefault();
      pane.setPointerCapture(event.pointerId);
      drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, originX: similarityCompare.x, originY: similarityCompare.y };
    });
    pane.addEventListener('pointermove', (event) => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      similarityCompare = {
        groupId: group.id,
        ...transformSimilarityCompare(similarityCompare, {
          x: drag.originX + event.clientX - drag.x,
          y: drag.originY + event.clientY - drag.y,
        }, pane.clientWidth, pane.clientHeight),
      };
      applyTransform();
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      pane.addEventListener(type, () => { drag = null; });
    }
    pane.addEventListener('dblclick', () => {
      similarityCompare = similarityCompare.scale > 1.001
        ? { groupId: group.id, ...resetSimilarityCompare(similarityCompare) }
        : { groupId: group.id, ...transformSimilarityCompare(similarityCompare, { scale: 2 }, pane.clientWidth, pane.clientHeight) };
      applyTransform();
    });
  }

  const toolbar = document.createElement('div');
  toolbar.className = 'similar-compare-toolbar';
  const zoomOut = Object.assign(document.createElement('button'), { type: 'button', textContent: '−', ariaLabel: '縮小同步比較' });
  const zoomValue = Object.assign(document.createElement('output'), { className: 'similar-compare-zoom-value' });
  const zoomIn = Object.assign(document.createElement('button'), { type: 'button', textContent: '＋', ariaLabel: '放大同步比較' });
  const reset = Object.assign(document.createElement('button'), { type: 'button', textContent: '重設' });
  const changeZoom = (amount) => {
    const pane = paneRecords[0].pane;
    similarityCompare = {
      groupId: group.id,
      ...transformSimilarityCompare(similarityCompare, { scale: similarityCompare.scale + amount }, pane.clientWidth, pane.clientHeight),
    };
    applyTransform();
  };
  zoomOut.addEventListener('click', () => changeZoom(-0.5));
  zoomIn.addEventListener('click', () => changeZoom(0.5));
  reset.addEventListener('click', () => {
    similarityCompare = { groupId: group.id, ...resetSimilarityCompare(similarityCompare) };
    applyTransform();
  });
  toolbar.append(zoomOut, zoomValue, zoomIn, reset, ...paneRecords.map((record) => record.open));
  section.append(heading, selectors, stage, toolbar);
  renderPanes();
  applyTransform();
  return section;
}

function renderSimilarityReview() {
  const visible = similarityAnalysisRunning || similarityReview || similarityReviewError;
  elements.similarReviewPanel.hidden = !visible;
  elements.similarReviewPanel.setAttribute('aria-busy', String(similarityAnalysisRunning));
  const jobStatus = similarityJob?.status;
  elements.pauseSimilarReview.hidden = !['queued', 'running'].includes(jobStatus)
    || similarityJob?.pauseRequested;
  elements.resumeSimilarReview.hidden = jobStatus !== 'paused';
  elements.cancelSimilarReview.hidden = !['queued', 'running', 'paused'].includes(jobStatus)
    || similarityJob?.cancelRequested;
  if (!visible) {
    statusText(elements.similarReviewStatus, '');
    elements.similarReviewNote.textContent = '';
    elements.similarReviewGroups.replaceChildren();
    return;
  }

  if (similarityAnalysisRunning) {
    const progress = similarityJob?.totalUnits > 0
      ? ` · ${similarityJob.completedUnits} / ${similarityJob.totalUnits}`
      : '';
    if (jobStatus === 'paused') {
      statusText(elements.similarReviewStatus, `分析已暫停${progress}`);
      elements.similarReviewNote.textContent = '進度已保存；按「繼續」會利用既有代理特徵安全續跑。';
    } else if (similarityJob?.pauseRequested) {
      statusText(elements.similarReviewStatus, `目前照片完成後暫停${progress}`);
      elements.similarReviewNote.textContent = '不會中斷正在產生的代理圖；完成目前照片後即暫停。';
    } else if (similarityJob?.cancelRequested) {
      statusText(elements.similarReviewStatus, `目前照片完成後取消${progress}`);
      elements.similarReviewNote.textContent = '取消只停止分析，不會修改照片、旗幟或標記。';
    } else {
      statusText(elements.similarReviewStatus, selectedMediaIds.size === 1
        ? `正在以所選照片為參考，搜尋同資料夾的相近照片${progress}`
        : `正在以本機代理圖分析；可以繼續瀏覽其他照片${progress}`);
      elements.similarReviewNote.textContent = '工作進度會保存；服務重啟後可安全續跑。目前不會選最佳張或修改任何標記。';
    }
    elements.similarReviewGroups.replaceChildren(Object.assign(document.createElement('div'), {
      className: 'similar-empty', textContent: jobStatus === 'paused' ? '已暫停' : '分析中…',
    }));
    return;
  }

  if (similarityReviewError) {
    statusText(elements.similarReviewStatus, '分析未完成');
    elements.similarReviewNote.textContent = '選取內容仍完整保留，請稍後再試。';
    elements.similarReviewGroups.replaceChildren(Object.assign(document.createElement('div'), {
      className: 'similar-empty', textContent: similarityReviewError,
    }));
    return;
  }

  const review = similarityReview;
  statusText(elements.similarReviewStatus, review.referenceSearch
    ? `${review.groupCount} 組 · 參考照片搜尋`
    : `${review.groupCount} 組 · 分析 ${review.captureCount} 次快門`);
  const singletonNote = review.discardedSingletons > 0
    ? `；${review.discardedSingletons} 張在視覺切分後沒有相似夥伴，未列入群組`
    : '';
  elements.similarReviewNote.textContent = `結果只供人工比較，不會選最佳張或修改標記${singletonNote}。點選縮圖可開啟單張檢視。`;
  if (review.groupCount === 0) {
    elements.similarReviewGroups.replaceChildren(Object.assign(document.createElement('div'), {
      className: 'similar-empty',
      textContent: review.referenceSearch
        ? '參考照片前後沒有找到同時間且代理圖相近的照片。照片與標記都維持原狀。'
        : '這次選取中沒有找到至少兩張、同時間且代理圖相近的照片。所有照片都維持原狀。',
    }));
    return;
  }

  const groups = review.groups.map((group) => {
    const article = document.createElement('article');
    article.className = 'similar-group';
    const heading = document.createElement('div');
    heading.className = 'similar-group-heading';
    const description = document.createElement('div');
    description.append(
      Object.assign(document.createElement('strong'), { textContent: `相似群組 ${group.number}` }),
      Object.assign(document.createElement('span'), {
        textContent: `${group.captureCount} 次快門 · ${group.assetCount} 個檔案 · ${similaritySpanLabel(group.spanSeconds)}`,
      }),
      Object.assign(document.createElement('span'), {
        className: 'similar-group-reasons', textContent: group.reasons.join(' · '),
      }),
    );
    const actions = document.createElement('div');
    actions.className = 'similar-group-actions';
    const surveyButton = Object.assign(document.createElement('button'), {
      type: 'button', textContent: similaritySurveyGroupId === group.id ? '收起比較' : '放大比較',
    });
    surveyButton.setAttribute('aria-expanded', String(similaritySurveyGroupId === group.id));
    surveyButton.addEventListener('click', () => toggleSimilaritySurvey(group.id));
    const compareButton = Object.assign(document.createElement('button'), {
      type: 'button', textContent: similarityCompare?.groupId === group.id ? '收起雙張' : '雙張比較',
    });
    compareButton.setAttribute('aria-expanded', String(similarityCompare?.groupId === group.id));
    compareButton.addEventListener('click', () => toggleSimilarityCompare(group.id));
    actions.append(
      Object.assign(document.createElement('span'), {
        className: 'similar-group-badge',
        textContent: group.confidence === 'high' ? '代理圖接近' : '請人工確認',
      }),
      surveyButton,
      compareButton,
    );
    heading.append(description, actions);
    const captures = document.createElement('div');
    captures.className = 'similar-captures';
    captures.setAttribute('aria-label', `相似群組 ${group.number} 的照片`);
    captures.append(...group.captures.map((capture) => similarityCaptureCard(capture, group)));
    article.append(heading, captures);
    if (similaritySurveyGroupId === group.id) article.append(similaritySurvey(group));
    if (similarityCompare?.groupId === group.id) article.append(similarityComparePanel(group));
    return article;
  });
  elements.similarReviewGroups.replaceChildren(...groups);
}

function scheduleSimilarityJobPoll(token, delay = 500) {
  clearTimeout(similarityJobPollTimer);
  similarityJobPollTimer = setTimeout(() => pollSimilarityJob(token), delay);
}

function acceptSimilarityJob(job, token) {
  if (token !== similarityAnalysisToken) return;
  similarityJob = job;
  if (job.status === 'completed') {
    similarityReview = presentSimilarityResult(job.result);
    similarityAnalysisRunning = false;
  } else if (job.status === 'failed' || job.status === 'canceled') {
    similarityReviewError = job.status === 'canceled' ? '分析已取消；照片與標記都維持原狀。' : job.error;
    similarityAnalysisRunning = false;
  } else {
    similarityAnalysisRunning = true;
  }
  renderSimilarityReview();
  updateSelectionToolbar();
  if (['queued', 'running'].includes(job.status)) scheduleSimilarityJobPoll(token);
}

async function pollSimilarityJob(token) {
  if (token !== similarityAnalysisToken || !similarityJob?.id) return;
  try {
    const response = await requestJson(`/api/similarity-jobs/${similarityJob.id}`);
    acceptSimilarityJob(response.job, token);
  } catch (error) {
    if (token !== similarityAnalysisToken) return;
    similarityReviewError = error.message;
    similarityAnalysisRunning = false;
    renderSimilarityReview();
    updateSelectionToolbar();
  }
}

async function updateSimilarityJob(action) {
  if (!similarityJob?.id) return;
  const token = similarityAnalysisToken;
  try {
    const response = await requestJson(`/api/similarity-jobs/${similarityJob.id}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    acceptSimilarityJob(response.job, token);
  } catch (error) {
    if (token !== similarityAnalysisToken) return;
    similarityReviewError = error.message;
    similarityAnalysisRunning = false;
    renderSimilarityReview();
    updateSelectionToolbar();
  }
}

async function analyzeSimilarSelection() {
  const mediaIds = [...selectedMediaIds];
  if (mediaIds.length < 1 || similarityAnalysisRunning || !navigator.onLine) return;
  const selectionKey = similaritySelectionKey(mediaIds);
  const token = ++similarityAnalysisToken;
  similarityAnalysisRunning = true;
  similarityReview = null;
  similarityReviewError = '';
  similaritySurveyGroupId = '';
  similarityCompare = null;
  similarityJob = null;
  similarityReviewSelectionKey = selectionKey;
  renderSimilarityReview();
  updateSelectionToolbar();
  queueMicrotask(() => elements.similarReviewPanel.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  try {
    const response = await requestJson('/api/similarity-jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mediaIds }),
    });
    if (token !== similarityAnalysisToken
      || selectionKey !== similarityReviewSelectionKey
      || selectionKey !== similaritySelectionKey(selectedMediaIds)) return;
    acceptSimilarityJob(response.job, token);
  } catch (error) {
    if (token !== similarityAnalysisToken) return;
    similarityReviewError = error.message;
    similarityAnalysisRunning = false;
    renderSimilarityReview();
    updateSelectionToolbar();
  }
}

function selectedPhotos() {
  return photos.filter((photo) => selectedMediaIds.has(photo.id));
}

// 分享到相簿 takes every still photo: edited RAWs with their edits, unedited
// RAWs with the default (camera) look, camera JPEGs as they are.
function isIphoneBatchCandidate(photo) {
  return photo.mediaType === 'raw' || photo.mediaType === 'jpeg';
}

function renderIphoneBatch() {
  const batch = iphoneBatch;
  if (!batch) return;
  const summary = summarizeIphoneBatch(batch.jobs);
  const parts = [];
  if (batch.phase === 'creating') parts.push('建立工作中…');
  else if (batch.phase === 'rendering') parts.push(`製作中 ${summary.completed} / ${summary.total}`);
  else if (batch.phase === 'fetching') parts.push(`下載到此裝置 ${batch.fetched ?? 0} / ${summary.completed}`);
  else if (batch.phase === 'ready') parts.push(`${batch.files.length} 張可存入照片`);
  else if (batch.phase === 'error') parts.push(batch.error);
  if (summary.failed) parts.push(`${summary.failed} 張失敗`);
  if (batch.skipped.length) parts.push(`略過 ${batch.skipped.length} 張`);
  elements.iphoneBatchProgress.textContent = parts.join(' · ');
  elements.iphoneBatchBar.max = Math.max(1, summary.total);
  elements.iphoneBatchBar.value = summary.completed;
  const notes = [
    ...batch.skipped.map((entry) => `${entry.name ?? '未知項目'}：${entry.message}`),
    ...batch.jobs.filter((job) => !['completed', 'queued', 'running'].includes(job.status))
      .map((job) => `${job.mediaName}：${job.error || '輸出失敗'}`),
  ];
  elements.iphoneBatchSkipped.replaceChildren(...notes.map((text) => {
    const item = document.createElement('li');
    item.textContent = text;
    return item;
  }));
  elements.retryIphoneBatch.hidden = !(summary.settled && summary.failed && batch.phase !== 'creating');
  elements.saveIphoneBatch.disabled = batch.phase !== 'ready' || !batch.files.length;
  // Download straight from the Mac once the renders are done (no need to wait
  // for the copies this device fetches for the share sheet).
  const downloadButton = document.querySelector('#download-iphone-batch');
  if (downloadButton) {
    const done = batch.jobs.filter((job) => job.status === 'completed' && job.downloadUrl).length;
    downloadButton.disabled = !summary.settled || done === 0;
    downloadButton.textContent = done > 1 ? `下載 JPEG（${done} 張 zip）` : '下載 JPEG';
    // On a computer the download is the main action; the share sheet is secondary.
    const desktop = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    downloadButton.classList.toggle('primary', desktop);
    elements.saveIphoneBatch.classList.toggle('primary', !desktop);
  }
  elements.saveIphoneBatch.textContent = batch.phase === 'ready' && batch.files.length
    ? `存到照片（${batch.files.length} 張）` : '存到照片';
  if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    elements.saveIphoneBatch.textContent = batch.phase === 'ready' && batch.files.length ? `分享…（${batch.files.length} 張）` : '分享…';
  }
  // The panel sits above the gallery and can be scrolled out of sight: the
  // bar's 操作 button carries the progress and leads back to it, and the page
  // comes back to it once the photos are ready to save (that needs a tap).
  const barButton = document.querySelector('#open-batch-drawer');
  if (barButton) {
    barButton.textContent = batch.phase === 'ready' ? `存到照片 ${batch.files.length} ▸`
      : batch.phase === 'error' ? '存相簿失敗 ▸'
        : `存相簿 ${summary.completed}/${summary.total || batch.mediaIds.length}`;
    barButton.classList.add('batch-progress');
  }
  if (batch.phase === 'ready' && !batch.revealed) {
    batch.revealed = true;
    revealIphoneBatch();
  }
}

function revealIphoneBatch() {
  elements.iphoneBatchPanel.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function resetBatchBarButton() {
  const barButton = document.querySelector('#open-batch-drawer');
  if (!barButton) return;
  barButton.textContent = '操作 ▸';
  barButton.classList.remove('batch-progress');
}

function closeIphoneBatch() {
  iphoneBatchToken += 1;
  clearTimeout(iphoneBatchPollTimer);
  iphoneBatchPollTimer = null;
  iphoneBatch = null;
  elements.iphoneBatchPanel.hidden = true;
  resetBatchBarButton();
  updateSelectionToolbar();
}

async function startIphoneBatch(mediaIds = null) {
  const ids = mediaIds ?? selectedPhotos().filter(isIphoneBatchCandidate).map((photo) => photo.id);
  if (!ids.length || ids.length > IPHONE_BATCH_LIMIT || !navigator.onLine) return;
  clearTimeout(iphoneBatchPollTimer);
  const token = ++iphoneBatchToken;
  const ignored = mediaIds ? [] : selectedPhotos().filter((photo) => !isIphoneBatchCandidate(photo))
    .map((photo) => ({ name: photo.name, message: photo.mediaType === 'video' ? '影片不能存成照片' : '這個格式不能存成照片' }));
  iphoneBatch = { mediaIds: ids, jobs: [], skipped: ignored, files: [], phase: 'creating', busy: true };
  elements.iphoneBatchPanel.hidden = false;
  renderIphoneBatch();
  updateSelectionToolbar();
  revealIphoneBatch();
  try {
    const result = await requestJson('/api/iphone-exports/batch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mediaIds: ids, includeUnedited: true }),
    });
    if (token !== iphoneBatchToken) return;
    iphoneBatch.jobs = result.jobs;
    iphoneBatch.skipped = [...ignored, ...result.skipped];
    iphoneBatch.phase = 'rendering';
    await pollIphoneBatch(token);
  } catch (error) {
    if (token !== iphoneBatchToken) return;
    Object.assign(iphoneBatch, { phase: 'error', error: error.message, busy: false });
    renderIphoneBatch();
    updateSelectionToolbar();
  }
}

async function pollIphoneBatch(token) {
  const batch = iphoneBatch;
  if (!batch || token !== iphoneBatchToken) return;
  if (batch.jobs.length) {
    try {
      const { jobs } = await requestJson(`/api/iphone-exports?ids=${encodeURIComponent(batch.jobs.map((job) => job.id).join(','))}`);
      if (token !== iphoneBatchToken) return;
      const byId = new Map(jobs.map((job) => [job.id, job]));
      batch.jobs = batch.jobs.map((job) => byId.get(job.id) ?? job);
    } catch (error) {
      if (token !== iphoneBatchToken) return;
      renderIphoneBatch();
      iphoneBatchPollTimer = setTimeout(() => pollIphoneBatch(token), 4000);
      return;
    }
  }
  renderIphoneBatch();
  if (!summarizeIphoneBatch(batch.jobs).settled) {
    iphoneBatchPollTimer = setTimeout(() => pollIphoneBatch(token), 1500);
    return;
  }
  batch.phase = 'fetching';
  batch.fetched = 0;
  renderIphoneBatch();
  try {
    const counted = async (url, options) => {
      const response = await fetch(url, options);
      if (token === iphoneBatchToken) { batch.fetched += 1; renderIphoneBatch(); }
      return response;
    };
    const files = await prepareIphoneShareFiles(batch.jobs, { fetchImpl: counted });
    if (token !== iphoneBatchToken) return;
    Object.assign(batch, { files, phase: files.length ? 'ready' : 'error', busy: false,
      error: files.length ? '' : '沒有可分享的成品' });
  } catch (error) {
    if (token !== iphoneBatchToken) return;
    Object.assign(batch, { phase: 'error', error: error.message, busy: false });
  }
  renderIphoneBatch();
  updateSelectionToolbar();
}

function downloadIphoneBatch() {
  const batch = iphoneBatch;
  if (!batch) return;
  const done = batch.jobs.filter((job) => job.status === 'completed' && job.downloadUrl);
  if (!done.length) return;
  const url = done.length === 1 ? done[0].downloadUrl
    : `/api/iphone-exports/archive?ids=${encodeURIComponent(done.map((job) => job.id).join(','))}`;
  downloadIphoneExport(url);
  showToast(done.length === 1 ? '開始下載 JPEG' : `開始下載 ${done.length} 張 JPEG（zip）`);
}

function saveIphoneBatch() {
  const batch = iphoneBatch;
  if (!batch || batch.phase !== 'ready') return;
  // No await before share(): iOS requires the tap's user activation.
  shareIphoneFiles(batch.files, batch.jobs, { fallback: downloadIphoneExport })
    .then((result) => showToast(result === 'shared'
      ? '已開啟分享表；選「儲存影像」即可存入照片'
      : `此瀏覽器不支援一次分享，已改為下載 ${batch.files.length} 個 JPEG`))
    .catch((error) => { if (error?.name !== 'AbortError') showToast(`分享失敗：${error.message}`); });
}

// Capture time correction: a reference photo names the camera; the offset comes
// from the phone clock seen in that photo, or is typed. Preview first, then
// apply exactly what was previewed.
let timePlanned = null; // { key, count } of the last preview

function parseTimeOffset(text) {
  const value = String(text ?? '').trim().replace(/[＋]/gu, '+').replace(/[－−]/gu, '-');
  const match = value.match(/^([+-])?\s*(?:(\d+):)?(?:(\d{1,2}):)?(\d{1,2})$|^([+-])?\s*(\d+)\s*(?:s|秒)?$/u);
  if (!match) throw new TypeError('差值格式：+0:03:12、-1:00:00 或 +192（秒）');
  if (match[6] !== undefined) return (match[5] === '-' ? -1 : 1) * Number(match[6]);
  const parts = [match[2], match[3], match[4]].filter((part) => part !== undefined).map(Number);
  while (parts.length < 3) parts.unshift(0);
  const [hours, minutes, seconds] = parts;
  if (minutes > 59 || seconds > 59) throw new TypeError('分與秒須在 0–59');
  return (match[1] === '-' ? -1 : 1) * (hours * 3600 + minutes * 60 + seconds);
}

function describeTimeOffset(seconds) {
  if (!seconds) return '不調整';
  const size = Math.abs(seconds);
  const days = Math.floor(size / 86400);
  const hours = Math.floor((size % 86400) / 3600);
  const minutes = Math.floor((size % 3600) / 60);
  const rest = size % 60;
  const words = [days && `${days} 天`, hours && `${hours} 小時`, minutes && `${minutes} 分`, rest && `${rest} 秒`]
    .filter(Boolean).join(' ');
  return `${seconds > 0 ? '相機慢' : '相機快'} ${words}（${seconds > 0 ? '往後' : '往前'}調 ${seconds > 0 ? '+' : '−'}${size} 秒）`;
}

// The reference is the first selected photo, or the photo the viewer's
// 以這張校正相機時間 was used on (until the panel is closed).
let timeReferenceOverride = null;
function timeReferenceId() {
  return timeReferenceOverride ?? [...selectedMediaIds][0] ?? null;
}

function timeRequestBody() {
  const body = {
    referenceMediaId: timeReferenceId(),
    scope: document.querySelector('input[name="time-scope"]:checked')?.value ?? 'folder',
  };
  if (body.scope === 'selection') body.mediaIds = [...selectedMediaIds];
  if ((document.querySelector('input[name="time-mode"]:checked')?.value ?? 'phone') === 'phone') {
    if (!elements.timePhone.value) throw new TypeError('請輸入照片裡手機顯示的時間');
    body.referenceTime = elements.timePhone.value.length === 16 ? `${elements.timePhone.value}:00` : elements.timePhone.value;
  } else {
    body.offsetSeconds = parseTimeOffset(elements.timeOffset.value);
  }
  return body;
}

function invalidateTimePlan() {
  timePlanned = null;
  elements.applyTime.disabled = true;
}

function localTimeLabel(value) {
  return value ? value.replace('T', ' ') : '—';
}

async function loadTimeBatches() {
  try {
    const { batches } = await requestJson('/api/time-corrections?limit=5');
    elements.timeBatches.replaceChildren(...batches.map((batch) => {
      const row = document.createElement('div');
      row.className = 'time-batch';
      const label = document.createElement('span');
      const when = new Date(batch.createdAt).toLocaleString('zh-TW', { hour12: false });
      label.textContent = `${when} · ${batch.cameraModel ?? '未知機型'} · ${batch.count} 張 · ${describeTimeOffset(batch.offsetSeconds)}${batch.undoneAt ? ' · 已撤銷' : ''}`;
      row.append(label);
      if (!batch.undoneAt) {
        const undo = Object.assign(document.createElement('button'), { type: 'button', textContent: '撤銷' });
        undo.addEventListener('click', () => undoTimeBatch(batch.id, undo));
        row.append(undo);
      }
      return row;
    }));
  } catch (error) {
    elements.timeBatches.replaceChildren();
  }
}

async function openTimePanel() {
  if (!timeReferenceId()) return;
  invalidateTimePlan();
  elements.timePanel.hidden = false;
  showTimeReferenceImage();
  // From the viewer there is no selection to apply to: the folder it is.
  const selectionScope = document.querySelector('input[name="time-scope"][value="selection"]');
  selectionScope.disabled = Boolean(timeReferenceOverride) && selectedMediaIds.size === 0;
  if (selectionScope.disabled) document.querySelector('input[name="time-scope"][value="folder"]').checked = true;
  elements.timeReference.textContent = '讀取參考照片…';
  statusText(elements.timePreview, '');
  loadTimeBatches();
  try {
    const { plan } = await requestJson('/api/time-corrections/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ referenceMediaId: timeReferenceId(), offsetSeconds: 0 }),
    });
    const ref = plan.reference;
    const corrected = ref.currentOffsetSeconds ? `；目前已校正：${describeTimeOffset(ref.currentOffsetSeconds)}` : '';
    const others = selectedMediaIds.size > 1 ? '（多選時以第一張為參考；要換參考，先只選那一張）' : '';
    elements.timeReference.textContent = `參考：${ref.name} · ${ref.cameraModel} · 相機時間 ${localTimeLabel(ref.cameraTime)}${corrected}${others}`;
    elements.timePhone.value = ref.cameraTime ?? '';
  } catch (error) {
    elements.timeReference.textContent = error.message;
  }
}

// The reference photo itself, to read the phone clock in it: tap to zoom in
// (to the tapped spot) and out; drag the zoomed photo to look around.
function showTimeReferenceImage() {
  const image = document.querySelector('#time-reference-img');
  const frame = document.querySelector('#time-reference-frame');
  const id = timeReferenceId();
  frame.classList.remove('zoomed');
  image.hidden = !id;
  if (id) image.src = previewUrl(id, 1600);
}

function toggleTimeReferenceZoom(event) {
  const frame = document.querySelector('#time-reference-frame');
  const image = document.querySelector('#time-reference-img');
  if (image.hidden) return;
  const box = image.getBoundingClientRect();
  const fx = (event.clientX - box.left) / box.width;
  const fy = (event.clientY - box.top) / box.height;
  const zoomed = frame.classList.toggle('zoomed');
  if (zoomed) {
    requestAnimationFrame(() => {
      frame.scrollLeft = fx * frame.scrollWidth - frame.clientWidth / 2;
      frame.scrollTop = fy * frame.scrollHeight - frame.clientHeight / 2;
    });
  }
}

async function previewTimeCorrection() {
  let body;
  try {
    body = timeRequestBody();
  } catch (error) {
    statusText(elements.timePreview, error.message, { warn: true });
    return;
  }
  elements.previewTime.disabled = true;
  try {
    const { plan } = await requestJson('/api/time-corrections/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const lines = [
      `${describeTimeOffset(plan.offsetSeconds)}`,
      `將校正 ${plan.count} 張 ${plan.reference.cameraModel}${plan.scope === 'folder' ? `（資料夾 ${plan.reference.folder || '根目錄'}）` : '（所選）'}`,
    ];
    if (plan.range) {
      lines.push(`第一張 ${localTimeLabel(plan.range.firstBefore)} → ${localTimeLabel(plan.range.firstAfter)}`);
      lines.push(`最後一張 ${localTimeLabel(plan.range.lastBefore)} → ${localTimeLabel(plan.range.lastAfter)}`);
    }
    const notes = [
      plan.skipped.otherCamera && `其他機型 ${plan.skipped.otherCamera} 張不動`,
      plan.skipped.noTime && `沒有拍攝時間 ${plan.skipped.noTime} 張略過`,
      plan.replacing && `${plan.replacing} 張原有校正會被取代`,
    ].filter(Boolean);
    if (notes.length) lines.push(notes.join('；'));
    statusText(elements.timePreview, lines.join('\n'), { warn: plan.count === 0 || plan.offsetSeconds === 0 && !plan.replacing });
    timePlanned = plan.count > 0 ? { key: JSON.stringify(body), count: plan.count } : null;
    elements.applyTime.disabled = !timePlanned;
  } catch (error) {
    statusText(elements.timePreview, error.message, { warn: true });
    invalidateTimePlan();
  } finally {
    elements.previewTime.disabled = false;
  }
}

async function applyTimeCorrection() {
  let body;
  try {
    body = timeRequestBody();
  } catch (error) {
    statusText(elements.timePreview, error.message, { warn: true });
    return;
  }
  if (!timePlanned || timePlanned.key !== JSON.stringify(body)) {
    invalidateTimePlan();
    statusText(elements.timePreview, '設定已變更，請重新預覽', { warn: true });
    return;
  }
  elements.applyTime.disabled = true;
  try {
    const { batch } = await requestJson('/api/time-corrections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, expectedCount: timePlanned.count }),
    });
    invalidateTimePlan();
    showToast(`已校正 ${batch.count} 張 ${batch.cameraModel}；可在面板撤銷`);
    statusText(elements.timePreview, '');
    loadTimeBatches();
    await loadPage({ reset: true });
  } catch (error) {
    statusText(elements.timePreview, error.message, { warn: true });
    invalidateTimePlan();
  }
}

async function undoTimeBatch(batchId, button) {
  button.disabled = true;
  try {
    const result = await requestJson(`/api/time-corrections/${batchId}/undo`, { method: 'POST' });
    showToast(`已撤銷 ${result.restored} 張${result.kept ? `；${result.kept} 張之後又被校正過，維持新值` : ''}`);
    loadTimeBatches();
    await loadPage({ reset: true });
  } catch (error) {
    showToast(error.message);
    button.disabled = false;
  }
}

function openLocationPanel() {
  const selected = selectedPhotos();
  const protectedCount = selected.filter((photo) => photo.sourceGps || photo.location).length;
  elements.locationExisting.textContent = `已選 ${selected.length} 項，其中 ${protectedCount} 項已有 GPS／位置`;
  elements.locationOverwrite.checked = false;
  elements.locationPanel.hidden = false;
  elements.locationName.focus();
}

async function applyBatchLocation() {
  const selected = selectedPhotos();
  if (!selected.length || !navigator.onLine) return;
  if (!elements.locationName.value.trim()
      || elements.locationLatitude.value === '' || elements.locationLongitude.value === '') {
    setNotice('請填寫行政區／捷運站名稱、緯度與經度。');
    return;
  }
  elements.applyLocation.disabled = true;
  try {
    const result = await requestJson('/api/locations/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mediaIds: selected.map((photo) => photo.id),
        location: {
          name: elements.locationName.value,
          precision: elements.locationPrecision.value,
          latitude: Number(elements.locationLatitude.value),
          longitude: Number(elements.locationLongitude.value),
        },
        overwriteExisting: elements.locationOverwrite.checked,
      }),
    });
    const saved = new Map(result.applied.map((location) => [location.mediaId, location]));
    for (const photo of photos) {
      if (saved.has(photo.id)) photo.location = saved.get(photo.id);
    }
    render();
    elements.locationPanel.hidden = true;
    showToast(`已保存 ${result.applied.length} 項位置${result.skipped.length ? `，跳過 ${result.skipped.length} 項已有 GPS` : ''}`);
  } catch (error) {
    setNotice(error.message);
  } finally {
    elements.applyLocation.disabled = false;
  }
}

async function portableMetadataReady() {
  if (!navigator.onLine) {
    setNotice('離線時不能產生可攜資料；標記仍會保存在本機待同步佇列。');
    return false;
  }
  await syncOutbox();
  const counts = await offlineCounts();
  if (counts.pending > 0 || counts.conflicts > 0) {
    setNotice(`尚有 ${counts.pending} 筆待同步、${counts.conflicts} 筆衝突；請先完成同步再產生可攜資料。`);
    return false;
  }
  return true;
}

function triggerDownload(url) {
  const link = document.createElement('a');
  link.href = url;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
}

async function downloadFolderManifest() {
  const folder = selectedFolder;
  if (!folder || !await portableMetadataReady()) return;
  triggerDownload(`/api/portability/manifest?folder=${encodeURIComponent(folder)}`);
}

async function downloadCurrentXmp() {
  const photo = visiblePhotos[selectedIndex];
  if (!photo || photo.mediaType === 'video' || !await portableMetadataReady()) return;
  triggerDownload(`/api/photos/${photo.id}/xmp`);
}

// The last photo picked on its own; Shift+click or a long press on another
// photo selects the run between the two.
let selectionAnchor = null;

function selectRangeTo(mediaId) {
  const order = photos.map((photo) => photo.id);
  const end = order.indexOf(mediaId);
  const start = selectionAnchor ? order.indexOf(selectionAnchor) : -1;
  if (end < 0) return;
  if (start < 0) {
    if (!selectedMediaIds.has(mediaId)) togglePhotoSelection(mediaId);
    selectionAnchor = mediaId;
    return;
  }
  const [from, to] = start <= end ? [start, end] : [end, start];
  let limited = false;
  for (const id of order.slice(from, to + 1)) {
    if (selectedMediaIds.has(id)) continue;
    if (selectedMediaIds.size >= SELECTION_LIMIT) { limited = true; break; }
    selectedMediaIds.add(id);
    const card = elements.gallery.querySelector(`[data-id="${CSS.escape(id)}"]`);
    card?.classList.add('selected');
    card?.setAttribute('aria-pressed', 'true');
  }
  if (limited) setNotice(`一次最多選取 ${SELECTION_LIMIT} 項；請先套用或清除選取。`);
  selectionAnchor = mediaId;
  resetSimilarityReview();
  updateSelectionToolbar();
}

function togglePhotoSelection(mediaId) {
  if (selectedMediaIds.has(mediaId)) {
    selectedMediaIds.delete(mediaId);
  } else if (selectedMediaIds.size >= SELECTION_LIMIT) {
    setNotice(`一次最多選取 ${SELECTION_LIMIT} 項；請先套用或清除選取。`);
    return;
  } else {
    selectedMediaIds.add(mediaId);
  }
  resetSimilarityReview();
  const card = elements.gallery.querySelector(`[data-id="${CSS.escape(mediaId)}"]`);
  if (card) {
    const selected = selectedMediaIds.has(mediaId);
    card.classList.toggle('selected', selected);
    card.setAttribute('aria-pressed', String(selected));
  }
  updateSelectionToolbar();
}

async function queueBatchMarkers() {
  const changes = [
    ['flag', elements.batchFlag.value],
    ['rating', elements.batchRating.value],
    ['color', elements.batchColor.value],
  ].filter(([, value]) => value !== '');
  if (selectedMediaIds.size === 0 || changes.length === 0) {
    setNotice('請先選擇至少一種要套用的標記。');
    return;
  }
  elements.applyBatch.disabled = true;
  const selected = photos.filter((photo) => selectedMediaIds.has(photo.id));
  const rejectNote = changes.some(([field, value]) => field === 'flag' && value === 'reject')
    ? '（淘汰需逐張確認才會隔離）'
    : '';
  await applyMarkerBatch(selected, changes, `已標記 ${selected.length} 張${rejectNote}`);
  updateSelectionToolbar();
}

// Queue marker changes ([field, value] pairs) for `list` through the offline
// outbox, exactly like a tap on each photo, then sync.
// A batch of marker changes with one undo for the whole batch. The toast says
// whether the change has reached the Mac or is still waiting in the outbox.
async function applyMarkerBatch(list, changes, message) {
  const fields = changes.map(([field]) => field);
  const before = list.map((photo) => {
    const marker = photo.marker ?? defaultMarker(photo.id);
    return { photo, values: fields.map((field) => marker[field]) };
  });
  const ids = new Set(list.map((photo) => photo.id));
  const token = {};
  batchToastToken = token;
  const pendingFor = async () => (await allOutbox().catch(() => [])).filter((operation) => ids.has(operation.mediaId)).length;
  const undo = async () => {
    batchToastToken = null;
    // Group photos that had the same earlier values, so each group is one pass.
    const groups = new Map();
    for (const { photo, values } of before) {
      const key = JSON.stringify(values);
      if (!groups.has(key)) groups.set(key, { values, photos: [] });
      groups.get(key).photos.push(photo);
    }
    for (const { values, photos: group } of groups.values()) {
      await queueMarkerChanges(group, fields.map((field, index) => [field, values[index]]));
    }
    showUndoToast(`已還原 ${list.length} 張的標記`);
  };
  await queueMarkerChanges(list, changes);
  showUndoToast(`${message} · ${navigator.onLine ? '同步到 Mac 中…' : '離線，連線後自動同步'}`, undo);
  // Report the outcome when the outbox drains (or stops trying).
  for (let attempt = 0; attempt < 20 && navigator.onLine; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (batchToastToken !== token || elements.undoToast.hidden) return;
    const pending = await pendingFor();
    if (!pending) {
      elements.undoToastMessage.textContent = `${message} · 已同步到 Mac`;
      return;
    }
    if (!syncingOutbox && attempt > 3) {
      elements.undoToastMessage.textContent = `${message} · ${pending} 筆待同步`;
      return;
    }
  }
}

let batchToastToken = null;

async function queueMarkerChanges(list, changes, { redraw = true } = {}) {
  const timestamp = new Date().toISOString();
  for (const photo of list) {
    let marker = photo.marker ?? defaultMarker(photo.id);
    for (const [field, rawValue] of changes) {
      const value = field === 'rating' ? Number(rawValue) : rawValue;
      const operation = {
        key: `${photo.id}:${field}`,
        operationId: `operation-${crypto.randomUUID()}`,
        mediaId: photo.id,
        field,
        value,
        baseVersion: marker.versions[field],
        deviceId,
        clientCreatedAt: timestamp,
        queuedAt: timestamp,
      };
      await putOutbox(operation);
      marker = { ...marker, [field]: value };
    }
    photo.marker = marker;
    await putMarker(marker);
  }
  if (redraw) render();
  else {
    // Only these cards change (keyboard marking in the grid keeps its place).
    refreshCards(list.map((photo) => photo.id));
  }
  await updateSyncStatus();
  syncOutbox();
}

// Redraws the given photos' cards in place, keeping focus on a focused one.
function refreshCards(ids) {
  for (const id of ids) {
    const old = elements.gallery.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
    const photo = photos.find((item) => item.id === id);
    if (!old || !photo) continue;
    const hadFocus = document.activeElement === old;
    const fresh = cardFor(photo);
    old.replaceWith(fresh);
    if (hadFocus) fresh.focus({ preventScroll: true });
  }
}

function updatePhotoMarker(mediaId, marker) {
  const photo = photos.find((item) => item.id === mediaId);
  if (photo) photo.marker = marker;
  if (visiblePhotos[selectedIndex]?.id === mediaId) currentMarker = marker;
}

function markerSummary(marker) {
  const flag = { none: '無旗幟', pick: '精選', reject: '淘汰候選' }[marker?.flag] ?? '無旗幟';
  const rating = marker?.rating ? `${marker.rating} 星` : '未評分';
  return `${flag} · ${rating}`;
}

function renderMarkerPanel() {
  const marker = currentMarker ?? defaultMarker(visiblePhotos[selectedIndex]?.id ?? 'unknown');
  elements.markerState.textContent = markerSummary(marker);
  for (const button of document.querySelectorAll('[data-marker-field]')) {
    const { markerField: field, markerValue } = button.dataset;
    let active;
    if (field === 'rating') {
      const value = Number(markerValue);
      active = value === 0 ? marker.rating === 0 : marker.rating >= value;
    } else {
      active = marker[field] === markerValue;
    }
    button.classList.toggle('active', active);
  }
  renderRejectReview();
}

function taipeiDateTime(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(value));
}

// ---------------------------------------------------------------------------
// Delete = move to the 30-day logical quarantine (D-016): hidden from the
// library, the NAS original is never touched, and it can be restored.
// ---------------------------------------------------------------------------

function isQuarantinedView() {
  return elements.flagFilter.value === 'quarantined';
}

function updateDiscardButton() {
  const photo = visiblePhotos[selectedIndex];
  const restoring = isQuarantinedView() || currentRejectReview?.status === 'quarantined';
  elements.discardPhoto.textContent = restoring ? '復原' : '刪除（移到隔離區）';
  elements.discardPhoto.title = restoring ? '從隔離區復原' : '移到隔離區（Delete 鍵）';
  elements.discardPhoto.disabled = !photo || !navigator.onLine;
  // Deleting hides behind ⋯; in the deleted-photos view restoring is the
  // main job, so 復原 sits on the bar itself.
  const more = document.querySelector('#viewer-more');
  if (restoring) {
    if (elements.discardPhoto.parentElement !== more.parentElement) more.before(elements.discardPhoto);
  } else if (elements.discardPhoto.parentElement === more.parentElement) {
    more.querySelector('.viewer-more-menu').prepend(elements.discardPhoto);
  }
  document.querySelector('#show-quarantine').hidden = isQuarantinedView();
}

// 手勢與快捷鍵 now lives in 設定 as its own tab.
async function openShortcuts() {
  await openPreferences();
  showPrefTab('shortcuts');
}

// ? opens the gesture and shortcut sheet from the gallery or the viewer.
document.addEventListener('keydown', (event) => {
  if (event.key !== '?' || typingTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
  if (document.querySelector('dialog[open]:not(#viewer):not(#preferences-dialog)')) return;
  event.preventDefault();
  openShortcuts();
});

function closeViewerMore() {
  document.querySelector('#viewer-more').open = false;
}

function initializeViewerMore() {
  const more = document.querySelector('#viewer-more');
  more.addEventListener('click', (event) => {
    if (event.target instanceof HTMLButtonElement) closeViewerMore();
  });
  document.addEventListener('pointerdown', (event) => {
    if (more.open && !more.contains(event.target)) closeViewerMore();
  });
  more.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && more.open) {
      event.preventDefault();
      event.stopPropagation();
      closeViewerMore();
      more.querySelector('summary').focus();
    }
  });
  document.querySelector('#show-quarantine').addEventListener('click', () => {
    document.querySelector('#close-viewer').click();
    elements.flagFilter.value = 'quarantined';
    elements.flagFilter.dispatchEvent(new Event('change'));
    showToast('已刪除的照片：打開一張後按「復原」');
  });
}

let undoTimer = 0;
const QUARANTINE_NOTE = '會移到隔離區並從圖庫隱藏，NAS 上的原始檔不會被刪除。\n30 天內可在單張檢視「⋯ → 查看已刪除」或旗幟篩選「已刪除（隔離中）」復原。';

function showUndoToast(message, undo) {
  clearTimeout(undoTimer);
  // A modal dialog sits in the top layer, so the toast must live inside it.
  (elements.viewer.open ? elements.viewer : document.body).append(elements.undoToast);
  elements.undoToastMessage.textContent = message;
  elements.undoToastAction.hidden = !undo;
  elements.undoToastAction.onclick = undo
    ? async () => {
      elements.undoToast.hidden = true;
      await undo();
    }
    : null;
  elements.undoToast.hidden = false;
  undoTimer = setTimeout(() => { elements.undoToast.hidden = true; }, 7000);
}

async function rejectReviewRequest(mediaId, action) {
  const result = await requestJson(`/api/reject-review/${mediaId}/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventId: `${action}-${crypto.randomUUID()}`, deviceId }),
  });
  updatePhotoMarker(mediaId, result.marker);
  await putMarker(result.marker).catch(() => {});
  return result;
}

// Removes items from the current list and keeps the viewer on a sensible photo.
function removeFromLibrary(ids) {
  const removed = [];
  photos = photos.filter((photo, index) => {
    if (!ids.has(photo.id)) return true;
    removed.push({ photo, index });
    return false;
  });
  for (const id of ids) selectedMediaIds.delete(id);
  if (ids.size > 0) resetSimilarityReview();
  render();
  return removed;
}

function reinsertIntoLibrary(removed) {
  for (const { photo, index } of [...removed].sort((a, b) => a.index - b.index)) {
    photos.splice(Math.min(index, photos.length), 0, photo);
  }
  render();
}

function afterViewerRemoval(index) {
  if (!elements.viewer.open) return;
  if (!visiblePhotos.length) {
    document.querySelector('#close-viewer').click();
    return;
  }
  selectedIndex = Math.min(index, visiblePhotos.length - 1);
  saveNavigation(visiblePhotos[selectedIndex]?.id);
  showSelected();
}

async function discardCurrentPhoto() {
  const photo = visiblePhotos[selectedIndex];
  if (!photo) return;
  if (!navigator.onLine) {
    showUndoToast('刪除需要連線到 Mac。');
    return;
  }
  const index = selectedIndex;
  const restoring = isQuarantinedView() || currentRejectReview?.status === 'quarantined';
  if (!restoring && !window.confirm(`刪除「${photo.name}」？\n\n${QUARANTINE_NOTE}`)) return;
  elements.discardPhoto.disabled = true;
  try {
    await rejectReviewRequest(photo.id, restoring ? 'restore' : 'discard');
    const removed = removeFromLibrary(new Set([photo.id]));
    afterViewerRemoval(index);
    const undo = async () => {
      await rejectReviewRequest(photo.id, restoring ? 'discard' : 'restore');
      reinsertIntoLibrary(removed);
      if (elements.viewer.open) {
        selectedIndex = visiblePhotos.findIndex((item) => item.id === photo.id);
        showSelected();
      }
    };
    showUndoToast(restoring ? `已復原「${photo.name}」` : `已刪除「${photo.name}」（隔離 30 天）`, undo);
  } catch (error) {
    showUndoToast(`操作失敗：${error.message}`);
  } finally {
    updateDiscardButton();
  }
}

async function discardSelectedPhotos() {
  const selected = selectedPhotos();
  if (!selected.length || !navigator.onLine) return;
  const restoring = isQuarantinedView();
  if (!restoring && !window.confirm(`刪除選取的 ${selected.length} 張？\n\n${QUARANTINE_NOTE}`)) return;
  elements.discardBatch.disabled = true;
  const done = new Set();
  const failures = [];
  for (const photo of selected) {
    try {
      await rejectReviewRequest(photo.id, restoring ? 'restore' : 'discard');
      done.add(photo.id);
    } catch (error) {
      failures.push(`${photo.name}：${error.message}`);
    }
  }
  const removed = removeFromLibrary(done);
  const undo = async () => {
    for (const { photo } of removed) await rejectReviewRequest(photo.id, restoring ? 'discard' : 'restore').catch(() => {});
    reinsertIntoLibrary(removed);
  };
  const verb = restoring ? '復原' : '刪除';
  showUndoToast(failures.length ? `已${verb} ${done.size} 張，${failures.length} 張失敗` : `已${verb} ${done.size} 張`, done.size ? undo : null);
}

function renderRejectReview() {
  updateDiscardButton();
  const marker = currentMarker ?? defaultMarker(visiblePhotos[selectedIndex]?.id ?? 'unknown');
  const active = marker.flag === 'reject' || ['pending_review', 'quarantined'].includes(currentRejectReview?.status);
  elements.rejectReviewActions.hidden = !active;
  if (!active) return;
  const pendingSync = currentRejectReview?.pendingSync;
  const quarantined = currentRejectReview?.status === 'quarantined';
  elements.rejectReviewStatus.textContent = pendingSync
    ? '淘汰標記待同步；連線後才能再次確認。'
    : quarantined
      ? `已隔離；${taipeiDateTime(currentRejectReview.deleteEligibleAt)} 後才可在 Mac 本機處置。`
      : '第一次淘汰標記完成；再確認才會進入 30 天隔離。';
  elements.confirmQuarantine.hidden = quarantined;
  elements.confirmQuarantine.disabled = !navigator.onLine || pendingSync;
  elements.restoreReject.disabled = !navigator.onLine || pendingSync;
}

async function updateSyncStatus() {
  try {
    const counts = await offlineCounts();
    // Pending items drain on their own; only surface states that need attention.
    if (!navigator.onLine) {
      statusText(elements.syncStatus, counts.pending ? `離線 · ${counts.pending} 筆標記待同步` : '離線', { warn: true });
    } else if (counts.conflicts > 0) {
      statusText(elements.syncStatus, `${counts.conflicts} 筆標記衝突`, { warn: true });
    } else {
      statusText(elements.syncStatus, '');
    }
  } catch {
    statusText(elements.syncStatus, '離線儲存不可用', { warn: true });
  }
}

function conflictText(conflict) {
  const fields = { flag: '旗幟', rating: '星等', color: '顏色' };
  return `${fields[conflict.field] ?? conflict.field}：本機 ${conflict.attemptedValue}／伺服器 ${conflict.currentValue}`;
}

function renderMarkerConflicts() {
  elements.markerConflicts.hidden = currentMarkerConflicts.length === 0;
  elements.markerConflicts.replaceChildren(...currentMarkerConflicts.map((conflict) => {
    const wrapper = document.createElement('article');
    wrapper.className = 'marker-conflict';
    const text = document.createElement('span');
    text.textContent = conflictText(conflict);
    const actions = document.createElement('div');
    const local = document.createElement('button');
    local.type = 'button';
    local.textContent = '採用本機';
    local.disabled = !navigator.onLine;
    local.addEventListener('click', () => resolveMarkerConflict(conflict.operationId, 'local'));
    const server = document.createElement('button');
    server.type = 'button';
    server.textContent = '保留伺服器';
    server.disabled = !navigator.onLine;
    server.addEventListener('click', () => resolveMarkerConflict(conflict.operationId, 'server'));
    actions.append(local, server);
    wrapper.append(text, actions);
    return wrapper;
  }));
}

async function refreshMarkerConflicts(mediaId) {
  let conflicts = await conflictsFor(mediaId).catch(() => []);
  if (navigator.onLine) {
    try {
      const response = await requestJson(`/api/marker-conflicts?mediaId=${encodeURIComponent(mediaId)}`);
      const serverIds = new Set(response.conflicts.map((conflict) => conflict.operationId));
      await Promise.all(conflicts
        .filter((conflict) => !serverIds.has(conflict.operationId))
        .map((conflict) => deleteConflict(conflict.operationId)));
      await Promise.all(response.conflicts.map(putConflict));
      conflicts = response.conflicts;
    } catch {
      // Keep the device copy when the central service cannot be reached.
    }
  }
  if (visiblePhotos[selectedIndex]?.id !== mediaId) return;
  currentMarkerConflicts = conflicts;
  renderMarkerConflicts();
  updateSyncStatus();
}

async function refreshRejectReview(mediaId) {
  if (!navigator.onLine) return;
  try {
    const result = await requestJson(`/api/photos/${mediaId}/markers`);
    if (visiblePhotos[selectedIndex]?.id !== mediaId) return;
    currentRejectReview = result.rejectReview;
    currentMarker = result.marker;
    updatePhotoMarker(mediaId, result.marker);
    await putMarker(result.marker);
    render();
    renderMarkerPanel();
  } catch {
    // The optimistic marker remains usable if the central service is temporarily unavailable.
  }
}

async function changeRejectReview(action) {
  const photo = visiblePhotos[selectedIndex];
  if (!photo || !navigator.onLine) return;
  elements.confirmQuarantine.disabled = true;
  elements.restoreReject.disabled = true;
  try {
    const result = await requestJson(`/api/reject-review/${photo.id}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventId: `${action}-${crypto.randomUUID()}`,
        deviceId,
      }),
    });
    currentRejectReview = result.rejectReview;
    currentMarker = result.marker;
    updatePhotoMarker(photo.id, result.marker);
    await putMarker(result.marker);
    render();
    renderMarkerPanel();
  } catch (error) {
    elements.rejectReviewStatus.textContent = error.message;
  } finally {
    renderRejectReview();
  }
}

async function resolveMarkerConflict(operationId, choice) {
  const photo = visiblePhotos[selectedIndex];
  if (!photo || !navigator.onLine) return;
  try {
    const result = await requestJson(`/api/marker-conflicts/${operationId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        resolutionId: `resolution-${crypto.randomUUID()}`,
        deviceId,
        choice,
      }),
    });
    await deleteConflict(operationId);
    await putMarker(result.marker);
    updatePhotoMarker(result.marker.mediaId, result.marker);
    render();
    renderMarkerPanel();
    await refreshMarkerConflicts(photo.id);
  } catch (error) {
    elements.markerState.textContent = error.message;
  }
}

async function syncOutbox() {
  if (syncingOutbox || !navigator.onLine) {
    updateSyncStatus();
    return;
  }
  syncingOutbox = true;
  await updateSyncStatus();
  const touched = new Set();
  try {
    while (navigator.onLine) {
      const operations = await allOutbox();
      if (operations.length === 0) break;
      let progressed = false;
      for (const operation of operations) {
        touched.add(operation.mediaId);
        try {
          const result = await requestJson('/api/marker-operations', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(operation),
          });
          const deleted = await deleteOutboxIf(operation.key, operation.operationId);
          if (!deleted) await rebasePending(operation.key, operation.operationId, result.marker.versions[operation.field]);
          await putMarker(result.marker);
          updatePhotoMarker(operation.mediaId, result.marker);
          progressed = true;
        } catch (error) {
          if (error.status !== 409) return;
          const conflict = {
            operationId: error.body.operationId,
            mediaId: error.body.mediaId,
            field: error.body.field,
            attemptedValue: error.body.value,
            baseVersion: error.body.baseVersion,
            currentValue: error.body.currentValue,
            currentVersion: error.body.currentVersion,
            createdAt: new Date().toISOString(),
          };
          await putConflict(conflict);
          await deleteOutboxIf(operation.key, operation.operationId);
          if (error.body.marker) {
            await putMarker(error.body.marker);
            updatePhotoMarker(operation.mediaId, error.body.marker);
          }
          progressed = true;
        }
      }
      if (!progressed) break;
    }
  } finally {
    syncingOutbox = false;
    // Only the synced photos' cards change; a full redraw would lose the
    // scroll place and the focused card (keyboard marking).
    refreshCards(touched);
    renderMarkerPanel();
    const mediaId = visiblePhotos[selectedIndex]?.id;
    if (mediaId) {
      refreshMarkerConflicts(mediaId);
      refreshRejectReview(mediaId);
    }
    updateSyncStatus();
  }
}

async function queueMarkerChange(field, rawValue) {
  const photo = visiblePhotos[selectedIndex];
  if (!photo) return;
  const marker = currentMarker ?? photo.marker ?? defaultMarker(photo.id);
  const value = field === 'rating' ? Number(rawValue) : rawValue;
  const operation = {
    key: `${photo.id}:${field}`,
    operationId: `operation-${crypto.randomUUID()}`,
    mediaId: photo.id,
    field,
    value,
    baseVersion: marker.versions[field],
    deviceId,
    clientCreatedAt: new Date().toISOString(),
    queuedAt: new Date().toISOString(),
  };
  await putOutbox(operation);
  const optimistic = { ...marker, [field]: value };
  if (field === 'flag') {
    currentRejectReview = value === 'reject'
      ? { mediaId: photo.id, status: 'pending_review', pendingSync: true }
      : currentRejectReview
        ? { ...currentRejectReview, status: 'restored', pendingSync: true }
        : null;
  }
  await putMarker(optimistic);
  updatePhotoMarker(photo.id, optimistic);
  render();
  renderMarkerPanel();
  await updateSyncStatus();
  syncOutbox();
}

function folderCountLabel(node) {
  const counts = countsFor(node, elements.includeSubfolders.checked);
  return counts.count.toLocaleString();
}

function pickedFolders() {
  if (checkedFolders.length) return checkedFolders;
  return selectedFolder ? [selectedFolder] : [];
}

function folderScopeName() {
  if (checkedFolders.length) return `${checkedFolders.length} 個資料夾`;
  return selectedFolder ? folderTree.nodes.get(selectedFolder)?.name ?? selectedFolder : '';
}

// Tapping a name picks only that folder; the checkbox adds or removes one
// folder from a multi-folder selection.
async function toggleFolderCheck(folderPath) {
  const next = new Set(pickedFolders());
  if (next.has(folderPath)) next.delete(folderPath);
  else next.add(folderPath);
  const list = [...next].sort();
  checkedFolders = list.length >= 2 ? list : [];
  selectedFolder = list.length === 1 ? list[0] : '';
  renderFolderOptions();
  updateSelectionToolbar();
  await loadTimeSlices();
  saveNavigation(null);
  loadPage({ reset: true });
  loadPortabilityJobs();
}

function folderRow(node) {
  const hasChildren = node.children.length > 0;
  const expanded = expandedFolders.has(node.path);
  const counts = countsFor(node, elements.includeSubfolders.checked);
  const picked = pickedFolders().includes(node.path);
  const row = document.createElement('div');
  row.className = `folder-row${picked ? ' selected' : ''}${counts.count === 0 ? ' no-media' : ''}`;
  row.setAttribute('role', 'treeitem');
  row.setAttribute('aria-level', String(node.depth + 1));
  row.setAttribute('aria-selected', String(picked));
  if (hasChildren) row.setAttribute('aria-expanded', String(expanded));
  row.style.setProperty('--depth', String(node.depth));
  row.dataset.folder = node.path;

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'folder-toggle';
  toggle.tabIndex = -1;
  toggle.textContent = hasChildren ? (expanded ? '▾' : '▸') : '';
  toggle.disabled = !hasChildren;
  toggle.setAttribute('aria-label', expanded ? `收合 ${node.name}` : `展開 ${node.name}`);
  toggle.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleFolder(node.path);
  });

  const select = document.createElement('button');
  select.type = 'button';
  select.className = 'folder-select';
  select.title = node.path;
  const progress = counts.editable > 0 ? `已編 ${counts.edited}／未編 ${counts.unedited}` : '';
  select.append(
    Object.assign(document.createElement('span'), { className: 'folder-name', textContent: node.name }),
    ...(node.namingInvalid ? [Object.assign(document.createElement('span'), { className: 'folder-warning', textContent: '⚠', title: '資料夾命名不符規則' })] : []),
    Object.assign(document.createElement('span'), { className: 'folder-count', textContent: folderCountLabel(node), title: progress }),
  );
  select.addEventListener('click', () => {
    chooseFolder(node.path);
    // Phone drawer: picking a folder is the usual last step, so show its photos.
    if (phoneLayout()) setSidebarHidden(true);
  });
  select.addEventListener('dblclick', () => { if (hasChildren) toggleFolder(node.path); });
  select.addEventListener('keydown', (event) => folderKeydown(event, node));
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.className = 'folder-check';
  check.checked = picked;
  check.tabIndex = -1;
  check.setAttribute('aria-label', `${picked ? '取消勾選' : '勾選'} ${node.name}`);
  check.addEventListener('change', () => toggleFolderCheck(node.path));
  row.append(toggle, check, select);
  return row;
}

function renderFolderOptions() {
  const workflow = elements.workflowFilter.value;
  const records = workflow
    ? folderRecords.filter((record) => record.workflow === workflow)
    : folderRecords;
  folderTree = buildFolderTree(records);
  if (selectedFolder && !folderTree.nodes.has(selectedFolder)) selectedFolder = '';
  checkedFolders = checkedFolders.filter((item) => folderTree.nodes.has(item));
  if (checkedFolders.length === 1) [selectedFolder] = checkedFolders;
  if (checkedFolders.length < 2) checkedFolders = [];
  for (const item of checkedFolders) for (const ancestor of ancestorsOf(item)) expandedFolders.add(ancestor);
  for (const ancestor of ancestorsOf(selectedFolder)) expandedFolders.add(ancestor);

  const all = document.createElement('div');
  const allPicked = pickedFolders().length === 0;
  all.className = `folder-row folder-all${allPicked ? ' selected' : ''}`;
  all.setAttribute('role', 'treeitem');
  all.setAttribute('aria-selected', String(allPicked));
  const allButton = document.createElement('button');
  allButton.type = 'button';
  allButton.className = 'folder-select';
  allButton.append(
    Object.assign(document.createElement('span'), { className: 'folder-name', textContent: workflow ? `全部「${workflow}」` : '全部相片' }),
    Object.assign(document.createElement('span'), { className: 'folder-count', textContent: folderTree.root.total.count.toLocaleString() }),
  );
  allButton.addEventListener('click', () => chooseFolder(''));
  all.append(allButton);

  elements.folderTree.replaceChildren(all, ...visibleFolderRows(folderTree, expandedFolders).map(folderRow));
  elements.folderPanelCurrent.textContent = folderScopeName() || '全部資料夾';
  elements.folderPanelCurrent.title = pickedFolders().join('\n');
}

function toggleFolder(folderPath, force) {
  const open = force ?? !expandedFolders.has(folderPath);
  if (open) expandedFolders.add(folderPath);
  else expandedFolders.delete(folderPath);
  storeJson('lr-film-expanded-folders', [...expandedFolders]);
  renderFolderOptions();
  elements.folderTree.querySelector(`[data-folder="${CSS.escape(folderPath)}"] .folder-select`)?.focus();
}

async function chooseFolder(folderPath) {
  if (folderPath === selectedFolder && !checkedFolders.length) return;
  checkedFolders = [];
  selectedFolder = folderPath;
  renderFolderOptions();
  updateSelectionToolbar();
  await loadTimeSlices();
  saveNavigation(null);
  loadPage({ reset: true });
  loadPortabilityJobs();
}

function folderKeydown(event, node) {
  const buttons = [...elements.folderTree.querySelectorAll('.folder-select')];
  const index = buttons.indexOf(event.currentTarget);
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    buttons[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
  } else if (event.key === 'ArrowRight' && node.children.length > 0) {
    event.preventDefault();
    if (!expandedFolders.has(node.path)) toggleFolder(node.path, true);
    else buttons[index + 1]?.focus();
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    if (expandedFolders.has(node.path)) toggleFolder(node.path, false);
    else {
      const parent = ancestorsOf(node.path).at(-1);
      if (parent !== undefined) elements.folderTree.querySelector(`[data-folder="${CSS.escape(parent)}"] .folder-select`)?.focus();
    }
  }
}

async function loadFolders({ slices = true } = {}) {
  const token = ++scopeCountsToken;
  try {
    const query = libraryQuery({ folder: false, slices: false });
    query.set('scoped', '1');
    const { folders } = await requestJson(`/api/folders?${query}`);
    if (token !== scopeCountsToken) return;
    folderRecords = folders;
    const selected = elements.workflowFilter.value;
    // Fixed workflows first, then each extra source (e.g. a Travel folder).
    const fixedWorkflows = ['隨手拍', '活動', 'event'];
    const workflows = [
      ...fixedWorkflows.filter((workflow) => folders.some((folder) => folder.workflow === workflow)),
      ...[...new Set(folders.map((folder) => folder.workflow))]
        .filter((workflow) => workflow && !fixedWorkflows.includes(workflow))
        .sort((a, b) => a.localeCompare(b)),
    ];
    elements.workflowFilter.replaceChildren(
      Object.assign(document.createElement('option'), { value: '', textContent: '全部分類' }),
      ...workflows.map((workflow) => Object.assign(document.createElement('option'), {
        value: workflow, textContent: workflow,
      })),
    );
    if (workflows.includes(selected)) elements.workflowFilter.value = selected;
    renderFolderOptions();
    if (slices) await loadTimeSlices();
  } catch (error) {
    setNotice(error.message);
  }
}

let facetsToken = 0;
async function loadFacets() {
  const token = ++facetsToken;
  try {
    const { formats, cameras, focalRanges = [] } = await requestJson(`/api/facets?${libraryQuery()}`);
    if (token !== facetsToken) return;
    const selectedFormat = elements.formatFilter.value;
    const selectedCamera = elements.cameraFilter.value;
    const selectedFocal = elements.focalFilter.value;
    // A chosen value stays selectable even when nothing else matches it now.
    if (selectedFormat && !formats.some((item) => item.format === selectedFormat)) formats.push({ format: selectedFormat, count: 0 });
    if (selectedCamera && !cameras.some((item) => item.model === selectedCamera)) cameras.push({ model: selectedCamera, count: 0 });
    if (selectedFocal && !focalRanges.some((item) => item.id === selectedFocal)) {
      focalRanges.push({ id: selectedFocal, label: focalLabels.get(selectedFocal) ?? selectedFocal, count: 0 });
    }
    elements.formatFilter.replaceChildren(
      Object.assign(document.createElement('option'), { value: '', textContent: '全部格式' }),
      ...formats.map((item) => Object.assign(document.createElement('option'), {
        value: item.format, textContent: `${item.format} (${item.count})`,
      })),
    );
    elements.cameraFilter.replaceChildren(
      Object.assign(document.createElement('option'), { value: '', textContent: '全部相機' }),
      ...cameras.map((item) => Object.assign(document.createElement('option'), {
        value: item.model, textContent: `${item.model} (${item.count})`,
      })),
    );
    if (formats.some((item) => item.format === selectedFormat)) elements.formatFilter.value = selectedFormat;
    for (const item of focalRanges) focalLabels.set(item.id, item.label);
    elements.focalFilter.replaceChildren(
      Object.assign(document.createElement('option'), { value: '', textContent: '全部焦段' }),
      ...focalRanges.map((item) => Object.assign(document.createElement('option'), {
        value: item.id, textContent: `${item.label} (${item.count})`,
      })),
    );
    if (cameras.some((item) => item.model === selectedCamera)) elements.cameraFilter.value = selectedCamera;
    if (focalRanges.some((item) => item.id === selectedFocal)) elements.focalFilter.value = selectedFocal;
  } catch (error) {
    setNotice(error.message);
  }
}

function formatSliceRange(start, end) {
  const formatter = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
  return `${formatter.format(new Date(start))} – ${formatter.format(new Date(end))}`;
}

function captureTime(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(value));
}

function exposureTime(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return value ? String(value) : '—';
  if (seconds < 1) return `1/${Math.round(1 / seconds)}s`;
  return `${seconds}s`;
}

function mediaDuration(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const rounded = Math.round(seconds);
  return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, '0')}`;
}

function sliceChips() {
  return [...elements.timeSlice.querySelectorAll('button[data-start]')];
}

function selectedSlices() {
  return sliceChips()
    .filter((chip) => chip.getAttribute('aria-pressed') === 'true')
    .map((chip) => ({ start: chip.dataset.start, end: chip.dataset.end, label: chip.dataset.label }));
}

function selectedSliceLabel() {
  const slices = selectedSlices();
  if (!slices.length) return '';
  return slices.length === 1 ? slices[0].label : `${slices.length} 個時段`;
}

function setSelectedSlices(starts) {
  const wanted = new Set(starts);
  for (const chip of sliceChips()) chip.setAttribute('aria-pressed', String(wanted.has(chip.dataset.start)));
  elements.timeSlice.querySelector('[data-all]')?.setAttribute('aria-pressed', String(!selectedSlices().length));
  updateFilterDock();
}

async function loadTimeSlices() {
  const folder = selectedFolder;
  const node = folderTree.nodes.get(folder);
  const previous = new Set(selectedSlices().map((slice) => slice.start));
  const allChip = (label) => Object.assign(document.createElement('button'), {
    type: 'button', className: 'slice-chip slice-chip-all', textContent: label,
  });
  if (!folder || !node || countsFor(node, elements.includeSubfolders.checked).count <= 100) {
    elements.timeSliceControls.hidden = true;
    elements.timeSlice.replaceChildren();
    updateFilterDock();
    return;
  }
  elements.timeSliceControls.hidden = false;
  const query = new URLSearchParams({ folder, interval: elements.timeSliceInterval.value });
  if (elements.includeSubfolders.checked) query.set('subfolders', '1');
  try {
    const result = await requestJson(`/api/time-slices?${query}`);
    const all = allChip(`全部 ${result.total}`);
    all.dataset.all = '1';
    if (result.undated > 0) all.title = `${result.undated} 項無可靠時間`;
    const chips = result.slices.map((slice) => {
      const label = formatSliceRange(slice.start, slice.end);
      const chip = Object.assign(document.createElement('button'), { type: 'button', className: 'slice-chip' });
      chip.append(label, Object.assign(document.createElement('small'), { textContent: String(slice.count) }));
      Object.assign(chip.dataset, { start: slice.start, end: slice.end, label });
      return chip;
    });
    elements.timeSlice.replaceChildren(all, ...chips);
    setSelectedSlices([...previous]);
  } catch (error) {
    setNotice(error.message);
  }
}

function focalText(photo) {
  if (!photo.focalLength) return '— mm';
  const equivalent = photo.focalLength35mm;
  return equivalent && Math.abs(equivalent - photo.focalLength) >= 1
    ? `${photo.focalLength}mm（等效 ${equivalent}mm）`
    : `${photo.focalLength}mm`;
}

function cardFor(photo) {
  const button = document.createElement('button');
  button.className = `card${selectedMediaIds.has(photo.id) ? ' selected' : ''}`;
  button.type = 'button';
  button.dataset.id = photo.id;
  button.setAttribute('aria-pressed', String(selectedMediaIds.has(photo.id)));

  const image = document.createElement('img');
  image.loading = 'lazy';
  image.alt = photo.name;
  image.decoding = 'async';
  // Show the (usually cached) 320 px tile at once; sharpen visible cells later.
  image.dataset.previewSize = '320';
  image.src = previewUrl(photo.id, 320, photo);
  if (gridPreviewSize === 640) queueMicrotask(() => observePreviewUpgrade(image));
  if (photo.mediaType === 'video') {
    image.addEventListener('error', () => { image.src = '/video-placeholder.svg'; }, { once: true });
  }

  const copy = document.createElement('span');
  copy.className = 'card-copy';
  const name = document.createElement('strong');
  name.textContent = photo.name;
  const details = document.createElement('span');
  details.className = 'card-details';
  details.textContent = photo.mediaType === 'video'
    ? [
        photo.cameraModel || '未知相機',
        photo.videoWidth && photo.videoHeight ? `${photo.videoWidth}×${photo.videoHeight}` : '解析度待索引',
        captureTime(photo.capturedAt) || '無時間',
      ].join(' · ')
    : [
        photo.cameraModel || '未知相機',
        focalText(photo),
        captureTime(photo.capturedAt) || '無時間',
      ].join(' · ');
  const exposure = document.createElement('span');
  exposure.className = 'tablet-exposure';
  exposure.textContent = photo.mediaType === 'video'
    ? `${photo.videoCodec ?? '影片 codec 待索引'} · ${photo.audioCodec ?? '無音訊資訊'} · ${photo.frameRate ? `${photo.frameRate.toFixed(2)} fps` : '幀率待索引'}`
    : `${exposureTime(photo.exposureTime)} · ${photo.aperture ? `f/${photo.aperture}` : 'f/—'} · ISO ${photo.iso ?? '—'}`;
  const folder = document.createElement('span');
  folder.className = 'card-folder';
  folder.textContent = photo.folder || '根目錄';
  copy.append(name, details, exposure, folder);

  const badges = document.createElement('span');
  badges.className = 'badges';
  badges.append(Object.assign(document.createElement('span'), {
    className: 'badge', textContent: photo.format || photo.mediaType.toUpperCase(),
  }));
  if (photo.mediaType === 'video' && mediaDuration(photo.duration)) {
    badges.append(Object.assign(document.createElement('span'), {
      className: 'badge', textContent: mediaDuration(photo.duration),
    }));
  }
  if (photo.relatedCount > 1) {
    badges.append(Object.assign(document.createElement('span'), { className: 'badge related', textContent: `同拍 ${photo.relatedCount}` }));
  }
  const pick = autoPickView?.scores.get(photo.id);
  if (pick) {
    badges.prepend(Object.assign(document.createElement('span'), {
      className: 'badge auto-score', textContent: `${Math.round(pick.score)} 分`, title: pick.detail,
    }));
  }
  if (photo.editState === 'edited') {
    badges.append(Object.assign(document.createElement('span'), {
      className: 'badge edited', textContent: '已編', title: photo.editedAt ? `最後儲存：${new Date(photo.editedAt).toLocaleString()}` : '已有編修',
    }));
  }
  if (photo.marker?.flag === 'pick') {
    badges.append(Object.assign(document.createElement('span'), { className: 'badge marker-badge', textContent: '↑' }));
  } else if (photo.marker?.flag === 'reject') {
    badges.append(Object.assign(document.createElement('span'), { className: 'badge marker-badge', textContent: '×' }));
  }
  if (photo.marker?.rating > 0) {
    badges.append(Object.assign(document.createElement('span'), {
      className: 'badge marker-badge', textContent: `${photo.marker.rating}★`,
    }));
  }
  if (photo.marker?.color && photo.marker.color !== 'none') {
    badges.append(Object.assign(document.createElement('span'), {
      className: `badge color-badge ${photo.marker.color}`, textContent: '●',
    }));
  }
  if (photo.sourceGps || photo.location) {
    badges.append(Object.assign(document.createElement('span'), {
      className: 'badge location-badge',
      textContent: `⌖ ${photo.location?.name ?? 'GPS'}`,
      title: photo.location?.name ?? '原始 EXIF GPS',
    }));
  }

  button.append(image, copy, badges);
  button.addEventListener('click', (event) => {
    if (performance.now() < suppressCardClickUntil) return;
    // Shift+click: select everything from the last picked photo to this one
    // (and start multi-select if it is off).
    if (event.shiftKey) {
      if (!selectionMode) toggleSelectionMode();
      selectRangeTo(photo.id);
      return;
    }
    if (selectionMode) {
      togglePhotoSelection(photo.id);
      selectionAnchor = photo.id;
    } else openViewer(photo.id);
  });
  return button;
}

// --- Lightroom-style grid: thumbnail size, full-frame cells, pinch zoom ---

function galleryGap() {
  return Number.parseFloat(getComputedStyle(elements.gallery).columnGap) || 0;
}

function requiredPreviewSize() {
  const { cellWidth } = gridCellWidth(elements.gallery.clientWidth, thumbSize, galleryGap());
  return previewSizeForCell(cellWidth, window.devicePixelRatio || 1);
}

function upgradePreview(image) {
  const id = image.closest('.card')?.dataset.id;
  if (!id || image.dataset.previewSize !== '320' || image.src.endsWith('/video-placeholder.svg')) return;
  image.dataset.previewSize = '640';
  const sharper = new Image();
  sharper.decoding = 'async';
  sharper.onload = () => { if (image.isConnected) image.src = sharper.src; };
  sharper.src = previewUrl(id, 640);
}

// 640 px tiles are generated on demand, so only request them near the viewport.
const previewUpgradeObserver = 'IntersectionObserver' in window
  ? new IntersectionObserver((entries, observer) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      if (gridPreviewSize === 640) upgradePreview(entry.target);
    }
  }, { rootMargin: '400px 0px' })
  : null;

function observePreviewUpgrade(image) {
  if (previewUpgradeObserver) previewUpgradeObserver.observe(image);
  else upgradePreview(image);
}

let previewUpgradeTimer = null;
function schedulePreviewUpgrade() {
  clearTimeout(previewUpgradeTimer);
  previewUpgradeTimer = setTimeout(() => {
    gridPreviewSize = requiredPreviewSize();
    if (gridPreviewSize !== 640) return;
    // Upgrade only; shrinking keeps the sharper image already loaded.
    for (const image of elements.gallery.querySelectorAll('img[data-preview-size="320"]')) observePreviewUpgrade(image);
  }, 250);
}

// Keeps the card under `anchorY` (viewport px) at the same screen position
// while the grid reflows, so zooming does not lose the burst being compared.
function cardAnchor(anchorY) {
  const x = elements.gallery.getBoundingClientRect().left + 8;
  const cards = [...elements.gallery.children];
  const card = cards.find((item) => {
    const rect = item.getBoundingClientRect();
    return rect.bottom >= anchorY && rect.left >= x - 16;
  }) ?? null;
  return card ? { card, top: card.getBoundingClientRect().top } : null;
}

function setThumbSize(size, { anchorY = null, persist = true } = {}) {
  const next = clampThumbSize(size, thumbSize);
  const anchor = anchorY === null ? null : cardAnchor(anchorY);
  thumbSize = next;
  elements.gallery.style.setProperty('--thumb-size', `${next}px`);
  elements.thumbSize.value = String(next);
  elements.gallery.classList.toggle('thumbs-compact', next < 170);
  if (anchor?.card.isConnected) window.scrollBy(0, anchor.card.getBoundingClientRect().top - anchor.top);
  if (persist) storeJson('lr-film-thumb-size', next);
  schedulePreviewUpgrade();
}

function setThumbFit(fit) {
  const contain = fit !== 'cover';
  elements.gallery.classList.toggle('fit-contain', contain);
  elements.thumbFitContain.setAttribute('aria-pressed', String(contain));
  elements.thumbFitCover.setAttribute('aria-pressed', String(!contain));
  storeJson('lr-film-thumb-fit', contain ? 'contain' : 'cover');
}

function setThumbInfo(visible) {
  elements.gallery.classList.toggle('info-hidden', !visible);
  elements.thumbInfo.setAttribute('aria-pressed', String(visible));
  storeJson('lr-film-thumb-info', visible);
}

function phoneLayout() {
  return window.matchMedia('(max-width: 650px)').matches;
}

let drawerClosing = null;

function drawerParts() {
  return { intro: document.querySelector('main > .intro'), scrim: document.querySelector('#library-scrim') };
}

function clearDrawerMotion() {
  const { intro, scrim } = drawerParts();
  for (const element of [intro, scrim]) {
    element.getAnimations().forEach((animation) => { if (!(animation instanceof CSSAnimation)) animation.cancel(); });
    element.style.transform = '';
    element.style.opacity = '';
  }
}

// Phone: slide the drawer out (from where a swipe left it) before hiding it.
function closeDrawerAnimated(fromX, persist) {
  if (drawerClosing) return;
  const { intro, scrim } = drawerParts();
  const width = intro.offsetWidth || 1;
  const left = Math.max(0, 1 - Math.abs(fromX) / width);
  const duration = Math.max(90, Math.round(200 * left));
  const options = { duration, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' };
  const token = {};
  drawerClosing = token;
  const slide = intro.animate([{ transform: `translateX(${fromX}px)` }, { transform: 'translateX(-100%)' }], options);
  scrim.animate([{ opacity: getComputedStyle(scrim).opacity }, { opacity: 0 }], options);
  slide.finished.then(() => {
    if (drawerClosing !== token) return;
    drawerClosing = null;
    applySidebarHidden(true, persist);
    clearDrawerMotion();
  }, () => {});
}

function setSidebarHidden(hidden, { persist = !phoneLayout(), fromX = 0, instant = false } = {}) {
  const open = !document.body.classList.contains('sidebar-hidden');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (hidden && open && phoneLayout() && !instant && !reduced) {
    closeDrawerAnimated(fromX, persist);
    return;
  }
  if (drawerClosing) { drawerClosing = null; clearDrawerMotion(); }
  applySidebarHidden(hidden, persist);
}

function applySidebarHidden(hidden, persist) {
  document.body.classList.toggle('sidebar-hidden', hidden);
  elements.toggleSidebar.setAttribute('aria-pressed', String(hidden));
  const edge = document.querySelector('#library-edge');
  if (edge) {
    const label = hidden ? '展開相片目錄' : '收合相片目錄';
    edge.setAttribute('aria-expanded', String(!hidden));
    edge.setAttribute('aria-label', label);
    edge.title = `${label}（[）`;
  }
  // The phone drawer's open/closed state is momentary; only wider layouts remember it.
  if (persist) storeJson('lr-film-sidebar-hidden', hidden);
  updateFilterDock();
  schedulePreviewUpgrade();
}

function setTimeCollapsed(collapsed) {
  document.body.classList.toggle('time-collapsed', collapsed);
  storeJson('lr-film-time-collapsed', collapsed);
  updateFilterDock();
}

// Collapsed panels shrink to tiles in a sticky top-left dock, so filters stay
// one tap away while scrolling through a long shoot.
function updateFilterDock() {
  syncSmartCollectionSelect();
  elements.autoPickOpen.disabled = !(selectedFolder || checkedFolders.length) || !navigator.onLine;
  // The same entry on the sticky bar, so it is there right after picking a folder.
  const pickTile = document.querySelector('#auto-pick-dock');
  if (pickTile) {
    pickTile.disabled = elements.autoPickOpen.disabled;
    pickTile.querySelector('small').textContent = !navigator.onLine ? '需連線到 Mac'
      : elements.autoPickOpen.disabled ? '先選資料夾' : (folderScopeName() || '這個資料夾');
  }
  updateMemoryDock();
  const dock = document.querySelector('#filter-dock');
  if (!dock) return;
  const line = (id, text) => { document.querySelector(id).textContent = text; };
  const libraryOpen = !document.body.classList.contains('sidebar-hidden');
  const timeAvailable = !elements.timeSliceControls.hidden;
  const timeOpen = timeAvailable && !document.body.classList.contains('time-collapsed');
  const libraryTile = document.querySelector('#expand-library');
  const timeTile = document.querySelector('#expand-time');
  libraryTile.setAttribute('aria-expanded', String(libraryOpen));
  timeTile.setAttribute('aria-expanded', String(timeOpen));
  timeTile.disabled = !timeAvailable;
  elements.toggleSelection.setAttribute('aria-expanded', String(selectionMode));

  const folderName = folderScopeName() || '全部資料夾';
  line('#library-line1', folderName);
  const active = [
    elements.workflowFilter, elements.formatFilter, elements.cameraFilter, elements.focalFilter, elements.editStateFilter,
    elements.flagFilter, elements.ratingFilter, elements.colorFilter,
  ].filter((element) => element.value)
    // Option counts follow the scope; the summary names the filter only.
    .map((element) => element.selectedOptions[0]?.textContent.replace(/ \(\d[\d,]*\)$/u, ''));
  if (elements.filter.value) active.push(`「${elements.filter.value}」`);
  const count = libraryTotal === null ? '' : `${libraryTotal.toLocaleString()} 項 · `;
  line('#library-line2', `${count}${active.length ? active.join(' · ') : '無篩選'}`);

  if (!timeAvailable) {
    line('#time-line1', '未分段');
    line('#time-line2', selectedFolder ? '張數少，不需分段' : '先選資料夾');
  } else {
    const picked = selectedSlices();
    const interval = elements.timeSliceInterval.selectedOptions[0]?.textContent ?? '';
    line('#time-line1', `${interval} · ${picked.length ? `選 ${picked.length} 段` : '全部'}`);
    line('#time-line2', picked.length
      ? picked.map((slice) => slice.label.replace(/^\d{2}\/\d{2}\s*/u, '').split(/\s*[–-]\s*/u)[0]).join('、')
      : `共 ${sliceChips().length} 段`);
  }

  const clip = readRecipeClipboard();
  line('#select-line1', selectionMode ? `已選 ${selectedMediaIds.size} 項` : '點此開始整理');
  line('#select-line2', clip ? `剪貼簿：${clip.from}` : '尚未複製設定');
}

function initializeFilterDock() {
  const topbar = document.querySelector('.topbar');
  const measure = () => document.documentElement.style.setProperty('--topbar-height', `${topbar.offsetHeight}px`);
  measure();
  if ('ResizeObserver' in window) new ResizeObserver(measure).observe(topbar);
  const stack = document.querySelector('#top-stack');
  const measureStack = () => document.documentElement.style.setProperty('--top-stack-height', `${stack.offsetHeight}px`);
  measureStack();
  if ('ResizeObserver' in window) new ResizeObserver(measureStack).observe(stack);
  document.querySelector('#collapse-library').addEventListener('click', () => setSidebarHidden(true));
  document.querySelector('#auto-pick-dock').addEventListener('click', () => elements.autoPickOpen.click());
  // Phone: the library is a drawer over the gallery.
  document.querySelector('#library-done').addEventListener('click', () => setSidebarHidden(true));
  document.querySelector('#library-scrim').addEventListener('click', () => setSidebarHidden(true));
  initializeDrawerSwipe();
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && phoneLayout() && !document.body.classList.contains('sidebar-hidden') && !document.querySelector('dialog[open]')) {
      setSidebarHidden(true);
    }
  });
  document.querySelector('#collapse-time').addEventListener('click', () => setTimeCollapsed(true));
  // Tiles stay put; tapping one opens or closes its panel.
  document.querySelector('#expand-library').addEventListener('click', () => {
    const open = document.body.classList.contains('sidebar-hidden');
    setSidebarHidden(!open);
    if (open) document.querySelector('#library-panel').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
  document.querySelector('#expand-time').addEventListener('click', () => {
    const open = document.body.classList.contains('time-collapsed');
    setTimeCollapsed(!open);
    if (open) elements.timeSliceControls.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
  document.body.classList.toggle('time-collapsed', readStoredJson('lr-film-time-collapsed', false) === true);
  updateFilterDock();
}

// Phone: drag the drawer (or the dimmed area beside it) to the left to close it.
// Vertical drags still scroll the folder list; a short or slow drag springs back.
function initializeDrawerSwipe() {
  const { intro, scrim } = drawerParts();
  let drag = null;
  let suppressClick = false;
  const start = (event) => {
    if (!phoneLayout() || event.pointerType === 'mouse' || drawerClosing) return;
    if (document.body.classList.contains('sidebar-hidden')) return;
    if (event.target.closest?.('input[type="range"]')) return;
    drag = { id: event.pointerId, target: event.currentTarget, x: event.clientX, y: event.clientY, dx: 0, active: false, lastX: event.clientX, lastT: event.timeStamp, speed: 0 };
  };
  const move = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.active) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (Math.abs(dy) >= Math.abs(dx) || dx > 0) { drag = null; return; }
      drag.active = true;
      try { drag.target.setPointerCapture(event.pointerId); } catch {}
    }
    const dt = Math.max(1, event.timeStamp - drag.lastT);
    drag.speed = (event.clientX - drag.lastX) / dt;
    drag.lastX = event.clientX;
    drag.lastT = event.timeStamp;
    drag.dx = Math.min(0, dx);
    intro.style.transform = `translateX(${drag.dx}px)`;
    scrim.style.opacity = String(Math.max(0, 1 + drag.dx / (intro.offsetWidth || 1)));
  };
  const end = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const done = drag;
    drag = null;
    if (!done.active) return;
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 350);
    const width = intro.offsetWidth || 1;
    const flick = done.speed < -0.45 && done.dx < -24;
    if (event.type !== 'pointercancel' && (done.dx < -width * 0.3 || flick)) {
      setSidebarHidden(true, { fromX: done.dx });
      return;
    }
    const options = { duration: 160, easing: 'ease-out' };
    intro.animate([{ transform: `translateX(${done.dx}px)` }, { transform: 'none' }], options);
    scrim.animate([{ opacity: scrim.style.opacity || 1 }, { opacity: 1 }], options);
    intro.style.transform = '';
    scrim.style.opacity = '';
  };
  for (const element of [intro, scrim]) {
    element.addEventListener('pointerdown', start);
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerup', end);
    element.addEventListener('pointercancel', end);
    // A drag must not also choose the folder or close via the scrim tap.
    element.addEventListener('click', (event) => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    }, true);
  }
}

function initializeGridControls() {
  const phone = window.matchMedia('(max-width: 650px)').matches;
  setThumbSize(readStoredJson('lr-film-thumb-size', phone ? 160 : 220), { persist: false });
  setThumbFit(readStoredJson('lr-film-thumb-fit', 'contain'));
  setThumbInfo(readStoredJson('lr-film-thumb-info', true) !== false);
  initializeFilterDock();
  // A phone opens on the gallery; the library drawer is one tap away.
  setSidebarHidden(phone || readStoredJson('lr-film-sidebar-hidden', false) === true, { persist: !phone, instant: true });
  gridPreviewSize = requiredPreviewSize();

  const viewportMiddle = () => window.innerHeight / 2;
  elements.thumbSize.addEventListener('input', () => setThumbSize(elements.thumbSize.value, { anchorY: viewportMiddle() }));
  elements.thumbSmaller.addEventListener('click', () => setThumbSize(stepThumbSize(thumbSize, -1), { anchorY: viewportMiddle() }));
  elements.thumbLarger.addEventListener('click', () => setThumbSize(stepThumbSize(thumbSize, 1), { anchorY: viewportMiddle() }));
  elements.thumbFitContain.addEventListener('click', () => setThumbFit('contain'));
  elements.thumbFitCover.addEventListener('click', () => setThumbFit('cover'));
  elements.thumbInfo.addEventListener('click', () => setThumbInfo(elements.gallery.classList.contains('info-hidden')));
  elements.toggleSidebar.addEventListener('click', () => setSidebarHidden(!document.body.classList.contains('sidebar-hidden')));
  document.querySelector('#library-edge').addEventListener('click', () => setSidebarHidden(!document.body.classList.contains('sidebar-hidden')));
  window.addEventListener('resize', schedulePreviewUpgrade);

  // Two-finger pinch on iPad / iPhone. Touch events (not pointer events) so a
  // vertical two-finger drag is never turned into a pointercancel by panning.
  let pinch = null;
  const distance = (touches) => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  elements.gallery.addEventListener('touchstart', (event) => {
    if (event.touches.length !== 2) return;
    pinch = {
      startDistance: distance(event.touches),
      startSize: thumbSize,
      anchorY: (event.touches[0].clientY + event.touches[1].clientY) / 2,
    };
  }, { passive: true });
  elements.gallery.addEventListener('touchmove', (event) => {
    if (!pinch || event.touches.length !== 2) return;
    event.preventDefault();
    const next = pinchSize(pinch.startSize, pinch.startDistance, distance(event.touches));
    if (next !== thumbSize) setThumbSize(next, { anchorY: pinch.anchorY, persist: false });
  }, { passive: false });
  const endPinch = (event) => {
    if (!pinch || event.touches.length >= 2) return;
    pinch = null;
    suppressCardClickUntil = performance.now() + 400;
    storeJson('lr-film-thumb-size', thumbSize);
  };
  elements.gallery.addEventListener('touchend', endPinch);
  elements.gallery.addEventListener('touchcancel', endPinch);
  // Safari otherwise zooms the whole page on pinch.
  elements.gallery.addEventListener('gesturestart', (event) => event.preventDefault());

  // Mac trackpad pinch arrives as ctrl+wheel.
  elements.gallery.addEventListener('wheel', (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    setThumbSize(thumbSize * Math.exp(-event.deltaY / 200), { anchorY: event.clientY });
  }, { passive: false });

  document.addEventListener('keydown', (event) => {
    if (elements.viewer.open || typingTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === '=' || event.key === '+') setThumbSize(stepThumbSize(thumbSize, 1), { anchorY: viewportMiddle() });
    else if (event.key === '-') setThumbSize(stepThumbSize(thumbSize, -1), { anchorY: viewportMiddle() });
    else if (event.key.toLowerCase() === 'i') setThumbInfo(elements.gallery.classList.contains('info-hidden'));
    else if ((event.key === '[' || event.key === 'F7') && !phoneLayout()) {
      event.preventDefault();
      setSidebarHidden(!document.body.classList.contains('sidebar-hidden'));
    } else return;
  });

  // Continuous browsing: fetch the next page as the end of the grid nears.
  if ('IntersectionObserver' in window) {
    loadMoreObserver = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting) && !elements.loadMore.hidden && !elements.loadMore.disabled) {
        loadPage();
      }
    }, { rootMargin: '800px 0px' });
    loadMoreObserver.observe(elements.loadMore);
  }
}

function render() {
  visiblePhotos = photos;
  elements.gallery.replaceChildren(...visiblePhotos.map(cardFor));
  watchEditedThumbs(visiblePhotos.filter((photo) => photo.mediaType === 'raw' && photo.editState === 'edited').map((photo) => photo.id));
  elements.empty.hidden = visiblePhotos.length !== 0;
  elements.loadMore.hidden = !hasMore;
  updateSelectionToolbar();
  renderLibraryPath();
}

function viewerEditLabel(photo, draft = false) {
  if (!photo || photo.editState === 'unsupported') return { text: '此格式目前不可編修', className: 'unedited' };
  if (draft) return { text: '尚未儲存的編修', className: 'draft' };
  if (photo.editState === 'edited') {
    const time = photo.editedAt ? ` · ${new Date(photo.editedAt).toLocaleString()}` : '';
    return { text: `已編輯${time}`, className: 'edited' };
  }
  return { text: '未編輯', className: 'unedited' };
}

function showViewerEditState(photo, draft = false) {
  const state = viewerEditLabel(photo, draft);
  elements.viewerEditState.textContent = state.text;
  elements.viewerEditState.className = state.className;
}

function editStateMatchesFilter(photo) {
  return !elements.editStateFilter.value || photo.editState === elements.editStateFilter.value;
}

function applyCommittedRecipeState(mediaId, recipe) {
  const index = photos.findIndex((photo) => photo.id === mediaId);
  if (index < 0) return;
  const photo = photos[index];
  const previous = photo.editState;
  const next = recipe.isEdited ? 'edited' : 'unedited';
  photo.editState = next;
  photo.editedAt = recipe.updatedAt ?? null;
  if (previous !== next) {
    if (previous === 'edited') editCounts.edited = Math.max(0, editCounts.edited - 1);
    if (previous === 'unedited') editCounts.unedited = Math.max(0, editCounts.unedited - 1);
    if (next === 'edited') editCounts.edited += 1;
    if (next === 'unedited') editCounts.unedited += 1;
  }
  const folder = folderRecords.find((record) => record.folder === photo.folder);
  if (folder && previous !== next) {
    if (previous === 'edited') folder.edited = Math.max(0, folder.edited - 1);
    if (previous === 'unedited') folder.unedited = Math.max(0, folder.unedited - 1);
    if (next === 'edited') folder.edited += 1;
    if (next === 'unedited') folder.unedited += 1;
    renderFolderOptions();
  }
  // The new edit gets its own thumbnail render: show the camera preview until
  // it is ready, then swap it in.
  editedThumbsReady.delete(mediaId);
  editedThumbsWaiting.delete(mediaId);
  if (next === 'edited') watchEditedThumbs([mediaId]);
  if (editStateMatchesFilter(photo)) {
    // Only this card changes: rebuilding the whole grid would lose the place
    // the page was scrolled to (and the card the viewer returns focus to).
    elements.gallery.querySelector(`.card[data-id="${CSS.escape(mediaId)}"]`)?.replaceWith(cardFor(photo));
    renderLibraryPath();
    updateSelectionToolbar();
    if (visiblePhotos[selectedIndex]?.id === mediaId) showViewerEditState(photo);
    return;
  }
  const wasCurrent = elements.viewer.open && visiblePhotos[selectedIndex]?.id === mediaId;
  photos.splice(index, 1);
  total = Math.max(0, total - 1);
  visiblePhotos = photos;
  elements.gallery.querySelector(`.card[data-id="${CSS.escape(mediaId)}"]`)?.remove();
  elements.empty.hidden = visiblePhotos.length !== 0;
  elements.loadMore.hidden = !hasMore;
  renderLibraryPath();
  updateSelectionToolbar();
  if (wasCurrent) {
    if (visiblePhotos.length) {
      selectedIndex = Math.min(index, visiblePhotos.length - 1);
      saveNavigation(visiblePhotos[selectedIndex].id);
      showSelected();
    } else {
      elements.viewer.close();
    }
    showUndoToast(next === 'edited' ? '已儲存，照片已移出「未編輯」篩選' : '已重設，照片已移出「已編輯」篩選');
  }
  if (hasMore) loadPage({ quiet: true });
}

function formatMetadata(metadata) {
  const fields = [
    ['日期', metadata.DateTimeOriginal], ['相機', metadata.Model], ['鏡頭', metadata.LensModel],
    ['焦段', metadata.FocalLength],
    // Shown only when it differs (crop sensor, phone); full frame is the same number.
    ['等效焦段', parseFloat(metadata.FocalLengthIn35mmFormat) > 0
      && Math.abs(parseFloat(metadata.FocalLengthIn35mmFormat) - parseFloat(metadata.FocalLength)) >= 1
      && metadata.FocalLengthIn35mmFormat],
    ['快門', metadata.ExposureTime], ['光圈', metadata.FNumber && `f/${metadata.FNumber}`],
    ['ISO', metadata.ISO], ['相機風格', metadata.CreativeStyle], ['尺寸', metadata.ImageWidth && metadata.ImageHeight && `${metadata.ImageWidth} × ${metadata.ImageHeight}`],
  ].filter(([, value]) => value);

  return fields.map(([label, value]) => {
    const wrapper = document.createElement('div');
    const term = document.createElement('dt');
    const detail = document.createElement('dd');
    term.textContent = label;
    detail.textContent = String(value);
    wrapper.append(term, detail);
    return wrapper;
  });
}

function currentScopeLabel() {
  const labels = [
    elements.workflowFilter.selectedOptions[0]?.textContent,
    folderScopeName(),
    selectedSliceLabel(),
    elements.editStateFilter.selectedOptions[0]?.textContent,
  ].filter((label) => label && !label.startsWith('全部'));
  return labels.length ? labels.join(' · ') : '全部相片';
}

function renderLibraryPath() {
  const parts = ['全部照片'];
  const workflow = elements.workflowFilter.value;
  const folder = selectedFolder;
  const sliceLabel = selectedSliceLabel();
  if (workflow) parts.push(workflow);
  if (checkedFolders.length) {
    parts.push(folderScopeName());
  } else if (folder) {
    for (const part of folder.split('/').filter(Boolean)) {
      if (part !== workflow) parts.push(part);
    }
  }
  if (sliceLabel) parts.push(sliceLabel);
  const editLabel = elements.editStateFilter.value === 'edited'
    ? `已編輯 ${editCounts.edited}`
    : elements.editStateFilter.value === 'unedited'
      ? `未編輯 ${editCounts.unedited}`
      : `可編輯 ${editCounts.editable}（已編 ${editCounts.edited}／未編 ${editCounts.unedited}）`;
  parts.push(editLabel);
  const nodes = [];
  parts.forEach((part, index) => {
    if (index > 0) nodes.push(Object.assign(document.createElement('span'), { className: 'path-separator', textContent: '›' }));
    nodes.push(Object.assign(document.createElement(index === parts.length - 1 ? 'strong' : 'span'), { textContent: part }));
  });
  // One tap clears every filter (attributes, search and time slices) but
  // keeps the folder.
  const active = activeFilterCount();
  if (active) {
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'clear-filters';
    clear.textContent = `✕ 清除 ${active} 項篩選`;
    clear.addEventListener('click', clearAllFilters);
    nodes.push(clear);
  }
  elements.libraryPath.replaceChildren(...nodes);
  updateFilterDock();
}

function activeFilterCount() {
  const controls = smartFilterElements();
  const fields = SMART_FILTER_FIELDS.filter((field) => controls[field].value.trim()).length;
  return fields + (checkedFolders.length ? 0 : selectedSlices().length ? 1 : 0);
}

async function clearAllFilters() {
  const controls = smartFilterElements();
  for (const field of SMART_FILTER_FIELDS) controls[field].value = '';
  setSelectedSlices([]);
  saveNavigation(null);
  syncSmartCollectionSelect();
  await loadPage({ reset: true });
  scheduleScopeCounts();
}

function updateViewerNavigation() {
  const state = viewerNavigationState(selectedIndex, visiblePhotos.length, total);
  elements.viewerPosition.textContent = `${state.position.toLocaleString()} / ${state.total.toLocaleString()}`;
  elements.previous.disabled = viewerNavigationLoading || !state.canPrevious;
  elements.next.disabled = viewerNavigationLoading || !state.canNext;
  elements.previous.title = state.canPrevious ? '上一張' : '已是第一張';
  elements.next.title = state.canNext ? '下一張' : '已是最後一張';
}

function renderViewerLibrary() {
  const resultTotal = Math.max(total, visiblePhotos.length);
  elements.viewerScope.textContent = `${currentScopeLabel()} · ${selectedIndex + 1} / ${resultTotal}`;
  updateViewerNavigation();
  const start = Math.max(0, selectedIndex - 20);
  const end = Math.min(visiblePhotos.length, selectedIndex + 21);
  const items = visiblePhotos.slice(start, end).map((photo, offset) => {
    const index = start + offset;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `viewer-filmstrip-item${index === selectedIndex ? ' active' : ''}`;
    button.title = photo.name;
    button.dataset.id = photo.id;
    const image = Object.assign(document.createElement('img'), {
      src: previewUrl(photo.id, 320, photo), alt: '', loading: 'lazy', decoding: 'async',
    });
    const name = Object.assign(document.createElement('span'), { textContent: photo.name });
    // Flag and stars on the strip, so the culling state is visible at a glance.
    const marker = photo.marker ?? {};
    const marks = [marker.flag === 'pick' ? '↑' : marker.flag === 'reject' ? '×' : '', marker.rating ? `${marker.rating}★` : ''].filter(Boolean).join(' ');
    const mark = Object.assign(document.createElement('small'), { className: `strip-mark${marker.flag === 'reject' ? ' reject' : ''}`, textContent: marks });
    button.classList.toggle('rejected', marker.flag === 'reject');
    button.append(image, name, mark);
    button.addEventListener('click', async () => {
      if (!(await resolveUnsaved())) return;
      rememberPreviousRecipe();
      selectedIndex = index;
      saveNavigation(photo.id);
      showSelected();
    });
    return button;
  });
  elements.viewerFilmstrip.replaceChildren(...items);
  requestAnimationFrame(() => elements.viewerFilmstrip.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'center' }));
}

// ---------------------------------------------------------------------------
// Phone editing: one tool group at a time in a sheet under the photo.
// ---------------------------------------------------------------------------

const MOBILE_TOOLS = ['style', 'geometry', 'wb', 'light', 'color', 'masks', 'hsl', 'grade', 'detail', 'lens', 'versions', 'output'];
let mobileTool = (() => {
  try {
    const stored = localStorage.getItem('lr-film-mobile-tool');
    return MOBILE_TOOLS.includes(stored) ? stored : 'light';
  } catch {
    return 'light';
  }
})();

function scrollEditorToTool(tool) {
  const target = [...elements.editor.querySelectorAll(`[data-tool="${tool}"]`)].find((element) => element.offsetParent !== null);
  if (!target) return;
  const strip = elements.editor.querySelector('.mobile-tool-tabs');
  const offset = target.getBoundingClientRect().top - elements.editor.getBoundingClientRect().top;
  elements.editor.scrollTo({ top: elements.editor.scrollTop + offset - (strip?.offsetHeight ?? 0) - 8, behavior: 'smooth' });
}

// Tablet and desktop: hide the side panels so the photo gets the whole width.
function setCanvasFull(on) {
  elements.viewer.classList.toggle('canvas-full', on);
  document.querySelector('#canvas-toggle')?.setAttribute('aria-pressed', String(on));
  layoutViewer();
}

function initializeEditorChrome() {
  document.querySelector('[data-mobile-info]').addEventListener('click', () => setEditorPanel('info'));
  const more = document.querySelector('#recipe-more');
  const bar = more.closest('.recipe-bar');
  more.addEventListener('click', () => {
    const open = !bar.classList.contains('more-open');
    bar.classList.toggle('more-open', open);
    more.setAttribute('aria-expanded', String(open));
  });
  // Using one of the extra actions folds the row away again.
  bar.addEventListener('click', (event) => {
    if (event.target.closest('.recipe-actions button, .recipe-clipboard button, .import-xmp') && phoneLayout()) {
      bar.classList.remove('more-open');
      more.setAttribute('aria-expanded', 'false');
    }
  });
  document.querySelector('#canvas-toggle').addEventListener('click', () => setCanvasFull(!elements.viewer.classList.contains('canvas-full')));
  elements.viewer.addEventListener('close', () => setCanvasFull(false));
}

function setMobileTool(tool) {
  mobileTool = MOBILE_TOOLS.includes(tool) ? tool : 'light';
  try { localStorage.setItem('lr-film-mobile-tool', mobileTool); } catch { /* optional */ }
  // The mobile-off class only has an effect in the phone layout (CSS).
  for (const element of elements.editor.querySelectorAll('[data-tool]')) {
    const active = element.dataset.tool === mobileTool;
    element.classList.toggle('mobile-off', !active);
    if (active && element.tagName === 'DETAILS') element.open = true;
  }
  for (const button of document.querySelectorAll('[data-mobile-tool]')) {
    const active = button.dataset.mobileTool === mobileTool;
    button.classList.toggle('active', active);
  }
  centreActiveToolTab();
  elements.editor.scrollTop = 0;
  updateLocalMaskPreview();
}

// Scroll only the tab strip (scrollIntoView would also scroll the sheet). The
// strip is often hidden when the tool is chosen (editor closed), which leaves
// it at the far left with the chosen tab cut off, so this runs again whenever
// the strip gets a size: opening the editor, rotating a tablet.
function centreActiveToolTab({ onlyIfCut = false } = {}) {
  const button = document.querySelector('.mobile-tool-tabs button.active[data-mobile-tool]');
  const strip = button?.parentElement;
  if (!strip || !strip.clientWidth) return;
  const left = button.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft;
  const inset = 16;
  if (onlyIfCut && left >= strip.scrollLeft + inset && left + button.offsetWidth <= strip.scrollLeft + strip.clientWidth - inset) return;
  strip.scrollLeft = left - (strip.clientWidth - button.offsetWidth) / 2;
}
if (typeof ResizeObserver === 'function') {
  const strip = document.querySelector('.mobile-tool-tabs');
  if (strip) new ResizeObserver(() => centreActiveToolTab({ onlyIfCut: true })).observe(strip);
}

// Phone edit sheet: two heights. The handle toggles on tap, or follows a
// vertical drag (up = taller, down = back to standard).
const EDITOR_EXPANDED_KEY = 'lr-film-editor-expanded';

function setEditorExpanded(expanded) {
  elements.viewer.classList.toggle('editor-expanded', expanded);
  const handle = document.querySelector('#editor-size');
  handle.setAttribute('aria-pressed', String(expanded));
  handle.setAttribute('aria-label', expanded ? '縮回編修面板' : '展開編修面板');
  storeJson(EDITOR_EXPANDED_KEY, expanded);
  layoutViewer();
}

function initializeEditorSize() {
  const handle = document.querySelector('#editor-size');
  let start = null;
  handle.addEventListener('pointerdown', (event) => {
    start = { y: event.clientY, id: event.pointerId };
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener('pointerup', (event) => {
    if (!start || start.id !== event.pointerId) return;
    const dy = event.clientY - start.y;
    start = null;
    const expanded = elements.viewer.classList.contains('editor-expanded');
    if (Math.abs(dy) < 12) setEditorExpanded(!expanded);
    else setEditorExpanded(dy < 0);
  });
  handle.addEventListener('pointercancel', () => { start = null; });
  // Keyboard and screen readers get a plain click.
  handle.addEventListener('click', (event) => {
    if (event.detail === 0) setEditorExpanded(!elements.viewer.classList.contains('editor-expanded'));
  });
  elements.viewer.classList.toggle('editor-expanded', readStoredJson(EDITOR_EXPANDED_KEY, false) === true);
  handle.setAttribute('aria-pressed', String(elements.viewer.classList.contains('editor-expanded')));
}

function setEditorOpen(open) {
  elements.viewer.classList.toggle('show-editor', open);
  elements.toggleEditor.setAttribute('aria-expanded', String(open));
  elements.toggleEditor.textContent = open ? '完成' : '編修';
}

// Compare with the unedited look: tap 編修前 (or press \) to toggle, press and
// hold the photo, or split the view with a draggable divider (Y). With the RAW
// look preview "before" is the same RAW with only the as-shot profile; otherwise
// it falls back to the camera JPEG.
let comparePress = null;
let compareState = null;
let splitActive = false;
let splitPosition = 0.5;
let currentAsShotProfile = null;

function beforeLookReady() {
  return Boolean(lookPreviewActive() && lookPreview?.hasBeforeLut);
}

function setCompare(active) {
  if (active && !compareState) {
    const viaLook = beforeLookReady();
    compareState = { previousMode: currentPreviewMode, viaLook };
    if (!viaLook && currentPreviewMode !== 'original') showPreviewMode('original');
  } else if (!active && compareState) {
    const { previousMode, viaLook } = compareState;
    compareState = null;
    if (!viaLook && previousMode !== 'original') {
      showPreviewMode(previousMode === 'precise' && precisePreview ? 'precise' : 'approximate');
    }
  }
  applyCompare();
}

function setSplit(active) {
  if (active && !beforeLookReady()) {
    showUndoToast('分割比較需等 RAW 色彩預覽載入。');
    active = false;
  }
  splitActive = active;
  if (active && compareState) setCompare(false);
  applyCompare();
}

// Screen point → texture coordinates (0–1) of the displayed look preview.
function screenToLookUv(x, y) {
  const canvas = elements.viewerCanvas;
  const rect = canvas.getBoundingClientRect();
  const width = parseFloat(canvas.style.width) * zoom.scale;
  const height = parseFloat(canvas.style.height) * zoom.scale;
  const angle = (-(draftCoarseRotation + draftStraighten) * Math.PI) / 180;
  const dx = x - (rect.left + rect.width / 2);
  const dy = y - (rect.top + rect.height / 2);
  return [
    (dx * Math.cos(angle) - dy * Math.sin(angle)) / width + 0.5,
    (dx * Math.sin(angle) + dy * Math.cos(angle)) / height + 0.5,
  ];
}

// The vertical screen divider as a line in texture space (handles rotation).
function splitLine() {
  const stage = elements.viewerStage.getBoundingClientRect();
  const x = stage.left + splitPosition * stage.width;
  const p1 = screenToLookUv(x, stage.top);
  const p2 = screenToLookUv(x, stage.bottom);
  const left = screenToLookUv(x - 20, stage.top + stage.height / 2);
  let a = -(p2[1] - p1[1]);
  let b = p2[0] - p1[0];
  let c = -(a * p1[0] + b * p1[1]);
  if (a * left[0] + b * left[1] + c > 0) [a, b, c] = [-a, -b, -c];
  return { a, b, c };
}

function applyCompare() {
  const lookReady = beforeLookReady();
  const splitShown = splitActive && lookReady && !cropMode;
  if (lookPreview) {
    lookPreview.setSplit(compareState?.viaLook && lookReady ? 'all' : splitShown ? splitLine() : null);
  }
  elements.splitDivider.hidden = !splitShown;
  if (splitShown) elements.splitDivider.style.left = `${splitPosition * 100}%`;
  elements.compareBadge.hidden = !compareState;
  elements.compareBadge.textContent = compareState?.viaLook ? '編修前' : '原圖';
  elements.compareToggle.setAttribute('aria-pressed', String(Boolean(compareState)));
  elements.compareToggle.textContent = compareState ? '編修後' : '編修前';
  elements.splitToggle.setAttribute('aria-pressed', String(splitShown));
}

// "Before" look: the as-shot (or saved) profile with no adjustments.
async function updateBeforeLook() {
  const photoId = lookBasePhotoId;
  const model = lookModel;
  if (!lookPreview || !photoId || !model) return;
  const profile = currentAsShotProfile ?? currentRecipe?.profile ?? elements.recipeProfile.value;
  try {
    const data = await fetchLookProfile(model, profile);
    if (lookBasePhotoId !== photoId) return;
    lookPreview.setLut(buildPreviewLut(data, 33, { exposureOffset: data.exposureOffset }), 33, { before: true });
    applyCompare();
  } catch {
    // Compare falls back to the camera JPEG.
  }
}

// ---------------------------------------------------------------------------
// Histogram and clipping warnings.
// ---------------------------------------------------------------------------

let histogramOpen = (() => {
  try { return localStorage.getItem('lr-film-histogram') === 'open'; } catch { return false; }
})();
let clippingOn = false;
let histogramTimer = 0;
const histogramSample = document.createElement('canvas');

function setHistogramOpen(open) {
  histogramOpen = open;
  try { localStorage.setItem('lr-film-histogram', open ? 'open' : 'closed'); } catch { /* optional */ }
  elements.histogramPanel.hidden = !open;
  elements.histogramToggle.setAttribute('aria-pressed', String(open));
  if (open) scheduleHistogram();
}

function setClipping(active) {
  if (active && !lookPreviewActive()) {
    showUndoToast('剪裁警示需等 RAW 色彩預覽載入。');
    active = false;
  }
  clippingOn = active;
  lookPreview?.setClipping(active);
  elements.clippingToggle.setAttribute('aria-pressed', String(active));
}

function scheduleHistogram() {
  if (!histogramOpen) return;
  clearTimeout(histogramTimer);
  histogramTimer = setTimeout(drawHistogram, 120);
}

function drawHistogram() {
  if (!histogramOpen || elements.viewerImage.hidden) return;
  const { element, width, height } = displaySource();
  if (!width || !height) return;
  const usingLook = element === elements.viewerCanvas && lookPreview;
  const sampleWidth = 256;
  const sampleHeight = Math.max(1, Math.round((sampleWidth * height) / width));
  histogramSample.width = sampleWidth;
  histogramSample.height = sampleHeight;
  const context = histogramSample.getContext('2d', { willReadFrequently: true });
  // Read the picture without the split view or clipping colours.
  if (usingLook) {
    lookPreview.setClipping(false);
    lookPreview.setSplit(compareState?.viaLook ? 'all' : null);
  }
  try {
    context.drawImage(element, 0, 0, sampleWidth, sampleHeight);
  } finally {
    if (usingLook) {
      lookPreview.setClipping(clippingOn);
      applyCompare();
    }
  }
  const { data } = context.getImageData(0, 0, sampleWidth, sampleHeight);
  const bins = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  let highlights = 0;
  let shadows = 0;
  const pixels = data.length / 4;
  for (let index = 0; index < data.length; index += 4) {
    bins[0][data[index]] += 1;
    bins[1][data[index + 1]] += 1;
    bins[2][data[index + 2]] += 1;
    const maximum = Math.max(data[index], data[index + 1], data[index + 2]);
    if (maximum >= 254) highlights += 1;
    else if (maximum <= 1) shadows += 1;
  }
  let peak = 1;
  for (const channel of bins) for (let value = 2; value < 254; value += 1) peak = Math.max(peak, channel[value]);
  const canvas = elements.histogramCanvas;
  const draw = canvas.getContext('2d');
  draw.clearRect(0, 0, canvas.width, canvas.height);
  draw.globalCompositeOperation = 'lighter';
  ['rgb(220 70 60 / 75%)', 'rgb(80 190 90 / 75%)', 'rgb(70 120 230 / 75%)'].forEach((color, channel) => {
    draw.fillStyle = color;
    draw.beginPath();
    draw.moveTo(0, canvas.height);
    for (let value = 0; value < 256; value += 1) {
      const y = canvas.height - Math.min(1, bins[channel][value] / (peak * 1.05)) * canvas.height;
      draw.lineTo(value, y);
    }
    draw.lineTo(255, canvas.height);
    draw.closePath();
    draw.fill();
  });
  draw.globalCompositeOperation = 'source-over';
  const percent = (count) => `${((count / pixels) * 100).toFixed(count / pixels < 0.01 ? 2 : 1)}%`;
  elements.histogramStats.textContent = `過曝 ${percent(highlights)} · 死黑 ${percent(shadows)}`;
}

// ---------------------------------------------------------------------------
// Zoom and pan: pinch / double-tap on touch, ⌃-scroll or double-click on a Mac.
// ---------------------------------------------------------------------------

const zoom = { scale: 1, x: 0, y: 0 };
const stagePointers = new Map();
let pinch = null;
let pan = null;
let lastTap = null;
let gestureMoved = false;
let touchZoomToggledAt = 0;

function applyZoom() {
  const zoomed = zoom.scale > 1.001;
  elements.cropViewport.style.transform = zoomed ? `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` : '';
  elements.zoomReset.hidden = !zoomed;
  elements.zoomReset.textContent = `${Math.round(zoom.scale * 100)}% · 還原`;
  applyCompare();
}

function clampZoom() {
  const maxX = Math.max(0, (elements.cropViewport.offsetWidth * zoom.scale - elements.viewerStage.clientWidth) / 2);
  const maxY = Math.max(0, (elements.cropViewport.offsetHeight * zoom.scale - elements.viewerStage.clientHeight) / 2);
  zoom.x = Math.min(maxX, Math.max(-maxX, zoom.x));
  zoom.y = Math.min(maxY, Math.max(-maxY, zoom.y));
}

function zoomAt(scale, clientX, clientY) {
  const stage = elements.viewerStage.getBoundingClientRect();
  const ox = clientX - (stage.left + stage.width / 2);
  const oy = clientY - (stage.top + stage.height / 2);
  const next = Math.min(6, Math.max(1, scale));
  // Keep the point under the fingers / cursor still.
  zoom.x = ox - ((ox - zoom.x) * next) / zoom.scale;
  zoom.y = oy - ((oy - zoom.y) * next) / zoom.scale;
  zoom.scale = next;
  if (next <= 1.001) Object.assign(zoom, { scale: 1, x: 0, y: 0 });
  clampZoom();
  applyZoom();
}

function resetZoom() {
  Object.assign(zoom, { scale: 1, x: 0, y: 0 });
  applyZoom();
}

function toggleZoomAt(clientX, clientY) {
  if (zoom.scale > 1.001) resetZoom();
  else zoomAt(2.5, clientX, clientY);
}

function gestureTarget(event) {
  return !cropMode && !event.target.closest('button, video, .detail-panel, .crop-overlay, .split-divider, .histogram-panel, .mobile-marker-dock');
}

function stagePointerDown(event) {
  if (!gestureTarget(event) || elements.viewerImage.hidden) return;
  // A primary pointer starts a new gesture: drop pointers whose up event was lost.
  if (event.isPrimary) {
    stagePointers.clear();
    pinch = null;
    pan = null;
  }
  stagePointers.set(event.pointerId, { x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, time: performance.now() });
  gestureMoved = false;
  if (stagePointers.size === 2) {
    const [a, b] = [...stagePointers.values()];
    pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y), scale: zoom.scale, mid: [(a.x + b.x) / 2, (a.y + b.y) / 2] };
    pan = null;
    swipeStart = null;
    endComparePress();
  } else if (stagePointers.size === 1 && zoom.scale > 1.001) {
    pan = { x: event.clientX, y: event.clientY, zoomX: zoom.x, zoomY: zoom.y };
  }
}

function stagePointerMove(event) {
  const pointer = stagePointers.get(event.pointerId);
  if (!pointer) return;
  pointer.x = event.clientX;
  pointer.y = event.clientY;
  if (Math.hypot(pointer.x - pointer.startX, pointer.y - pointer.startY) > 8) gestureMoved = true;
  if (pinch && stagePointers.size >= 2) {
    const [a, b] = [...stagePointers.values()];
    const mid = [(a.x + b.x) / 2, (a.y + b.y) / 2];
    zoom.x += mid[0] - pinch.mid[0];
    zoom.y += mid[1] - pinch.mid[1];
    pinch.mid = mid;
    zoomAt((pinch.scale * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.distance, mid[0], mid[1]);
  } else if (pan) {
    zoom.x = pan.zoomX + event.clientX - pan.x;
    zoom.y = pan.zoomY + event.clientY - pan.y;
    clampZoom();
    applyZoom();
  }
}

function stagePointerUp(event) {
  const pointer = stagePointers.get(event.pointerId);
  stagePointers.delete(event.pointerId);
  if (stagePointers.size < 2) pinch = null;
  if (stagePointers.size === 0) pan = null;
  if (!pointer || event.type !== 'pointerup' || event.pointerType === 'mouse') return;
  // Double tap toggles zoom.
  const quick = performance.now() - pointer.time < 250 && !gestureMoved;
  if (!quick) return;
  if (lastTap && performance.now() - lastTap.time < 320 && Math.hypot(lastTap.x - event.clientX, lastTap.y - event.clientY) < 30) {
    lastTap = null;
    touchZoomToggledAt = performance.now();
    toggleZoomAt(event.clientX, event.clientY);
  } else {
    lastTap = { time: performance.now(), x: event.clientX, y: event.clientY };
  }
}

// ---------------------------------------------------------------------------
// Copy / paste develop settings (not crop or rotation), like Lightroom.
// ---------------------------------------------------------------------------

const CLIPBOARD_KEY = 'lr-film-recipe-clipboard';
const COPY_EXCLUDED = new Set([
  'photoId', 'revision', 'updatedAt', 'coarseRotation', 'straighten', 'cropEnabled', 'cropAspect',
  'cropScale', 'cropCenterX', 'cropCenterY', 'cropLeft', 'cropTop', 'cropRight', 'cropBottom',
]);

function readRecipeClipboard() {
  try {
    const value = JSON.parse(localStorage.getItem(CLIPBOARD_KEY) ?? 'null');
    return value?.recipe ? value : null;
  } catch {
    return null;
  }
}

function updateClipboardButtons() {
  const clip = readRecipeClipboard();
  elements.pasteRecipe.disabled = !clip || !currentRecipe || !currentCameraSupported;
  elements.pasteRecipe.title = clip ? `貼上「${clip.from}」的設定` : '尚未複製設定';
  const previousButton = document.querySelector('#apply-previous');
  if (previousButton) {
    previousButton.disabled = !previousRecipe || !currentRecipe || !currentCameraSupported
      || currentRecipe.photoId === previousRecipe.photoId;
    previousButton.title = previousRecipe ? `套用「${previousRecipe.from}」已儲存的設定（不含裁切與旋轉）` : '先看過一張已編修的照片';
  }
  elements.pasteBatch.disabled = !clip || selectedMediaIds.size === 0 || !navigator.onLine;
  elements.pasteBatch.title = clip ? `把「${clip.from}」的設定貼到選取的 RAW` : '尚未複製設定';
  updateFilterDock();
  const picked = selectedPhotos();
  elements.copyBatch.disabled = picked.length !== 1 || picked[0].mediaType !== 'raw' || !navigator.onLine;
  updateStyleButtons();
}

// Grid copy: the single selected RAW's saved recipe becomes the clipboard.
async function copySettingsFromSelection() {
  const [photo, ...rest] = selectedPhotos();
  if (!photo || rest.length || photo.mediaType !== 'raw') return;
  elements.copyBatch.disabled = true;
  try {
    const { recipe: saved } = await requestJson(`/api/photos/${photo.id}/recipe`);
    const recipe = Object.fromEntries(Object.entries(saved).filter(([field]) => !COPY_EXCLUDED.has(field)));
    localStorage.setItem(CLIPBOARD_KEY, JSON.stringify({ recipe, from: photo.name, copiedAt: new Date().toISOString() }));
    showToast(`已複製「${photo.name}」的設定`);
  } catch (error) {
    setNotice(`無法複製設定：${error.message}`);
  } finally {
    updateClipboardButtons();
  }
}

// 套用上一張: the saved settings of the photo viewed just before (not crop or
// rotation), applied to the draft like a paste. Kept for this session only.
let previousRecipe = null;
function rememberPreviousRecipe() {
  const photo = visiblePhotos[selectedIndex];
  if (!photo || photo.mediaType !== 'raw' || !currentRecipe?.revision) return;
  previousRecipe = {
    photoId: photo.id,
    from: photo.name,
    recipe: Object.fromEntries(Object.entries(currentRecipe).filter(([field]) => !COPY_EXCLUDED.has(field)
      && !['photoId', 'revision', 'updatedAt', 'isEdited'].includes(field))),
  };
  updateClipboardButtons();
}

function applyPreviousRecipe() {
  if (!previousRecipe || !currentRecipe || currentRecipe.photoId === previousRecipe.photoId) return;
  const saved = currentRecipe;
  const before = draftRecipe();
  setRecipe({ ...saved, ...before, ...previousRecipe.recipe, photoId: saved.photoId, revision: saved.revision, updatedAt: saved.updatedAt });
  currentRecipe = saved;
  applyApproximateRecipe();
  showUndoToast(`已套用「${previousRecipe.from}」的設定，儲存後生效`, async () => {
    setRecipe({ ...saved, ...before, photoId: saved.photoId, revision: saved.revision, updatedAt: saved.updatedAt });
    currentRecipe = saved;
    applyApproximateRecipe();
  });
}

function copyRecipeSettings() {
  const photo = visiblePhotos[selectedIndex];
  if (!photo || !currentRecipe) return;
  const recipe = Object.fromEntries(Object.entries(draftRecipe()).filter(([field]) => !COPY_EXCLUDED.has(field)));
  try {
    localStorage.setItem(CLIPBOARD_KEY, JSON.stringify({ recipe, from: photo.name, copiedAt: new Date().toISOString() }));
  } catch {
    showUndoToast('無法儲存複製的設定。');
    return;
  }
  updateClipboardButtons();
  showUndoToast(`已複製「${photo.name}」的設定（不含裁切與旋轉）`);
}

// Remember the groups left unticked, so a group new to a later copy starts ticked.
const PASTE_GROUPS_OFF_KEY = 'lr-film-paste-groups-off';

// Ask which groups of the copied settings to paste. Resolves to the subset of
// clip.recipe to paste (with the chosen group labels), or null when cancelled.
function choosePasteGroups(clip, detail) {
  const groups = groupsInRecipe(clip.recipe);
  if (groups.length <= 1) return Promise.resolve({ recipe: clip.recipe, labels: groups.map((group) => group.label) });
  const remembered = readStoredJson(PASTE_GROUPS_OFF_KEY, []);
  const off = new Set(Array.isArray(remembered) ? remembered : []);
  const dialog = elements.pasteDialog;
  elements.pasteDialogDetail.textContent = detail;
  elements.pasteGroups.replaceChildren(...groups.map((group) => {
    const label = document.createElement('label');
    const box = Object.assign(document.createElement('input'), { type: 'checkbox', value: group.id, checked: !off.has(group.id) });
    label.append(box, document.createTextNode(group.label));
    return label;
  }));
  const boxes = () => [...elements.pasteGroups.querySelectorAll('input')];
  const sync = () => { elements.pasteDialogConfirm.disabled = !boxes().some((box) => box.checked); };
  sync();
  elements.pasteGroups.onchange = sync;
  elements.pasteDialogAll.onclick = () => {
    const all = !boxes().every((box) => box.checked);
    for (const box of boxes()) box.checked = all;
    sync();
  };
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      if (dialog.returnValue !== 'paste') return resolve(null);
      const chosen = boxes().filter((box) => box.checked).map((box) => box.value);
      storeJson(PASTE_GROUPS_OFF_KEY, groups.map((group) => group.id).filter((id) => !chosen.includes(id)));
      resolve({
        recipe: pickRecipeGroups(clip.recipe, chosen),
        labels: groups.filter((group) => chosen.includes(group.id)).map((group) => group.label),
      });
    }, { once: true });
  });
}

async function pasteRecipeSettings() {
  const clip = readRecipeClipboard();
  if (!clip || !currentRecipe) return;
  const photoId = currentRecipe.photoId;
  const picked = await choosePasteGroups(clip, `從「${clip.from}」貼到目前照片，儲存後生效。`);
  if (!picked || !currentRecipe || currentRecipe.photoId !== photoId) return;
  const saved = currentRecipe;
  const before = draftRecipe();
  // Load the pasted values into the controls but keep the saved revision, so
  // the photo shows as edited until it is saved.
  setRecipe({ ...saved, ...before, ...picked.recipe, photoId: saved.photoId, revision: saved.revision, updatedAt: saved.updatedAt });
  currentRecipe = saved;
  applyApproximateRecipe();
  showUndoToast(`已貼上「${clip.from}」的${picked.labels.join('、')}，儲存後生效`, async () => {
    setRecipe({ ...saved, ...before, photoId: saved.photoId, revision: saved.revision, updatedAt: saved.updatedAt });
    currentRecipe = saved;
    applyApproximateRecipe();
  });
}

const IMPORT_FIELD_LABELS = Object.freeze({
  profile: '相機風格', exposure: '曝光度', toneContrast: '對比', highlights: '亮部',
  shadows: '陰影', whites: '白色', blacks: '黑色', whiteBalance: '白平衡',
  temperature: '色溫', tint: '色調', vibrance: '自然飽和度', saturation: '飽和度',
  hslHue: 'HSL 色相', hslSaturation: 'HSL 飽和度', hslLuminance: 'HSL 明亮度',
  noiseLuminance: '明度降噪', noiseDetail: '降噪細節', noiseColor: '色彩降噪',
  sharpen: '銳利化', lensCorrection: '鏡頭校正', lensDistortion: '變形校正',
  skinSmoothing: '人物磨皮', skinSmoothingAreas: '磨皮偵測部位',
  lensVignette: '暗角校正', lensChromaticAberration: '色差校正', coarseRotation: '90° 旋轉',
  straighten: '拉直', cropEnabled: '裁切', cropAspect: '裁切比例', cropLeft: '裁切左界',
  cropTop: '裁切上界', cropRight: '裁切右界', cropBottom: '裁切下界',
});

async function importXmpFile(file) {
  const photo = visiblePhotos[selectedIndex];
  if (!photo || photo.mediaType !== 'raw' || !currentRecipe) return;
  if (!navigator.onLine) {
    statusText(elements.recipeStatus, '離線時不能匯入 XMP');
    return;
  }
  if (file.size > 16 * 1024 * 1024) {
    statusText(elements.recipeStatus, 'XMP 檔案不可超過 16 MiB');
    return;
  }
  elements.importXmp.disabled = true;
  statusText(elements.recipeStatus, '正在檢查 XMP…');
  try {
    const xmp = await file.text();
    const preview = await requestJson(`/api/photos/${photo.id}/recipe/import-xmp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ xmp }),
    });
    if (visiblePhotos[selectedIndex]?.id !== photo.id) return;
    const changes = preview.import.changes;
    if (changes.length === 0) {
      statusText(elements.recipeStatus, 'XMP 與目前配方相同，未建立新版本');
      return;
    }
    const shown = changes.slice(0, 12).map(({ field }) => `• ${IMPORT_FIELD_LABELS[field] ?? field}`);
    if (changes.length > shown.length) shown.push(`• 另有 ${changes.length - shown.length} 個欄位`);
    const warnings = preview.import.warnings.length
      ? `\n\n注意：\n${preview.import.warnings.map((warning) => `• ${warning}`).join('\n')}`
      : '';
    const source = preview.import.source === 'lrfilm' ? 'LR film 精確配方' : 'Lightroom Camera Raw 欄位';
    const confirmed = window.confirm(
      `從「${file.name}」讀到 ${source}，將變更：\n\n${shown.join('\n')}${warnings}\n\n確認後會建立新版本；可用「回復上一版」還原。`,
    );
    if (!confirmed) {
      statusText(elements.recipeStatus, '已取消 XMP 匯入，配方未變更');
      return;
    }
    statusText(elements.recipeStatus, '正在匯入 XMP…');
    const result = await requestJson(`/api/photos/${photo.id}/recipe/import-xmp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ xmp, baseRevision: preview.baseRevision, confirm: true }),
    });
    if (visiblePhotos[selectedIndex]?.id === photo.id) {
      setRecipe(result.recipe);
      statusText(elements.recipeStatus, `已匯入 XMP（版本 ${result.recipe.revision}）`);
      applyCommittedRecipeState(photo.id, result.recipe);
    }
  } catch (error) {
    if (visiblePhotos[selectedIndex]?.id !== photo.id) return;
    if (error.status === 409 && error.body?.recipe) setRecipe(error.body.recipe);
    statusText(elements.recipeStatus, error.status === 409
      ? '配方已在其他裝置更新；已載入最新版，XMP 未匯入'
      : error.message, { warn: true });
  } finally {
    if (visiblePhotos[selectedIndex]?.id === photo.id) {
      elements.importXmp.disabled = !currentCameraSupported || photo.mediaType !== 'raw';
    }
  }
}

async function pasteSettingsToSelection() {
  const clip = readRecipeClipboard();
  const targets = selectedPhotos().filter((photo) => photo.mediaType === 'raw');
  if (!clip || !targets.length || !navigator.onLine) return;
  const picked = await choosePasteGroups(clip, `把「${clip.from}」的設定貼到 ${targets.length} 張 RAW 並直接儲存；可在每張照片用「回復上一版」還原。`);
  if (!picked) return;
  elements.pasteBatch.disabled = true;
  let saved = 0;
  const failures = [];
  for (const photo of targets) {
    try {
      const { recipe } = await requestJson(`/api/photos/${photo.id}/recipe`);
      const { photoId, revision, updatedAt, ...current } = recipe;
      const result = await requestJson(`/api/photos/${photo.id}/recipe`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseRevision: revision, recipe: { ...current, ...picked.recipe } }),
      });
      photo.editState = result.recipe.isEdited ? 'edited' : 'unedited';
      photo.editedAt = result.recipe.updatedAt ?? null;
      saved += 1;
    } catch (error) {
      failures.push(`${photo.name}：${error.message}`);
    }
  }
  await Promise.allSettled([loadFolders(), loadPage({ reset: true, quiet: true })]);
  updateClipboardButtons();
  showUndoToast(failures.length ? `已套用到 ${saved} 張，${failures.length} 張失敗` : `已把設定套用到 ${saved} 張`);
}

// ---------------------------------------------------------------------------
// Style library: named colour/tone looks (e.g. from Film Lab) applied on top of
// a photo's own recipe. Crop, lens, detail and skin smoothing stay untouched.
// ---------------------------------------------------------------------------

function selectedStyle(select = elements.styleSelect) {
  return styleLibrary.find((style) => style.id === select.value) ?? null;
}

function fillStyleSelect(select, emptyLabel) {
  const previous = select.value;
  const options = [new Option(styleLibrary.length ? emptyLabel : '風格庫（尚無風格）', '')];
  for (const style of styleLibrary) options.push(new Option(style.name, style.id));
  select.replaceChildren(...options);
  select.value = styleLibrary.some((style) => style.id === previous) ? previous : '';
}

function updateStyleButtons() {
  const style = selectedStyle();
  const online = navigator.onLine;
  const editable = Boolean(currentRecipe) && currentCameraSupported;
  elements.applyStyle.disabled = !style || !editable;
  elements.saveStyle.disabled = !editable || !online;
  elements.importStyleXmp.disabled = !online;
  elements.exportStyleXmp.disabled = !style || !online;
  elements.renameStyle.disabled = !style || !online;
  elements.deleteStyle.disabled = !style || !online;
  elements.applyBatchStyle.disabled = !selectedStyle(elements.batchStyle) || selectedMediaIds.size === 0 || !online;
  renderStyleList();
  for (const item of elements.styleList.querySelectorAll('.style-item')) item.disabled = !editable;
  updateStyleAmount();
  if (!style) {
    elements.styleDetail.textContent = '';
    return;
  }
  const source = STYLE_SOURCE_LABELS[style.source?.kind] ?? '';
  const ignored = style.source?.ignored?.length ? `；未套用 ${style.source.ignored.join('、')}` : '';
  elements.styleDetail.textContent = `${source ? `${source}・` : ''}調整：${describeStyleSettings(style.settings).join('、')}${ignored}`;
}

function announceStyleInbox(inbox) {
  if (!inbox) return;
  const imported = inbox.imported?.length ?? 0;
  const updated = inbox.updated?.length ?? 0;
  const failed = inbox.errors?.length ?? 0;
  const parts = [];
  if (imported) parts.push(imported === 1 ? `已匯入風格「${inbox.imported[0].name}」` : `已匯入 ${imported} 個風格`);
  if (updated) parts.push(`已更新 ${updated} 個風格`);
  if (failed) {
    parts.push(`${failed} 個檔案無法匯入`);
    for (const entry of inbox.errors) console.warn(`Style inbox: ${entry.file}: ${entry.error}`);
  }
  if (parts.length) showUndoToast(`風格收件夾：${parts.join('，')}`, null);
}

// The visible list is the way in: every style (Film Lab inbox, XMP, saved
// from a photo) is one tap away, no file picker involved.
function activeStyleBaseline() {
  return styleBaseline && currentRecipe && styleBaseline.photoId === currentRecipe.photoId ? styleBaseline : null;
}

function noStyleItem(current) {
  const item = document.createElement('button');
  item.type = 'button';
  item.className = 'style-item style-item-none';
  item.dataset.styleId = '';
  item.setAttribute('role', 'listitem');
  item.setAttribute('aria-pressed', String(!current));
  item.append(
    Object.assign(document.createElement('strong'), { textContent: '無風格（原本設定）' }),
    Object.assign(document.createElement('small'), {
      textContent: activeStyleBaseline() ? '回到套用風格前的色彩與影調，可來回比較' : '目前未套用風格',
    }),
  );
  return item;
}

let styleListKey = null;

function renderStyleList() {
  // A style tapped on another photo is not "applied" to this one.
  const current = activeStyleBaseline() ? elements.styleSelect.value : '';
  // Same styles as last time: update in place, so hover and keyboard focus
  // survive (this runs on every recipe change, including style previews).
  const key = JSON.stringify(styleLibrary.map((style) => [style.id, style.name, style.source?.kind, style.settings]));
  if (key === styleListKey && styleLibrary.length) {
    for (const item of elements.styleList.querySelectorAll('.style-item')) {
      item.setAttribute('aria-pressed', String((item.dataset.styleId ?? '') === current));
    }
    const hint = elements.styleList.querySelector('.style-item-none small');
    if (hint) hint.textContent = activeStyleBaseline() ? '回到套用風格前的色彩與影調，可來回比較' : '目前未套用風格';
    refreshStyleThumbs();
    return;
  }
  styleListKey = key;
  if (!styleLibrary.length) {
    elements.styleList.replaceChildren(Object.assign(document.createElement('p'), {
      className: 'style-empty', textContent: '還沒有風格。Film Lab 送出的風格會自動出現在這裡。',
    }));
  } else {
    elements.styleList.replaceChildren(noStyleItem(current), ...styleLibrary.map((style) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'style-item';
      item.dataset.styleId = style.id;
      item.setAttribute('role', 'listitem');
      item.setAttribute('aria-pressed', String(style.id === current));
      const source = STYLE_SOURCE_LABELS[style.source?.kind] ?? '';
      item.append(
        Object.assign(document.createElement('strong'), { textContent: style.name }),
        Object.assign(document.createElement('small'), {
          textContent: [source, describeStyleSettings(style.settings).slice(0, 4).join('、')].filter(Boolean).join(' · '),
        }),
      );
      return item;
    }));
  }
  const fromFilmLab = styleLibrary.filter((style) => style.source?.kind === 'film-lab').length;
  elements.styleInboxSummary.textContent = styleLibrary.length
    ? `${styleLibrary.length} 個風格${fromFilmLab ? `（Film Lab ${fromFilmLab}）` : ''}`
    : '尚無風格';
  refreshStyleThumbs();
}

async function loadStyles({ selectId = null, rescan = false } = {}) {
  try {
    const { styles, inbox } = await requestJson(`/api/styles${rescan ? '?rescan=1' : ''}`);
    styleLibrary = styles;
    announceStyleInbox(inbox);
  } catch {
    // Offline or older server: keep the last known list.
  }
  fillStyleSelect(elements.styleSelect, '選擇風格…');
  fillStyleSelect(elements.batchStyle, '選擇風格');
  if (selectId) elements.styleSelect.value = selectId;
  updateStyleButtons();
}

// As-shot white balance of the loaded RAW as Temperature/Tint, so a style's
// custom white balance can be blended from it; null when it cannot be computed.
function asShotWhiteBalance() {
  const neutral = asShotNeutral();
  if (!lookProfileData || !neutral) return null;
  const wb = whiteBalance({
    color: lookProfileData, asShotNeutral: neutral,
    calibration: neutralCalibrationFor(currentMetadata, lookProfileData.calibration),
    mode: 'asShot', temperature: null, tint: null,
  });
  return Number.isFinite(wb?.temperature) ? { temperature: wb.temperature, tint: wb.tint ?? 0 } : null;
}

function styleAmount() {
  return Number(elements.styleAmount.value) / 100;
}

// Put `style` at the current strength onto the pre-style look (never stacked).
// Returns false when the style cannot be applied.
function loadStyleIntoDraft(style) {
  const saved = currentRecipe;
  const before = draftRecipe();
  if (!activeStyleBaseline()) styleBaseline = { photoId: saved.photoId, look: styleLookFields(before) };
  let next;
  try {
    next = applyStyleToRecipe({ ...before, ...styleLookFields(styleBaseline.look) }, style.settings, {
      amount: styleAmount(), baseWhiteBalance: asShotWhiteBalance(),
    });
  } catch (error) {
    statusText(elements.recipeStatus, error.message, { warn: true });
    return false;
  }
  // Same flow as paste: load into the controls, keep the saved revision, so
  // nothing is persisted until the user presses save.
  setRecipe({ ...saved, ...next, photoId: saved.photoId, revision: saved.revision, updatedAt: saved.updatedAt });
  currentRecipe = saved;
  applyApproximateRecipe();
  return true;
}

// Hover/keyboard-focus preview: show a style (or "無風格") on the photo without
// choosing it. Leaving the list puts back exactly the draft from before.
let stylePreview = null;

function previewStyleItem(item) {
  if (!item || item.disabled || !currentRecipe || !currentCameraSupported || recipeSaving) return;
  if (stylePreview && stylePreview.photoId !== currentRecipe.photoId) stylePreview = null;
  const key = item.dataset.styleId ?? '';
  if (stylePreview?.key === key) return;
  const saved = currentRecipe;
  if (!stylePreview) stylePreview = { photoId: saved.photoId, draft: draftRecipe(), key: null };
  const { draft } = stylePreview;
  const baseline = activeStyleBaseline();
  const look = baseline ? baseline.look : styleLookFields(draft);
  let next;
  if (!key) {
    next = { ...draft, ...styleLookFields(look) };
  } else {
    const style = styleLibrary.find((entry) => entry.id === key);
    if (!style) return;
    try {
      next = applyStyleToRecipe({ ...draft, ...styleLookFields(look) }, style.settings, {
        amount: styleAmount(), baseWhiteBalance: asShotWhiteBalance(),
      });
    } catch {
      return;
    }
  }
  stylePreview.key = key;
  setRecipe({ ...saved, ...next, photoId: saved.photoId, revision: saved.revision, updatedAt: saved.updatedAt });
  currentRecipe = saved;
  applyApproximateRecipe();
}

function endStylePreview() {
  const preview = stylePreview;
  stylePreview = null;
  if (!preview || !currentRecipe || preview.photoId !== currentRecipe.photoId || preview.key === null) return;
  const saved = currentRecipe;
  setRecipe({ ...saved, ...preview.draft, photoId: saved.photoId, revision: saved.revision, updatedAt: saved.updatedAt });
  currentRecipe = saved;
  applyApproximateRecipe();
}

function updateStyleAmount() {
  elements.styleAmountValue.textContent = `${elements.styleAmount.value}%`;
  elements.styleAmountRow.hidden = !(activeStyleBaseline() && elements.styleSelect.value);
}

function applySelectedStyle() {
  const style = selectedStyle();
  if (!style || !currentRecipe) return;
  const saved = currentRecipe;
  const before = draftRecipe();
  if (!loadStyleIntoDraft(style)) return;
  updateStyleAmount();
  showUndoToast(`已套用風格「${style.name}」，儲存後生效`, async () => {
    setRecipe({ ...saved, ...before, photoId: saved.photoId, revision: saved.revision, updatedAt: saved.updatedAt });
    currentRecipe = saved;
    applyApproximateRecipe();
  });
}

// "無風格": put back the colour/tone the photo had before any style was tapped;
// crop, lens, detail and skin edits in the draft stay as they are.
function clearAppliedStyle() {
  if (!currentRecipe) return;
  const baseline = activeStyleBaseline();
  const previousStyleId = elements.styleSelect.value;
  elements.styleSelect.value = '';
  updateStyleButtons();
  if (!baseline) return;
  const saved = currentRecipe;
  const before = draftRecipe();
  setRecipe({ ...saved, ...before, ...styleLookFields(baseline.look), photoId: saved.photoId, revision: saved.revision, updatedAt: saved.updatedAt });
  currentRecipe = saved;
  applyApproximateRecipe();
  updateStyleButtons();
  showUndoToast('已回到原本設定（無風格），儲存後生效', async () => {
    setRecipe({ ...saved, ...before, photoId: saved.photoId, revision: saved.revision, updatedAt: saved.updatedAt });
    currentRecipe = saved;
    elements.styleSelect.value = previousStyleId;
    applyApproximateRecipe();
    updateStyleButtons();
  });
}

async function saveCurrentAsStyle() {
  const photo = visiblePhotos[selectedIndex];
  if (!photo || !currentRecipe) return;
  const name = window.prompt('風格名稱', photo.name.replace(/\.[^.]+$/u, ''));
  if (name === null || !name.trim()) return;
  try {
    const { style } = await requestJson('/api/styles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        settings: styleSettingsFromRecipe(draftRecipe()),
        source: { kind: 'photo', label: photo.name },
      }),
    });
    await loadStyles({ selectId: style.id });
    showUndoToast(`已存成風格「${style.name}」`);
  } catch (error) {
    statusText(elements.recipeStatus, `無法儲存風格：${error.message}`, { warn: true });
  }
}

async function importStyleFromXmp(file) {
  if (!file) return;
  if (file.size > 16 * 1024 * 1024) {
    statusText(elements.recipeStatus, 'XMP 檔案不可超過 16 MiB', { warn: true });
    return;
  }
  const suggested = file.name.replace(/\.xmp$/iu, '');
  const name = window.prompt('風格名稱', suggested);
  if (name === null) return;
  try {
    const xmp = await file.text();
    const { style, warnings } = await requestJson('/api/styles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.trim() || suggested, xmp, source: { kind: 'xmp', label: file.name } }),
    });
    await loadStyles({ selectId: style.id });
    showUndoToast(warnings.length
      ? `已新增風格「${style.name}」；${warnings.length} 項 LR film 尚不支援，已略過`
      : `已新增風格「${style.name}」`);
  } catch (error) {
    statusText(elements.recipeStatus, `無法從 XMP 建立風格：${error.message}`, { warn: true });
  }
}

function exportSelectedStyle() {
  const style = selectedStyle();
  if (!style) return;
  const download = Object.assign(document.createElement('a'), {
    href: `/api/styles/${encodeURIComponent(style.id)}/xmp`,
    download: `${style.name.replace(/[\\/:*?"<>|]+/gu, '_')}.xmp`,
  });
  document.body.append(download);
  download.click();
  download.remove();
  statusText(elements.recipeStatus, `已匯出「${style.name}」；對方用「匯入 XMP…」或放進風格收件資料夾即可使用`);
}

async function renameSelectedStyle() {
  const style = selectedStyle();
  if (!style) return;
  const name = window.prompt('新的風格名稱', style.name);
  if (name === null || !name.trim() || name.trim() === style.name) return;
  try {
    await requestJson(`/api/styles/${style.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    await loadStyles({ selectId: style.id });
  } catch (error) {
    statusText(elements.recipeStatus, `無法重新命名：${error.message}`, { warn: true });
  }
}

async function deleteSelectedStyle() {
  const style = selectedStyle();
  if (!style) return;
  if (!window.confirm(`刪除風格「${style.name}」？\n\n已經套用過的照片配方不受影響。`)) return;
  try {
    await requestJson(`/api/styles/${style.id}`, { method: 'DELETE' });
    await loadStyles();
  } catch (error) {
    statusText(elements.recipeStatus, `無法刪除風格：${error.message}`, { warn: true });
  }
}

async function applyStyleToSelection() {
  const style = selectedStyle(elements.batchStyle);
  const targets = selectedPhotos().filter((photo) => photo.mediaType === 'raw');
  if (!style || !navigator.onLine) return;
  if (!targets.length) {
    showUndoToast('選取中沒有 RAW 照片；風格只能套用到 RAW');
    return;
  }
  const touched = describeStyleSettings(style.settings).join('、');
  const amount = Number(elements.batchStyleAmount.value);
  if (!window.confirm(`把風格「${style.name}」以 ${amount}% 強度套用到 ${targets.length} 張 RAW 並儲存？\n\n只變更：${touched}\n裁切、鏡頭、細節與磨皮保持不變；可在每張照片用「回復上一版」還原。`)) return;
  elements.applyBatchStyle.disabled = true;
  let result;
  try {
    result = await requestJson(`/api/styles/${style.id}/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ photoIds: targets.map((photo) => photo.id), amount }),
    });
  } catch (error) {
    showUndoToast(`套用風格失敗：${error.message}`);
    updateStyleButtons();
    return;
  }
  for (const entry of result.results) {
    if (!entry.ok) continue;
    const photo = photos.find((item) => item.id === entry.photoId);
    if (!photo) continue;
    photo.editState = entry.isEdited ? 'edited' : 'unedited';
    photo.editedAt = entry.updatedAt ?? null;
  }
  await Promise.allSettled([loadFolders(), loadPage({ reset: true, quiet: true })]);
  const failed = result.results.length - result.applied;
  updateStyleButtons();
  showUndoToast(failed
    ? `已套用「${style.name}」（${amount}%）到 ${result.applied} 張，${failed} 張失敗`
    : `已套用「${style.name}」（${amount}%）到 ${result.applied} 張`);
}

function startComparePress(event) {
  if (cropMode || wbPicking || detailPicking || compareState || stagePointers.size > 1
    || event.target.closest('button, video, .detail-panel, .crop-overlay, .split-divider, .histogram-panel')) return;
  if (!elements.viewer.classList.contains('show-editor') && event.pointerType === 'mouse') return;
  const photo = visiblePhotos[selectedIndex];
  if (!photo || photo.mediaType === 'video') return;
  comparePress = {
    pointerId: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    active: false,
    timer: setTimeout(() => {
      if (!comparePress || compareState) return;
      comparePress.active = true;
      setCompare(true);
    }, 280),
  };
}

function moveComparePress(event) {
  if (!comparePress || comparePress.active || event.pointerId !== comparePress.pointerId) return;
  if (Math.hypot(event.clientX - comparePress.x, event.clientY - comparePress.y) > 10) endComparePress();
}

function endComparePress() {
  if (!comparePress) return;
  clearTimeout(comparePress.timer);
  if (comparePress.active) setCompare(false);
  comparePress = null;
}

function setEditorPanel(mode) {
  const info = mode === 'info';
  const infoChip = document.querySelector('[data-mobile-info]');
  if (infoChip) {
    infoChip.classList.toggle('active', info);
    infoChip.setAttribute('aria-pressed', String(info));
  }
  elements.editor.classList.toggle('info-mode', info);
  elements.showEditPanel.classList.toggle('active', !info);
  elements.showInfoPanel.classList.toggle('active', info);
  elements.showEditPanel.setAttribute('aria-selected', String(!info));
  elements.showInfoPanel.setAttribute('aria-selected', String(info));
}

function showLensProfileStatus(profile, mediaType) {
  elements.lensProfileStatus.className = 'lens-profile-status';
  if (mediaType !== 'raw') {
    statusText(elements.lensProfileStatus, '');
    elements.lensProfileStatus.classList.add('unavailable');
    return;
  }
  if (profile?.matched) {
    const names = [];
    if (profile.corrections.distortion) names.push('變形');
    if (profile.corrections.vignette) names.push('暗角');
    if (profile.corrections.chromaticAberration) names.push('色差');
    statusText(elements.lensProfileStatus, '');
    elements.lensProfileStatus.classList.add('available');
    return;
  }
  const reasons = {
    'no-lens-info': '照片沒有可辨識的鏡頭資訊，校正不套用。',
    'database-unavailable': '鏡頭資料庫目前不可用，校正不套用。',
    'ambiguous-match': '找到多個同名鏡頭 profile，為避免誤套已停用校正。',
    'no-exact-match': `找不到「${profile?.requestedLens || '此鏡頭'}」的精確 profile，校正不套用。`,
  };
  statusText(elements.lensProfileStatus, reasons[profile?.reason] ?? '找不到精確鏡頭 profile，校正不套用。');
  elements.lensProfileStatus.classList.add('unavailable');
}

async function showSelected() {
  const photo = visiblePhotos[selectedIndex];
  if (!photo) return;
  viewerRequests?.abort();
  const requests = new AbortController();
  viewerRequests = requests;
  const { signal } = requests;
  const stale = () => signal.aborted || visiblePhotos[selectedIndex]?.id !== photo.id;
  cancelDistantLookBasePrefetches();
  updateViewerNavigation();
  elements.viewerTitle.textContent = photo.name;
  elements.viewerFolder.textContent = photo.folder || '根目錄';
  showViewerEditState(photo);
  elements.viewerImage.alt = photo.name;
  renderViewerLibrary();
  const isVideo = photo.mediaType === 'video';
  elements.viewerImage.hidden = isVideo;
  elements.cropViewport.hidden = isVideo;
  elements.viewerVideo.hidden = !isVideo;
  elements.videoStatus.hidden = !isVideo;
  elements.editor.classList.toggle('video-editor', isVideo);
  elements.editorTitle.textContent = isVideo ? '影片挑片與輸出' : '非破壞配方';
  elements.photoExportPanel.hidden = isVideo;
  elements.videoExportPanel.hidden = !isVideo;
  if (isVideo) {
    elements.videoStatus.textContent = '正在準備 720p 播放代理…';
    elements.viewerVideo.muted = localStorage.getItem('lr-film-video-muted') === 'true';
    elements.viewerVideo.poster = previewUrl(photo.id, 1600);
    elements.viewerVideo.src = `/api/videos/${photo.id}/proxy`;
    elements.viewerVideo.load();
    preloadViewerNeighbors();
  } else {
    elements.viewerVideo.pause();
    elements.viewerVideo.removeAttribute('src');
    elements.viewerVideo.removeAttribute('poster');
    showViewerPhoto(photo);
    preloadViewerNeighbors();
  }
  elements.downloadXmp.hidden = photo.mediaType === 'video';
  elements.metadata.replaceChildren();
  currentRecipe = null;
  currentMarker = photo.marker ?? defaultMarker(photo.id);
  currentMarkerConflicts = [];
  currentRejectReview = null;
  renderMarkerPanel();
  renderMarkerConflicts();
  currentLensProfile = null;
  currentMetadata = null;
  markAsShotProfile(null);
  currentCameraSupported = false;
  currentPreviewMode = 'approximate';
  precisePreview = null;
  elements.saveRecipe.disabled = true;
  elements.undoRecipe.disabled = true;
  elements.undoStep.disabled = true;
  clearTimeout(draftCheckpointTimer);
  draftHistory = { photoId: null, stack: [], last: null, key: null };
  elements.importXmp.disabled = true;
  elements.importXmp.hidden = isVideo;
  elements.makePrecise.disabled = true;
  elements.queueExport.disabled = true;
  elements.queueIphoneExport.disabled = true;
  elements.exportJobs.replaceChildren();
  elements.iphoneExportJobs.replaceChildren();
  statusText(elements.exportStatus, '');
  statusText(elements.iphoneExportStatus, '');
  statusText(elements.recipeStatus, '');
  statusText(elements.lensProfileStatus, '');
  elements.recipeProfile.disabled = true;
  elements.profileControl.hidden = true;
  elements.recipeLensCorrection.disabled = true;
  elements.viewerImage.style.filter = '';
  if (cropMode) exitCropMode({ commit: false });
  setStraightenTool(false);
  lookPreview?.clear();
  lookBasePhotoId = null;
  lookModel = null;
  lookProfile = null;
  lookProfileData = null;
  lookBaseBitmap?.close?.();
  lookBaseBitmap = null;
  lookBasePixels = null;
  lookLutKey = '';
  portraitFaces = [];
  portraitBodies = [];
  portraitFacesPhotoId = null;
  portraitPersonMask = false;
  lookPreview?.setPersonMask(null);
  lookPreview?.setPortraitSmoothing(0, [], [], []);
  statusText(elements.skinSmoothingStatus, '');
  setWbPicking(false);
  setDetailPicking(false);
  compareState = null;
  splitActive = false;
  currentAsShotProfile = null;
  setCompare(false);
  resetZoom();
  stagePointers.clear();
  document.querySelector('.stage-tools').hidden = isVideo;
  elements.histogramPanel.hidden = isVideo || !histogramOpen;
  if (clippingOn) setClipping(false);
  elements.detailPanel.hidden = true;
  statusText(elements.noiseStatus, '');
  elements.lookStatus.classList.remove('ready');
  statusText(elements.lookStatus, '');
  elements.viewerCanvas.hidden = true;
  elements.viewerImage.style.visibility = '';
  elements.toggleCropMode.disabled = isVideo;
  elements.detectHorizon.disabled = isVideo;
  statusText(elements.horizonStatus, '');
  const cachedMarker = await getMarker(photo.id).catch(() => null);
  if (stale()) return;
  if (cachedMarker) {
    currentMarker = cachedMarker;
    renderMarkerPanel();
  }

  await new Promise((resolve) => { setTimeout(resolve, VIEWER_SETTLE_MS); });
  if (stale()) return;
  // Both live at the end of the module; by the time a photo opens they exist.
  initializeToolSwitches();
  refreshStyleThumbs();
  const [metadataResult, recipeResult, markerResult] = await Promise.allSettled([
    requestJson(`/api/photos/${photo.id}/metadata`, { signal }),
    requestJson(`/api/photos/${photo.id}/recipe`, { signal }),
    requestJson(`/api/photos/${photo.id}/markers`, { signal }),
  ]);
  if (stale()) return;
  if (metadataResult.status === 'fulfilled') {
    const { metadata, lensProfile, asShotProfile } = metadataResult.value;
    currentMetadata = metadata;
    markAsShotProfile(asShotProfile);
    currentAsShotProfile = asShotProfile ?? null;
    currentLensProfile = lensProfile;
    currentCameraSupported = photo.hasRaw && ['ILCE-7CR', 'ILCE-7CM2'].includes(metadata.Model);
    updateUndoStepButton();
    elements.recipeProfile.disabled = !currentCameraSupported;
    elements.profileControl.hidden = !currentCameraSupported;
    elements.recipeLensCorrection.disabled = !currentCameraSupported || !lensProfile?.matched;
    elements.importXmp.disabled = !currentCameraSupported || photo.mediaType !== 'raw';
    showLensProfileStatus(lensProfile, photo.mediaType);
    elements.metadata.replaceChildren(...formatMetadata(metadata));
  } else {
    showLensProfileStatus({ reason: 'database-unavailable' }, photo.mediaType);
    elements.metadata.textContent = metadataResult.reason.message;
  }
  if (recipeResult.status === 'fulfilled') {
    currentDefaults = recipeResult.value.defaults ?? null;
    toolStash = { photoId: photo.id, stashes: new Map() };
    setRecipe(recipeResult.value.recipe);
    updateToolIndicators();
    statusText(elements.recipeStatus, '');
  } else {
    statusText(elements.recipeStatus, recipeResult.reason.message, { warn: true });
  }
  if (currentCameraSupported && recipeResult.status === 'fulfilled') {
    loadLookBase(photo, currentMetadata.Model, signal);
  }
  if (markerResult.status === 'fulfilled') {
    let marker = markerResult.value.marker;
    const pending = await allOutbox().catch(() => []);
    for (const operation of pending.filter((item) => item.mediaId === photo.id)) {
      marker = { ...marker, [operation.field]: operation.value };
    }
    currentMarker = marker;
    currentRejectReview = markerResult.value.rejectReview;
    if (pending.some((operation) => operation.mediaId === photo.id && operation.field === 'flag')) {
      currentRejectReview = marker.flag === 'reject'
        ? { mediaId: photo.id, status: 'pending_review', pendingSync: true }
        : currentRejectReview;
    }
    photo.marker = marker;
    await putMarker(marker).catch(() => {});
    renderMarkerPanel();
  }
  refreshMarkerConflicts(photo.id);
  loadExportJobs();
  loadIphoneExportJobs();
  if (isVideo) loadVideoExportJobs();
}

// Shows the grid-sized preview (usually already in the browser cache) at once
// and swaps in the 1600 px proxy once it has been fetched and decoded, so
// arrow navigation never waits on a blank or previous frame.
function showViewerPhoto(photo) {
  const fullUrl = previewUrl(photo.id, 1600);
  const full = new Image();
  full.decoding = 'async';
  full.src = fullUrl;
  if (full.complete && full.naturalWidth) {
    elements.viewerImage.src = fullUrl;
    return;
  }
  const thumbUrl = previewUrl(photo.id, gridPreviewSize);
  elements.viewerImage.src = thumbUrl;
  full.decode().then(() => {
    // setRecipe / preview-mode changes may already have replaced the source.
    if (visiblePhotos[selectedIndex]?.id !== photo.id) return;
    if (elements.viewerImage.getAttribute('src') === thumbUrl) elements.viewerImage.src = fullUrl;
  }).catch(() => {});
}

const VIEWER_PRELOAD_RADIUS = 2;

function preloadViewerNeighbors() {
  for (const index of neighborIndexes(selectedIndex, visiblePhotos.length, VIEWER_PRELOAD_RADIUS)) {
    const neighbor = visiblePhotos[index];
    if (!neighbor || neighbor.mediaType === 'video') continue;
    const preload = new Image();
    preload.decoding = 'async';
    preload.fetchPriority = 'low';
    preload.src = previewUrl(neighbor.id, 1600);
  }
}

// Warms the server-side look base of the immediate neighbours after the
// current one is ready; the browser then serves it from HTTP cache.
function prefetchNeighborLookBases() {
  for (const index of neighborIndexes(selectedIndex, visiblePhotos.length)) {
    const neighbor = visiblePhotos[index];
    if (!neighbor?.hasRaw || neighbor.mediaType === 'video' || lookBasePrefetches.has(neighbor.id)) continue;
    const controller = new AbortController();
    lookBasePrefetches.set(neighbor.id, controller);
    fetch(`/api/photos/${neighbor.id}/look-base`, { signal: controller.signal, priority: 'low' })
      .then((response) => response.blob())
      .catch(() => {})
      .finally(() => {
        if (lookBasePrefetches.get(neighbor.id) === controller) lookBasePrefetches.delete(neighbor.id);
      });
  }
}

// Keeps prefetches for the current photo and its neighbours (the current one
// may already be rendering server-side); cancels the rest.
function cancelDistantLookBasePrefetches() {
  const keep = new Set([visiblePhotos[selectedIndex]?.id]);
  for (const index of neighborIndexes(selectedIndex, visiblePhotos.length)) keep.add(visiblePhotos[index]?.id);
  for (const [id, controller] of lookBasePrefetches) {
    if (keep.has(id)) continue;
    controller.abort();
    lookBasePrefetches.delete(id);
  }
}

function draftRecipe() {
  const availableCorrections = currentLensProfile?.matched
    ? currentLensProfile.corrections
    : {
        distortion: currentRecipe?.lensDistortion ?? false,
        vignette: currentRecipe?.lensVignette ?? false,
        chromaticAberration: currentRecipe?.lensChromaticAberration ?? false,
      };
  const lensCorrection = elements.recipeLensCorrection.checked;
  return {
    profile: elements.recipeProfile.value,
    exposure: Number(elements.recipeExposure.value),
    brightness: Number(elements.recipeBrightness.value),
    contrast: Number(elements.recipeContrast.value),
    highlightCompression: Number(elements.recipeHighlights.value),
    shadowCompression: Number(elements.recipeShadows.value),
    black: Number(elements.recipeBlack.value),
    saturation: Number(elements.recipeSaturation.value),
    denoise: 'off',
    noiseLuminance: Number(elements.recipeNoiseLuminance.value),
    noiseDetail: Number(elements.recipeNoiseDetail.value),
    noiseColor: Number(elements.recipeNoiseColor.value),
    skinSmoothing: Number(elements.recipeSkinSmoothing.value),
    skinSmoothingAreas: elements.skinAreaInputs.filter((input) => input.checked).map((input) => input.value),
    ...Object.fromEntries(Object.entries(elements.toneInputs).map(([field, input]) => [field, Number(input.value)])),
    sharpen: elements.recipeSharpen.checked,
    lensCorrection,
    lensDistortion: lensCorrection && availableCorrections.distortion,
    lensVignette: lensCorrection && availableCorrections.vignette,
    lensChromaticAberration: lensCorrection && availableCorrections.chromaticAberration,
    coarseRotation: draftCoarseRotation,
    straighten: draftStraighten,
    cropEnabled: !isFullCrop(draftCrop),
    cropAspect: draftCropAspect,
    cropScale: 1,
    cropCenterX: Math.round((draftCrop.left + draftCrop.right) * 5e5) / 1e6,
    cropCenterY: Math.round((draftCrop.top + draftCrop.bottom) * 5e5) / 1e6,
    cropLeft: draftCrop.left,
    cropTop: draftCrop.top,
    cropRight: draftCrop.right,
    cropBottom: draftCrop.bottom,
    whiteBalance: draftWb.mode,
    temperature: draftWb.mode === 'custom' ? draftWb.temperature : null,
    tint: draftWb.mode === 'custom' ? draftWb.tint : null,
    vibrance: Number(elements.recipeVibrance.value),
    hslHue: [...draftHsl.hue],
    hslSaturation: [...draftHsl.saturation],
    hslLuminance: [...draftHsl.luminance],
    ...draftGrade,
    masks: (draftLocalMasks ?? []).map((mask) => ({ ...mask })),
  };
}

function recipesEqual(left, right) {
  if (!left || !right) return false;
  const fields = [
    'profile', 'exposure', 'brightness', 'contrast', 'highlightCompression',
    'shadowCompression', 'black', 'saturation', 'noiseLuminance', 'noiseDetail', 'noiseColor', 'skinSmoothing', 'sharpen',
    'toneContrast', 'highlights', 'shadows', 'whites', 'blacks',
    'lensDistortion', 'lensVignette', 'lensChromaticAberration',
    'coarseRotation', 'straighten', 'cropAspect', 'whiteBalance', 'vibrance',
  ];
  if (!fields.every((field) => (left[field] ?? 0) === (right[field] ?? 0))) return false;
  if ((left.whiteBalance ?? 'asShot') === 'custom'
    && (Math.abs(left.temperature - right.temperature) > 0.5 || Math.abs(left.tint - right.tint) > 0.05)) return false;
  for (const field of ['hslHue', 'hslSaturation', 'hslLuminance']) {
    const a = left[field] ?? [];
    const b = right[field] ?? [];
    for (let index = 0; index < 8; index += 1) if ((a[index] ?? 0) !== (b[index] ?? 0)) return false;
  }
  for (const [field, spec] of Object.entries(COLOR_GRADE_FIELDS)) {
    if ((left[field] ?? spec.default) !== (right[field] ?? spec.default)) return false;
  }
  if ((left.skinSmoothingAreas ?? ['face']).join(',') !== (right.skinSmoothingAreas ?? ['face']).join(',')) return false;
  if (JSON.stringify(left.masks ?? []) !== JSON.stringify(right.masks ?? [])) return false;
  const leftCrop = effectiveCrop(left);
  const rightCrop = effectiveCrop(right);
  return Object.keys(FULL_CROP).every((side) => Math.abs(leftCrop[side] - rightCrop[side]) < 1e-5);
}

function hasUnsavedRecipe() {
  const photo = visiblePhotos[selectedIndex];
  return Boolean(photo && photo.mediaType === 'raw' && currentRecipe && !recipesEqual(draftRecipe(), currentRecipe));
}

// Leaving a photo with unsaved edits: 儲存並繼續 / 不儲存 / 取消 instead of
// the browser's yes/no box. Resolves true when it is fine to move on. A save
// that does not go through (a version conflict keeps the draft) stays here.
async function resolveUnsaved() {
  if (!hasUnsavedRecipe()) return true;
  const dialog = document.querySelector('#unsaved-dialog');
  const photo = visiblePhotos[selectedIndex];
  dialog.querySelector('#unsaved-detail').textContent = `「${photo?.name ?? '這張照片'}」有尚未儲存的變更。`;
  dialog.returnValue = '';
  dialog.showModal();
  const choice = await new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue || 'cancel'), { once: true });
  });
  if (choice === 'discard') return true;
  if (choice !== 'save') return false;
  await saveRecipe();
  return !hasUnsavedRecipe();
}

function frameAspect(coarseRotation = draftCoarseRotation) {
  const size = renderedImageSize(currentMetadata, coarseRotation);
  if (size) return size.width / size.height;
  const { width, height } = displaySource();
  if (!width || !height) return 3 / 2;
  const aspect = width / height;
  return [90, 270].includes(coarseRotation) ? 1 / aspect : aspect;
}

// The crop a saved recipe actually renders: its rectangle (or first-generation
// crop) constrained to the straightened image, exactly as the server does.
function effectiveCrop(recipe) {
  const aspect = frameAspect(recipe.coarseRotation ?? 0);
  const rect = recipeCropRect(recipe, aspect);
  return recipe.straighten ? fitCropToRotation(rect, recipe.straighten, aspect) : rect;
}

function proxyUrl() {
  const photo = visiblePhotos[selectedIndex];
  if (!photo) return '';
  return photo.mediaType === 'video'
    ? '/video-placeholder.svg'
    : previewUrl(photo.id, 1600);
}

function markPreviewMode() {
  elements.showOriginal.classList.toggle('active', currentPreviewMode === 'original');
  elements.showApproximate.classList.toggle('active', currentPreviewMode === 'approximate');
  elements.makePrecise.classList.toggle('active', currentPreviewMode === 'precise');
}

function showPreviewMode(mode) {
  if (mode === 'precise' && !precisePreview) return;
  currentPreviewMode = mode;
  if (mode === 'precise') {
    elements.viewerImage.src = precisePreview.url;
    elements.viewerImage.style.filter = '';
    layoutViewer();
  } else {
    elements.viewerImage.src = proxyUrl();
    if (mode === 'original') {
      elements.viewerImage.style.filter = '';
      layoutViewer();
    } else {
      applyApproximateRecipe(false);
    }
  }
  markPreviewMode();
}

function fitInside(aspect, width, height) {
  return aspect > width / height ? [width, width / aspect] : [height * aspect, height];
}

function lookPreviewActive() {
  const photo = visiblePhotos[selectedIndex];
  // While another profile's LUT downloads the previous look stays on screen.
  return Boolean(lookPreview?.ready && photo && lookBasePhotoId === photo.id && lookProfile
    && (cropMode || currentPreviewMode === 'approximate'));
}

// The element currently showing the photo: the WebGL look preview when it is
// ready for this photo and profile, otherwise the camera JPEG / precise image.
function displaySource() {
  if (lookPreviewActive()) {
    return { element: elements.viewerCanvas, width: elements.viewerCanvas.width, height: elements.viewerCanvas.height };
  }
  const image = elements.viewerImage;
  return { element: image, width: image.naturalWidth, height: image.naturalHeight };
}

// Places the proxy inside a frame the size of the rendered output and, outside
// crop mode, scales the viewport so that only the cropped area is visible.
function layoutViewer() {
  if (elements.viewerImage.hidden) {
    elements.viewerCanvas.hidden = true;
    return;
  }
  const { element: image, width: naturalWidth, height: naturalHeight } = displaySource();
  elements.viewerCanvas.hidden = image !== elements.viewerCanvas;
  elements.viewerImage.style.visibility = image === elements.viewerImage ? '' : 'hidden';
  if (!naturalWidth || !naturalHeight) return;
  const stageWidth = elements.viewerStage.clientWidth;
  const stageHeight = elements.viewerStage.clientHeight;
  if (!stageWidth || !stageHeight) return;
  const geometryVisible = cropMode || currentPreviewMode === 'approximate';
  const coarse = geometryVisible ? draftCoarseRotation : 0;
  const angle = geometryVisible ? draftStraighten : 0;
  const aspect = geometryVisible ? frameAspect() : naturalWidth / naturalHeight;
  const rect = geometryVisible && !cropMode ? draftCrop : FULL_CROP;

  let frameWidth;
  let frameHeight;
  let viewWidth;
  let viewHeight;
  if (cropMode) {
    const margin = Math.min(44, stageWidth * 0.07, stageHeight * 0.07);
    const toolbarSpace = elements.cropToolbar.offsetHeight ? elements.cropToolbar.offsetHeight + 12 : 0;
    [frameWidth, frameHeight] = fitInside(aspect, stageWidth - margin * 2, stageHeight - margin * 2 - toolbarSpace);
    [viewWidth, viewHeight] = [frameWidth, frameHeight];
    elements.cropViewport.style.marginBottom = `${toolbarSpace}px`;
  } else {
    const cropWidth = rect.right - rect.left;
    const cropHeight = rect.bottom - rect.top;
    [viewWidth, viewHeight] = fitInside(cropPixelRatio(rect, aspect), stageWidth, stageHeight);
    frameWidth = viewWidth / cropWidth;
    frameHeight = viewHeight / cropHeight;
    elements.cropViewport.style.marginBottom = '';
  }
  elements.cropViewport.style.width = `${viewWidth}px`;
  elements.cropViewport.style.height = `${viewHeight}px`;
  Object.assign(elements.cropFrame.style, {
    width: `${frameWidth}px`,
    height: `${frameHeight}px`,
    left: `${-rect.left * frameWidth}px`,
    top: `${-rect.top * frameHeight}px`,
  });
  const sideways = [90, 270].includes(coarse);
  const imageWidth = sideways ? frameHeight : frameWidth;
  const imageHeight = sideways ? frameWidth : frameHeight;
  Object.assign(image.style, {
    width: `${imageWidth}px`,
    height: `${imageHeight}px`,
    left: `${(frameWidth - imageWidth) / 2}px`,
    top: `${(frameHeight - imageHeight) / 2}px`,
    transform: coarse + angle ? `rotate(${coarse + angle}deg)` : '',
  });
  if (cropMode) layoutCropOverlay(frameWidth, frameHeight);
  clampZoom();
  applyZoom();
  scheduleHistogram();
}

function layoutCropOverlay(frameWidth, frameHeight) {
  const stage = elements.viewerStage.getBoundingClientRect();
  const viewport = elements.cropViewport.getBoundingClientRect();
  const left = viewport.left - stage.left + draftCrop.left * frameWidth;
  const top = viewport.top - stage.top + draftCrop.top * frameHeight;
  const width = (draftCrop.right - draftCrop.left) * frameWidth;
  const height = (draftCrop.bottom - draftCrop.top) * frameHeight;
  Object.assign(elements.cropBox.style, {
    left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
  });
  renderCropGuides(width, height);
}

function svgElement(name, attributes) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

function goldenSpiralPath(width, height) {
  const share = 0.618034;
  let { x, y, w, h } = { x: 0, y: 0, w: width, h: height };
  let path = `M ${x} ${y + h}`;
  for (let step = 0; step < 12; step += 1) {
    const side = step % 4;
    if (side === 0) {
      const piece = w * share;
      path += ` A ${piece} ${h} 0 0 1 ${x + piece} ${y}`;
      x += piece; w -= piece;
    } else if (side === 1) {
      const piece = h * share;
      path += ` A ${w} ${piece} 0 0 1 ${x + w} ${y + piece}`;
      y += piece; h -= piece;
    } else if (side === 2) {
      const piece = w * share;
      path += ` A ${piece} ${h} 0 0 1 ${x + w - piece} ${y + h}`;
      w -= piece;
    } else {
      const piece = h * share;
      path += ` A ${w} ${piece} 0 0 1 ${x} ${y + h - piece}`;
      h -= piece;
    }
  }
  return path;
}

function guideLines(mode, width, height) {
  const lines = [];
  const vertical = (fraction) => lines.push([width * fraction, 0, width * fraction, height]);
  const horizontal = (fraction) => lines.push([0, height * fraction, width, height * fraction]);
  if (mode === 'thirds') {
    for (const fraction of [1 / 3, 2 / 3]) { vertical(fraction); horizontal(fraction); }
  } else if (mode === 'grid' || mode === 'rotate-grid') {
    const spacing = mode === 'rotate-grid' ? 24 : Math.max(28, Math.min(width, height) / 8);
    for (let x = spacing; x < width; x += spacing) lines.push([x, 0, x, height]);
    for (let y = spacing; y < height; y += spacing) lines.push([0, y, width, y]);
  } else if (mode === 'golden-ratio') {
    for (const fraction of [0.381966, 0.618034]) { vertical(fraction); horizontal(fraction); }
  } else if (mode === 'diagonal') {
    const side = Math.min(width, height);
    lines.push([0, 0, side, side], [width, 0, width - side, side], [0, height, side, height - side], [width, height, width - side, height - side]);
  } else if (mode === 'triangle') {
    const length = width * width + height * height;
    const foot = (px, py) => {
      const t = (px * width + py * height) / length;
      return [t * width, t * height];
    };
    lines.push([0, 0, width, height], [width, 0, ...foot(width, 0)], [0, height, ...foot(0, height)]);
  }
  return lines;
}

function renderCropGuides(width, height) {
  const svg = elements.cropGuides;
  svg.setAttribute('viewBox', `0 0 ${Math.max(1, width)} ${Math.max(1, height)}`);
  const mode = cropDrag?.type === 'rotate' ? 'rotate-grid' : cropOverlayMode;
  const group = svgElement('g', {});
  const flipX = cropGuideFlip & 1;
  const flipY = cropGuideFlip & 2;
  if (flipX || flipY) {
    group.setAttribute('transform', `translate(${flipX ? width : 0} ${flipY ? height : 0}) scale(${flipX ? -1 : 1} ${flipY ? -1 : 1})`);
  }
  for (const [x1, y1, x2, y2] of guideLines(mode, width, height)) {
    group.append(svgElement('line', { x1, y1, x2, y2 }));
  }
  if (mode === 'golden-spiral') group.append(svgElement('path', { d: goldenSpiralPath(width, height) }));
  svg.classList.toggle('fine', mode === 'rotate-grid');
  svg.replaceChildren(group);
}

function cropPixelSize() {
  const size = renderedImageSize(currentMetadata, draftCoarseRotation);
  if (!size) return null;
  return {
    width: Math.round((draftCrop.right - draftCrop.left) * size.width),
    height: Math.round((draftCrop.bottom - draftCrop.top) * size.height),
  };
}

function formatAngle(angle) {
  return `${angle > 0 ? '+' : ''}${angle.toFixed(2)}°`;
}

function updateGeometryControls() {
  const lockedRatio = draftCropAspect !== 'free';
  elements.recipeCropAspect.value = draftCropAspect;
  elements.cropLock.setAttribute('aria-pressed', String(lockedRatio));
  elements.cropLock.textContent = lockedRatio ? '鎖' : '解';
  elements.cropOverlayMode.value = cropOverlayMode;
  elements.recipeStraighten.value = String(draftStraighten);
  elements.cropToolbarAngle.value = String(draftStraighten);
  elements.straightenValue.textContent = formatAngle(draftStraighten);
  elements.cropToolbarAngleValue.textContent = formatAngle(draftStraighten);
  elements.rotationValue.textContent = `${draftCoarseRotation}°`;
  const pixels = cropPixelSize();
  const ratio = cropPixelRatio(draftCrop, frameAspect());
  const ratioText = ratio >= 1 ? `${ratio.toFixed(2)} : 1` : `1 : ${(1 / ratio).toFixed(2)}`;
  elements.cropDimensions.textContent = pixels
    ? `輸出 ${pixels.width.toLocaleString()} × ${pixels.height.toLocaleString()} px · ${ratioText}`
    : `比例 ${ratioText}`;
}

// Any crop change made directly by the user becomes the new rotation base.
function setDraftCrop(rect) {
  draftCrop = rect;
  cropRotationBase = rect;
  applyApproximateRecipe();
}

function setStraighten(value) {
  const angle = Math.min(45, Math.max(-45, Math.round(Number(value) * 100) / 100));
  if (!Number.isFinite(angle)) return;
  draftStraighten = angle;
  draftCrop = fitCropToRotation(cropRotationBase, angle, frameAspect());
  applyApproximateRecipe();
}

function presetRatio(aspectName, portrait) {
  const ratio = aspectName === 'original' ? frameAspect(0) : CROP_ASPECT_RATIOS[aspectName];
  if (!ratio) return null;
  const landscape = Math.max(ratio, 1 / ratio);
  return portrait ? 1 / landscape : landscape;
}

function setCropAspect(aspectName) {
  draftCropAspect = aspectName;
  const aspect = frameAspect();
  const portrait = cropPixelRatio(draftCrop, aspect) < 1;
  const ratio = presetRatio(aspectName, aspectName === 'original' ? aspect < 1 : portrait);
  if (!ratio) {
    applyApproximateRecipe();
    return;
  }
  const centerX = (draftCrop.left + draftCrop.right) / 2;
  const centerY = (draftCrop.top + draftCrop.bottom) / 2;
  setDraftCrop(largestCropForRatio(ratio, draftStraighten, aspect, centerX, centerY));
}

function swapCropOrientation() {
  const aspect = frameAspect();
  const ratio = cropPixelRatio(draftCrop, aspect);
  if (Math.abs(ratio - 1) < 1e-3) return;
  if (draftCropAspect === 'original') draftCropAspect = 'custom';
  const centerX = (draftCrop.left + draftCrop.right) / 2;
  const centerY = (draftCrop.top + draftCrop.bottom) / 2;
  setDraftCrop(largestCropForRatio(1 / ratio, draftStraighten, aspect, centerX, centerY));
}

function toggleCropLock() {
  draftCropAspect = draftCropAspect === 'free' ? 'custom' : 'free';
  applyApproximateRecipe();
}

function setCropOverlayMode(mode) {
  cropOverlayMode = CROP_OVERLAY_MODES.includes(mode) ? mode : 'thirds';
  try { localStorage.setItem('lr-film-crop-overlay', cropOverlayMode); } catch { /* optional */ }
  updateGeometryControls();
  layoutViewer();
}

function setStraightenTool(active) {
  straightenToolActive = active;
  elements.straightenTool.setAttribute('aria-pressed', String(active));
  elements.cropOverlay.classList.toggle('straighten-active', active);
  if (active && !cropMode) enterCropMode();
}

function enterCropMode() {
  const photo = visiblePhotos[selectedIndex];
  if (cropMode || !photo || photo.mediaType === 'video' || !currentRecipe) return;
  cropModeSnapshot = {
    coarse: draftCoarseRotation, straighten: draftStraighten, aspect: draftCropAspect,
    crop: draftCrop, base: cropRotationBase,
  };
  cropMode = true;
  if (currentPreviewMode !== 'approximate') showPreviewMode('approximate');
  elements.viewer.classList.add('crop-active');
  cropModeSnapshot.editorOpen = elements.viewer.classList.contains('show-editor');
  resetZoom();
  if (compareState) setCompare(false);
  setEditorOpen(false);
  elements.cropOverlay.hidden = false;
  elements.cropToolbar.hidden = false;
  elements.toggleCropMode.setAttribute('aria-pressed', 'true');
  layoutViewer();
}

function exitCropMode({ commit = true } = {}) {
  if (!cropMode) return;
  if (!commit && cropModeSnapshot) {
    draftCoarseRotation = cropModeSnapshot.coarse;
    draftStraighten = cropModeSnapshot.straighten;
    draftCropAspect = cropModeSnapshot.aspect;
    draftCrop = cropModeSnapshot.crop;
    cropRotationBase = cropModeSnapshot.base;
  }
  const reopenEditor = Boolean(cropModeSnapshot?.editorOpen);
  cropMode = false;
  cropDrag = null;
  cropModeSnapshot = null;
  setStraightenTool(false);
  elements.viewer.classList.remove('crop-active');
  elements.cropOverlay.hidden = true;
  elements.cropToolbar.hidden = true;
  elements.cropBadge.hidden = true;
  elements.straightenLine.setAttribute('hidden', '');
  elements.toggleCropMode.setAttribute('aria-pressed', 'false');
  if (reopenEditor) setEditorOpen(true);
  if (currentRecipe) applyApproximateRecipe(commit);
}

function cropPointer(event) {
  const viewport = elements.cropViewport.getBoundingClientRect();
  return {
    x: (event.clientX - viewport.left) / viewport.width,
    y: (event.clientY - viewport.top) / viewport.height,
    clientX: event.clientX,
    clientY: event.clientY,
  };
}

function showCropBadge(text) {
  elements.cropBadge.hidden = !text;
  elements.cropBadge.textContent = text ?? '';
}

function cropPointerDown(event) {
  if (!cropMode || event.button > 0) return;
  event.preventDefault();
  event.stopPropagation();
  const pointer = cropPointer(event);
  const handle = event.target.closest('.crop-handle')?.dataset.handle;
  const insideBox = Boolean(event.target.closest('.crop-box'));
  let type = 'rotate';
  if (straightenToolActive || event.metaKey || event.ctrlKey) type = 'line';
  else if (handle) type = 'resize';
  else if (insideBox) type = 'move';
  const box = elements.cropBox.getBoundingClientRect();
  cropDrag = {
    type,
    handle,
    pointerId: event.pointerId,
    start: pointer,
    startCrop: draftCrop,
    startAngle: draftStraighten,
    center: { x: box.left + box.width / 2, y: box.top + box.height / 2 },
  };
  elements.cropOverlay.setPointerCapture(event.pointerId);
  elements.cropOverlay.classList.add(`dragging-${type}`);
  if (type === 'rotate') {
    showCropBadge(`角度 ${formatAngle(draftStraighten)}`);
    layoutViewer();
  }
}

function cropPointerMove(event) {
  if (!cropDrag || event.pointerId !== cropDrag.pointerId) return;
  event.preventDefault();
  const pointer = cropPointer(event);
  const aspect = frameAspect();
  if (cropDrag.type === 'move') {
    setDraftCrop(moveCrop(
      cropDrag.startCrop, pointer.x - cropDrag.start.x, pointer.y - cropDrag.start.y, draftStraighten, aspect,
    ));
  } else if (cropDrag.type === 'resize') {
    // Shift temporarily toggles the aspect lock, as in Lightroom.
    const locked = (draftCropAspect !== 'free') !== event.shiftKey;
    const rect = resizeCrop(cropDrag.startCrop, cropDrag.handle, pointer.x, pointer.y, {
      angle: draftStraighten, aspect, ratio: locked ? cropPixelRatio(cropDrag.startCrop, aspect) : null,
    });
    setDraftCrop(rect);
    const pixels = cropPixelSize();
    if (pixels) showCropBadge(`${pixels.width} × ${pixels.height}`);
  } else if (cropDrag.type === 'rotate') {
    const { center, start } = cropDrag;
    const startAngle = Math.atan2(start.clientY - center.y, start.clientX - center.x);
    const angle = Math.atan2(pointer.clientY - center.y, pointer.clientX - center.x);
    let delta = (angle - startAngle) * 180 / Math.PI;
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    setStraighten(cropDrag.startAngle + delta);
    showCropBadge(`角度 ${formatAngle(draftStraighten)}`);
  } else if (cropDrag.type === 'line') {
    const stage = elements.viewerStage.getBoundingClientRect();
    const line = elements.straightenLine;
    line.removeAttribute('hidden');
    line.setAttribute('x1', String(cropDrag.start.clientX - stage.left));
    line.setAttribute('y1', String(cropDrag.start.clientY - stage.top));
    line.setAttribute('x2', String(pointer.clientX - stage.left));
    line.setAttribute('y2', String(pointer.clientY - stage.top));
  }
}

function cropPointerUp(event) {
  if (!cropDrag || event.pointerId !== cropDrag.pointerId) return;
  const drag = cropDrag;
  cropDrag = null;
  elements.cropOverlay.classList.remove(`dragging-${drag.type}`);
  showCropBadge(null);
  if (drag.type === 'line') {
    elements.straightenLine.setAttribute('hidden', '');
    const angle = event.type === 'pointerup'
      ? straightenFromLine(drag.startAngle, drag.start.clientX, drag.start.clientY, event.clientX, event.clientY)
      : null;
    if (angle !== null && Math.hypot(event.clientX - drag.start.clientX, event.clientY - drag.start.clientY) > 12) {
      setStraighten(angle);
      statusText(elements.horizonStatus, '');
    }
    setStraightenTool(false);
  }
  layoutViewer();
}

// Step undo for the unsaved draft: a snapshot is taken once the controls have
// been still for a moment (one drag = one step), so 復原 walks back through
// adjustments, pastes and styles. Saving does not clear it; another photo does.
const DRAFT_HISTORY_LIMIT = 60;
let draftHistory = { photoId: null, stack: [], last: null, key: null };
let draftCheckpointTimer = null;
let draftPointerDown = false;

function draftCheckpoint() {
  clearTimeout(draftCheckpointTimer);
  if (!currentRecipe || stylePreview || draftPointerDown) return;
  const now = draftRecipe();
  const key = JSON.stringify(now);
  if (draftHistory.photoId !== currentRecipe.photoId) {
    draftHistory = { photoId: currentRecipe.photoId, stack: [], last: now, key };
  } else if (key !== draftHistory.key) {
    // A new adjustment: what was undone can no longer be redone.
    draftHistory.redo = [];
    draftHistory.stack.push(draftHistory.last);
    if (draftHistory.stack.length > DRAFT_HISTORY_LIMIT) draftHistory.stack.shift();
    draftHistory.last = now;
    draftHistory.key = key;
  }
  updateUndoStepButton();
}

function scheduleDraftCheckpoint() {
  clearTimeout(draftCheckpointTimer);
  draftCheckpointTimer = setTimeout(draftCheckpoint, 350);
}

function updateUndoStepButton() {
  const available = Boolean(currentRecipe) && currentCameraSupported && draftHistory.photoId === currentRecipe.photoId
    && draftHistory.stack.length > 0;
  elements.undoStep.disabled = !available || recipeSaving;
  elements.undoStep.hidden = !currentCameraSupported;
  elements.saveRecipe.hidden = !currentCameraSupported;
}

// ⌘⇧Z: steps forward again through what ⌘Z undid.
function redoDraftStep() {
  draftCheckpoint();
  if (!currentRecipe || draftHistory.photoId !== currentRecipe.photoId || !draftHistory.redo?.length || recipeSaving) return;
  const next = draftHistory.redo.pop();
  draftHistory.stack.push(draftHistory.last);
  draftHistory.last = next;
  draftHistory.key = JSON.stringify(next);
  const saved = currentRecipe;
  setRecipe({ ...saved, ...next, photoId: saved.photoId, revision: saved.revision, updatedAt: saved.updatedAt });
  currentRecipe = saved;
  applyApproximateRecipe();
  updateUndoStepButton();
  statusText(elements.recipeStatus, '已重做（尚未儲存）');
}

function undoDraftStep() {
  draftCheckpoint();
  if (!currentRecipe || draftHistory.photoId !== currentRecipe.photoId || !draftHistory.stack.length || recipeSaving) return;
  const previous = draftHistory.stack.pop();
  (draftHistory.redo ??= []).push(draftHistory.last);
  draftHistory.last = previous;
  draftHistory.key = JSON.stringify(previous);
  const saved = currentRecipe;
  setRecipe({ ...saved, ...previous, photoId: saved.photoId, revision: saved.revision, updatedAt: saved.updatedAt });
  currentRecipe = saved;
  applyApproximateRecipe();
  updateUndoStepButton();
  statusText(elements.recipeStatus, recipesEqual(draftRecipe(), saved) ? '已復原，與已儲存的版本相同' : '已復原上一個調整（尚未儲存）');
}

function applyApproximateRecipe(markDirty = true) {
  scheduleDraftCheckpoint();
  updateToolIndicators();
  // Editing while comparing goes back to the edited view.
  if (markDirty && compareState) {
    compareState = null;
    setCompare(false);
  }
  const recipe = draftRecipe();
  updateLocalMaskPreview();
  if (markDirty) {
    currentPreviewMode = 'approximate';
    elements.viewerImage.src = proxyUrl();
  }
  const highlightFactor = 1 - (recipe.highlightCompression * 0.0015);
  const shadowFactor = 1 + (recipe.shadowCompression * 0.001);
  // Camera-JPEG fallback only (the RAW look preview applies the real tone curve).
  const toneLift = 1 + (recipe.shadows + recipe.highlights + recipe.whites + recipe.blacks) / 800;
  const brightness = Math.max(0, Math.round((2 ** recipe.exposure) * (1 + recipe.brightness / 100) * highlightFactor * shadowFactor * toneLift * 100));
  const contrast = Math.max(0, 100 + recipe.contrast + Math.round(recipe.toneContrast * 0.4) + Math.round(recipe.black * 0.35) - Math.round(recipe.highlightCompression * 0.1));
  const profileSaturation = { BW: 0, PT: 0.96, FL2: 0.98, FL3: 1.03, IN: 0.82 }[recipe.profile] ?? 1;
  const saturation = Math.max(0, Math.round((100 + recipe.saturation) * profileSaturation));
  const profileFilter = {
    BW: 'grayscale(1)', PT: 'sepia(0.025)', FL2: 'sepia(0.06)', FL3: '', IN: 'contrast(0.92)',
  }[recipe.profile] ?? '';
  elements.viewerImage.style.filter = `${profileFilter} brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%)`;
  // The look preview applies exposure in linear light and the real DCP look,
  // so only the remaining sliders are approximated with CSS on top of it.
  const lookBrightness = Math.max(0, Math.round((1 + recipe.brightness / 100) * highlightFactor * shadowFactor * 100));
  // Saturation, Vibrance, HSL and white balance are part of the real look.
  elements.viewerCanvas.style.filter = `brightness(${lookBrightness}%) contrast(${contrast}%)`;
  elements.vibranceValue.textContent = `${recipe.vibrance > 0 ? '+' : ''}${recipe.vibrance}`;
  elements.noiseLuminanceValue.textContent = String(recipe.noiseLuminance);
  elements.noiseDetailValue.textContent = String(recipe.noiseDetail);
  elements.noiseColorValue.textContent = String(recipe.noiseColor);
  elements.skinSmoothingValue.textContent = String(recipe.skinSmoothing);
  const selectedPhoto = visiblePhotos[selectedIndex];
  if (recipe.skinSmoothing > 0 && recipe.skinSmoothingAreas.length > 0) {
    if (portraitFacesPhotoId === selectedPhoto?.id) {
      lookPreview?.setPortraitSmoothing(recipe.skinSmoothing, portraitFaces, portraitBodies, recipe.skinSmoothingAreas);
      updatePortraitStatus(recipe.skinSmoothingAreas);
    } else {
      lookPreview?.setPortraitSmoothing(0, [], [], []);
      loadPortraitFaces(selectedPhoto);
    }
  } else {
    lookPreview?.setPortraitSmoothing(0, [], [], []);
    statusText(elements.skinSmoothingStatus, recipe.skinSmoothing > 0
      ? '尚未選擇要處理的身體部位。'
      : elements.skinMaskOverlay.checked ? '把自然磨皮調高後才會顯示遮罩。' : '');
  }
  if (lookPreview && lookBasePhotoId) {
    if (lookProfile !== recipe.profile) loadLookProfile(recipe.profile);
    else scheduleLookUpdate();
  }
  layoutViewer();
  elements.exposureValue.textContent = `${recipe.exposure > 0 ? '+' : ''}${recipe.exposure.toFixed(2)}`;
  for (const [field, output] of Object.entries(elements.toneOutputs)) {
    output.textContent = `${recipe[field] > 0 ? '+' : ''}${recipe[field]}`;
  }
  elements.brightnessValue.textContent = `${recipe.brightness > 0 ? '+' : ''}${recipe.brightness}`;
  elements.contrastValue.textContent = `${recipe.contrast > 0 ? '+' : ''}${recipe.contrast}`;
  elements.highlightsValue.textContent = String(recipe.highlightCompression);
  elements.shadowsValue.textContent = String(recipe.shadowCompression);
  elements.blackValue.textContent = `${recipe.black > 0 ? '+' : ''}${recipe.black}`;
  elements.saturationValue.textContent = `${recipe.saturation > 0 ? '+' : ''}${recipe.saturation}`;
  updateGeometryControls();
  if (currentRecipe) {
    const dirty = !recipesEqual(recipe, currentRecipe);
    elements.saveRecipe.disabled = !dirty || !currentCameraSupported || recipeSaving;
    elements.makePrecise.disabled = dirty || !currentCameraSupported;
    elements.queueExport.disabled = dirty || !currentCameraSupported;
    const photo = visiblePhotos[selectedIndex];
    elements.queueIphoneExport.disabled = photo?.mediaType === 'raw' && (dirty || !currentCameraSupported);
    showViewerEditState(photo, dirty);
    if (markDirty && dirty) statusText(elements.recipeStatus, '尚未儲存');
  }
  markPreviewMode();
}

function profileLabel(profile) {
  const option = elements.recipeProfile.querySelector(`option[value="${profile}"]`);
  return option?.dataset.label ?? option?.textContent ?? profile;
}

// Marks the Creative Look the camera was set to when the photo was taken.
function markAsShotProfile(profile) {
  for (const option of elements.recipeProfile.options) {
    option.dataset.label ??= option.textContent;
    option.textContent = option.value === profile ? `${option.dataset.label} · 拍攝設定` : option.dataset.label;
  }
}

// Profile data from /api/camera-looks: length-prefixed JSON header followed by
// the LookTable as little-endian float32.
function decodeProfileData(buffer) {
  const headerLength = new DataView(buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headerLength)));
  const profile = { ...header, toneCurve: header.toneCurve ? Float32Array.from(header.toneCurve) : null };
  if (header.lookTable) {
    profile.lookTable = { ...header.lookTable, data: new Float32Array(buffer.slice(4 + headerLength)) };
  }
  return profile;
}

async function fetchLookProfile(model, profile) {
  const key = `${model}/${profile}`;
  if (!lookProfiles.has(key)) {
    const work = fetch(`/api/camera-looks/${encodeURIComponent(model)}/${encodeURIComponent(profile)}?v=3`)
      .then(async (response) => {
        if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `HTTP ${response.status}`);
        return decodeProfileData(await response.arrayBuffer());
      });
    lookProfiles.set(key, work);
    work.catch(() => lookProfiles.delete(key));
  }
  return lookProfiles.get(key);
}

function draftTone() {
  const value = (field) => Number(elements.toneInputs[field].value);
  return {
    contrast: value('toneContrast'),
    highlights: value('highlights'),
    shadows: value('shadows'),
    whites: value('whites'),
    blacks: value('blacks'),
  };
}

// First-generation recipes used RawTherapee-style tone sliders; they still
// render, so show them (and a way to clear them) only when they are set.
function updateLegacyTone(recipe = draftRecipe()) {
  const legacy = [recipe.brightness, recipe.contrast, recipe.highlightCompression, recipe.shadowCompression, recipe.black]
    .some((value) => Number(value ?? 0) !== 0);
  elements.legacyTone.hidden = !legacy;
}

function draftColorAdjustments() {
  return {
    saturation: Number(elements.recipeSaturation.value),
    vibrance: Number(elements.recipeVibrance.value),
    hue: [...draftHsl.hue],
    hslSaturation: [...draftHsl.saturation],
    luminance: [...draftHsl.luminance],
  };
}

function asShotNeutral() {
  return neutralFromLevels(currentMetadata?.WB_RGGBLevels);
}

// White balance of the draft for the loaded profile (Temperature/Tint use the
// profile's ColorMatrix, like Lightroom), or null when it cannot be computed.
function draftWhiteBalance() {
  const neutral = asShotNeutral();
  if (!lookProfileData || !neutral) return null;
  return whiteBalance({
    color: lookProfileData,
    asShotNeutral: neutral,
    calibration: neutralCalibrationFor(currentMetadata, lookProfileData.calibration),
    mode: draftWb.mode,
    temperature: draftWb.temperature,
    tint: draftWb.tint,
  });
}

async function loadPortraitFaces(photo) {
  if (!photo || photo.mediaType === 'video') return [];
  if (portraitFacesPhotoId === photo.id) return portraitFaces;
  if (!portraitFaceRequests.has(photo.id)) {
    const work = requestJson(`/api/photos/${photo.id}/portrait-faces`);
    portraitFaceRequests.set(photo.id, work);
    work.catch(() => portraitFaceRequests.delete(photo.id));
  }
  statusText(elements.skinSmoothingStatus, 'Mac 正在本機偵測臉部與身體姿勢…');
  try {
    const result = await portraitFaceRequests.get(photo.id);
    if (visiblePhotos[selectedIndex]?.id !== photo.id) return [];
    portraitFaces = Array.isArray(result.faces) ? result.faces : [];
    portraitBodies = Array.isArray(result.bodies) ? result.bodies : [];
    portraitPersonMask = false;
    lookPreview?.setPersonMask(null);
    if (result.personMaskUrl && lookPreview) {
      try {
        const maskResponse = await fetch(result.personMaskUrl);
        if (!maskResponse.ok) throw new Error(`HTTP ${maskResponse.status}`);
        const maskBitmap = await createImageBitmap(await maskResponse.blob(), {
          colorSpaceConversion: 'none', premultiplyAlpha: 'none',
        });
        if (visiblePhotos[selectedIndex]?.id !== photo.id) {
          maskBitmap.close?.();
          return [];
        }
        lookPreview.setPersonMask(maskBitmap);
        maskBitmap.close?.();
        portraitPersonMask = true;
      } catch {
        // Keep the existing local pose geometry if segmentation is unavailable.
        lookPreview.setPersonMask(null);
      }
    }
    portraitFacesPhotoId = photo.id;
    const areas = elements.skinAreaInputs.filter((input) => input.checked).map((input) => input.value);
    lookPreview?.setPortraitSmoothing(Number(elements.recipeSkinSmoothing.value), portraitFaces, portraitBodies, areas);
    updatePortraitStatus(areas);
    scheduleHistogram();
    return portraitFaces;
  } catch (error) {
    if (visiblePhotos[selectedIndex]?.id === photo.id) {
      statusText(elements.skinSmoothingStatus, `人物偵測失敗：${error.message}`);
    }
    return [];
  }
}

function updatePortraitStatus(areas) {
  if (!areas?.length) statusText(elements.skinSmoothingStatus, '尚未選擇要處理的身體部位。');
  else if (portraitFaces.length || portraitBodies.length) {
    const mask = portraitPersonMask ? '，已套用人物輪廓' : '';
    statusText(elements.skinSmoothingStatus, '');
  } else statusText(elements.skinSmoothingStatus, '未偵測到人物，不會改變照片。');
}

let lookUpdateFrame = 0;
let lookLutKey = '';

// Rebuilds the preview LUT only when the look inputs change; the white balance
// matrix and exposure are cheap uniforms.
function scheduleLookUpdate() {
  if (lookUpdateFrame) return;
  lookUpdateFrame = requestAnimationFrame(() => {
    lookUpdateFrame = 0;
    if (!lookPreview || !lookBasePhotoId || !lookProfileData) return;
    const adjustments = draftColorAdjustments();
    const tone = draftTone();
    // Whites adapts to the photo's display p99, measured like the server does (D-068).
    if (tone.whites > 0) tone.p99 = previewToneP99();
    const grade = colorGradeFromRecipe(draftGrade);
    const key = JSON.stringify([lookProfile, adjustments, tone, grade]);
    if (key !== lookLutKey) {
      const lookTable = composeLookTable(lookProfileData.lookTable, adjustments);
      lookPreview.setLut(buildPreviewLut(lookProfileData, 33, {
        exposureOffset: lookProfileData.exposureOffset,
        lookTable,
        toneCurve: composeToneCurve(lookProfileData.toneCurve, tone),
        grade,
      }), 33);
      lookLutKey = key;
    }
    lookPreview.setWhiteBalance(draftWhiteBalance()?.matrix ?? [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    lookPreview.setExposure(Number(elements.recipeExposure.value));
    layoutViewer();
    scheduleHistogram();
  });
}

async function loadLookProfile(profile) {
  const photoId = lookBasePhotoId;
  const model = lookModel;
  if (!lookPreview || !photoId || !model) return;
  try {
    const data = await fetchLookProfile(model, profile);
    if (lookBasePhotoId !== photoId || elements.recipeProfile.value !== profile) return;
    lookProfileData = data;
    lookProfile = profile;
    lookLutKey = '';
    statusText(elements.lookStatus, '');
    elements.lookStatus.classList.add('ready');
    updateWhiteBalanceControls();
    scheduleLookUpdate();
  } catch (error) {
    if (lookBasePhotoId !== photoId) return;
    // Plain words first; the technical cause stays in the tooltip.
    statusText(elements.lookStatus, `無法載入 ${profile} 色彩表，預覽暫時不含此風格。`, { warn: true });
    elements.lookStatus.title = error.message;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'inline-retry';
    retry.textContent = '重試';
    retry.addEventListener('click', () => {
      statusText(elements.lookStatus, `重新載入 ${profile} 色彩表…`);
      elements.lookStatus.removeAttribute('title');
      loadLookProfile(profile);
    });
    elements.lookStatus.append(' ', retry);
  }
}

// One RawTherapee render per photo; every profile is then a LUT swap.
async function loadLookBase(photo, model, signal) {
  if (!lookPreview) {
    statusText(elements.lookStatus, '此瀏覽器不支援 WebGL2，色彩僅為相機 JPEG 近似。');
    return;
  }
  elements.lookStatus.classList.remove('ready');
  statusText(elements.lookStatus, 'Mac 正在由 RAW 產生色彩預覽底圖（首次約 6 秒）…');
  try {
    const response = await fetch(`/api/photos/${photo.id}/look-base`, { signal });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `HTTP ${response.status}`);
    const bitmap = await createImageBitmap(await response.blob(), {
      colorSpaceConversion: 'none', premultiplyAlpha: 'none',
    });
    if (signal?.aborted || visiblePhotos[selectedIndex]?.id !== photo.id) {
      bitmap.close?.();
      return;
    }
    lookPreview.setBase(bitmap);
    lookBasePhotoId = photo.id;
    lookModel = model;
    lookBaseBitmap?.close?.();
    lookBaseBitmap = bitmap;
    lookBasePixels = null;
    await loadLookProfile(elements.recipeProfile.value);
    updateBeforeLook();
    if (!signal?.aborted) prefetchNeighborLookBases();
    // Warm the other profiles so switching is instant.
    for (const option of elements.recipeProfile.options) {
      if (visiblePhotos[selectedIndex]?.id !== photo.id) break;
      await fetchLookProfile(model, option.value).catch(() => {});
    }
  } catch (error) {
    if (!signal?.aborted && visiblePhotos[selectedIndex]?.id === photo.id) {
      statusText(elements.lookStatus, `色彩預覽底圖失敗，暫用相機 JPEG 近似：${error.message}`);
    }
  }
}

// ---------------------------------------------------------------------------
// White balance controls (Lightroom Temperature / Tint).
// ---------------------------------------------------------------------------

// The temperature slider is linear in mireds, like Lightroom's: 2000–50000 K.
const MIRED_WARM = 1e6 / 2000;
const MIRED_COOL = 1e6 / 50000;

function temperatureToSlider(temperature) {
  const mired = 1e6 / temperature;
  return Math.round(((MIRED_WARM - mired) / (MIRED_WARM - MIRED_COOL)) * 1000);
}

function sliderToTemperature(position) {
  const mired = MIRED_WARM - (Number(position) / 1000) * (MIRED_WARM - MIRED_COOL);
  const kelvin = 1e6 / mired;
  // Lightroom snaps to 50 K steps across the normal range.
  return Math.min(50000, Math.max(2000, Math.round(kelvin / 50) * 50));
}

function wbPresetFor(wb) {
  if (wb.mode !== 'custom') return 'asShot';
  const match = Object.entries(WHITE_BALANCE_PRESETS)
    .find(([, preset]) => preset.temperature === Math.round(wb.temperature) && preset.tint === Math.round(wb.tint));
  return match?.[0] ?? 'custom';
}

function updateWhiteBalanceControls() {
  const photo = visiblePhotos[selectedIndex];
  const available = Boolean(currentCameraSupported && asShotNeutral() && photo?.mediaType === 'raw');
  for (const control of [elements.wbPreset, elements.recipeTemperature, elements.recipeTint, elements.wbPicker]) {
    control.disabled = !available;
  }
  elements.wbPreset.value = wbPresetFor(draftWb);
  const result = draftWhiteBalance();
  if (!result) {
    const custom = draftWb.mode === 'custom';
    elements.temperatureValue.textContent = custom ? `${Math.round(draftWb.temperature)} K` : '原照設定';
    elements.tintValue.textContent = custom ? `${draftWb.tint > 0 ? '+' : ''}${Math.round(draftWb.tint)}` : '—';
    if (custom) {
      elements.recipeTemperature.value = String(temperatureToSlider(draftWb.temperature));
      elements.recipeTint.value = String(Math.round(draftWb.tint));
    }
    statusText(elements.wbStatus, available ? '色溫數值需等 RAW 色彩預覽載入。' : '此檔案沒有 RAW 白平衡資料，無法調整。');
    return;
  }
  elements.recipeTemperature.value = String(temperatureToSlider(result.temperature));
  elements.recipeTint.value = String(Math.round(result.tint));
  elements.temperatureValue.textContent = `${Math.round(result.temperature / 50) * 50} K`;
  elements.tintValue.textContent = `${result.tint > 0 ? '+' : ''}${Math.round(result.tint)}`;
  statusText(elements.wbStatus, '');
}

function setDraftWhiteBalance(wb) {
  draftWb = wb;
  updateWhiteBalanceControls();
  applyApproximateRecipe();
}

function customWhiteBalanceFromSliders() {
  setDraftWhiteBalance({
    mode: 'custom',
    temperature: sliderToTemperature(elements.recipeTemperature.value),
    tint: Number(elements.recipeTint.value),
  });
}

function applyWbPreset(preset) {
  if (preset === 'asShot') {
    setDraftWhiteBalance({ mode: 'asShot', temperature: null, tint: null });
  } else if (WHITE_BALANCE_PRESETS[preset]) {
    setDraftWhiteBalance({ mode: 'custom', ...WHITE_BALANCE_PRESETS[preset] });
  } else {
    const current = draftWhiteBalance();
    setDraftWhiteBalance({
      mode: 'custom',
      temperature: Math.round(current?.temperature ?? 5500),
      tint: Math.round(current?.tint ?? 0),
    });
  }
}

// Linear ProPhoto (as-shot) pixels of the neutral base, for the WB picker.
// The look base at 128 px wide (area-downscaled like the server's measurement),
// then the profile without tone at the draft exposure → display p99.
let previewP99Cache = { key: '', value: undefined };
function previewToneP99() {
  if (!lookBaseBitmap || !lookProfileData) return undefined;
  const exposure = Number(elements.recipeExposure.value);
  const key = JSON.stringify([lookBasePhotoId, lookProfile, exposure]);
  if (previewP99Cache.key === key) return previewP99Cache.value;
  let value;
  try {
    // Box-average the full look base down to 128 px wide (like ffmpeg's area
    // scaler on the server); browser resampling differs between engines.
    if (!lookBasePixels) lookBasePixels = basePixels(lookBaseBitmap);
    const { data: full, width: fullWidth, height: fullHeight } = lookBasePixels;
    const width = Math.min(128, fullWidth);
    const height = Math.max(1, Math.round((fullHeight * width) / fullWidth));
    const small = new Float64Array(width * height * 3);
    const counts = new Uint32Array(width * height);
    for (let y = 0; y < fullHeight; y += 1) {
      const row = Math.min(height - 1, Math.floor((y * height) / fullHeight));
      for (let x = 0; x < fullWidth; x += 1) {
        const cell = row * width + Math.min(width - 1, Math.floor((x * width) / fullWidth));
        const index = (y * fullWidth + x) * 4;
        small[cell * 3] += full[index];
        small[cell * 3 + 1] += full[index + 1];
        small[cell * 3 + 2] += full[index + 2];
        counts[cell] += 1;
      }
    }
    for (let cell = 0; cell < counts.length; cell += 1) for (let channel = 0; channel < 3; channel += 1) small[cell * 3 + channel] /= Math.max(1, counts[cell]);
    const transform = createLookTransform(lookProfileData, { exposureOffset: lookProfileData.exposureOffset });
    value = displayLuminanceP99(small, transform, { gain: 2 ** (exposure + 1) }) ?? undefined;
  } catch {
    value = undefined;
  }
  previewP99Cache = { key, value };
  return value;
}

function basePixels(bitmap) {
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, bitmap.width, bitmap.height);
  } catch {
    return null;
  }
}

function setWbPicking(active) {
  wbPicking = active;
  elements.wbPicker.setAttribute('aria-pressed', String(active));
  elements.viewerStage.classList.toggle('wb-picking', active);
  if (active) {
    statusText(elements.wbStatus, '點選照片中應為中性灰／白的位置。');
  }
}

// Maps a click on the displayed preview to the neutral base and sets the white
// balance that makes the clicked area neutral (Lightroom's WB selector).
function pickWhiteBalance(event) {
  const canvas = elements.viewerCanvas;
  if (!lookBasePixels && lookBaseBitmap) lookBasePixels = basePixels(lookBaseBitmap);
  if (!lookPreviewActive() || canvas.hidden || !lookBasePixels || !lookProfileData) {
    statusText(elements.wbStatus, 'RAW 色彩預覽載入後才能使用白平衡選取器。');
    setWbPicking(false);
    return;
  }
  const rect = canvas.getBoundingClientRect();
  const width = parseFloat(canvas.style.width) * zoom.scale;
  const height = parseFloat(canvas.style.height) * zoom.scale;
  const angle = (-(draftCoarseRotation + draftStraighten) * Math.PI) / 180;
  const dx = event.clientX - (rect.left + rect.width / 2);
  const dy = event.clientY - (rect.top + rect.height / 2);
  const u = (dx * Math.cos(angle) - dy * Math.sin(angle)) / width + 0.5;
  const v = (dx * Math.sin(angle) + dy * Math.cos(angle)) / height + 0.5;
  if (u < 0 || u > 1 || v < 0 || v > 1) return;
  const { data, width: pixelsWide, height: pixelsHigh } = lookBasePixels;
  const cx = Math.round(u * (pixelsWide - 1));
  const cy = Math.round(v * (pixelsHigh - 1));
  const sum = [0, 0, 0];
  let count = 0;
  for (let y = Math.max(0, cy - 3); y <= Math.min(pixelsHigh - 1, cy + 3); y += 1) {
    for (let x = Math.max(0, cx - 3); x <= Math.min(pixelsWide - 1, cx + 3); x += 1) {
      const index = (y * pixelsWide + x) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        const value = data[index + channel] / 255;
        sum[channel] += value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      }
      count += 1;
    }
  }
  const sample = sum.map((value) => value / count);
  if (Math.max(...sample) < 0.004 || Math.max(...sample) > 0.48) {
    statusText(elements.wbStatus, '這個位置太暗或過曝，請選擇亮度適中的中性區域。');
    return;
  }
  // The base is white-balanced as shot; undo it to get the camera response of
  // the clicked area, which becomes the new camera neutral.
  const asShot = asShotNeutral();
  const neutral = sample.map((value, index) => value * asShot[index]);
  const calibration = neutralCalibrationFor(currentMetadata, lookProfileData.calibration);
  const reference = neutral.map((value, index) => value * calibration[index]);
  const xy = neutralToXy(reference.map((value) => value / reference[1]), lookProfileData);
  const { temperature, tint } = xyToTemperatureTint(...xy);
  setWbPicking(false);
  setDraftWhiteBalance({
    mode: 'custom',
    temperature: Math.min(50000, Math.max(2000, Math.round(temperature))),
    tint: Math.min(150, Math.max(-150, Math.round(tint))),
  });
}

// ---------------------------------------------------------------------------
// Noise reduction (Lightroom Luminance / Detail / Color) and 100% detail view.
// ---------------------------------------------------------------------------

// Starting points for the A7CR's 61 MP sensor; Lightroom applies Color 25 to
// every raw file, luminance is left to taste above ISO 1600.
function suggestedNoise(iso) {
  if (!(iso > 0)) return null;
  if (iso <= 800) return { luminance: 0, detail: 50, color: 25 };
  if (iso <= 1600) return { luminance: 10, detail: 50, color: 25 };
  if (iso <= 3200) return { luminance: 20, detail: 50, color: 25 };
  if (iso <= 6400) return { luminance: 30, detail: 55, color: 30 };
  return { luminance: 45, detail: 60, color: 40 };
}

function applyNoiseSuggestion() {
  const iso = Number(currentMetadata?.ISO);
  const suggestion = suggestedNoise(iso);
  if (!suggestion) {
    statusText(elements.noiseStatus, '這張照片沒有 ISO 資訊。');
    return;
  }
  elements.recipeNoiseLuminance.value = String(suggestion.luminance);
  elements.recipeNoiseDetail.value = String(suggestion.detail);
  elements.recipeNoiseColor.value = String(suggestion.color);
  statusText(elements.noiseStatus, `ISO ${iso} 建議值；即時預覽為縮圖看不出降噪，請用 100% 細節預覽確認。`);
  applyApproximateRecipe();
}

let detailPicking = false;
let detailRequest = 0;

function setDetailPicking(active) {
  detailPicking = active;
  elements.detailPreview.setAttribute('aria-pressed', String(active));
  elements.viewerStage.classList.toggle('detail-picking', active);
  if (active) {
    statusText(elements.noiseStatus, '點選照片中要以 100% 檢視的位置。');
  }
}

// Position of a click in the oriented image (0–1), undoing the on-screen
// rotation of the displayed proxy or look preview.
function orientedImagePoint(event) {
  const { element } = displaySource();
  const rect = element.getBoundingClientRect();
  const width = parseFloat(element.style.width) * zoom.scale;
  const height = parseFloat(element.style.height) * zoom.scale;
  if (!(width > 0 && height > 0)) return null;
  const rotation = currentPreviewMode === 'approximate' || cropMode ? draftCoarseRotation + draftStraighten : 0;
  const angle = (-rotation * Math.PI) / 180;
  const dx = event.clientX - (rect.left + rect.width / 2);
  const dy = event.clientY - (rect.top + rect.height / 2);
  const u = (dx * Math.cos(angle) - dy * Math.sin(angle)) / width + 0.5;
  const v = (dx * Math.sin(angle) + dy * Math.cos(angle)) / height + 0.5;
  return u >= 0 && u <= 1 && v >= 0 && v <= 1 ? { x: u, y: v } : null;
}

async function requestDetailPreview(event) {
  const photo = visiblePhotos[selectedIndex];
  const point = orientedImagePoint(event);
  setDetailPicking(false);
  if (!photo || !point) return;
  const request = ++detailRequest;
  const noisy = Number(elements.recipeNoiseLuminance.value) > 0 || Number(elements.recipeNoiseColor.value) > 0;
  statusText(elements.noiseStatus, noisy
    ? 'Mac 正在以 RawTherapee 渲染 100% 裁切（降噪前後，約 20–40 秒）…'
    : 'Mac 正在以 RawTherapee 渲染 100% 裁切…');
  elements.detailPreview.disabled = true;
  try {
    const { detail } = await requestJson(`/api/photos/${photo.id}/detail-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipe: draftRecipe(), x: point.x, y: point.y }),
    });
    if (request !== detailRequest || visiblePhotos[selectedIndex]?.id !== photo.id) return;
    // 1 image pixel per device pixel, like Lightroom's 100% view.
    const cssSize = `${detail.size / (window.devicePixelRatio || 1)}px`;
    for (const image of [elements.detailAfter, elements.detailBefore]) image.style.width = cssSize;
    elements.detailAfter.src = detail.after;
    elements.detailBefore.src = detail.before;
    elements.detailBefore.hidden = true;
    elements.detailAfter.hidden = false;
    elements.detailPanelState.textContent = noisy ? '降噪後' : '目前設定（未降噪）';
    elements.detailPanel.hidden = false;
    statusText(elements.noiseStatus, '');
  } catch (error) {
    if (request === detailRequest) statusText(elements.noiseStatus, `100% 預覽失敗：${error.message}`);
  } finally {
    elements.detailPreview.disabled = false;
  }
}

function showDetailBefore(showBefore) {
  if (elements.detailPanel.hidden) return;
  elements.detailBefore.hidden = !showBefore;
  elements.detailAfter.hidden = showBefore;
  elements.detailPanelState.textContent = showBefore ? '降噪前' : '降噪後';
}

// ---------------------------------------------------------------------------
// HSL / colour panel.
// ---------------------------------------------------------------------------

function hslTrack(index) {
  const swatch = HSL_SWATCHES[index];
  if (hslMode === 'hue') {
    const previous = HSL_SWATCHES[(index + 7) % 8];
    const next = HSL_SWATCHES[(index + 1) % 8];
    return `linear-gradient(90deg, ${previous}, ${swatch} 50%, ${next})`;
  }
  if (hslMode === 'saturation') return `linear-gradient(90deg, #8a8580, ${swatch})`;
  return `linear-gradient(90deg, #1d1b18, ${swatch} 50%, #f4efe6)`;
}

function renderHslSliders() {
  const values = draftHsl[hslMode];
  elements.hslSliders.replaceChildren(...HSL_COLORS.map((color, index) => {
    const label = document.createElement('label');
    label.className = 'control';
    const title = document.createElement('span');
    const output = document.createElement('output');
    output.textContent = `${values[index] > 0 ? '+' : ''}${values[index]}`;
    title.append(HSL_LABELS[index], ' ', output);
    const input = document.createElement('input');
    input.type = 'range';
    input.min = '-100';
    input.max = '100';
    input.step = '1';
    input.value = String(values[index]);
    input.className = 'hsl-slider';
    input.dataset.hslIndex = String(index);
    input.style.background = hslTrack(index);
    input.setAttribute('aria-label', `${HSL_LABELS[index]} ${{ hue: '色相', saturation: '飽和度', luminance: '明亮度' }[hslMode]}`);
    input.addEventListener('input', () => {
      draftHsl[hslMode][index] = Number(input.value);
      output.textContent = `${input.value > 0 ? '+' : ''}${input.value}`;
      applyApproximateRecipe();
    });
    input.addEventListener('dblclick', () => {
      draftHsl[hslMode][index] = 0;
      renderHslSliders();
      applyApproximateRecipe();
    });
    label.append(title, input);
    return label;
  }));
  for (const tab of document.querySelectorAll('[data-hsl-mode]')) {
    const active = tab.dataset.hslMode === hslMode;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  }
}

// ---------------------------------------------------------------------------
// Color Grading: Shadows / Midtones / Highlights / Global (Hue, Saturation,
// Luminance each) plus Blending and Balance, like Lightroom's wheels.
// ---------------------------------------------------------------------------

const GRADE_ZONE_LABELS = { Shadow: '陰影', Midtone: '中間調', Highlight: '亮部', Global: '整體' };

function gradeColor(hue, sat = 100) {
  return `hsl(${hue} ${Math.max(15, sat)}% 55%)`;
}

function renderGradeControls() {
  const zone = gradeZone;
  const hueField = `grade${zone}Hue`;
  const satField = `grade${zone}Sat`;
  const lumField = `grade${zone}Lum`;
  const swatch = document.createElement('span');
  swatch.className = 'grade-swatch';
  const paintSwatch = () => {
    swatch.style.background = draftGrade[satField] ? gradeColor(draftGrade[hueField], draftGrade[satField]) : 'transparent';
  };
  const slider = (field, label, min, max, background, format = (v) => String(v)) => {
    const wrapper = document.createElement('label');
    wrapper.className = 'control';
    const title = document.createElement('span');
    const output = document.createElement('output');
    output.textContent = format(draftGrade[field]);
    title.append(label, ' ', output);
    if (field === hueField) title.append(swatch);
    const input = document.createElement('input');
    Object.assign(input, { type: 'range', min: String(min), max: String(max), step: '1', value: String(draftGrade[field]) });
    input.className = background ? 'grade-slider' : '';
    if (background) input.style.background = background();
    input.setAttribute('aria-label', `${GRADE_ZONE_LABELS[zone]} ${label}`);
    const update = (value) => {
      draftGrade[field] = value;
      input.value = String(value);
      output.textContent = format(value);
      paintSwatch();
      for (const other of elements.gradeZoneControls.querySelectorAll('.grade-slider')) other.style.background = other.paint?.() ?? other.style.background;
      markGradedZones();
      applyApproximateRecipe();
    };
    input.paint = background;
    input.addEventListener('input', () => update(Number(input.value)));
    input.addEventListener('dblclick', () => update(COLOR_GRADE_FIELDS[field].default));
    wrapper.append(title, input);
    return wrapper;
  };
  const hueTrack = () => `linear-gradient(90deg, ${[0, 60, 120, 180, 240, 300, 360].map((h) => gradeColor(h)).join(', ')})`;
  const satTrack = () => `linear-gradient(90deg, #777, ${gradeColor(draftGrade[hueField])})`;
  elements.gradeZoneControls.replaceChildren(
    slider(hueField, '色相', 0, 360, hueTrack),
    slider(satField, '飽和度', 0, 100, satTrack),
    slider(lumField, '明亮度', -100, 100, null, (v) => `${v > 0 ? '+' : ''}${v}`),
  );
  paintSwatch();
  elements.gradeBlending.value = String(draftGrade.gradeBlending);
  elements.gradeBlendingValue.textContent = String(draftGrade.gradeBlending);
  elements.gradeBalance.value = String(draftGrade.gradeBalance);
  elements.gradeBalanceValue.textContent = `${draftGrade.gradeBalance > 0 ? '+' : ''}${draftGrade.gradeBalance}`;
  for (const tab of document.querySelectorAll('[data-grade-zone]')) {
    const active = tab.dataset.gradeZone === zone;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  }
  markGradedZones();
}

// A dot on the tabs of zones that change the photo.
function markGradedZones() {
  for (const tab of document.querySelectorAll('[data-grade-zone]')) {
    const name = tab.dataset.gradeZone;
    tab.classList.toggle('graded', Boolean(draftGrade[`grade${name}Sat`] || draftGrade[`grade${name}Lum`]));
  }
}

function setRecipe(recipe) {
  currentRecipe = recipe;
  elements.recipeProfile.value = recipe.profile;
  elements.recipeExposure.value = String(recipe.exposure);
  elements.recipeBrightness.value = String(recipe.brightness);
  elements.recipeContrast.value = String(recipe.contrast);
  elements.recipeHighlights.value = String(recipe.highlightCompression);
  elements.recipeShadows.value = String(recipe.shadowCompression);
  elements.recipeBlack.value = String(recipe.black);
  elements.recipeSaturation.value = String(recipe.saturation);
  for (const [field, input] of Object.entries(elements.toneInputs)) input.value = String(recipe[field] ?? 0);
  updateLegacyTone(recipe);
  elements.recipeNoiseLuminance.value = String(recipe.noiseLuminance ?? 0);
  elements.recipeNoiseDetail.value = String(recipe.noiseDetail ?? 50);
  elements.recipeNoiseColor.value = String(recipe.noiseColor ?? 0);
  elements.recipeSkinSmoothing.value = String(recipe.skinSmoothing ?? 0);
  const skinAreas = new Set(recipe.skinSmoothingAreas ?? ['face']);
  for (const input of elements.skinAreaInputs) input.checked = skinAreas.has(input.value);
  elements.recipeSharpen.checked = recipe.sharpen;
  elements.recipeLensCorrection.checked = recipe.lensCorrection;
  elements.recipeVibrance.value = String(recipe.vibrance ?? 0);
  draftWb = recipe.whiteBalance === 'custom'
    ? { mode: 'custom', temperature: recipe.temperature, tint: recipe.tint ?? 0 }
    : { mode: 'asShot', temperature: null, tint: null };
  draftHsl = {
    hue: [...(recipe.hslHue ?? new Array(8).fill(0))],
    saturation: [...(recipe.hslSaturation ?? new Array(8).fill(0))],
    luminance: [...(recipe.hslLuminance ?? new Array(8).fill(0))],
  };
  renderHslSliders();
  draftGrade = Object.fromEntries(Object.entries(COLOR_GRADE_FIELDS).map(([field, spec]) => [field, recipe[field] ?? spec.default]));
  renderGradeControls();
  draftLocalMasks = (recipe.masks ?? []).map((mask) => ({ ...mask }));
  renderLocalMasks();
  updateWhiteBalanceControls();
  draftCoarseRotation = recipe.coarseRotation ?? 0;
  draftStraighten = recipe.straighten ?? 0;
  draftCropAspect = recipe.cropAspect ?? 'original';
  draftCrop = effectiveCrop(recipe);
  cropRotationBase = draftCrop;
  elements.recipeRevision.textContent = recipe.revision ? `版本 ${recipe.revision}` : '尚未儲存';
  elements.saveRecipe.disabled = true;
  elements.undoRecipe.disabled = recipe.revision === 0 || !currentCameraSupported;
  elements.makePrecise.disabled = !currentCameraSupported;
  elements.queueExport.disabled = !currentCameraSupported;
  elements.queueIphoneExport.disabled = visiblePhotos[selectedIndex]?.mediaType === 'raw'
    ? !currentCameraSupported : false;
  currentPreviewMode = 'approximate';
  precisePreview = null;
  elements.viewerImage.src = proxyUrl();
  applyApproximateRecipe(false);
  // A newly loaded photo's recipe is the first undo step, taken right away.
  if (draftHistory.photoId !== recipe.photoId) draftCheckpoint();
  elements.adoptRemoteRecipe.hidden = true;
  statusText(elements.recipeStatus, '');
  updateClipboardButtons();
}

// Saved recipe arrived while the draft kept changing: adopt it as the committed
// baseline (revision, undo) but leave the controls, so newer edits stay unsaved.
function commitSavedRecipeKeepingDraft(recipe) {
  currentRecipe = recipe;
  elements.recipeRevision.textContent = recipe.revision ? `版本 ${recipe.revision}` : '尚未儲存';
  elements.undoRecipe.disabled = recipe.revision === 0 || !currentCameraSupported;
  applyApproximateRecipe(false);
  if (hasUnsavedRecipe()) statusText(elements.recipeStatus, '已儲存；儲存期間的新調整尚未儲存');
  else statusText(elements.recipeStatus, '');
}

async function saveRecipe() {
  const photo = visiblePhotos[selectedIndex];
  if (!photo || !currentRecipe || recipeSaving) return;
  recipeSaving = true;
  elements.saveRecipe.disabled = true;
  statusText(elements.recipeStatus, '儲存中…');
  const submitted = draftRecipe();
  try {
    const { recipe } = await requestJson(`/api/photos/${photo.id}/recipe`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseRevision: currentRecipe.revision, recipe: submitted }),
    });
    recipeSaving = false;
    if (visiblePhotos[selectedIndex]?.id === photo.id) {
      elements.adoptRemoteRecipe.hidden = true;
      if (recipesEqual(draftRecipe(), submitted)) setRecipe(recipe);
      else commitSavedRecipeKeepingDraft(recipe);
      applyCommittedRecipeState(photo.id, recipe);
    }
  } catch (error) {
    recipeSaving = false;
    if (visiblePhotos[selectedIndex]?.id !== photo.id) return;
    if (error.status === 409 && error.body?.recipe) {
      // Another device saved first. Its version becomes the baseline, but the
      // draft on screen stays: saving again keeps mine, the button takes theirs.
      const remote = error.body.recipe;
      commitSavedRecipeKeepingDraft(remote);
      applyCommittedRecipeState(photo.id, remote);
      elements.adoptRemoteRecipe.hidden = false;
      statusText(elements.recipeStatus, `其他裝置已存成版本 ${remote.revision}；你的調整仍保留，再按儲存會以你的為準`, { warn: true });
    } else {
      statusText(elements.recipeStatus, error.message, { warn: true });
    }
    elements.saveRecipe.disabled = false;
  }
}

async function undoRecipe() {
  const photo = visiblePhotos[selectedIndex];
  if (!photo || !currentRecipe || currentRecipe.revision === 0) return;
  elements.undoRecipe.disabled = true;
  statusText(elements.recipeStatus, '回復中…');
  try {
    const { recipe } = await requestJson(`/api/photos/${photo.id}/recipe/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseRevision: currentRecipe.revision, targetRevision: currentRecipe.revision - 1 }),
    });
    if (visiblePhotos[selectedIndex]?.id === photo.id) {
      setRecipe(recipe);
      applyCommittedRecipeState(photo.id, recipe);
    }
  } catch (error) {
    if (visiblePhotos[selectedIndex]?.id === photo.id) statusText(elements.recipeStatus, error.message, { warn: true });
  }
}

async function makePrecisePreview() {
  const photo = visiblePhotos[selectedIndex];
  if (!photo || !currentRecipe || !recipesEqual(draftRecipe(), currentRecipe)) return;
  elements.makePrecise.disabled = true;
  statusText(elements.recipeStatus, 'Mac 正在以 RawTherapee 產生 2048px 精準預覽…');
  try {
    const { preview } = await requestJson(`/api/photos/${photo.id}/precise-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseRevision: currentRecipe.revision }),
    });
    if (visiblePhotos[selectedIndex]?.id !== photo.id) return;
    precisePreview = preview;
    showPreviewMode('precise');
    statusText(elements.recipeStatus, '');
  } catch (error) {
    if (visiblePhotos[selectedIndex]?.id === photo.id) statusText(elements.recipeStatus, error.message, { warn: true });
  } finally {
    if (visiblePhotos[selectedIndex]?.id === photo.id) {
      elements.makePrecise.disabled = !currentCameraSupported || !recipesEqual(draftRecipe(), currentRecipe);
    }
  }
}

function rotateDraft(offset) {
  if (!currentRecipe) return;
  const direction = Math.sign(offset);
  draftCoarseRotation = (draftCoarseRotation + offset + 360) % 360;
  draftCrop = rotateCropQuarter(draftCrop, direction);
  cropRotationBase = rotateCropQuarter(cropRotationBase, direction);
  applyApproximateRecipe();
}

function resetGeometry() {
  if (!currentRecipe) return;
  draftCoarseRotation = 0;
  draftStraighten = 0;
  draftCropAspect = 'original';
  draftCrop = { ...FULL_CROP };
  cropRotationBase = { ...FULL_CROP };
  statusText(elements.horizonStatus, '');
  applyApproximateRecipe();
}

async function detectHorizonFromProxy() {
  const photo = visiblePhotos[selectedIndex];
  if (!photo || photo.mediaType === 'video') return;
  elements.detectHorizon.disabled = true;
  statusText(elements.horizonStatus, '分析代理圖中的長水平線…');
  try {
    // Always analyse the unrotated proxy, never an already-straightened precise preview.
    const proxy = new Image();
    proxy.src = proxyUrl();
    await proxy.decode();
    if (visiblePhotos[selectedIndex]?.id !== photo.id) return;
    const width = Math.min(640, proxy.naturalWidth);
    const height = Math.max(1, Math.round(width * proxy.naturalHeight / proxy.naturalWidth));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(proxy, 0, 0, width, height);
    const result = estimateHorizon(context.getImageData(0, 0, width, height));
    if (!result || result.confidence < 0.25 || Math.abs(result.correctionAngle) > 12) {
      statusText(elements.horizonStatus, '沒有找到足夠可靠的水平線；未變更拉直角度。');
      return;
    }
    setStraighten(result.correctionAngle);
    statusText(elements.horizonStatus, `建議 ${formatAngle(result.correctionAngle)} · 信心 ${Math.round(result.confidence * 100)}%；儲存前可微調。`);
  } catch (error) {
    statusText(elements.horizonStatus, `水平線偵測失敗：${error.message}`);
  } finally {
    elements.detectHorizon.disabled = false;
  }
}

const JOB_STATUS_LABELS = {
  queued: '排隊中', running: '執行中', completed: '完成', failed: '失敗', canceled: '已取消',
};

function formatBytes(bytes) {
  const value = Number(bytes ?? 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MiB`;
  return `${(value / 1024 ** 3).toFixed(1)} GiB`;
}

function portabilityJobCard(job) {
  const wrapper = document.createElement('article');
  wrapper.className = 'portability-job';
  const title = document.createElement('strong');
  title.textContent = job.outputName;
  const detail = document.createElement('small');
  const progress = job.estimatedSourceBytes > 0
    ? `${formatBytes(job.copiedBytes)} / ${formatBytes(job.estimatedSourceBytes)}`
    : '等待空間估算';
  detail.textContent = `${JOB_STATUS_LABELS[job.status] ?? job.status} · ${job.assetCount} 項 · ${progress}`;
  if (job.sha256) detail.textContent += ` · SHA-256 ${job.sha256.slice(0, 12)}…`;
  if (job.error) detail.textContent += ` · ${job.error}`;
  const actions = document.createElement('div');
  actions.className = 'job-actions';
  if (job.status === 'completed' && job.downloadUrl) {
    const download = document.createElement('a');
    download.href = job.downloadUrl;
    download.textContent = '下載 ZIP';
    actions.append(download);
  }
  if (job.status === 'failed') {
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = '重試';
    retry.addEventListener('click', () => updatePortabilityJob(job.id, 'retry'));
    actions.append(retry);
  }
  if (job.status === 'queued') {
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => updatePortabilityJob(job.id, 'cancel'));
    actions.append(cancel);
  }
  wrapper.append(title, detail, actions);
  return wrapper;
}

async function loadPortabilityJobs() {
  clearTimeout(portabilityPollTimer);
  const folder = selectedFolder;
  if (!folder || !navigator.onLine) {
    elements.portabilityPanel.hidden = true;
    return;
  }
  try {
    const { jobs } = await requestJson('/api/portability/packages?limit=50');
    const matching = jobs.filter((job) => job.folder === folder).slice(0, 5);
    elements.portabilityPanel.hidden = matching.length === 0;
    elements.portabilityJobs.replaceChildren(...matching.map(portabilityJobCard));
    const active = matching.some((job) => ['queued', 'running'].includes(job.status));
    statusText(elements.portabilityStatus, active ? '建立中…' : '');
    if (active) portabilityPollTimer = setTimeout(loadPortabilityJobs, 1500);
  } catch (error) {
    elements.portabilityPanel.hidden = false;
    statusText(elements.portabilityStatus, error.message, { warn: true });
  }
}

async function createPortabilityPackage() {
  const folder = selectedFolder;
  if (!folder || !await portableMetadataReady()) return;
  const confirmed = window.confirm(
    `將複製「${folder}」內的所有原始媒體，建立含 XMP、manifest 與 SHA-256 的 ZIP。這可能需要大量時間與空間，是否繼續？`,
  );
  if (!confirmed) return;
  elements.createPortabilityPackage.disabled = true;
  try {
    await requestJson('/api/portability/packages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder, includeSourceFiles: true }),
    });
    showToast('可攜包已加入佇列');
    await loadPortabilityJobs();
  } catch (error) {
    setNotice(error.message);
  } finally {
    updateSelectionToolbar();
  }
}

async function updatePortabilityJob(id, action) {
  try {
    await requestJson(`/api/portability/packages/${id}/${action}`, { method: 'POST' });
  } catch (error) {
    setNotice(error.message);
  }
  loadPortabilityJobs();
}

function jobCard(job) {
  const wrapper = document.createElement('article');
  wrapper.className = 'export-job';
  const head = document.createElement('div');
  head.className = 'export-job-head';
  const name = document.createElement('strong');
  name.textContent = job.outputName;
  const state = document.createElement('span');
  state.className = 'job-state';
  state.textContent = JOB_STATUS_LABELS[job.status] ?? job.status;
  head.append(name, state);

  const detail = document.createElement('span');
  detail.className = 'job-detail';
  const size = job.options.size === 'full' ? '完整尺寸' : `${job.options.size}px`;
  detail.textContent = [size, `JPEG ${job.options.quality}`, job.options.stripLocation && '無位置', `嘗試 ${job.attempts}`]
    .filter(Boolean).join(' · ');
  wrapper.append(head, detail);

  if (job.error) {
    const error = document.createElement('span');
    error.className = 'job-error';
    error.textContent = job.error;
    wrapper.append(error);
  }
  const actions = document.createElement('div');
  actions.className = 'job-actions';
  if (job.status === 'completed' && job.downloadUrl) {
    const share = Object.assign(document.createElement('button'), {
      type: 'button', className: 'primary-job-action', textContent: '分享／存到照片',
    });
    share.addEventListener('click', async () => {
      share.disabled = true;
      statusText(elements.exportStatus, '正在準備含 EXIF 的 JPEG…');
      try {
        const result = await shareIphoneExport(job, {
          fallback: (url) => downloadIphoneExport(url),
        });
        statusText(elements.exportStatus, result === 'shared'
          ? '請在分享表選「儲存影像」；完成後可在 Photos 查看相機與鏡頭資訊'
          : '此瀏覽器不支援直接分享，已下載 JPEG，畫面會留在 LR film');
      } catch (error) {
        if (error.name !== 'AbortError') statusText(elements.exportStatus, error.message, { warn: true });
      } finally {
        share.disabled = false;
      }
    });
    const download = document.createElement('a');
    download.href = job.downloadUrl;
    download.download = '';
    download.textContent = '只下載檔案';
    actions.append(share, download);
  }
  if (job.status === 'failed') {
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = '重試';
    retry.addEventListener('click', () => updateExportJob(job.id, 'retry'));
    actions.append(retry);
  }
  if (job.status === 'queued') {
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => updateExportJob(job.id, 'cancel'));
    actions.append(cancel);
  }
  if (actions.childElementCount) wrapper.append(actions);
  return wrapper;
}

async function loadExportJobs() {
  clearTimeout(jobPollTimer);
  const photo = visiblePhotos[selectedIndex];
  if (!photo || !elements.viewer.open) return;
  try {
    const { jobs } = await requestJson('/api/exports?limit=50');
    if (visiblePhotos[selectedIndex]?.id !== photo.id) return;
    const matching = jobs.filter((job) => job.photoId === photo.id).slice(0, 5);
    elements.exportJobs.replaceChildren(...matching.map(jobCard));
    if (matching.some((job) => job.status === 'queued' || job.status === 'running')) {
      jobPollTimer = setTimeout(loadExportJobs, 1500);
    }
  } catch (error) {
    statusText(elements.exportStatus, error.message, { warn: true });
  }
}

// Export settings: three presets, and whatever was last used is restored.
const EXPORT_OPTIONS_KEY = 'lr-film-export-options';
const EXPORT_PRESETS = {
  full: { size: 'full', quality: 95 },
  uhd: { size: 3840, quality: 90 },
  share: { size: 2048, quality: 85 },
};

function currentExportOptions() {
  const size = elements.exportSize.value === 'full' ? 'full' : Number(elements.exportSize.value);
  const options = {
    size,
    quality: Number(elements.exportQuality.value),
    stripLocation: elements.exportStripLocation.checked,
  };
  const template = elements.exportNameTemplate.value.trim();
  if (template) options.nameTemplate = template;
  return options;
}

function syncExportPresetButtons() {
  const { size, quality } = currentExportOptions();
  for (const button of elements.exportPresets) {
    const preset = EXPORT_PRESETS[button.dataset.exportPreset];
    button.setAttribute('aria-pressed', String(preset.size === size && preset.quality === quality));
  }
}

function applyExportOptions(options = {}) {
  const size = String(options.size ?? '');
  if ([...elements.exportSize.options].some((option) => option.value === size)) elements.exportSize.value = size;
  const quality = Number(options.quality);
  if (Number.isInteger(quality) && quality >= 70 && quality <= 100) elements.exportQuality.value = String(quality);
  elements.exportQualityValue.textContent = elements.exportQuality.value;
  if (typeof options.stripLocation === 'boolean') elements.exportStripLocation.checked = options.stripLocation;
  if (typeof options.nameTemplate === 'string') elements.exportNameTemplate.value = options.nameTemplate.slice(0, 80);
  syncExportPresetButtons();
}

function rememberExportOptions() {
  syncExportPresetButtons();
  try {
    localStorage.setItem(EXPORT_OPTIONS_KEY, JSON.stringify({
      ...currentExportOptions(), nameTemplate: elements.exportNameTemplate.value,
    }));
  } catch {}
}

function initializeExportOptions() {
  applyExportOptions(readStoredJson(EXPORT_OPTIONS_KEY, {}));
  for (const button of elements.exportPresets) {
    button.addEventListener('click', () => {
      applyExportOptions(EXPORT_PRESETS[button.dataset.exportPreset]);
      rememberExportOptions();
    });
  }
  for (const control of [elements.exportSize, elements.exportQuality, elements.exportStripLocation, elements.exportNameTemplate]) {
    control.addEventListener('change', rememberExportOptions);
  }
  elements.exportQuality.addEventListener('input', syncExportPresetButtons);
}

async function queueExport() {
  const photo = visiblePhotos[selectedIndex];
  if (!photo || !currentRecipe || !recipesEqual(draftRecipe(), currentRecipe)) return;
  elements.queueExport.disabled = true;
  statusText(elements.exportStatus, '建立工作中…');
  try {
    await requestJson('/api/exports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        photoId: photo.id,
        options: currentExportOptions(),
      }),
    });
    statusText(elements.exportStatus, '');
    await loadExportJobs();
  } catch (error) {
    statusText(elements.exportStatus, error.message, { warn: true });
  } finally {
    if (visiblePhotos[selectedIndex]?.id === photo.id) {
      elements.queueExport.disabled = !currentCameraSupported || !recipesEqual(draftRecipe(), currentRecipe);
    }
  }
}

async function updateExportJob(id, action) {
  statusText(elements.exportStatus, action === 'retry' ? '重新排隊中…' : '取消中…');
  try {
    await requestJson(`/api/exports/${id}/${action}`, { method: 'POST' });
    statusText(elements.exportStatus, '');
  } catch (error) {
    statusText(elements.exportStatus, error.message, { warn: true });
  }
  loadExportJobs();
}

function iphoneExportJobCard(job) {
  const wrapper = document.createElement('article');
  wrapper.className = 'export-job';
  const head = document.createElement('div');
  head.className = 'export-job-head';
  const name = Object.assign(document.createElement('strong'), { textContent: job.mediaName });
  const state = Object.assign(document.createElement('span'), {
    className: 'job-state',
    textContent: job.status === 'cleaned' ? '已清理，可重新匯出' : (JOB_STATUS_LABELS[job.status] ?? job.status),
  });
  head.append(name, state);
  const detail = Object.assign(document.createElement('span'), { className: 'job-detail' });
  detail.textContent = job.status === 'completed'
    ? `2560px · JPEG 85 · ${formatBytes(job.outputBytes)} · 已驗證來源 EXIF · 保存至 ${new Date(job.expiresAt).toLocaleString()}`
    : `2560px · JPEG 85 · 嘗試 ${job.attempts}`;
  wrapper.append(head, detail);
  if (job.error) wrapper.append(Object.assign(document.createElement('span'), {
    className: 'job-error', textContent: job.error,
  }));
  const actions = document.createElement('div');
  actions.className = 'job-actions';
  if (job.downloadUrl) {
    const share = Object.assign(document.createElement('button'), {
      type: 'button', className: 'primary-job-action', textContent: '分享／存到照片',
    });
    share.addEventListener('click', async () => {
      share.disabled = true;
      statusText(elements.iphoneExportStatus, '正在準備含 EXIF 的 JPEG…');
      try {
        const result = await shareIphoneExport(job, {
          fallback: (url) => downloadIphoneExport(url),
        });
        statusText(elements.iphoneExportStatus, result === 'shared'
          ? '請在分享表選「儲存影像」，完成後可在 Photos 向上滑查看 EXIF'
          : '此瀏覽器不支援直接分享，已改用下載；請從「檔案」分享並選「儲存影像」');
      } catch (error) {
        if (error.name !== 'AbortError') statusText(elements.iphoneExportStatus, error.message, { warn: true });
      } finally {
        share.disabled = false;
      }
    });
    actions.append(
      share,
      Object.assign(document.createElement('a'), {
        href: job.downloadUrl, download: '', textContent: '只下載檔案',
      }),
      Object.assign(document.createElement('a'), { href: job.manifestUrl, textContent: '技術紀錄' }),
    );
  }
  if (['failed', 'cleaned', 'canceled'].includes(job.status)) {
    const retry = Object.assign(document.createElement('button'), { type: 'button', textContent: '重新匯出' });
    retry.addEventListener('click', () => updateIphoneExportJob(job.id, 'retry'));
    actions.append(retry);
  }
  if (job.status === 'queued') {
    const cancel = Object.assign(document.createElement('button'), { type: 'button', textContent: '取消' });
    cancel.addEventListener('click', () => updateIphoneExportJob(job.id, 'cancel'));
    actions.append(cancel);
  }
  if (actions.childElementCount) wrapper.append(actions);
  return wrapper;
}

async function loadIphoneExportJobs() {
  clearTimeout(iphoneExportPollTimer);
  const photo = visiblePhotos[selectedIndex];
  if (!photo || photo.mediaType === 'video' || !elements.viewer.open) return;
  try {
    const { jobs } = await requestJson('/api/iphone-exports?limit=50');
    if (visiblePhotos[selectedIndex]?.id !== photo.id) return;
    const matching = jobs.filter((job) => job.mediaId === photo.id).slice(0, 5);
    elements.iphoneExportJobs.replaceChildren(...matching.map(iphoneExportJobCard));
    if (matching.some((job) => ['queued', 'running'].includes(job.status))) {
      iphoneExportPollTimer = setTimeout(loadIphoneExportJobs, 1500);
    }
  } catch (error) { statusText(elements.iphoneExportStatus, error.message, { warn: true }); }
}

async function queueIphoneExport() {
  const photo = visiblePhotos[selectedIndex];
  if (!photo || photo.mediaType === 'video') return;
  if (photo.mediaType === 'raw' && (!currentRecipe || !recipesEqual(draftRecipe(), currentRecipe))) return;
  elements.queueIphoneExport.disabled = true;
  statusText(elements.iphoneExportStatus, '建立 iPhone 匯出工作中…');
  try {
    const { job } = await requestJson('/api/iphone-exports', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mediaId: photo.id }),
    });
    statusText(elements.iphoneExportStatus, job.status === 'completed'
      ? '相同成品已存在，未覆寫檔案；再次存入 Photos 會由 iPhone 新增另一張照片'
      : '');
    await loadIphoneExportJobs();
  } catch (error) { statusText(elements.iphoneExportStatus, error.message, { warn: true }); }
  finally {
    if (visiblePhotos[selectedIndex]?.id === photo.id) {
      elements.queueIphoneExport.disabled = photo.mediaType === 'raw'
        && (!currentCameraSupported || !recipesEqual(draftRecipe(), currentRecipe));
    }
  }
}

async function updateIphoneExportJob(id, action) {
  try { await requestJson(`/api/iphone-exports/${id}/${action}`, { method: 'POST' }); }
  catch (error) { statusText(elements.iphoneExportStatus, error.message, { warn: true }); }
  loadIphoneExportJobs();
}

function videoExportJobCard(job) {
  const wrapper = document.createElement('article');
  wrapper.className = 'export-job';
  const head = document.createElement('div');
  head.className = 'export-job-head';
  const name = document.createElement('strong');
  name.textContent = job.mode === 'mobile' ? '1080p 手機版' : '原始 MP4 複本';
  const state = document.createElement('span');
  state.className = 'job-state';
  state.textContent = job.status === 'cleaned' ? '已清理，可重新匯出' : (JOB_STATUS_LABELS[job.status] ?? job.status);
  head.append(name, state);
  wrapper.append(head);
  const detail = document.createElement('span');
  detail.className = 'job-detail';
  detail.textContent = job.status === 'completed'
    ? `${formatBytes(job.outputBytes)} · ${job.expiresAt ? `保存至 ${new Date(job.expiresAt).toLocaleString()}` : ''}`
    : `嘗試 ${job.attempts}`;
  wrapper.append(detail);
  if (job.error) wrapper.append(Object.assign(document.createElement('span'), { className: 'job-error', textContent: job.error }));
  const actions = document.createElement('div');
  actions.className = 'job-actions';
  if (job.downloadUrl) {
    const download = Object.assign(document.createElement('a'), { href: job.downloadUrl, textContent: '下載 MP4' });
    const manifest = Object.assign(document.createElement('a'), { href: job.manifestUrl, textContent: 'manifest' });
    actions.append(download, manifest);
  }
  if (['failed', 'cleaned'].includes(job.status)) {
    const retry = Object.assign(document.createElement('button'), { type: 'button', textContent: '重新匯出' });
    retry.addEventListener('click', () => updateVideoExportJob(job.id, 'retry'));
    actions.append(retry);
  }
  if (job.status === 'queued') {
    const cancel = Object.assign(document.createElement('button'), { type: 'button', textContent: '取消' });
    cancel.addEventListener('click', () => updateVideoExportJob(job.id, 'cancel'));
    actions.append(cancel);
  }
  if (actions.childElementCount) wrapper.append(actions);
  return wrapper;
}

async function loadVideoExportJobs() {
  clearTimeout(videoExportPollTimer);
  const photo = visiblePhotos[selectedIndex];
  if (!photo || photo.mediaType !== 'video' || !elements.viewer.open) return;
  try {
    const { jobs } = await requestJson('/api/video-exports?limit=50');
    if (visiblePhotos[selectedIndex]?.id !== photo.id) return;
    const matching = jobs.filter((job) => job.mediaId === photo.id).slice(0, 5);
    elements.videoExportJobs.replaceChildren(...matching.map(videoExportJobCard));
    if (matching.some((job) => ['queued', 'running'].includes(job.status))) {
      videoExportPollTimer = setTimeout(loadVideoExportJobs, 1500);
    }
  } catch (error) { statusText(elements.videoExportStatus, error.message, { warn: true }); }
}

async function queueVideoExport(mode) {
  const photo = visiblePhotos[selectedIndex];
  if (!photo || photo.mediaType !== 'video') return;
  elements.exportVideoOriginal.disabled = true;
  elements.exportVideoMobile.disabled = true;
  statusText(elements.videoExportStatus, '建立影片工作中…');
  try {
    await requestJson('/api/video-exports', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mediaId: photo.id, mode }),
    });
    statusText(elements.videoExportStatus, '');
    await loadVideoExportJobs();
  } catch (error) { statusText(elements.videoExportStatus, error.message, { warn: true }); }
  finally {
    elements.exportVideoOriginal.disabled = false;
    elements.exportVideoMobile.disabled = false;
  }
}

async function updateVideoExportJob(id, action) {
  try { await requestJson(`/api/video-exports/${id}/${action}`, { method: 'POST' }); }
  catch (error) { statusText(elements.videoExportStatus, error.message, { warn: true }); }
  loadVideoExportJobs();
}

// Where the gallery was when the viewer opened, to come back to it.
let viewerReturnScroll = null;
function openViewer(id) {
  selectedIndex = visiblePhotos.findIndex((photo) => photo.id === id);
  if (selectedIndex < 0) return;
  if (!elements.viewer.open) viewerReturnScroll = window.scrollY;
  if (!elements.viewer.open) elements.viewer.showModal();
  setEditorOpen(false);
  setEditorPanel('edit');
  saveNavigation(id);
  showSelected();
}

async function moveViewer(offset) {
  if (!visiblePhotos.length) return;
  if (viewerNavigationLoading) return;
  const direction = Math.sign(offset);
  if (!direction) return;
  const state = viewerNavigationState(selectedIndex, visiblePhotos.length, total);
  if ((direction < 0 && !state.canPrevious) || (direction > 0 && !state.canNext)) return;
  if (!(await resolveUnsaved())) return;
  rememberPreviousRecipe();
  const targetIndex = selectedIndex + direction;
  if (targetIndex >= visiblePhotos.length) {
    if (!hasMore) {
      updateViewerNavigation();
      return;
    }
    viewerNavigationLoading = true;
    updateViewerNavigation();
    await loadPage({ quiet: true });
    viewerNavigationLoading = false;
    if (targetIndex >= visiblePhotos.length) {
      updateViewerNavigation();
      return;
    }
  }
  selectedIndex = targetIndex;
  saveNavigation(visiblePhotos[selectedIndex]?.id);
  showSelected();
}

function scheduleScanPoll(scan) {
  clearTimeout(scanPollTimer);
  if (!scan?.running) return;
  scanPollTimer = setTimeout(() => loadPage({ reset: true, quiet: true }), 1600);
}

// Every library filter as query parameters. The list, the facet counts and the
// folder counts all send the same set, so the server intersects them the same way.
function libraryQuery({ folder = true, slices = true, picks = false } = {}) {
  // The auto-pick view lists exactly the recommended photos.
  if (picks && autoPickView) {
    const query = new URLSearchParams();
    for (const id of autoPickView.ids) query.append('ids', id);
    return query;
  }
  const query = new URLSearchParams({
    q: elements.filter.value.trim(),
    workflow: elements.workflowFilter.value,
    folder: folder && !checkedFolders.length ? selectedFolder : '',
    subfolders: elements.includeSubfolders.checked ? '1' : '',
    format: elements.formatFilter.value,
    camera: elements.cameraFilter.value,
    focal: elements.focalFilter.value,
    flag: elements.flagFilter.value,
    minRating: elements.ratingFilter.value,
    color: elements.colorFilter.value,
    editState: elements.editStateFilter.value,
    sort: elements.librarySort?.value ?? '',
  });
  if (folder) for (const item of checkedFolders) query.append('folders', item);
  if (slices && !checkedFolders.length) for (const slice of selectedSlices()) query.append('range', `${slice.start}~${slice.end}`);
  return query;
}

// ---------------------------------------------------------------------------
// Smart collections: saved filter conditions (shared by all devices). Applying
// one searches every folder; photos that match later show up on their own.
// ---------------------------------------------------------------------------

function smartFilterElements() {
  return {
    workflow: elements.workflowFilter, format: elements.formatFilter, camera: elements.cameraFilter,
    focal: elements.focalFilter, editState: elements.editStateFilter, flag: elements.flagFilter,
    rating: elements.ratingFilter, color: elements.colorFilter, query: elements.filter,
  };
}

function currentSmartFilters() {
  const controls = smartFilterElements();
  return Object.fromEntries(SMART_FILTER_FIELDS.map((field) => [field, controls[field].value.trim()]));
}

function smartFiltersEqual(left, right) {
  return SMART_FILTER_FIELDS.every((field) => (left?.[field] ?? '') === (right?.[field] ?? ''));
}

// Plain-language summary of a filter set, for the save dialog and tooltips.
function describeSmartFilters(filters) {
  const controls = smartFilterElements();
  const parts = [];
  for (const field of SMART_FILTER_FIELDS) {
    const value = filters[field];
    if (!value) continue;
    if (field === 'query') {
      parts.push(`搜尋「${value}」`);
      continue;
    }
    const option = [...controls[field].options].find((item) => item.value === value);
    parts.push((option?.textContent ?? value).replace(/ \(\d[\d,]*\)$/u, ''));
  }
  return parts.join(' · ');
}

function syncSmartCollectionSelect() {
  const select = elements.smartCollectionSelect;
  const filters = currentSmartFilters();
  const match = smartCollections.find((collection) => smartFiltersEqual(collection.filters, filters));
  select.value = match?.id ?? '';
  elements.deleteSmartCollection.disabled = !match || !navigator.onLine;
  elements.saveSmartCollection.disabled = !navigator.onLine || Boolean(match)
    || SMART_FILTER_FIELDS.every((field) => !filters[field]);
}

function renderSmartCollections() {
  const select = elements.smartCollectionSelect;
  select.replaceChildren(
    new Option(smartCollections.length ? '（未使用）' : '（尚無智慧相簿）', ''),
    ...smartCollections.map((collection) => {
      const option = new Option(collection.name, collection.id);
      option.title = describeSmartFilters(collection.filters);
      return option;
    }),
  );
  syncSmartCollectionSelect();
}

async function loadSmartCollections() {
  try {
    ({ collections: smartCollections } = await requestJson('/api/smart-collections'));
    storeJson('lr-film-smart-collections', smartCollections);
  } catch {
    // Offline: keep the last list this device saw.
    const cached = readStoredJson('lr-film-smart-collections', []);
    smartCollections = Array.isArray(cached) ? cached : [];
  }
  renderSmartCollections();
}

async function applySmartCollection(collection, { keepFolder = false } = {}) {
  const controls = smartFilterElements();
  for (const field of SMART_FILTER_FIELDS) {
    const control = controls[field];
    const value = collection.filters[field] ?? '';
    // A camera or lens range may not be in the current scope's options yet.
    if (control.tagName === 'SELECT' && value && ![...control.options].some((option) => option.value === value)) {
      control.append(new Option(value, value));
    }
    control.value = value;
  }
  if (!keepFolder) {
    selectedFolder = '';
    checkedFolders = [];
  }
  renderFolderOptions();
  await loadTimeSlices();
  if (!keepFolder) setSelectedSlices([]);
  saveNavigation(null);
  syncSmartCollectionSelect();
  await loadPage({ reset: true });
  scheduleScopeCounts();
}

async function saveSmartCollectionFromFilters() {
  const filters = currentSmartFilters();
  if (SMART_FILTER_FIELDS.every((field) => !filters[field])) return;
  const dialog = elements.smartCollectionDialog;
  elements.smartCollectionDetail.textContent = `條件：${describeSmartFilters(filters)}`;
  elements.smartCollectionName.value = '';
  dialog.returnValue = '';
  dialog.showModal();
  const confirmed = await new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'save'), { once: true });
  });
  if (!confirmed) return;
  try {
    const { collection } = await requestJson('/api/smart-collections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: elements.smartCollectionName.value, filters }),
    });
    await loadSmartCollections();
    showToast(`已存成智慧相簿「${collection.name}」`);
  } catch (error) {
    setNotice(`無法儲存智慧相簿：${error.message}`);
  }
}

async function deleteSelectedSmartCollection() {
  const collection = smartCollections.find((item) => item.id === elements.smartCollectionSelect.value);
  if (!collection) return;
  if (!window.confirm(`刪除智慧相簿「${collection.name}」？\n\n只刪除這組篩選條件，照片不受影響。`)) return;
  try {
    await requestJson(`/api/smart-collections/${collection.id}`, { method: 'DELETE' });
    await loadSmartCollections();
    showToast(`已刪除智慧相簿「${collection.name}」`);
  } catch (error) {
    setNotice(`無法刪除智慧相簿：${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// Auto-pick: the Mac analyses photos in the background (focus, exposure, body
// pose framing); this ranks one folder live as the sliders move and can show
// the top 20–60 in the gallery. Nothing is flagged without a confirmation.
// ---------------------------------------------------------------------------
const AUTO_PICK_SETTINGS_KEY = 'lr-film-auto-pick-settings';

function autoPickWeightInputs() {
  return [...elements.autoPickDialog.querySelectorAll('[data-weight]')];
}

// Sliders that are not component weights; the rest are focus/exposure/composition.
const AUTO_PICK_EXTRA_SLIDERS = Object.freeze({
  burst: DEFAULT_BURST_STRENGTH, guarantee: DEFAULT_SEGMENT_GUARANTEE, segmentBonus: DEFAULT_SEGMENT_BONUS,
});

function readAutoPickControls() {
  const weights = {};
  const extra = { ...AUTO_PICK_EXTRA_SLIDERS };
  for (const input of autoPickWeightInputs()) {
    if (input.dataset.weight in extra) extra[input.dataset.weight] = Number(input.value);
    else weights[input.dataset.weight] = Number(input.value);
  }
  return {
    count: Number(elements.autoPickCount.value), closeUp: elements.autoPickCloseup.checked,
    eyesOnly: elements.autoPickEyesOnly.checked, weights, ...extra,
  };
}

function writeAutoPickControls(settings = {}) {
  const weights = { ...DEFAULT_AUTO_PICK_WEIGHTS, ...(settings.weights ?? {}) };
  for (const input of autoPickWeightInputs()) {
    const key = input.dataset.weight;
    input.value = String(key in AUTO_PICK_EXTRA_SLIDERS ? settings[key] ?? AUTO_PICK_EXTRA_SLIDERS[key] : weights[key]);
  }
  elements.autoPickCount.value = String(settings.count ?? 30);
  elements.autoPickCloseup.checked = Boolean(settings.closeUp);
  elements.autoPickEyesOnly.checked = Boolean(settings.eyesOnly);
  updateAutoPickOutputs();
}

function updateAutoPickOutputs() {
  elements.autoPickCountValue.textContent = `${elements.autoPickCount.value} 張`;
  for (const input of autoPickWeightInputs()) {
    elements.autoPickDialog.querySelector(`[data-weight-value="${input.dataset.weight}"]`).textContent = input.value;
  }
}

function autoPickScopeQuery() {
  const query = new URLSearchParams();
  if (checkedFolders.length) for (const folder of checkedFolders) query.append('folders', folder);
  else query.set('folder', selectedFolder);
  if (elements.includeSubfolders.checked) query.set('subfolders', '1');
  return query;
}

function autoPickDetail(item) {
  const parts = [
    `對焦 ${Math.round(item.components.focus ?? 0)}`,
    `曝光 ${Math.round(item.components.exposure ?? 0)}`,
    item.components.composition === null ? '構圖 —（無人物）' : `構圖 ${Math.round(item.components.composition)}`,
    item.components.faceFront === null || item.components.faceFront === undefined
      ? '正臉 —' : `正臉 ${Math.round(item.components.faceFront)}`,
    item.components.eyeContact === null || item.components.eyeContact === undefined
      ? (item.analysis?.faces?.length ? '眼神 —（補算中）' : '眼神 —（無臉）')
      : `眼神 ${Math.round(item.components.eyeContact)}`,
    SHOT_LABELS[item.framing.shot],
  ];
  if (item.framing.cuts.length) parts.push(`切到${item.framing.cuts.join('、')}`);
  if (item.burst) parts.push(`連拍 ${item.burst.rank + 1}/${item.burst.size}`);
  if (item.segment && autoPickSegmentList().length > 1) {
    parts.push(`第 ${item.segment.index + 1} 段第 ${item.segment.rank + 1} 名${item.segment.bonus ? ` +${Math.round(item.segment.bonus * 10) / 10}` : ''}`);
  }
  return `${item.name}：${Math.round(item.score)} 分（${parts.join(' · ')}）`;
}

// Segments depend only on time and colour, not on the sliders: once per data.
function autoPickSegmentList() {
  if (!autoPickData) return [];
  autoPickData.segments ??= autoPickSegments(autoPickData.items);
  return autoPickData.segments;
}

function rankedAutoPicks() {
  if (!autoPickData) return [];
  const settings = readAutoPickControls();
  let ranked = rankAutoPick(autoPickData.items, {
    weights: settings.weights, closeUp: settings.closeUp, burstStrength: settings.burst, bursts: autoPickData.bursts,
  });
  // A hard filter, not a weight: only photos whose eyes are on the lens.
  if (settings.eyesOnly) ranked = ranked.filter((item) => (item.components.eyeContact ?? -1) >= EYE_CONTACT_PASS);
  const segments = autoPickSegmentList();
  return segments.length > 1 ? applySegments(ranked, segments, { bonus: settings.segmentBonus }) : ranked;
}

/** The recommended photos for the current sliders, best first. */
function autoPickSelection() {
  const settings = readAutoPickControls();
  return selectAutoPicks(rankedAutoPicks(), settings.count, autoPickSegmentList(), { guarantee: settings.guarantee });
}

// Dominant colour of a histogram (12 hue bins + dark/mid/light) as CSS.
function histogramSwatch(histogram) {
  if (!histogram) return null;
  let hueBest = -1;
  for (let index = 0; index < 12; index += 1) if (hueBest < 0 || histogram[index] > histogram[hueBest]) hueBest = index;
  const hueShare = histogram.slice(0, 12).reduce((sum, value) => sum + value, 0);
  if (hueShare >= 0.25) return `hsl(${hueBest * 30 + 15} 55% 50%)`;
  const neutral = histogram.slice(12).indexOf(Math.max(...histogram.slice(12)));
  return ['#2b2b2b', '#8a8a8a', '#e2e2e2'][neutral];
}

const timeLabel = (iso) => (iso ? new Date(iso).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }) : '—');

function renderAutoPickSegments(top) {
  const segments = autoPickSegmentList();
  const container = elements.autoPickSegments;
  if (segments.length < 2) {
    container.hidden = !autoPickData?.items.length;
    container.textContent = autoPickData?.items.length ? '只有一個時段／場景，不分段。' : '';
    return;
  }
  container.hidden = false;
  const picked = new Map();
  for (const item of top) picked.set(item.segment?.index, (picked.get(item.segment?.index) ?? 0) + 1);
  const total = segments.reduce((sum, segment) => sum + segment.ids.length, 0);
  container.replaceChildren(
    Object.assign(document.createElement('span'), { className: 'auto-pick-segments-title', textContent: `分成 ${segments.length} 段（依時間間隔與背景／服裝顏色）` }),
    ...segments.map((segment) => {
      const chip = document.createElement('span');
      chip.className = 'auto-pick-segment';
      for (const [histogram, label] of [[segment.outfit, '服裝'], [segment.scene, '背景']]) {
        const color = histogramSwatch(histogram);
        if (!color) continue;
        chip.append(Object.assign(document.createElement('i'), { title: `${label}主色`, style: `background:${color}` }));
      }
      const share = Math.round((segment.ids.length / total) * 100);
      chip.append(`${segment.index + 1}. ${timeLabel(segment.start)}–${timeLabel(segment.end)} · ${segment.ids.length} 張（${share}%）· 選 ${picked.get(segment.index) ?? 0}`);
      return chip;
    }),
  );
}

function renderAutoPick() {
  updateAutoPickOutputs();
  const data = autoPickData;
  if (!data) return;
  const status = data.status ?? {};
  elements.autoPickBackground.checked = status.enabled !== false;
  const pending = data.captures - data.analyzed - data.failed;
  let progress = `已分析 ${data.analyzed.toLocaleString()} / ${data.captures.toLocaleString()} 張`;
  if (data.failed) progress += `（${data.failed} 張無法分析）`;
  if (pending > 0) {
    progress += status.enabled === false
      ? '。背景分析已關閉，勾選下方選項後開始。'
      : status.running ? '。這個資料夾優先分析中，結果會自動更新。' : '。等待 Mac 空閒（匯出、掃描或相似分析進行中時會暫停）。';
  } else {
    progress += '，全部完成。';
  }
  if (data.truncated) progress += ' 資料夾超過 10,000 張，只計前 10,000 張。';
  const colorPending = data.items.filter((item) => !item.analysis?.color).length;
  if (colorPending) progress += ` 背景／服裝顏色尚有 ${colorPending.toLocaleString()} 張待補，分段暫時多依時間。`;
  const eyesPending = data.items.filter((item) => item.analysis?.faces?.length && !(item.analysis?.eyes?.v >= EYE_CONTACT_VERSION)).length;
  if (eyesPending) progress += ` 眼神尚有 ${eyesPending.toLocaleString()} 張待補算，補完前這些照片不計眼神${elements.autoPickEyesOnly.checked ? '，也不會列入「只推薦看鏡頭的」' : ''}。`;
  elements.autoPickProgress.textContent = progress;
  const top = autoPickSelection();
  renderAutoPickSegments(top);
  elements.autoPickResults.replaceChildren(...top.map((item) => {
    const thumb = document.createElement('span');
    thumb.className = 'auto-pick-thumb';
    thumb.title = autoPickDetail(item);
    const image = Object.assign(document.createElement('img'), { loading: 'lazy', decoding: 'async', alt: item.name, src: previewUrl(item.mediaId, 320) });
    thumb.append(image, Object.assign(document.createElement('span'), { textContent: `${Math.round(item.score)} · ${SHOT_LABELS[item.framing.shot]}` }));
    return thumb;
  }));
  elements.autoPickShow.disabled = top.length === 0;
  elements.autoPickShow.textContent = top.length ? `檢視 ${top.length} 張推薦` : '檢視推薦';
}

async function refreshAutoPick() {
  try {
    autoPickData = await requestJson(`/api/auto-pick?${autoPickScopeQuery()}`);
  } catch (error) {
    elements.autoPickProgress.textContent = `無法讀取分析結果：${error.message}`;
    return;
  }
  renderAutoPick();
  clearTimeout(autoPickPollTimer);
  const pending = autoPickData.captures - autoPickData.analyzed - autoPickData.failed
    + autoPickData.items.filter((item) => !item.analysis?.color || (item.analysis?.faces?.length && !(item.analysis?.eyes?.v >= EYE_CONTACT_VERSION))).length;
  if (pending > 0 && elements.autoPickDialog.open) autoPickPollTimer = setTimeout(refreshAutoPick, 5000);
}

function openAutoPick() {
  if (!(selectedFolder || checkedFolders.length)) return;
  writeAutoPickControls(readStoredJson(AUTO_PICK_SETTINGS_KEY, {}));
  elements.autoPickScope.textContent = `範圍：${folderScopeName() || selectedFolder}${elements.includeSubfolders.checked ? '（含子資料夾）' : ''}`;
  elements.autoPickProgress.textContent = '讀取分析結果…';
  elements.autoPickResults.replaceChildren();
  autoPickData = null;
  elements.autoPickShow.disabled = true;
  elements.autoPickDialog.returnValue = '';
  elements.autoPickDialog.showModal();
  refreshAutoPick();
}

function saveAutoPickSettings() {
  storeJson(AUTO_PICK_SETTINGS_KEY, readAutoPickControls());
}

const AUTO_PICK_SORT_KEY = 'lr-film-auto-pick-sort';
const autoPickTime = (photo) => Date.parse(photo.capturedAt ?? '') || 0;

// The picks view's order: by score (default), shooting time, segment (each
// segment best first, segments in time order) or focal length (wide first).
const AUTO_PICK_SORTS = Object.freeze({
  score: (left, right, view) => view.order.get(left.id) - view.order.get(right.id),
  time: (left, right) => autoPickTime(left) - autoPickTime(right) || String(left.name).localeCompare(String(right.name)),
  segment: (left, right, view) => (view.segments.get(left.id)?.index ?? 0) - (view.segments.get(right.id)?.index ?? 0)
    || view.order.get(left.id) - view.order.get(right.id),
  focal: (left, right, view) => (left.focalLength35mm ?? left.focalLength ?? 1e6) - (right.focalLength35mm ?? right.focalLength ?? 1e6)
    || view.order.get(left.id) - view.order.get(right.id),
});

function orderAutoPickPhotos(list) {
  if (!autoPickView) return list;
  const view = autoPickView;
  view.order ??= new Map(view.ids.map((id, index) => [id, index]));
  view.segments ??= new Map();
  const compare = AUTO_PICK_SORTS[view.sort] ?? AUTO_PICK_SORTS.score;
  const known = list.filter((photo) => view.order.has(photo.id));
  const others = list.filter((photo) => !view.order.has(photo.id));
  return [...known.sort((left, right) => compare(left, right, view)), ...others];
}

function changeAutoPickSort() {
  if (!autoPickView) return;
  autoPickView.sort = elements.autoPickSort.value;
  try { localStorage.setItem(AUTO_PICK_SORT_KEY, autoPickView.sort); } catch { /* per-device convenience only */ }
  photos = orderAutoPickPhotos(photos);
  render();
}

function renderAutoPickBanner() {
  elements.autoPickBanner.hidden = !autoPickView;
  if (autoPickView) elements.autoPickBannerText.textContent = autoPickView.label;
}

async function showAutoPicksInGallery() {
  const top = autoPickSelection();
  if (!top.length) return;
  let sort = 'score';
  try { sort = localStorage.getItem(AUTO_PICK_SORT_KEY) || 'score'; } catch { /* default order */ }
  if (!(sort in AUTO_PICK_SORTS)) sort = 'score';
  elements.autoPickSort.value = sort;
  elements.autoPickSort.querySelector('[value="segment"]').hidden = autoPickSegmentList().length < 2;
  if (sort === 'segment' && autoPickSegmentList().length < 2) elements.autoPickSort.value = sort = 'score';
  autoPickView = {
    sort,
    segments: new Map(top.map((item) => [item.mediaId, item.segment])),
    ids: top.map((item) => item.mediaId),
    scores: new Map(top.map((item) => [item.mediaId, { score: item.score, detail: autoPickDetail(item) }])),
    label: `自動精選 ${top.length} 張 · ${folderScopeName() || selectedFolder}（多選可加星、分享到相簿）`,
    // Where the gallery was, so 結束 can bring you back to it.
    returnScroll: autoPickView?.returnScroll ?? window.scrollY,
  };
  renderAutoPickBanner();
  await loadPage({ reset: true });
  // Start at the first recommendation, just under the sticky bars.
  elements.gallery.scrollIntoView({ block: 'start' });
}

async function leaveAutoPickView({ reload = false } = {}) {
  if (!autoPickView) return;
  const { returnScroll } = autoPickView;
  autoPickView = null;
  renderAutoPickBanner();
  if (!reload) return;
  await loadPage({ reset: true });
  // Pages load as the grid scrolls: fetch enough of them to reach the old spot.
  for (let pages = 0; pages < 10 && hasMore && document.documentElement.scrollHeight < returnScroll + window.innerHeight; pages += 1) {
    await loadPage();
  }
  window.scrollTo(0, returnScroll);
}

async function markAutoPicksPicked() {
  if (!autoPickView) return;
  const list = photos.filter((photo) => autoPickView.scores.has(photo.id));
  const already = list.filter((photo) => photo.marker?.flag === 'pick').length;
  // A photo you rejected by hand stays rejected; only unflagged ones change.
  const rejected = list.filter((photo) => photo.marker?.flag === 'reject').length;
  const targets = list.filter((photo) => !['pick', 'reject'].includes(photo.marker?.flag));
  const notes = [already && `另有 ${already} 張已是精選`, rejected && `略過 ${rejected} 張已淘汰`].filter(Boolean).join('、');
  if (!targets.length) {
    showToast(notes ? `沒有要改的照片（${notes}）` : '這些照片都已經是精選');
    return;
  }
  if (!window.confirm(`把 ${targets.length} 張標為精選？${notes ? `\n（${notes}）` : ''}\n\n完成後可按「復原」整批改回；星等不受影響。`)) return;
  await applyMarkerBatch(targets, [['flag', 'pick']], `已把 ${targets.length} 張標為精選${rejected ? `，略過 ${rejected} 張已淘汰` : ''}`);
}

// Refresh the counts beside filters and folders after the scope changed.
function scheduleScopeCounts() {
  clearTimeout(scopeCountsTimer);
  scopeCountsTimer = setTimeout(() => {
    loadFolders({ slices: false });
    loadFacets();
  }, 200);
}

async function requestPage({ reset = false, quiet = false } = {}) {
  // Every reset starts a new scope; responses from an older scope (a slower
  // earlier filter, or a load-more begun before it) are dropped unseen.
  const generation = reset ? ++pageGeneration : pageGeneration;
  const stale = () => generation !== pageGeneration;
  if (!quiet) elements.loadMore.disabled = true;
  const offset = reset ? 0 : photos.length;
  const query = libraryQuery({ picks: true });
  query.set('offset', String(offset));
  query.set('limit', String(PAGE_SIZE));
  try {
    const page = await requestJson(`/api/photos?${query}`);
    if (stale()) return;
    const pendingMarkers = await allOutbox().catch(() => []);
    if (stale()) return;
    for (const operation of pendingMarkers) {
      const photo = page.photos.find((item) => item.id === operation.mediaId);
      if (photo) photo.marker = { ...(photo.marker ?? defaultMarker(photo.id)), [operation.field]: operation.value };
    }
    photos = orderAutoPickPhotos(reset ? page.photos : [...photos, ...page.photos]);
    if (reset) {
      const previousSelectionKey = similaritySelectionKey(selectedMediaIds);
      const available = new Set(page.photos.map((photo) => photo.id));
      for (const mediaId of selectedMediaIds) {
        if (!available.has(mediaId)) selectedMediaIds.delete(mediaId);
      }
      if (previousSelectionKey !== similaritySelectionKey(selectedMediaIds)) resetSimilarityReview();
    }
    total = page.total;
    hasMore = page.hasMore;
    editCounts = page.editCounts ?? editCounts;
    libraryTotal = total;
    render();
    if (!page.scan?.running && page.scan?.generation !== foldersGeneration) {
      foldersGeneration = page.scan?.generation ?? 'initial';
      loadFolders();
      loadFacets();
    } else if (reset) {
      scheduleScopeCounts();
    }

    const online = page.source?.online;
    statusText(elements.status, online ? '' : 'NAS 離線', { warn: !online });
    const metadataProgress = page.scan?.metadataPending
      ? ` · 拍攝時間 ${page.scan.metadataIndexed.toLocaleString()} / ${page.scan.count.toLocaleString()}`
      : '';
    libraryTotal = total;
    elements.summary.classList.toggle('indexing', Boolean(metadataProgress));
    elements.summary.textContent = `${photos.length.toLocaleString()} / ${total.toLocaleString()} 個媒體檔案 · RAW 已編 ${editCounts.edited.toLocaleString()}／未編 ${editCounts.unedited.toLocaleString()}${metadataProgress}`;

    if (!online) {
      setNotice(`NAS 目前離線；保留並顯示既有索引。${page.source?.error ? ` ${page.source.error}` : ''}`);
    } else if (page.scan?.running) {
      setNotice();
    } else if (page.scan?.removalHold) {
      setNotice(page.scan.error, { label: '確認來源無誤並更新索引', run: () => confirmHeldRemovals(page.scan) });
    } else if (page.scan?.error) {
      setNotice(`索引暫停：${page.scan.error}`);
    } else {
      setNotice();
    }
    scheduleScanPoll(page.scan);
  } catch (error) {
    if (stale()) return;
    statusText(elements.status, '服務錯誤', { warn: true });
    setNotice(error.message);
  } finally {
    if (!stale()) {
      elements.loadMore.disabled = false;
      // Re-arm so a still-visible sentinel triggers the next page as well.
      loadMoreObserver?.unobserve(elements.loadMore);
      loadMoreObserver?.observe(elements.loadMore);
      elements.refresh.disabled = false;
    }
  }
}

function loadPage(options = {}) {
  if (!options.reset && paginationPromise) return paginationPromise;
  const request = requestPage(options);
  if (options.reset) return request;
  const tracked = request.finally(() => {
    if (paginationPromise === tracked) paginationPromise = null;
  });
  paginationPromise = tracked;
  return tracked;
}

async function refresh() {
  elements.refresh.disabled = true;
  statusText(elements.status, '掃描中…', { warn: false });
  setNotice();
  try {
    await requestJson('/api/scan', { method: 'POST' });
    await loadPage({ reset: true });
  } catch (error) {
    elements.refresh.disabled = false;
    setNotice(error.message);
  }
}

async function loadOperationsStatus() {
  const warn = (text) => statusText(elements.operationsStatus, text, { warn: true });
  try {
    const health = await requestJson('/api/health');
    const lock = document.querySelector('#lock-app');
    if (lock) lock.hidden = health.access?.mode !== 'tailscale-serve' || health.access?.passwordGate === false;
    const backup = health.backup;
    if (!backup?.configured) return warn('AppData 異機備份尚未設定');
    const savedAt = backup.lastSuccessAt
      ? new Date(backup.lastSuccessAt).toLocaleString('zh-TW', { dateStyle: 'short', timeStyle: 'short' })
      : null;
    const lastGood = savedAt ? `（最近成功：${savedAt}）` : '';
    if (backup.state === 'healthy') return statusText(elements.operationsStatus, '');
    if (backup.state === 'failed') return warn(`AppData 備份失敗${lastGood}`);
    if (backup.state === 'stale') return warn(`AppData 備份已逾 ${backup.maximumAgeHours} 小時${lastGood}`);
    return warn('AppData 備份尚無成功紀錄');
  } catch {
    return warn('無法讀取備份狀態');
  }
}

elements.refresh.addEventListener('click', refresh);
document.querySelector('#lock-app')?.addEventListener('click', async () => {
  await fetch('/logout', { method: 'POST' }).catch(() => {});
  window.location.replace('/');
});

// 操作說明 (small on-screen hints): switched in 設定 → 顯示與操作.
function applyHints(show) {
  document.body.classList.toggle('show-hints', show);
}
applyHints(readStoredJson('lr-film-show-hints', false) === true);
elements.loadMore.addEventListener('click', () => loadPage());
elements.downloadManifest.addEventListener('click', downloadFolderManifest);
elements.createPortabilityPackage.addEventListener('click', createPortabilityPackage);
function toggleSelectionMode() {
  selectionMode = !selectionMode;
  selectionAnchor = null;
  if (!selectionMode) selectedMediaIds.clear();
  if (!selectionMode) elements.locationPanel.hidden = true;
  if (!selectionMode) elements.timePanel.hidden = true;
  if (!selectionMode) closeIphoneBatch();
  resetSimilarityReview();
  render();
}
elements.toggleSelection.addEventListener('click', toggleSelectionMode);
document.querySelector('#end-selection').addEventListener('click', toggleSelectionMode);
elements.analyzeSimilar.addEventListener('click', analyzeSimilarSelection);
elements.pauseSimilarReview.addEventListener('click', () => updateSimilarityJob('pause'));
elements.resumeSimilarReview.addEventListener('click', () => updateSimilarityJob('resume'));
elements.cancelSimilarReview.addEventListener('click', () => updateSimilarityJob('cancel'));
elements.closeSimilarReview.addEventListener('click', () => {
  resetSimilarityReview();
  updateSelectionToolbar();
});
elements.openLocation.addEventListener('click', openLocationPanel);
elements.openTimeCorrection.addEventListener('click', openTimePanel);
document.querySelector('#close-time').addEventListener('click', () => {
  elements.timePanel.hidden = true;
  timeReferenceOverride = null;
});
document.querySelector('#time-reference-frame')?.addEventListener('click', toggleTimeReferenceZoom);
document.querySelector('#viewer-time-correction')?.addEventListener('click', async () => {
  const photo = visiblePhotos[selectedIndex];
  if (!photo || photo.mediaType === 'video') return;
  closeViewerMore();
  if (!(await resolveUnsaved())) return;
  timeReferenceOverride = photo.id;
  elements.viewer.close();
  await openTimePanel();
  elements.timePanel.scrollIntoView({ block: 'start', behavior: 'smooth' });
});
elements.previewTime.addEventListener('click', previewTimeCorrection);
elements.applyTime.addEventListener('click', applyTimeCorrection);
for (const control of [elements.timePhone, elements.timeOffset, ...document.querySelectorAll('input[name="time-mode"], input[name="time-scope"]')]) {
  control.addEventListener('input', invalidateTimePlan);
  control.addEventListener('change', invalidateTimePlan);
}
elements.timeOffset.addEventListener('focus', () => { document.querySelector('input[name="time-mode"][value="offset"]').checked = true; });
elements.timePhone.addEventListener('focus', () => { document.querySelector('input[name="time-mode"][value="phone"]').checked = true; });
elements.shareBatchIphone.addEventListener('click', () => startIphoneBatch());
elements.saveIphoneBatch.addEventListener('click', saveIphoneBatch);
document.querySelector('#download-iphone-batch')?.addEventListener('click', downloadIphoneBatch);
elements.retryIphoneBatch.addEventListener('click', () => {
  if (iphoneBatch) startIphoneBatch(iphoneBatch.mediaIds);
});
document.querySelector('#close-iphone-batch').addEventListener('click', closeIphoneBatch);
document.querySelector('#close-location').addEventListener('click', () => {
  elements.locationPanel.hidden = true;
});
elements.applyLocation.addEventListener('click', applyBatchLocation);
elements.selectAll.addEventListener('click', () => {
  // Selects the already-loaded results of the current filter, in gallery order.
  for (const photo of photos) {
    if (selectedMediaIds.size >= SELECTION_LIMIT) break;
    selectedMediaIds.add(photo.id);
  }
  const capped = photos.some((photo) => !selectedMediaIds.has(photo.id));
  if (capped) setNotice(`一次最多選取 ${SELECTION_LIMIT} 項，已選前 ${selectedMediaIds.size} 項。`);
  else if (total > photos.length) setNotice(`已選目前載入的 ${photos.length} 項（共 ${total} 項；往下捲可載入更多）。`);
  resetSimilarityReview();
  render();
});
elements.clearSelection.addEventListener('click', () => {
  selectedMediaIds.clear();
  resetSimilarityReview();
  render();
});
elements.applyBatch.addEventListener('click', queueBatchMarkers);
elements.discardBatch.addEventListener('click', discardSelectedPhotos);
elements.discardPhoto.addEventListener('click', discardCurrentPhoto);
elements.filter.addEventListener('input', () => {
  clearTimeout(filterTimer);
  filterTimer = setTimeout(() => {
    saveNavigation();
    loadPage({ reset: true });
  }, 250);
});
elements.workflowFilter.addEventListener('change', () => {
  selectedFolder = '';
  checkedFolders = [];
  renderFolderOptions();
  loadTimeSlices();
  saveNavigation(null);
  loadPage({ reset: true });
  loadPortabilityJobs();
});
elements.includeSubfolders.addEventListener('change', async () => {
  storeJson('lr-film-include-subfolders', elements.includeSubfolders.checked);
  renderFolderOptions();
  await loadTimeSlices();
  saveNavigation(null);
  loadPage({ reset: true });
});
elements.formatFilter.addEventListener('change', () => {
  saveNavigation(null);
  loadPage({ reset: true });
});
elements.cameraFilter.addEventListener('change', () => {
  saveNavigation(null);
  loadPage({ reset: true });
});
elements.focalFilter.addEventListener('change', () => {
  saveNavigation(null);
  loadPage({ reset: true });
});
elements.editStateFilter.addEventListener('change', () => {
  saveNavigation(null);
  loadPage({ reset: true });
});
// The sort is a preference of this device, kept across visits.
try {
  const storedSort = localStorage.getItem('lr-film-library-sort') ?? '';
  if ([...elements.librarySort.options].some((option) => option.value === storedSort)) elements.librarySort.value = storedSort;
} catch { /* default order */ }
elements.librarySort.addEventListener('change', () => {
  try { localStorage.setItem('lr-film-library-sort', elements.librarySort.value); } catch { /* optional */ }
  saveNavigation(null);
  loadPage({ reset: true });
});
for (const filter of [elements.flagFilter, elements.ratingFilter, elements.colorFilter]) {
  filter.addEventListener('change', () => {
    saveNavigation(null);
    loadPage({ reset: true });
  });
}
elements.timeSliceInterval.addEventListener('change', async () => {
  await loadTimeSlices();
  saveNavigation(null);
  loadPage({ reset: true });
});
elements.timeSlice.addEventListener('click', (event) => {
  const chip = event.target.closest('button');
  if (!chip) return;
  if (chip.dataset.all) setSelectedSlices([]);
  else chip.setAttribute('aria-pressed', String(chip.getAttribute('aria-pressed') !== 'true'));
  setSelectedSlices(selectedSlices().map((slice) => slice.start));
  saveNavigation(null);
  loadPage({ reset: true });
});
for (const button of document.querySelectorAll('[data-marker-field]')) {
  button.addEventListener('click', () => queueMarkerChange(button.dataset.markerField, button.dataset.markerValue));
}
elements.confirmQuarantine.addEventListener('click', () => changeRejectReview('quarantine'));
elements.restoreReject.addEventListener('click', () => changeRejectReview('restore'));
elements.downloadXmp.addEventListener('click', downloadCurrentXmp);
window.addEventListener('online', () => {
  updateSyncStatus();
  updateSelectionToolbar();
  syncOutbox();
  syncNavigationCheckpoint(navigationState());
});
window.addEventListener('offline', () => {
  updateSyncStatus();
  updateSelectionToolbar();
  renderMarkerConflicts();
});
document.querySelector('#close-viewer').addEventListener('click', async () => {
  if (!(await resolveUnsaved())) return;
  rememberPreviousRecipe();
  if (cropMode) exitCropMode({ commit: false });
  clearTimeout(jobPollTimer);
  clearTimeout(videoExportPollTimer);
  elements.viewer.close();
});
window.addEventListener('beforeunload', (event) => {
  if (!hasUnsavedRecipe()) return;
  event.preventDefault();
  event.returnValue = '';
});
elements.toggleEditor.addEventListener('click', () => {
  setEditorOpen(!elements.viewer.classList.contains('show-editor'));
});
for (const button of document.querySelectorAll('[data-mobile-tool]')) {
  button.addEventListener('click', () => {
    setEditorPanel('edit');
    setMobileTool(button.dataset.mobileTool);
    // Phone shows one tool at a time; wider layouts keep every tool and jump to it.
    if (!phoneLayout()) scrollEditorToTool(button.dataset.mobileTool);
  });
}
setMobileTool(mobileTool);
elements.viewerStage.addEventListener('pointerdown', startComparePress);
elements.compareToggle.addEventListener('click', () => setCompare(!compareState));
elements.splitToggle.addEventListener('click', () => setSplit(!splitActive));
elements.histogramToggle.addEventListener('click', () => setHistogramOpen(!histogramOpen));
elements.clippingToggle.addEventListener('click', () => setClipping(!clippingOn));
elements.zoomReset.addEventListener('click', resetZoom);
elements.splitDivider.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  event.stopPropagation();
  elements.splitDivider.setPointerCapture(event.pointerId);
});
elements.splitDivider.addEventListener('pointermove', (event) => {
  if (!elements.splitDivider.hasPointerCapture(event.pointerId)) return;
  const stage = elements.viewerStage.getBoundingClientRect();
  splitPosition = Math.min(0.98, Math.max(0.02, (event.clientX - stage.left) / stage.width));
  applyCompare();
});
elements.viewerStage.addEventListener('pointerdown', stagePointerDown);
elements.viewerStage.addEventListener('pointermove', stagePointerMove);
for (const type of ['pointerup', 'pointercancel']) elements.viewerStage.addEventListener(type, stagePointerUp);
elements.viewerStage.addEventListener('dblclick', (event) => {
  if (!gestureTarget(event) || wbPicking || detailPicking) return;
  // Mobile browsers also fire dblclick after a double tap we already handled.
  if (performance.now() - touchZoomToggledAt < 600) return;
  toggleZoomAt(event.clientX, event.clientY);
});
elements.viewerStage.addEventListener('wheel', (event) => {
  if (cropMode || elements.viewerImage.hidden || event.target.closest('.detail-panel')) return;
  if (event.ctrlKey) {
    event.preventDefault();
    zoomAt(zoom.scale * Math.exp(-event.deltaY * 0.01), event.clientX, event.clientY);
  } else if (zoom.scale > 1.001) {
    event.preventDefault();
    zoom.x -= event.deltaX;
    zoom.y -= event.deltaY;
    clampZoom();
    applyZoom();
  }
}, { passive: false });
elements.smartCollectionSelect.addEventListener('change', () => {
  const collection = smartCollections.find((item) => item.id === elements.smartCollectionSelect.value);
  // "（未使用）" clears the saved conditions; the folder choice stays.
  applySmartCollection(collection ?? { filters: {} }, { keepFolder: !collection });
});
elements.saveSmartCollection.addEventListener('click', saveSmartCollectionFromFilters);
elements.autoPickOpen.addEventListener('click', openAutoPick);
elements.autoPickDialog.addEventListener('input', (event) => {
  if (!event.target.matches('input[type="range"], input[type="checkbox"]') || event.target === elements.autoPickBackground) return;
  saveAutoPickSettings();
  renderAutoPick();
});
elements.autoPickReset.addEventListener('click', () => {
  const { count, closeUp, eyesOnly } = readAutoPickControls();
  writeAutoPickControls({ count, closeUp, eyesOnly });
  saveAutoPickSettings();
  renderAutoPick();
});
elements.autoPickBackground.addEventListener('change', async () => {
  try {
    await requestJson('/api/auto-pick/status', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: elements.autoPickBackground.checked }),
    });
  } catch (error) {
    setNotice(`無法變更背景分析：${error.message}`);
  }
  refreshAutoPick();
});
elements.autoPickDialog.addEventListener('close', () => {
  clearTimeout(autoPickPollTimer);
  if (elements.autoPickDialog.returnValue === 'show') showAutoPicksInGallery();
});
elements.autoPickMark.addEventListener('click', markAutoPicksPicked);
elements.autoPickSort.addEventListener('change', changeAutoPickSort);
elements.autoPickAdjust.addEventListener('click', openAutoPick);
elements.autoPickExit.addEventListener('click', () => leaveAutoPickView({ reload: true }));
// Any change of folder, filter or time range leaves the picks view first, so
// the existing handler then loads the normal scope.
for (const panel of [elements.libraryPanel, elements.timeSliceControls]) {
  for (const type of ['change', 'input', 'click']) {
    panel.addEventListener(type, (event) => {
      if (!autoPickView || event.target.closest('#auto-pick-open, .panel-collapse')) return;
      if (type === 'click' && !event.target.closest('button, [role="treeitem"]')) return;
      leaveAutoPickView();
    }, true);
  }
}
elements.deleteSmartCollection.addEventListener('click', deleteSelectedSmartCollection);
elements.copyRecipe.addEventListener('click', copyRecipeSettings);
elements.undoStep.addEventListener('click', undoDraftStep);
// A drag counts as one step: no snapshot until the finger or mouse lifts.
elements.viewer.addEventListener('pointerdown', (event) => {
  if (event.target.matches?.('input[type="range"]')) draftPointerDown = true;
});
for (const type of ['pointerup', 'pointercancel']) {
  document.addEventListener(type, () => {
    if (!draftPointerDown) return;
    draftPointerDown = false;
    scheduleDraftCheckpoint();
  });
}
elements.pasteRecipe.addEventListener('click', pasteRecipeSettings);
elements.pasteBatch.addEventListener('click', pasteSettingsToSelection);
elements.copyBatch.addEventListener('click', copySettingsFromSelection);
elements.styleSelect.addEventListener('change', updateStyleButtons);
elements.styleList.addEventListener('click', (event) => {
  const item = event.target.closest('.style-item');
  if (!item || item.disabled) return;
  // Choosing starts from the real draft, not from the one being previewed.
  endStylePreview();
  if (!item.dataset.styleId) {
    clearAppliedStyle();
    return;
  }
  elements.styleSelect.value = item.dataset.styleId;
  updateStyleButtons();
  applySelectedStyle();
});
// Mouse/trackpad only: on touch the tap itself already loads the style unsaved.
elements.styleList.addEventListener('pointerover', (event) => {
  if (event.pointerType !== 'mouse') return;
  previewStyleItem(event.target.closest('.style-item'));
});
elements.styleList.addEventListener('pointerleave', (event) => {
  if (event.pointerType === 'mouse' && !elements.styleList.contains(document.activeElement)) endStylePreview();
});
elements.styleList.addEventListener('focusin', (event) => {
  if (event.target.matches?.(':focus-visible')) previewStyleItem(event.target.closest('.style-item'));
});
elements.styleList.addEventListener('focusout', (event) => {
  if (!elements.styleList.contains(event.relatedTarget)) endStylePreview();
});
elements.styleList.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !stylePreview) return;
  event.preventDefault();
  event.stopPropagation();
  endStylePreview();
  document.activeElement?.blur();
});
elements.refreshStyles.addEventListener('click', () => loadStyles({ rescan: true }));
elements.batchStyle.addEventListener('change', updateStyleButtons);
elements.applyStyle.addEventListener('click', applySelectedStyle);
// Dragging the strength re-blends the applied style live; still unsaved.
elements.styleAmount.addEventListener('input', () => {
  updateStyleAmount();
  const style = selectedStyle();
  if (style && currentRecipe && activeStyleBaseline()) loadStyleIntoDraft(style);
});
elements.styleAmount.addEventListener('dblclick', () => {
  elements.styleAmount.value = '100';
  elements.styleAmount.dispatchEvent(new Event('input'));
});
elements.saveStyle.addEventListener('click', saveCurrentAsStyle);
elements.importStyleXmp.addEventListener('click', () => {
  elements.styleXmpFile.value = '';
  elements.styleXmpFile.click();
});
elements.styleXmpFile.addEventListener('change', () => importStyleFromXmp(elements.styleXmpFile.files?.[0]));
elements.exportStyleXmp.addEventListener('click', exportSelectedStyle);
elements.renameStyle.addEventListener('click', renameSelectedStyle);
elements.deleteStyle.addEventListener('click', deleteSelectedStyle);
elements.applyBatchStyle.addEventListener('click', applyStyleToSelection);
window.addEventListener('online', () => loadStyles());
// Pick up presets Film Lab dropped into the style inbox while the app was in the background.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') loadStyles();
});
loadStyles();
setHistogramOpen(histogramOpen);
elements.viewerStage.addEventListener('pointermove', moveComparePress);
for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
  elements.viewerStage.addEventListener(type, endComparePress);
}
elements.viewerStage.addEventListener('contextmenu', (event) => {
  if (elements.viewer.classList.contains('show-editor')) event.preventDefault();
});
elements.showEditPanel.addEventListener('click', () => setEditorPanel('edit'));
elements.showInfoPanel.addEventListener('click', () => setEditorPanel('info'));
elements.previous.addEventListener('click', () => moveViewer(-1));
elements.next.addEventListener('click', () => moveViewer(1));
elements.viewerStage.addEventListener('pointerdown', (event) => {
  // No swipe navigation while the edit sheet is open: it is easy to trigger by accident.
  if (cropMode || elements.viewer.classList.contains('show-editor') || event.pointerType === 'mouse'
    || zoom.scale > 1.001 || stagePointers.size > 1
    || event.target.closest('button, video, .detail-panel, .split-divider, .histogram-panel')) return;
  swipeStart = { x: event.clientX, y: event.clientY, time: performance.now(), pointerId: event.pointerId };
});
elements.viewerStage.addEventListener('pointerup', (event) => {
  if (!swipeStart || swipeStart.pointerId !== event.pointerId) return;
  const offset = horizontalSwipe(swipeStart, {
    x: event.clientX, y: event.clientY, time: performance.now(),
  });
  swipeStart = null;
  if (offset && zoom.scale <= 1.001 && !pinch) moveViewer(offset);
});
elements.viewerStage.addEventListener('pointercancel', () => { swipeStart = null; });
elements.viewerVideo.addEventListener('loadedmetadata', () => {
  elements.videoStatus.hidden = true;
});
elements.viewerVideo.addEventListener('error', () => {
  if (elements.viewerVideo.hidden) return;
  elements.videoStatus.hidden = false;
  elements.videoStatus.textContent = navigator.onLine
    ? '影片代理目前不可用；請確認 Mac mini 已安裝或指定 ffmpeg。'
    : '這段影片未離線快取，連線後才能播放。';
});
elements.viewerVideo.addEventListener('volumechange', () => {
  localStorage.setItem('lr-film-video-muted', String(elements.viewerVideo.muted));
});
for (const control of [
  elements.recipeProfile, elements.recipeExposure, elements.recipeBrightness, elements.recipeContrast,
  elements.recipeHighlights, elements.recipeShadows, elements.recipeBlack, elements.recipeSaturation,
  elements.recipeNoiseLuminance, elements.recipeNoiseDetail, elements.recipeNoiseColor,
  elements.recipeSkinSmoothing,
  elements.recipeSharpen, elements.recipeLensCorrection, elements.recipeVibrance,
]) {
  control.addEventListener('input', applyApproximateRecipe);
}
for (const input of elements.skinAreaInputs) input.addEventListener('change', applyApproximateRecipe);
elements.skinMaskOverlay.addEventListener('change', () => {
  lookPreview?.setPortraitMaskOverlay(elements.skinMaskOverlay.checked);
  applyApproximateRecipe();
});
for (const slider of [elements.recipeStraighten, elements.cropToolbarAngle]) {
  slider.addEventListener('input', () => setStraighten(slider.value));
  // Lightroom: double-click the angle slider to level it again.
  slider.addEventListener('dblclick', () => setStraighten(0));
}
elements.recipeCropAspect.addEventListener('change', () => setCropAspect(elements.recipeCropAspect.value));
for (const input of Object.values(elements.toneInputs)) input.addEventListener('input', applyApproximateRecipe);
// Lightroom: double-click a slider to reset it.
for (const input of document.querySelectorAll('.reset-on-dblclick')) {
  input.addEventListener('dblclick', () => {
    input.value = input.defaultValue;
    applyApproximateRecipe();
  });
}
elements.clearLegacyTone.addEventListener('click', () => {
  for (const input of [elements.recipeBrightness, elements.recipeContrast, elements.recipeHighlights,
    elements.recipeShadows, elements.recipeBlack]) input.value = '0';
  applyApproximateRecipe();
  updateLegacyTone();
});
elements.recipeTemperature.addEventListener('input', customWhiteBalanceFromSliders);
elements.recipeTint.addEventListener('input', customWhiteBalanceFromSliders);
elements.recipeTemperature.addEventListener('dblclick', () => applyWbPreset('asShot'));
elements.recipeTint.addEventListener('dblclick', () => applyWbPreset('asShot'));
elements.wbPreset.addEventListener('change', () => applyWbPreset(elements.wbPreset.value));
elements.wbPicker.addEventListener('click', () => {
  setDetailPicking(false);
  setWbPicking(!wbPicking);
});
elements.viewerStage.addEventListener('click', (event) => {
  if (cropMode || event.target.closest('button, .detail-panel')) return;
  if (wbPicking) {
    event.preventDefault();
    pickWhiteBalance(event);
  } else if (detailPicking) {
    event.preventDefault();
    requestDetailPreview(event);
  }
});
elements.noiseSuggest.addEventListener('click', applyNoiseSuggestion);
elements.detailPreview.addEventListener('click', () => {
  setWbPicking(false);
  setDetailPicking(!detailPicking);
});
elements.detailClose.addEventListener('click', () => { elements.detailPanel.hidden = true; });
elements.detailCompare.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  elements.detailCompare.setPointerCapture(event.pointerId);
  showDetailBefore(true);
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  elements.detailCompare.addEventListener(type, () => showDetailBefore(false));
}
for (const tab of document.querySelectorAll('[data-hsl-mode]')) {
  tab.addEventListener('click', () => {
    hslMode = tab.dataset.hslMode;
    renderHslSliders();
  });
}
elements.resetHsl.addEventListener('click', () => {
  draftHsl = emptyHsl();
  renderHslSliders();
  applyApproximateRecipe();
});
for (const tab of document.querySelectorAll('[data-grade-zone]')) {
  tab.addEventListener('click', () => {
    gradeZone = tab.dataset.gradeZone;
    renderGradeControls();
  });
}
for (const [input, field, output, signed] of [
  [elements.gradeBlending, 'gradeBlending', elements.gradeBlendingValue, false],
  [elements.gradeBalance, 'gradeBalance', elements.gradeBalanceValue, true],
]) {
  const update = (value) => {
    draftGrade[field] = value;
    input.value = String(value);
    output.textContent = `${signed && value > 0 ? '+' : ''}${value}`;
    applyApproximateRecipe();
  };
  input.addEventListener('input', () => update(Number(input.value)));
  input.addEventListener('dblclick', () => update(COLOR_GRADE_FIELDS[field].default));
}
elements.resetGrade.addEventListener('click', () => {
  draftGrade = neutralGrade();
  renderGradeControls();
  applyApproximateRecipe();
});
renderGradeControls();
elements.cropLock.addEventListener('click', toggleCropLock);
elements.cropOrientation.addEventListener('click', swapCropOrientation);
elements.cropOverlayMode.addEventListener('change', () => setCropOverlayMode(elements.cropOverlayMode.value));
elements.toggleCropMode.addEventListener('click', () => (cropMode ? exitCropMode() : enterCropMode()));
elements.straightenTool.addEventListener('click', () => setStraightenTool(!straightenToolActive));
document.querySelector('#crop-done').addEventListener('click', () => exitCropMode());
document.querySelector('#crop-cancel').addEventListener('click', () => exitCropMode({ commit: false }));
document.querySelector('#crop-toolbar-orientation').addEventListener('click', swapCropOrientation);
document.querySelector('#crop-toolbar-reset').addEventListener('click', resetGeometry);
elements.cropOverlay.addEventListener('pointerdown', cropPointerDown);
elements.cropOverlay.addEventListener('pointermove', cropPointerMove);
elements.cropOverlay.addEventListener('pointerup', cropPointerUp);
elements.cropOverlay.addEventListener('pointercancel', cropPointerUp);
elements.cropBox.addEventListener('dblclick', () => exitCropMode());
elements.viewerImage.addEventListener('load', layoutViewer);
new ResizeObserver(() => layoutViewer()).observe(elements.viewerStage);
elements.viewer.addEventListener('cancel', (event) => {
  if (cropMode) {
    event.preventDefault();
    exitCropMode({ commit: false });
    return;
  }
  // Esc must be answered right away, so hold the close and ask.
  if (hasUnsavedRecipe()) {
    event.preventDefault();
    resolveUnsaved().then((ok) => {
      if (!ok) return;
      rememberPreviousRecipe();
      elements.viewer.close();
    });
    return;
  }
  rememberPreviousRecipe();
});
elements.viewer.addEventListener('close', restoreSimilarityViewerContext);
elements.rotateLeft.addEventListener('click', () => rotateDraft(-90));
elements.rotateRight.addEventListener('click', () => rotateDraft(90));
elements.detectHorizon.addEventListener('click', detectHorizonFromProxy);
elements.resetGeometry.addEventListener('click', resetGeometry);
elements.saveRecipe.addEventListener('click', saveRecipe);
elements.undoRecipe.addEventListener('click', undoRecipe);
elements.adoptRemoteRecipe.addEventListener('click', () => {
  if (currentRecipe) setRecipe(currentRecipe);
});
elements.importXmp.addEventListener('click', () => {
  elements.xmpFile.value = '';
  elements.xmpFile.click();
});
elements.xmpFile.addEventListener('change', () => {
  const file = elements.xmpFile.files?.[0];
  if (file) importXmpFile(file);
});
elements.showOriginal.addEventListener('click', () => {
  compareState = null;
  setCompare(false);
  showPreviewMode('original');
});
elements.showApproximate.addEventListener('click', () => {
  compareState = null;
  setCompare(false);
  showPreviewMode('approximate');
});
elements.makePrecise.addEventListener('click', makePrecisePreview);
elements.exportQuality.addEventListener('input', () => {
  elements.exportQualityValue.textContent = elements.exportQuality.value;
});
elements.queueExport.addEventListener('click', queueExport);
elements.queueIphoneExport.addEventListener('click', queueIphoneExport);
elements.exportVideoOriginal.addEventListener('click', () => queueVideoExport('original'));
elements.exportVideoMobile.addEventListener('click', () => queueVideoExport('mobile'));
function typingTarget(target) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
  return target.tagName === 'INPUT' && !['range', 'checkbox', 'button'].includes(target.type);
}

function handleCropShortcut(event) {
  const key = event.key.toLowerCase();
  if (event.altKey || event.metaKey || event.ctrlKey) return false;
  if (key === 'r') {
    if (cropMode) exitCropMode();
    else enterCropMode();
    return true;
  }
  if (!cropMode) return false;
  if (event.key === 'Escape') exitCropMode({ commit: false });
  else if (event.key === 'Enter') exitCropMode();
  else if (key === 'x') swapCropOrientation();
  else if (key === 'a') toggleCropLock();
  else if (key === 'o' && event.shiftKey) {
    cropGuideFlip = (cropGuideFlip + 1) % 4;
    layoutViewer();
  } else if (key === 'o') {
    setCropOverlayMode(CROP_OVERLAY_MODES[(CROP_OVERLAY_MODES.indexOf(cropOverlayMode) + 1) % CROP_OVERLAY_MODES.length]);
  } else return false;
  return true;
}

document.addEventListener('keydown', (event) => {
  if (!elements.viewer.open || typingTarget(event.target)) return;
  if (document.querySelector('dialog[open]:not(#viewer)')) return;
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'z' && !cropMode) {
    event.preventDefault();
    undoDraftStep();
    return;
  }
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !cropMode) {
    const key = event.key.toLowerCase();
    if (event.shiftKey && key === 'z') { event.preventDefault(); redoDraftStep(); return; }
    if (!event.shiftKey && key === 's') { event.preventDefault(); saveRecipe(); return; }
    if (event.shiftKey && key === 'c') { event.preventDefault(); copyRecipeSettings(); return; }
    if (event.shiftKey && key === 'v') { event.preventDefault(); pasteRecipeSettings(); return; }
  }
  if (!cropMode && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'a') {
    event.preventDefault();
    setAutoAdvance(!autoAdvance());
    return;
  }
  if (!cropMode && !event.metaKey && !event.ctrlKey && !event.altKey) {
    const change = markerShortcut(event);
    if (change) {
      event.preventDefault();
      queueMarkerChange(...change).then(() => { if (autoAdvance()) moveViewer(1); });
      return;
    }
  }
  const photo = visiblePhotos[selectedIndex];
  if (photo && photo.mediaType !== 'video' && handleCropShortcut(event)) {
    event.preventDefault();
    return;
  }
  if (cropMode) return;
  if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'f' && !phoneLayout()) {
    event.preventDefault();
    setCanvasFull(!elements.viewer.classList.contains('canvas-full'));
    return;
  }
  if (!event.metaKey && !event.ctrlKey && !event.altKey && ['h', 'y', 'j'].includes(event.key.toLowerCase())) {
    event.preventDefault();
    const key = event.key.toLowerCase();
    if (key === 'h') setHistogramOpen(!histogramOpen);
    else if (key === 'y') setSplit(!splitActive);
    else setClipping(!clippingOn);
    return;
  }
  if (event.key === '\\' && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    setCompare(!compareState);
    return;
  }
  if ((event.key === 'Delete' || event.key === 'Backspace') && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    discardCurrentPhoto();
    return;
  }
  // A focused slider or picker owns the arrow keys; they must not change photo too.
  if (event.target instanceof HTMLInputElement && event.target.type === 'range') return;
  if (event.key === 'ArrowLeft') moveViewer(-1);
  if (event.key === 'ArrowRight') moveViewer(1);
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { type: 'module', updateViaCache: 'none' }).catch(() => {});

async function initialize() {
  initializeGridControls();
  initializeViewerMore();
  initializeEditorSize();
  initializeEditorChrome();
  initializeExportOptions();
  elements.includeSubfolders.checked = readStoredJson('lr-film-include-subfolders', true) !== false;
  if (window.matchMedia('(max-width: 650px)').matches) elements.folderPanel.open = false;
  let navigation = await getNavigation().catch(() => null);
  if (!navigation && navigator.onLine) {
    navigation = await requestJson(`/api/navigation-checkpoints/${encodeURIComponent(deviceId)}`)
      .then(({ checkpoint }) => checkpoint)
      .catch(() => null);
    if (navigation) await putNavigation(navigation).catch(() => {});
  }
  await Promise.allSettled([loadFolders(), loadFacets(), loadSmartCollections()]);
  if (navigation) {
    if ([...elements.workflowFilter.options].some((option) => option.value === navigation.workflow)) {
      elements.workflowFilter.value = navigation.workflow;
      renderFolderOptions();
    }
    if (folderTree.nodes.has(navigation.folder ?? '')) {
      selectedFolder = navigation.folder ?? '';
      renderFolderOptions();
    }
    const restoredFolders = String(navigation.folders ?? '').split('\n').filter((item) => folderTree.nodes.has(item));
    if (restoredFolders.length >= 2) {
      checkedFolders = restoredFolders;
      selectedFolder = '';
      renderFolderOptions();
    }
    if ([...elements.formatFilter.options].some((option) => option.value === navigation.format)) {
      elements.formatFilter.value = navigation.format;
    }
    if ([...elements.cameraFilter.options].some((option) => option.value === navigation.camera)) {
      elements.cameraFilter.value = navigation.camera;
    }
    if ([...elements.focalFilter.options].some((option) => option.value === navigation.focal)) {
      elements.focalFilter.value = navigation.focal;
    }
    if ([...elements.editStateFilter.options].some((option) => option.value === navigation.editState)) {
      elements.editStateFilter.value = navigation.editState;
    }
    for (const [element, value] of [
      [elements.flagFilter, navigation.flag],
      [elements.ratingFilter, navigation.rating],
      [elements.colorFilter, navigation.color],
    ]) {
      if ([...element.options].some((option) => option.value === value)) element.value = value;
    }
    elements.filter.value = navigation.query ?? '';
    if (['15', '60', '240'].includes(navigation.interval)) {
      elements.timeSliceInterval.value = navigation.interval;
    }
    await loadTimeSlices();
    setSelectedSlices(String(navigation.slice ?? '').split(',').filter(Boolean));
  }
  await loadPage({ reset: true });
  await loadOperationsStatus();
  if (navigation?.selectedMediaId) {
    while (hasMore && !photos.some((photo) => photo.id === navigation.selectedMediaId) && photos.length < 600) {
      await loadPage({ quiet: true });
    }
    document.querySelector(`[data-id="${CSS.escape(navigation.selectedMediaId)}"]`)
      ?.scrollIntoView({ block: 'center' });
  }
  await loadPortabilityJobs();
  updateSyncStatus();
  syncOutbox();
  setInterval(loadOperationsStatus, 5 * 60_000);
}

initialize();


// Interval downloads use the same URLs and service-worker queue as the viewer.
const intervalCacheButton = document.querySelector('#cache-interval');
const intervalCacheCancel = document.querySelector('#cancel-cache-interval');
const intervalCacheClear = document.querySelector('#clear-interval-cache');
const intervalCacheStatus = document.querySelector('#interval-cache-status');
let intervalCacheRun = null;
intervalCacheCancel.addEventListener('click', () => {
  if (intervalCacheRun) intervalCacheRun.paused = true;
  statusText(intervalCacheStatus, '正在暫停，等待目前下載完成…');
});
intervalCacheClear.addEventListener('click', async () => {
  if (intervalCacheRun) return;
  try {
    await caches.delete('lr-film-device-previews-v1');
    statusText(intervalCacheStatus, '');
    showToast('已清除此裝置的大圖暫存');
  } catch (error) {
    statusText(intervalCacheStatus, `清除失敗：${error.message}`);
  }
});
intervalCacheButton.addEventListener('click', async () => {
  if (intervalCacheRun) return;
  const picked = selectedSlices();
  const slice = picked.length === 1 ? { dataset: picked[0], textContent: picked[0].label } : null;
  if (elements.timeSliceInterval.value !== '15' || !slice || !selectedFolder) {
    statusText(intervalCacheStatus, '請先選擇 15 分鐘間隔與單一拍攝時段。');
    return;
  }
  if (!navigator.serviceWorker?.controller) {
    statusText(intervalCacheStatus, '裝置快取尚未就緒，請稍後重新整理頁面再試。');
    return;
  }
  const run = { paused: false };
  intervalCacheRun = run;
  intervalCacheButton.disabled = true;
  intervalCacheClear.disabled = true;
  intervalCacheCancel.hidden = false;
  const label = slice.textContent.replace(/\s*\([^)]*\)$/u, '');
  let done = 0;
  let failed = 0;
  let count = 0;
  try {
    statusText(intervalCacheStatus, `${label} · 正在取得完整區間…`);
    // Intentionally independent of the currently loaded page and marker filters:
    // changing ratings while culling must not change the download membership.
    const query = new URLSearchParams({
      folder: selectedFolder, subfolders: elements.includeSubfolders.checked ? '1' : '',
      from: slice.dataset.start, to: slice.dataset.end, limit: '251',
    });
    const pages = await Promise.all(['raw', 'jpeg'].map((type) => {
      const typed = new URLSearchParams(query);
      typed.set('type', type);
      return requestJson(`/api/photos?${typed}`);
    }));
    const page = {
      total: pages.reduce((sum, part) => sum + part.total, 0),
      hasMore: pages.some((part) => part.hasMore),
      photos: pages.flatMap((part) => part.photos).sort((a, b) =>
        String(b.capturedAt).localeCompare(String(a.capturedAt)) || b.name.localeCompare(a.name)),
    };
    if (page.total > 250 || page.hasMore) throw new Error('此區間超過 250 張，請改選其他時段。');
    const currentId = visiblePhotos[selectedIndex]?.id;
    const pivot = Math.max(0, page.photos.findIndex((photo) => photo.id === currentId));
    const items = [...page.photos.slice(pivot), ...page.photos.slice(0, pivot)];
    count = items.length;
    let next = 0;
    const update = () => {
      statusText(intervalCacheStatus, `${label} · 已暫存 ${done}／${count} 張${failed ? ` · ${failed} 張失敗` : ''}，可開始挑片`);
    };
    update();
    async function download() {
      while (!run.paused && next < items.length) {
        const photo = items[next++];
        try {
          const response = await fetch(previewUrl(photo.id, 1600), {
            headers: { 'X-LR-Prefetch': '1' }, priority: 'low',
          });
          if (!response.ok) {
            if (response.status === 507) {
              run.paused = true;
              throw new Error('裝置空間不足');
            }
            throw new Error('下載失敗');
          }
          if (!response.headers.get('X-LR-Stored')) throw new Error('裝置快取尚未就緒');
          await response.blob();
          done++;
        } catch {
          failed++;
        }
        update();
      }
    }
    await Promise.all([download(), download()]);
    statusText(intervalCacheStatus, failed
      ? `${label} · ${failed} 張暫存失敗（${done}／${count}）；請確認網路與裝置空間後再按暫存補齊`
      : `${label} · ${run.paused ? '已暫停' : '已暫存'} ${done}／${count} 張`, { warn: Boolean(failed) });
  } catch (error) {
    statusText(intervalCacheStatus, `暫存未完成：${error.message}`);
  } finally {
    intervalCacheRun = null;
    intervalCacheButton.disabled = false;
    intervalCacheClear.disabled = false;
    intervalCacheCancel.hidden = true;
  }
});

// ---------------------------------------------------------------------------
// 隨機回憶: draw 2–6 photos from the whole folder, re-draw at will (the last
// few draws stay one tap away), lock the ones worth keeping, and lay them out
// with the crop room's collage templates for a quick post.
// ---------------------------------------------------------------------------

const MEMORY_SETTINGS_KEY = 'lr-film-memory-settings';
const MEMORY_HISTORY = 4; // the current draw plus three before it
const memoryEls = {
  dialog: document.querySelector('#memory-dialog'),
  dock: document.querySelector('#memory-dock'),
  dockLine: document.querySelector('#memory-dock-line'),
  scope: document.querySelector('#memory-scope'),
  prefer: document.querySelector('#memory-prefer'),
  scopeMode: document.querySelector('#memory-scope-mode'),
  outfit: document.querySelector('#memory-outfit'),
  adjust: document.querySelector('#memory-adjust'),
  harmony: document.querySelector('#memory-harmony'),
  back: document.querySelector('#memory-back'),
  roll: document.querySelector('#memory-roll'),
  forward: document.querySelector('#memory-forward'),
  status: document.querySelector('#memory-status'),
  picks: document.querySelector('#memory-picks'),
  templates: document.querySelector('#memory-templates'),
  ratio: document.querySelector('#memory-ratio'),
  ratioNote: document.querySelector('#memory-ratio-note'),
  gutter: document.querySelector('#memory-gutter'),
  background: document.querySelector('#memory-background'),
  canvas: document.querySelector('#memory-canvas'),
  renderStatus: document.querySelector('#memory-render-status'),
  shareCollage: document.querySelector('#memory-share-collage'),
  shelf: document.querySelector('#memory-shelf'),
  save: document.querySelector('#memory-save'),
  saved: document.querySelector('#memory-saved'),
  savedCount: document.querySelector('#memory-saved-count'),
  savedList: document.querySelector('#memory-saved-list'),
  savedView: document.querySelector('#memory-saved-view'),
  savedTitle: document.querySelector('#memory-saved-title'),
  savedPieces: document.querySelector('#memory-saved-pieces'),
  savedShare: document.querySelector('#memory-saved-share'),
  savedEdit: document.querySelector('#memory-saved-edit'),
  savedDelete: document.querySelector('#memory-saved-delete'),
  savedClose: document.querySelector('#memory-saved-close'),
  sharePhotos: document.querySelector('#memory-share-photos'),
  signature: document.querySelector('#memory-signature'),
  signatureState: document.querySelector('#memory-signature-state'),
  signatureEnabled: document.querySelector('#memory-signature-enabled'),
  signatureText: document.querySelector('#memory-signature-text'),
  signatureFile: document.querySelector('#memory-signature-file'),
  signatureClear: document.querySelector('#memory-signature-clear'),
  signaturePosition: document.querySelector('#memory-signature-position'),
  signatureSize: document.querySelector('#memory-signature-size'),
  signatureFont: document.querySelector('#memory-signature-font'),
  signatureColor: document.querySelector('#memory-signature-color'),
  signaturePhotos: document.querySelector('#memory-signature-photos'),
};
const memory = {
  scopeKey: '', history: [], index: -1, pinned: new Map(), order: [], swapFrom: -1,
  images: new Map(), // id → { preview: HTMLImageElement, full: HTMLImageElement, blob: Blob }
  preparing: false, ready: false, files: null, photoFiles: null, rollToken: 0, renderToken: 0,
  logo: null, logoSource: '', viewerOpen: false, recentDays: [],
  adjusts: new Map(), // photo id → { zoom, cx, cy }: the framing chosen in its cell
  faces: new Map(), // photo id → faces' box (auto-pick analysis) or null: automatic framing
};

function memorySettings() {
  const stored = readStoredJson(MEMORY_SETTINGS_KEY, {});
  return {
    count: 4, prefer: 'best', scope: 'library', outfit: true, harmony: true, platform: 'ig', ratio: '4:5', gutter: 'thin', background: 'white', templates: {},
    ...stored,
    signature: normalizeSignature(stored.signature),
  };
}

// --- 簽名檔 ---------------------------------------------------------------

function readSignatureControls() {
  return normalizeSignature({
    enabled: memoryEls.signatureEnabled.checked,
    text: memoryEls.signatureText.value,
    image: memorySettings().signature.image,
    position: memoryEls.signaturePosition.value,
    size: memoryEls.signatureSize.value,
    font: memoryEls.signatureFont.value,
    color: memoryEls.signatureColor.value,
    photos: memoryEls.signaturePhotos.checked,
  });
}

function writeSignatureControls(signature) {
  memoryEls.signatureEnabled.checked = signature.enabled;
  memoryEls.signatureText.value = signature.text;
  memoryEls.signaturePosition.value = signature.position;
  memoryEls.signatureSize.value = signature.size;
  memoryEls.signatureFont.value = signature.font;
  memoryEls.signatureColor.value = signature.color;
  memoryEls.signaturePhotos.checked = signature.photos;
  memoryEls.signatureClear.hidden = !signature.image;
  memoryEls.signatureText.disabled = Boolean(signature.image);
  memoryEls.signatureFont.disabled = Boolean(signature.image);
  memoryEls.signatureColor.disabled = Boolean(signature.image);
  memoryEls.signatureState.textContent = !signature.enabled ? '關閉'
    : signature.image ? '標誌' : signature.text.trim() ? `「${signature.text.trim()}」` : '尚未輸入文字';
}

// The logo lives in this device's browser as a small PNG data URL (the page
// policy allows data: images), decoded once and reused.
function memoryLogo(signature) {
  if (!signature.image) return Promise.resolve(null);
  if (memory.logo && memory.logoSource === signature.image) return Promise.resolve(memory.logo);
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => { memory.logo = image; memory.logoSource = signature.image; resolve(image); };
    image.onerror = () => resolve(null);
    image.src = signature.image;
  });
}

async function signatureLogoFromFile(file) {
  if (file.size > 15 * 1024 * 1024) throw new Error('檔案太大');
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 800 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/png');
}

function signatureChanged() {
  const signature = readSignatureControls();
  saveMemorySettings({ signature });
  writeSignatureControls(signature);
  drawMemoryCanvas();
}

function saveMemorySettings(patch) {
  storeJson(MEMORY_SETTINGS_KEY, { ...memorySettings(), ...patch });
}

// Called from updateFilterDock, which can run before this part of the module
// has set up memoryEls, so it looks the tile up itself.
function updateMemoryDock() {
  const dock = document.querySelector('#memory-dock');
  if (!dock) return;
  // The key is spelled out: this can run before MEMORY_SETTINGS_KEY is set up.
  const library = (readStoredJson('lr-film-memory-settings', {})?.scope ?? 'library') !== 'folder';
  dock.disabled = !navigator.onLine;
  dock.title = !navigator.onLine ? '隨機回憶：需連線到 Mac'
    : `隨機回憶：${library ? '整個圖庫隨機一天' : (folderScopeName() || '目前資料夾')}`;
}

function memoryScopeQuery() {
  const query = new URLSearchParams();
  if (memorySettings().scope !== 'folder') {
    query.set('scope', 'library');
    return query;
  }
  query.set('scope', 'folder');
  if (checkedFolders.length) for (const folder of checkedFolders) query.append('folders', folder);
  else query.set('folder', selectedFolder);
  return query;
}

function currentMemoryDraw() {
  return memory.history[memory.index] ?? null;
}

function memoryPhotos() {
  const draw = currentMemoryDraw();
  if (!draw) return [];
  const byId = new Map(draw.photos.map((photo) => [photo.id, photo]));
  return memory.order.map((id) => byId.get(id)).filter(Boolean);
}

// A layout that needs a particular size (超寬連拼) picks it, moving to an app
// that offers it when the current one does not.
function useMemoryRatio(ratio) {
  let platform = memoryEls.dialog.querySelector('[data-memory-platform].active')?.dataset.memoryPlatform ?? 'ig';
  if (!platformPresets(platform).some((preset) => preset.ratio === ratio)) platform = 'ig';
  renderMemoryPlatform(platform, ratio);
  saveMemorySettings({ platform, ratio: memoryEls.ratio.value });
}

function ratioOptionLabel(preset) {
  const ratio = COLLAGE_RATIOS[preset.ratio];
  const size = ratio.split ? `${ratio.split} 張 ${ratio.width / ratio.split}×${ratio.height}` : `${ratio.width}×${ratio.height}`;
  return `${preset.name} · ${size}${preset.recommended ? '（推薦）' : ''}`;
}

// The size menu lists the chosen app's sizes, recommended first; a size the
// app also offers is kept when switching apps.
function renderMemoryPlatform(platform, wantedRatio = memoryEls.ratio.value) {
  const presets = platformPresets(platform);
  for (const button of memoryEls.dialog.querySelectorAll('[data-memory-platform]')) {
    const active = button.dataset.memoryPlatform === platform;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  memoryEls.ratio.replaceChildren(...presets.map((preset) => new Option(ratioOptionLabel(preset), preset.ratio)));
  memoryEls.ratio.value = presets.some((preset) => preset.ratio === wantedRatio) ? wantedRatio : presets[0].ratio;
  updateMemoryRatioNote();
}

function updateMemoryRatioNote() {
  const platform = memoryEls.dialog.querySelector('[data-memory-platform].active')?.dataset.memoryPlatform;
  const preset = platformPresets(platform).find((item) => item.ratio === memoryEls.ratio.value);
  memoryEls.ratioNote.textContent = preset?.note ?? '';
}

// Set for one opening when a draw of a given size (a library selection) is
// shown, so the count buttons match it without changing the dice setting.
let memoryCountOverride = null;

function openMemory() {
  if (memoryEls.dock.disabled) return;
  const settings = memorySettings();
  const shownCount = memoryCountOverride ?? settings.count;
  memoryCountOverride = null;
  for (const button of memoryEls.dialog.querySelectorAll('[data-memory-count]')) {
    button.classList.toggle('active', Number(button.dataset.memoryCount) === shownCount);
  }
  memoryEls.prefer.value = settings.prefer;
  renderMemoryPlatform(settings.platform, settings.ratio);
  writeSignatureControls(settings.signature);
  memoryLogo(settings.signature).then(() => drawMemoryCanvas());
  memoryEls.gutter.value = settings.gutter;
  memoryEls.background.value = settings.background;
  memoryEls.scopeMode.value = settings.scope;
  memoryEls.outfit.checked = settings.outfit !== false;
  memoryEls.harmony.checked = settings.harmony !== false;
  setMemoryAdjusting(false);
  const scopeKey = memoryScopeQuery().toString();
  updateMemoryScopeNote();
  memoryEls.savedView.hidden = true;
  memoryEls.dialog.showModal();
  loadSavedMemoryLayouts();
  if (memory.keepDraw) {
    memory.keepDraw = false;
    memory.scopeKey = scopeKey;
    showMemoryDraw();
    return;
  }
  if (scopeKey !== memory.scopeKey) {
    Object.assign(memory, { scopeKey, history: [], index: -1, order: [] });
    memory.pinned.clear();
    rollMemory();
  } else {
    showMemoryDraw();
  }
}

function updateMemoryScopeNote() {
  memoryEls.scope.textContent = memorySettings().scope !== 'folder'
    ? '從整個圖庫隨機挑一天，同一組都是那天拍的（不含影片與已排除）。'
    : `範圍：${folderScopeName() || selectedFolder || '尚未選資料夾'}（含子資料夾；不含影片與已排除）`;
}

// Reopens the dialog on the draw already in memory.history (a saved layout
// being edited) instead of drawing new photos.
function openMemoryKeepingDraw() {
  memory.keepDraw = true;
  openMemory();
}

async function rollMemory() {
  const settings = memorySettings();
  if (settings.scope === 'folder' && !(selectedFolder || checkedFolders.length)) {
    statusText(memoryEls.status, '先在相片目錄選一個資料夾，或把範圍改成整個圖庫', { warn: true });
    return;
  }
  const query = memoryScopeQuery();
  query.set('count', String(settings.count));
  query.set('prefer', settings.prefer);
  if (settings.outfit === false) query.set('outfit', '0');
  const draw = currentMemoryDraw();
  // Locked photos go in first, in the order they were locked; any that do
  // not fit wait on the shelf below.
  const keep = [...memory.pinned.keys()].slice(0, settings.count);
  if (keep.length) query.set('keep', keep.join(','));
  const seen = [...new Set(memory.history.flatMap((entry) => entry.photos.map((photo) => photo.id)))];
  if (seen.length) query.set('exclude', seen.slice(-60).join(','));
  if (memory.recentDays.length) query.set('avoidDays', memory.recentDays.join(','));
  const token = ++memory.rollToken;
  memoryEls.roll.disabled = true;
  statusText(memoryEls.status, '抽選中…');
  try {
    const result = await requestJson(`/api/random-picks?${query}`);
    if (token !== memory.rollToken) return;
    if (!result.photos.length) {
      statusText(memoryEls.status, settings.scope === 'folder' ? '這個資料夾沒有可抽的照片' : '圖庫裡沒有符合條件的照片', { warn: true });
      return;
    }
    if (result.day) memory.recentDays = [...memory.recentDays.filter((day) => day !== result.day), result.day].slice(-10);
    memory.history = [...memory.history.slice(0, memory.index + 1), {
      photos: result.photos, poolSize: result.poolSize, reused: result.reused, day: result.day, days: result.days,
      outfits: result.outfits, outfitSize: result.outfitSize,
    }].slice(-MEMORY_HISTORY);
    memory.index = memory.history.length - 1;
    showMemoryDraw();
  } catch (error) {
    if (token === memory.rollToken) statusText(memoryEls.status, `抽選失敗：${error.message}`);
  } finally {
    if (token === memory.rollToken) memoryEls.roll.disabled = false;
  }
}

function showMemoryDraw() {
  const draw = currentMemoryDraw();
  memoryEls.back.disabled = memory.index <= 0;
  memoryEls.forward.disabled = memory.index < 0 || memory.index >= memory.history.length - 1;
  if (!draw) return;
  memory.order = draw.photos.map((photo) => photo.id);
  memory.swapFrom = -1;
  const position = memory.history.length > 1 ? `第 ${memory.index + 1}／${memory.history.length} 組 · ` : '';
  if (draw.selected) {
    statusText(memoryEls.status, `${position}多選的 ${draw.photos.length} 張（照選取順序）；按 🎲 會改回隨機抽選`, { warn: false });
    resetMemoryOutput();
    renderMemoryPicks();
    renderMemoryTemplates();
    loadMemoryPreviews();
    return;
  }
  if (draw.restored) {
    statusText(memoryEls.status, `${position}已載入存檔的排版${draw.day ? `（${draw.day.replaceAll('-', '/')}）` : ''}，可繼續調整或再存一份`, { warn: false });
    resetMemoryOutput();
    renderMemoryPicks();
    renderMemoryTemplates();
    loadMemoryPreviews();
    return;
  }
  const day = draw.day ? `${draw.day.replaceAll('-', '/')} · ` : '';
  const outfit = draw.outfitSize ? `同一套服裝（當天約 ${draw.outfits} 套）的 ` : draw.day ? '當天 ' : '';
  statusText(memoryEls.status, `${position}${day}從${outfit}${draw.poolSize.toLocaleString()} 張中抽出 ${draw.photos.length} 張${draw.reused ? '（照片不多，可能與前幾組重複）' : ''}`, { warn: false });
  resetMemoryOutput();
  renderMemoryPicks();
  renderMemoryTemplates();
  loadMemoryPreviews();
}

function memoryTimeLabel(photo) {
  if (!photo.capturedAt) return '';
  try {
    return new Intl.DateTimeFormat('zh-TW', {
      timeZone: photo.captureTimezone || undefined, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date(photo.capturedAt));
  } catch {
    return '';
  }
}

function refreshMemoryThumbs() {
  const kind = memory.ready ? 'full' : 'preview';
  const sources = memoryDrawImages(kind);
  memory.order.forEach((id, index) => {
    const canvas = memoryEls.picks.querySelector(`canvas[data-memory-thumb="${CSS.escape(id)}"]`);
    const source = sources[index] ?? memory.images.get(id)?.preview;
    if (!canvas || !source) return;
    const width = source.naturalWidth || source.width;
    const height = source.naturalHeight || source.height;
    const crop = coverCrop(width, height, 1, 1, null, memory.faces.get(id) ?? null);
    const context = canvas.getContext('2d');
    context.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, canvas.width, canvas.height);
  });
}

function renderMemoryPicks() {
  renderMemoryShelf();
  memoryEls.picks.replaceChildren(...memoryPhotos().map((photo) => {
    const figure = document.createElement('figure');
    figure.className = 'memory-pick';
    // Drawn from the same picture as the layout below (edits and 統一色調
    // included), so the two always match; refreshMemoryThumbs repaints it.
    const image = document.createElement('canvas');
    image.width = 240;
    image.height = 240;
    image.dataset.memoryThumb = photo.id;
    image.setAttribute('role', 'img');
    image.setAttribute('aria-label', photo.name);
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'memory-pin';
    const pinned = memory.pinned.has(photo.id);
    pin.classList.toggle('active', pinned);
    pin.setAttribute('aria-pressed', String(pinned));
    pin.setAttribute('aria-label', pinned ? `解除鎖定 ${photo.name}` : `鎖定 ${photo.name}`);
    pin.textContent = '📌';
    pin.addEventListener('click', () => {
      if (memory.pinned.has(photo.id)) memory.pinned.delete(photo.id);
      else if (memory.pinned.size >= MEMORY_PIN_LIMIT) {
        statusText(memoryEls.status, `最多鎖定 ${MEMORY_PIN_LIMIT} 張`, { warn: true });
        return;
      } else memory.pinned.set(photo.id, photo);
      renderMemoryPicks();
    });
    image.title = '進入編修';
    image.addEventListener('click', () => openMemoryEditor(photo.id));
    const caption = document.createElement('figcaption');
    caption.textContent = `${memoryTimeLabel(photo)}${photo.isEdited ? ' · 已編修' : ''}`;
    figure.append(image, pin, caption);
    return figure;
  }));
  refreshMemoryThumbs();
}

const MEMORY_PIN_LIMIT = 12;

// Locked photos that are not in the current draw: after lowering the count,
// or when going back to an earlier draw. Tap one to put it in; ✕ unlocks.
function renderMemoryShelf() {
  if (!memoryEls.shelf) return;
  const shown = new Set(memory.order);
  const waiting = [...memory.pinned.values()].filter((photo) => !shown.has(photo.id));
  memoryEls.shelf.hidden = waiting.length === 0;
  if (!waiting.length) { memoryEls.shelf.replaceChildren(); return; }
  const title = document.createElement('p');
  title.className = 'memory-shelf-title';
  title.textContent = `其他鎖定 ${waiting.length} 張 · 點一張換進這組，張數調大時會自動放回`;
  const row = document.createElement('div');
  row.className = 'memory-shelf-row';
  row.append(...waiting.map((photo) => {
    const item = document.createElement('div');
    item.className = 'memory-shelf-item';
    const bring = document.createElement('button');
    bring.type = 'button';
    bring.className = 'memory-shelf-photo';
    bring.setAttribute('aria-label', `把 ${photo.name} 換進這組`);
    const image = document.createElement('img');
    image.src = `/api/photos/${encodeURIComponent(photo.id)}/preview?size=320`;
    image.alt = '';
    bring.append(image);
    bring.addEventListener('click', () => bringPinnedIntoDraw(photo.id));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'memory-shelf-remove';
    remove.textContent = '✕';
    remove.setAttribute('aria-label', `解除鎖定 ${photo.name}`);
    remove.addEventListener('click', () => { memory.pinned.delete(photo.id); renderMemoryShelf(); });
    item.append(bring, remove);
    return item;
  }));
  memoryEls.shelf.replaceChildren(title, row);
}

// Swap a waiting locked photo into the current draw. It takes the place of an
// unlocked photo if there is one, otherwise of the locked photo locked last
// (which moves to the shelf). It becomes first in the lock order.
function bringPinnedIntoDraw(id) {
  const draw = currentMemoryDraw();
  const incoming = memory.pinned.get(id);
  if (!draw || !incoming) return;
  const unlocked = draw.photos.filter((photo) => !memory.pinned.has(photo.id));
  const lockedInDraw = [...memory.pinned.keys()].filter((key) => draw.photos.some((photo) => photo.id === key));
  const outgoing = unlocked.at(-1)?.id ?? lockedInDraw.at(-1);
  draw.photos = [...draw.photos.filter((photo) => photo.id !== outgoing), incoming]
    .sort((a, b) => String(a.capturedAt ?? '').localeCompare(String(b.capturedAt ?? '')));
  memory.pinned = new Map([[id, incoming], ...[...memory.pinned].filter(([key]) => key !== id)]);
  showMemoryDraw();
}

function memoryTemplate() {
  const count = memory.order.length;
  const options = templatesFor(count);
  const wanted = memorySettings().templates[count];
  return options.find((template) => template.key === wanted) ?? options[0] ?? null;
}

function templateIcon(template) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 30 30');
  svg.setAttribute('aria-hidden', 'true');
  // 超寬連拼: a wide strip with the cut lines.
  const split = template.ratio ? COLLAGE_RATIOS[template.ratio]?.split ?? 1 : 1;
  if (split > 1) {
    for (let piece = 0; piece < split; piece += 1) {
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      const width = 30 / split;
      Object.entries({ x: piece * width + 0.5, y: 9, width: width - 1, height: 12 })
        .forEach(([key, value]) => rect.setAttribute(key, String(value)));
      svg.append(rect);
    }
    return svg;
  }
  for (const cell of template.cells) {
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', String(cell.x * 30 + 1));
    rect.setAttribute('y', String(cell.y * 30 + 1));
    rect.setAttribute('width', String(Math.max(1, cell.w * 30 - 2)));
    rect.setAttribute('height', String(Math.max(1, cell.h * 30 - 2)));
    if (cell.overlay) rect.setAttribute('class', 'overlay');
    svg.append(rect);
  }
  return svg;
}

function renderMemoryTemplates() {
  const active = memoryTemplate();
  memoryEls.templates.replaceChildren(...templatesFor(memory.order.length).map((template) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'memory-template';
    button.classList.toggle('active', template.key === active?.key);
    button.setAttribute('aria-pressed', String(template.key === active?.key));
    button.title = template.name;
    button.append(templateIcon(template), Object.assign(document.createElement('span'), { textContent: template.name }));
    button.addEventListener('click', () => {
      const settings = memorySettings();
      saveMemorySettings({ templates: { ...settings.templates, [memory.order.length]: template.key } });
      if (template.ratio) useMemoryRatio(template.ratio);
      renderMemoryTemplates();
      drawMemoryCanvas();
    });
    return button;
  }));
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('圖片載入失敗'));
    image.src = url;
  });
}

async function loadMemoryFaces() {
  const missing = memory.order.filter((id) => !memory.faces.has(id));
  if (!missing.length) return;
  try {
    const { faces } = await requestJson(`/api/memory-faces?ids=${encodeURIComponent(missing.join(','))}`);
    for (const id of missing) memory.faces.set(id, faces[id] ?? null);
    drawMemoryCanvas();
  } catch { /* framing falls back to the centre */ }
}

async function loadMemoryPreviews() {
  const token = memory.renderToken;
  loadMemoryFaces();
  drawMemoryCanvas();
  await Promise.all(memory.order.map(async (id) => {
    if (memory.images.get(id)?.preview) return;
    try {
      const preview = await loadImage(`/api/photos/${encodeURIComponent(id)}/preview?size=640`);
      memory.images.set(id, { ...memory.images.get(id), preview });
      if (token === memory.renderToken) drawMemoryCanvas();
    } catch { /* the cell stays a placeholder */ }
  }));
}

function resetMemoryOutput() {
  clearTimeout(memory.buildTimer);
  memory.renderToken += 1;
  memory.ready = false;
  memory.preparing = false;
  memory.files = null;
  memory.photoFiles = null;
  // Either button starts the preparation; once ready, the next tap shares
  // (iOS only opens the share sheet straight from a tap).
  memoryEls.shareCollage.textContent = '套用編修並準備分享';
  memoryEls.sharePhotos.textContent = '準備單張（輪播）';
  memoryEls.shareCollage.disabled = !memory.order.length;
  memoryEls.sharePhotos.disabled = !memory.order.length;
  memoryEls.save.disabled = !memory.order.length;
  statusText(memoryEls.renderStatus, memory.order.length ? '預覽為相機直出；準備分享時會換成編修後的成品。點兩格交換位置；按「調整照片」後可拖曳移動、兩指縮放、點兩下重設。' : '', { warn: false });
}

function memoryLayout() {
  return {
    template: memoryTemplate(),
    ratioKey: memoryEls.ratio.value,
    gutterKey: memoryEls.gutter.value,
    backgroundKey: memoryEls.background.value,
    adjusts: memory.order.map((id) => memory.adjusts.get(id) ?? null),
    focuses: memory.order.map((id) => memory.faces.get(id) ?? null),
  };
}

function drawMemoryCanvas() {
  const layout = memoryLayout();
  if (!layout.template) return;
  const ratio = COLLAGE_RATIOS[layout.ratioKey];
  const canvas = memoryEls.canvas;
  const scale = memory.ready ? 1 : 0.5; // full size only once the real photos are in
  canvas.width = Math.round(ratio.width * scale);
  canvas.height = Math.round(ratio.height * scale);
  const context = canvas.getContext('2d');
  const images = memoryDrawImages(memory.ready ? 'full' : 'preview');
  const cells = drawCollage(context, { ...layout, scale }, images);
  context.save();
  context.scale(scale, scale);
  drawSignature(context, ratio.width, ratio.height, memorySettings().signature, {
    logo: memory.logo, background: COLLAGE_BACKGROUNDS[layout.backgroundKey],
  });
  context.restore();
  if (memory.swapFrom >= 0 && cells[memory.swapFrom]) {
    const cell = cells[memory.swapFrom];
    context.save();
    context.scale(scale, scale);
    context.strokeStyle = '#d49a52';
    context.lineWidth = 10;
    context.strokeRect(cell.x + 5, cell.y + 5, cell.width - 10, cell.height - 10);
    context.restore();
  }
  for (const piece of splitPieces(layout.ratioKey).slice(1)) {
    context.save();
    context.scale(scale, scale);
    // Where the post is cut into two pictures (screen only, not exported).
    context.setLineDash([28, 18]);
    context.strokeStyle = 'rgba(212,154,82,.9)';
    context.lineWidth = 8;
    context.beginPath();
    context.moveTo(piece.x, 0);
    context.lineTo(piece.x, piece.height);
    context.stroke();
    context.restore();
  }
  refreshMemoryThumbs();
  if (memory.ready) {
    // Typing a signature redraws on every key; build the files once it settles.
    clearTimeout(memory.buildTimer);
    // Files of the previous look are stale now (a save waits for new ones).
    memory.files = null;
    memoryEls.shareCollage.disabled = true;
    memoryEls.sharePhotos.disabled = true;
    memory.buildTimer = setTimeout(buildMemoryFiles, 350);
  }
}

// 統一色調: each photo nudged toward the set's average colour and contrast.
// The correction is worked out per set (preview or rendered photos) and the
// corrected copies are kept until the set changes.
const MEMORY_HARMONY_EDGE = 96;
function memoryHarmonyParams(kind) {
  const key = `${kind}:${[...memory.order].sort().join(',')}`;
  if (memory.harmony?.key === key) return memory.harmony;
  const sources = memory.order.map((id) => memory.images.get(id)?.[kind] ?? null);
  if (sources.some((source) => !source)) return null;
  const sample = document.createElement('canvas');
  sample.width = MEMORY_HARMONY_EDGE;
  sample.height = MEMORY_HARMONY_EDGE;
  const context = sample.getContext('2d', { willReadFrequently: true });
  const stats = sources.map((source) => {
    context.clearRect(0, 0, MEMORY_HARMONY_EDGE, MEMORY_HARMONY_EDGE);
    context.drawImage(source, 0, 0, MEMORY_HARMONY_EDGE, MEMORY_HARMONY_EDGE);
    return channelStats(context.getImageData(0, 0, MEMORY_HARMONY_EDGE, MEMORY_HARMONY_EDGE).data);
  });
  const params = harmonyParams(stats);
  memory.harmony = { key, params: new Map(memory.order.map((id, index) => [id, params[index]])) };
  return memory.harmony;
}

function memoryHarmonized(id, kind) {
  const entry = memory.images.get(id);
  const source = entry?.[kind];
  const harmony = source ? memoryHarmonyParams(kind) : null;
  const params = harmony?.params.get(id);
  if (!params) return null;
  const cacheKey = `${kind}Harmony`;
  if (entry[cacheKey]?.key === harmony.key) return entry[cacheKey].canvas;
  const canvas = document.createElement('canvas');
  canvas.width = source.naturalWidth || source.width;
  canvas.height = source.naturalHeight || source.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(source, 0, 0);
  const data = context.getImageData(0, 0, canvas.width, canvas.height);
  applyHarmony(data.data, params);
  context.putImageData(data, 0, 0);
  entry[cacheKey] = { key: harmony.key, canvas };
  return canvas;
}

function memoryDrawImages(kind) {
  return memory.order.map((id) => {
    const source = memory.images.get(id)?.[kind];
    if (!source) return null;
    return (memoryEls.harmony.checked ? memoryHarmonized(id, kind) : null) ?? source;
  });
}

function canvasBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('無法產生 JPEG'))), 'image/jpeg', 0.92);
  });
}

function memoryFileStem() {
  const first = memoryPhotos()[0];
  let day = '';
  try {
    if (first?.capturedAt) {
      day = new Intl.DateTimeFormat('en-CA', { timeZone: first.captureTimezone || undefined, year: 'numeric', month: '2-digit', day: '2-digit' })
        .format(new Date(first.capturedAt)).replaceAll('-', '');
    }
  } catch { /* no date in the name */ }
  return `LR-Film-回憶${day ? `-${day}` : ''}`;
}

// Files are made ahead of the tap: iOS opens the share sheet only while the
// tap is still active, so the click handler must not wait on anything.
async function buildMemoryFiles() {
  const token = memory.renderToken;
  memory.files = null;
  memoryEls.shareCollage.disabled = true;
  try {
    const layout = memoryLayout();
    const ratio = COLLAGE_RATIOS[layout.ratioKey];
    const pieces = splitPieces(layout.ratioKey);
    const blobs = [];
    // A clean full-size canvas: the on-screen one may carry the swap outline.
    const clean = document.createElement('canvas');
    clean.width = ratio.width;
    clean.height = ratio.height;
    const signature = memorySettings().signature;
    const logo = await memoryLogo(signature);
    drawCollage(clean.getContext('2d'), layout, memoryDrawImages('full'));
    drawSignature(clean.getContext('2d'), ratio.width, ratio.height, signature, {
      logo, background: COLLAGE_BACKGROUNDS[layout.backgroundKey],
    });
    for (const piece of pieces) {
      if (pieces.length === 1) { blobs.push(await canvasBlob(clean)); break; }
      const part = document.createElement('canvas');
      part.width = piece.width;
      part.height = piece.height;
      part.getContext('2d').drawImage(clean, piece.x, 0, piece.width, piece.height, 0, 0, piece.width, piece.height);
      blobs.push(await canvasBlob(part));
    }
    if (token !== memory.renderToken) return;
    const stem = memoryFileStem();
    memory.files = blobs.map((blob, index) => new File([blob], `${stem}${blobs.length > 1 ? `-${index + 1}of${blobs.length}` : ''}.jpg`, { type: 'image/jpeg' }));
    memoryEls.shareCollage.textContent = pieces.length > 1 ? `分享拼貼（${pieces.length} 張連拼）` : '分享拼貼';
    memoryEls.shareCollage.disabled = false;
    memory.photoFiles = await memoryPhotoFiles(signature, logo);
    if (token !== memory.renderToken) return;
    memoryEls.sharePhotos.textContent = `分享單張（${memory.photoFiles.length} 張輪播）`;
    memoryEls.sharePhotos.disabled = !memory.photoFiles.length;
  } catch (error) {
    if (token === memory.renderToken) statusText(memoryEls.renderStatus, `拼貼產生失敗：${error.message}`);
  }
}

// Single photos as shared: the rendered JPEG itself, or, with a signature,
// redrawn with it (a fresh JPEG without the camera's metadata).
async function memoryPhotoFiles(signature, logo) {
  const files = [];
  for (const photo of memoryPhotos()) {
    const entry = memory.images.get(photo.id);
    if (!entry?.blob) continue;
    const name = `${photo.name.replace(/\.[^.]+$/u, '')}.jpg`;
    const harmonized = memoryEls.harmony.checked ? memoryHarmonized(photo.id, 'full') : null;
    if (harmonized) {
      const canvas = document.createElement('canvas');
      canvas.width = harmonized.width;
      canvas.height = harmonized.height;
      const context = canvas.getContext('2d');
      context.drawImage(harmonized, 0, 0);
      if (signature.enabled && signature.photos) drawSignature(context, canvas.width, canvas.height, signature, { logo });
      files.push(new File([await canvasBlob(canvas)], name, { type: 'image/jpeg' }));
      continue;
    }
    if (!(signature.enabled && signature.photos)) {
      files.push(new File([entry.blob], name, { type: 'image/jpeg' }));
      continue;
    }
    const canvas = document.createElement('canvas');
    canvas.width = entry.full.width;
    canvas.height = entry.full.height;
    const context = canvas.getContext('2d');
    context.drawImage(entry.full, 0, 0);
    drawSignature(context, canvas.width, canvas.height, signature, { logo });
    files.push(new File([await canvasBlob(canvas)], name, { type: 'image/jpeg' }));
  }
  return files;
}

// Edited RAWs go through the same render as 存到 iPhone (reused when nothing
// changed); the rest use the camera's own JPEG preview at 1600 px.
async function prepareMemoryShare() {
  const photos = memoryPhotos();
  if (!photos.length || memory.preparing) return;
  const token = memory.renderToken;
  memory.preparing = true;
  memoryEls.shareCollage.disabled = true;
  memoryEls.sharePhotos.disabled = true;
  memoryEls.shareCollage.textContent = '準備中…';
  memoryEls.sharePhotos.textContent = '準備中…';
  // Every RAW is offered: the server renders the edited ones and skips the
  // rest, so edits made a moment ago in the viewer count too.
  const edited = photos.filter((photo) => photo.mediaType === 'raw');
  try {
    const exported = new Map();
    if (edited.length) {
      statusText(memoryEls.renderStatus, '套用編修中…', { warn: false });
      const result = await requestJson('/api/iphone-exports/batch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mediaIds: edited.map((photo) => photo.id) }),
      });
      let jobs = result.jobs;
      while (!summarizeIphoneBatch(jobs).settled) {
        await new Promise((resolve) => { setTimeout(resolve, 1500); });
        if (token !== memory.renderToken) return;
        const done = summarizeIphoneBatch(jobs).completed;
        statusText(memoryEls.renderStatus, `套用編修中（${done}／${jobs.length}）…`, { warn: false });
        ({ jobs } = await requestJson(`/api/iphone-exports?ids=${encodeURIComponent(jobs.map((job) => job.id).join(','))}`));
      }
      for (const job of jobs) if (job.status === 'completed' && job.downloadUrl) exported.set(job.mediaId, job.downloadUrl);
    }
    statusText(memoryEls.renderStatus, '載入高畫質照片…', { warn: false });
    let fallbacks = 0;
    for (const photo of photos) {
      let url = exported.get(photo.id);
      if (!url) {
        if (photo.isEdited) fallbacks += 1;
        url = `/api/photos/${encodeURIComponent(photo.id)}/preview?size=1600`;
      } else {
        photo.isEdited = true;
      }
      const response = await fetch(url, { headers: { Accept: 'image/jpeg' } });
      if (!response.ok) throw new Error(`讀取 ${photo.name} 失敗（HTTP ${response.status}）`);
      const blob = await response.blob();
      // Decoded straight from the bytes: the page policy keeps blob: URLs out
      // of <img>, and EXIF orientation is applied like the browser would.
      const full = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      memory.images.get(photo.id)?.full?.close?.();
      memory.images.set(photo.id, { ...memory.images.get(photo.id), full, blob });
    }
    if (token !== memory.renderToken) return;
    memory.ready = true;
    renderMemoryPicks();
    statusText(memoryEls.renderStatus, fallbacks
      ? `${fallbacks} 張編修成品未完成，改用相機直出。已準備好，按下方按鈕分享。`
      : '已換成編修後的成品，準備好了：按下方按鈕分享。', { warn: Boolean(fallbacks) });
    drawMemoryCanvas();
  } catch (error) {
    if (token === memory.renderToken) {
      statusText(memoryEls.renderStatus, `準備失敗：${error.message}`);
      memoryEls.shareCollage.disabled = false;
      memoryEls.sharePhotos.disabled = false;
      memoryEls.shareCollage.textContent = '套用編修並準備分享';
      memoryEls.sharePhotos.textContent = '準備單張（輪播）';
    }
  } finally {
    if (token === memory.renderToken) memory.preparing = false;
  }
}

function shareOrDownload(files) {
  if (!files?.length) return;
  if (canShareIphoneFiles(files)) {
    navigator.share({ files }).catch((error) => {
      if (error?.name !== 'AbortError') statusText(memoryEls.renderStatus, `分享失敗：${error.message}`);
    });
    return;
  }
  for (const file of files) {
    const url = URL.createObjectURL(file);
    const anchor = Object.assign(document.createElement('a'), { href: url, download: file.name, hidden: true });
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

memoryEls.dock?.addEventListener('click', openMemory);
memoryEls.roll?.addEventListener('click', rollMemory);
memoryEls.back?.addEventListener('click', () => { if (memory.index > 0) { memory.index -= 1; showMemoryDraw(); } });
memoryEls.forward?.addEventListener('click', () => {
  if (memory.index < memory.history.length - 1) { memory.index += 1; showMemoryDraw(); }
});
memoryEls.dialog?.addEventListener('click', (event) => {
  const countButton = event.target.closest('[data-memory-count]');
  if (!countButton) return;
  saveMemorySettings({ count: Number(countButton.dataset.memoryCount) });
  for (const button of memoryEls.dialog.querySelectorAll('[data-memory-count]')) button.classList.toggle('active', button === countButton);
  rollMemory();
});
memoryEls.prefer?.addEventListener('change', () => { saveMemorySettings({ prefer: memoryEls.prefer.value }); rollMemory(); });
memoryEls.scopeMode?.addEventListener('change', () => {
  saveMemorySettings({ scope: memoryEls.scopeMode.value });
  updateMemoryScopeNote();
  updateMemoryDock();
  Object.assign(memory, { scopeKey: memoryScopeQuery().toString(), history: [], index: -1, order: [] });
  memory.pinned.clear();
  rollMemory();
});
memoryEls.ratio?.addEventListener('change', updateMemoryRatioNote);
memoryEls.dialog?.addEventListener('click', (event) => {
  const button = event.target.closest('[data-memory-platform]');
  if (!button) return;
  renderMemoryPlatform(button.dataset.memoryPlatform);
  saveMemorySettings({ platform: button.dataset.memoryPlatform, ratio: memoryEls.ratio.value });
  drawMemoryCanvas();
});
for (const [element, field] of [[memoryEls.ratio, 'ratio'], [memoryEls.gutter, 'gutter'], [memoryEls.background, 'background']]) {
  element?.addEventListener('change', () => { saveMemorySettings({ [field]: element.value }); drawMemoryCanvas(); });
}
// Canvas gestures: drag moves the photo inside its cell, two fingers or the
// wheel zoom, a tap selects a cell (zoom slider below) and a tap on another
// cell swaps the two.
function memoryCanvasPoint(event) {
  const layout = memoryLayout();
  const ratio = COLLAGE_RATIOS[layout.ratioKey];
  const box = memoryEls.canvas.getBoundingClientRect();
  return {
    x: ((event.clientX - box.left) / box.width) * ratio.width,
    y: ((event.clientY - box.top) / box.height) * ratio.height,
    scale: ratio.width / box.width,
  };
}

function memoryCellImage(index) {
  const entry = memory.images.get(memory.order[index]);
  const image = (memory.ready ? entry?.full : null) ?? entry?.preview ?? null;
  return image ? { image, width: image.naturalWidth || image.width, height: image.naturalHeight || image.height } : null;
}

let memoryDrawQueued = false;
function queueMemoryDraw() {
  if (memoryDrawQueued) return;
  memoryDrawQueued = true;
  requestAnimationFrame(() => { memoryDrawQueued = false; drawMemoryCanvas(); });
}

function setMemoryZoom(index, zoom) {
  const id = memory.order[index];
  if (!id) return;
  const current = memory.adjusts.get(id) ?? {};
  const source = memoryCellImage(index);
  const cell = collageCells(memoryLayout().template, memoryEls.ratio.value, memoryEls.gutter.value)[index];
  const next = { ...current, zoom: Math.min(MAX_CELL_ZOOM, Math.max(1, zoom)) };
  memory.adjusts.set(id, source && cell ? panAdjust(next, source.width, source.height, cell, 0, 0, memory.faces.get(id) ?? null) : next);
  queueMemoryDraw();
}


// 調整照片: dragging and zooming only while this is on, so the preview can
// be scrolled past with a finger otherwise.
let memoryAdjusting = false;
function setMemoryAdjusting(on) {
  memoryAdjusting = Boolean(on);
  memoryEls.adjust.setAttribute('aria-pressed', String(memoryAdjusting));
  memoryEls.adjust.textContent = memoryAdjusting ? '✓ 完成調整' : '✋ 調整照片';
  memoryEls.canvas.classList.toggle('adjusting', memoryAdjusting);
}

const memoryPointers = new Map();
let memoryGesture = null;
let memoryLastTap = null;
memoryEls.canvas?.addEventListener('pointerdown', (event) => {
  const layout = memoryLayout();
  if (!layout.template) return;
  if (memoryAdjusting) memoryEls.canvas.setPointerCapture(event.pointerId);
  memoryPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  const point = memoryCanvasPoint(event);
  const cells = collageCells(layout.template, layout.ratioKey, layout.gutterKey);
  if (memoryPointers.size === 1) {
    const index = cellAt(cells, point.x, point.y);
    memoryGesture = { index, cell: cells[index], start: point, adjust: memory.adjusts.get(memory.order[index]) ?? null, moved: false, pinch: null };
  } else if (memoryAdjusting && memoryPointers.size === 2 && memoryGesture?.index >= 0) {
    const [a, b] = [...memoryPointers.values()];
    memoryGesture.pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y), zoom: memory.adjusts.get(memory.order[memoryGesture.index])?.zoom ?? 1 };
    memoryGesture.moved = true;
  }
});
memoryEls.canvas?.addEventListener('pointermove', (event) => {
  if (!memoryPointers.has(event.pointerId) || !memoryGesture || memoryGesture.index < 0) return;
  memoryPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  const gesture = memoryGesture;
  if (!memoryAdjusting) {
    // Not adjusting: a slide is a scroll, not a tap.
    const point = memoryCanvasPoint(event);
    if (Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) >= 6 * point.scale) gesture.moved = true;
    return;
  }
  if (gesture.pinch && memoryPointers.size >= 2) {
    const [a, b] = [...memoryPointers.values()];
    setMemoryZoom(gesture.index, gesture.pinch.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / gesture.pinch.distance));
    return;
  }
  const point = memoryCanvasPoint(event);
  const dx = point.x - gesture.start.x;
  const dy = point.y - gesture.start.y;
  if (!gesture.moved && Math.hypot(dx, dy) < 6 * point.scale) return;
  gesture.moved = true;
  const source = memoryCellImage(gesture.index);
  if (!source || !gesture.cell) return;
  memory.adjusts.set(memory.order[gesture.index], panAdjust(gesture.adjust, source.width, source.height, gesture.cell, dx, dy,
    memory.faces.get(memory.order[gesture.index]) ?? null));
  queueMemoryDraw();
});
function endMemoryPointer(event) {
  if (!memoryPointers.delete(event.pointerId)) return;
  const gesture = memoryGesture;
  if (memoryPointers.size > 0) return;
  memoryGesture = null;
  if (!gesture || gesture.moved || gesture.index < 0 || event.type === 'pointercancel') return;
  const index = gesture.index;
  // Taps only swap: the first marks a cell, a tap on another swaps the two.
  // While adjusting, two quick taps on one cell restore its framing.
  const now = Date.now();
  const doubleTap = memoryAdjusting && memoryLastTap?.index === index && now - memoryLastTap.at < 350;
  memoryLastTap = { index, at: now };
  if (doubleTap) {
    memory.adjusts.delete(memory.order[index]);
    memory.swapFrom = -1;
    memoryLastTap = null;
    drawMemoryCanvas();
    return;
  }
  if (memory.swapFrom < 0 || memory.swapFrom === index) {
    memory.swapFrom = memory.swapFrom === index ? -1 : index;
  } else {
    const order = [...memory.order];
    [order[memory.swapFrom], order[index]] = [order[index], order[memory.swapFrom]];
    memory.order = order;
    memory.swapFrom = -1;
    renderMemoryPicks();
  }
  drawMemoryCanvas();
}
memoryEls.canvas?.addEventListener('pointerup', endMemoryPointer);
memoryEls.canvas?.addEventListener('pointercancel', endMemoryPointer);
memoryEls.canvas?.addEventListener('wheel', (event) => {
  const layout = memoryLayout();
  if (!layout.template || !memoryAdjusting) return;
  const point = memoryCanvasPoint(event);
  const index = cellAt(collageCells(layout.template, layout.ratioKey, layout.gutterKey), point.x, point.y);
  if (index < 0) return;
  event.preventDefault();
  const zoom = memory.adjusts.get(memory.order[index])?.zoom ?? 1;
  setMemoryZoom(index, zoom * Math.exp(-event.deltaY * 0.0015));
}, { passive: false });
memoryEls.adjust?.addEventListener('click', () => setMemoryAdjusting(!memoryAdjusting));
memoryEls.outfit?.addEventListener('change', () => { saveMemorySettings({ outfit: memoryEls.outfit.checked }); rollMemory(); });
memoryEls.harmony?.addEventListener('change', () => { saveMemorySettings({ harmony: memoryEls.harmony.checked }); drawMemoryCanvas(); });
memoryEls.shareCollage?.addEventListener('click', () => {
  if (!memory.ready) { prepareMemoryShare(); return; }
  shareOrDownload(memory.files);
});
memoryEls.sharePhotos?.addEventListener('click', () => {
  if (!memory.ready) { prepareMemoryShare(); return; }
  shareOrDownload(memory.photoFiles);
});
for (const element of [memoryEls.signatureEnabled, memoryEls.signaturePosition, memoryEls.signatureSize,
  memoryEls.signatureFont, memoryEls.signatureColor, memoryEls.signaturePhotos]) {
  element?.addEventListener('change', signatureChanged);
}
memoryEls.signatureText?.addEventListener('input', signatureChanged);
memoryEls.signatureFile?.addEventListener('change', async () => {
  const file = memoryEls.signatureFile.files?.[0];
  memoryEls.signatureFile.value = '';
  if (!file) return;
  try {
    const image = await signatureLogoFromFile(file);
    const signature = { ...readSignatureControls(), image, enabled: true };
    saveMemorySettings({ signature });
    if (memorySettings().signature.image !== image) throw new Error('瀏覽器空間不足，無法記住標誌');
    writeSignatureControls(memorySettings().signature);
    await memoryLogo(memorySettings().signature);
    drawMemoryCanvas();
  } catch (error) {
    statusText(memoryEls.renderStatus, `標誌載入失敗：${error.message}`);
  }
});
memoryEls.signatureClear?.addEventListener('click', () => {
  const signature = { ...readSignatureControls(), image: '' };
  memory.logo = null;
  memory.logoSource = '';
  saveMemorySettings({ signature });
  writeSignatureControls(memorySettings().signature);
  drawMemoryCanvas();
});

// Tap a drawn photo: open it in the viewer with the editor showing; swiping
// moves through this draw. Closing the viewer comes back here, and the next
// 準備分享 picks up the new edits.
async function openMemoryEditor(mediaId) {
  const draw = currentMemoryDraw();
  if (!draw || memory.viewerOpen) return;
  memory.viewerOpen = true;
  memory.wasReady = memory.ready;
  memory.revisions = await memoryRecipeRevisions(draw.photos);
  memoryEls.dialog.close();
  await openSimilarityViewer({ captures: memory.order.map((id) => ({ mediaId: id })) }, mediaId);
  if (!elements.viewer.open) {
    memory.viewerOpen = false;
    memoryEls.dialog.showModal();
    return;
  }
  setEditorOpen(true);
}

elements.viewer.addEventListener('close', async () => {
  if (!memory.viewerOpen) return;
  memory.viewerOpen = false;
  memoryEls.dialog.showModal();
  const draw = currentMemoryDraw();
  if (!draw) return;
  const before = memory.revisions ?? new Map();
  const after = await memoryRecipeRevisions(draw.photos);
  const changed = [...after].some(([id, revision]) => revision !== before.get(id));
  if (!changed && memory.wasReady) {
    renderMemoryPicks();
    return;
  }
  resetMemoryOutput();
  renderMemoryPicks();
  drawMemoryCanvas();
  // New edits: render them right away so the thumbnails and the layout pick
  // up the new colours without another tap.
  if (changed || memory.wasReady) {
    statusText(memoryEls.renderStatus, '偵測到編修變更，正在更新縮圖與排版…', { warn: false });
    prepareMemoryShare();
  }
});

// recipe revision per photo (and isEdited kept up to date on the photo).
async function memoryRecipeRevisions(photos) {
  const revisions = new Map();
  await Promise.all(photos.map(async (photo) => {
    try {
      const { recipe } = await requestJson(`/api/photos/${encodeURIComponent(photo.id)}/recipe`);
      if (typeof recipe?.isEdited === 'boolean') photo.isEdited = recipe.isEdited;
      revisions.set(photo.id, `${recipe?.revision ?? 0}:${recipe?.updatedAt ?? ''}`);
    } catch { revisions.set(photo.id, null); }
  }));
  return revisions;
}

// --- 存到主機 / 已存的排版 -------------------------------------------------

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('無法讀取圖片'));
    reader.readAsDataURL(blob);
  });
}

async function waitForMemoryFiles(token, timeoutMs = 120_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (token !== memory.renderToken) throw new Error('排版已變更，請再按一次');
    if (memory.ready && memory.files?.length && !memory.preparing) return memory.files;
    await new Promise((resolve) => { setTimeout(resolve, 250); });
  }
  throw new Error('準備逾時');
}

async function saveMemoryLayout() {
  const draw = currentMemoryDraw();
  if (!draw || !memory.order.length) return;
  memoryEls.save.disabled = true;
  memoryEls.save.textContent = '存檔中…';
  try {
    if (!memory.ready && !memory.preparing) prepareMemoryShare();
    let token = memory.renderToken;
    // prepareMemoryShare keeps the token; the file build runs after it.
    const files = await waitForMemoryFiles(token);
    token = memory.renderToken;
    const layout = memoryLayout();
    const ratio = COLLAGE_RATIOS[layout.ratioKey];
    const settings = memorySettings();
    const body = {
      title: draw.day ? `${draw.day.replaceAll('-', '/')} 回憶` : '回憶',
      width: ratio.width,
      height: ratio.height,
      pieces: await Promise.all(files.map(blobToBase64)),
      layout: {
        photoIds: [...memory.order],
        templateKey: layout.template?.key ?? '',
        ratioKey: layout.ratioKey,
        platform: settings.platform,
        gutterKey: layout.gutterKey,
        backgroundKey: layout.backgroundKey,
        harmony: memoryEls.harmony.checked,
        adjusts: Object.fromEntries(memory.order.filter((id) => memory.adjusts.has(id)).map((id) => [id, memory.adjusts.get(id)])),
        signature: { ...settings.signature, image: undefined },
        day: draw.day ?? null,
      },
    };
    await requestJson('/api/memory-layouts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    statusText(memoryEls.renderStatus, '已存到主機：在「已存的排版」裡，其他裝置也看得到。', { warn: false });
    loadSavedMemoryLayouts();
  } catch (error) {
    statusText(memoryEls.renderStatus, `存到主機失敗：${error.message}`);
  } finally {
    memoryEls.save.textContent = '存到主機（其他裝置也看得到）';
    memoryEls.save.disabled = !memory.order.length;
  }
}

let memorySavedLayouts = [];
async function loadSavedMemoryLayouts() {
  try {
    ({ layouts: memorySavedLayouts } = await requestJson('/api/memory-layouts'));
  } catch {
    memorySavedLayouts = [];
  }
  memoryEls.savedCount.textContent = memorySavedLayouts.length ? `${memorySavedLayouts.length} 個` : '尚無';
  memoryEls.savedList.replaceChildren(...memorySavedLayouts.map((layout) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'memory-saved-item';
    const image = document.createElement('img');
    image.src = `/api/memory-layouts/${layout.id}/pieces/1`;
    image.alt = '';
    image.loading = 'lazy';
    const label = document.createElement('span');
    const pieces = layout.pieces > 1 ? ` · ${layout.pieces} 張連拼` : '';
    label.textContent = `${layout.title}${pieces}`;
    button.append(image, label);
    button.addEventListener('click', () => openSavedMemoryLayout(layout));
    return button;
  }));
}

let memorySavedOpen = null;
async function openSavedMemoryLayout(layout) {
  memorySavedOpen = { layout, files: null, deleteArmed: false };
  memoryEls.savedTitle.textContent = layout.title;
  memoryEls.savedDelete.textContent = '刪除';
  memoryEls.savedShare.disabled = true;
  memoryEls.savedPieces.replaceChildren(...Array.from({ length: layout.pieces }, (_, index) => {
    const image = document.createElement('img');
    image.src = `/api/memory-layouts/${layout.id}/pieces/${index + 1}`;
    image.alt = `${layout.title} 第 ${index + 1} 張`;
    return image;
  }));
  memoryEls.savedView.hidden = false;
  memoryEls.savedView.scrollIntoView({ block: 'start' });
  // Files ready before the tap (iOS opens the share sheet only from a tap).
  try {
    const files = await Promise.all(Array.from({ length: layout.pieces }, async (_, index) => {
      const response = await fetch(`/api/memory-layouts/${layout.id}/pieces/${index + 1}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const name = `LR-Film-${layout.title.replace(/[\\/:*?"<>|\s]+/gu, '-')}${layout.pieces > 1 ? `-${index + 1}of${layout.pieces}` : ''}.jpg`;
      return new File([await response.blob()], name, { type: 'image/jpeg' });
    }));
    if (memorySavedOpen?.layout.id === layout.id) {
      memorySavedOpen.files = files;
      memoryEls.savedShare.disabled = false;
    }
  } catch (error) {
    statusText(memoryEls.status, `讀取已存的排版失敗：${error.message}`, { warn: true });
  }
}

// Puts a saved layout back into the editor: same photos, order, template,
// size, framing and signature text. Edits made since then show when rendered.
async function editSavedMemoryLayout() {
  const saved = memorySavedOpen?.layout;
  if (!saved) return;
  const spec = saved.layout;
  try {
    const photos = await Promise.all(spec.photoIds.map(async (id) => (await requestJson(`/api/photos/${encodeURIComponent(id)}`)).photo));
    await memoryRecipeRevisions(photos);
    const settings = memorySettings();
    saveMemorySettings({
      count: photos.length,
      platform: spec.platform,
      ratio: spec.ratioKey,
      gutter: spec.gutterKey,
      background: spec.backgroundKey,
      harmony: spec.harmony,
      templates: { ...settings.templates, ...(spec.templateKey ? { [photos.length]: spec.templateKey } : {}) },
      signature: spec.signature ? { ...spec.signature, image: settings.signature.image } : settings.signature,
    });
    memory.adjusts = new Map([...memory.adjusts, ...Object.entries(spec.adjusts ?? {})]);
    memory.history = [...memory.history.slice(0, memory.index + 1), {
      photos, poolSize: photos.length, reused: false, day: spec.day, days: null, outfits: null, outfitSize: null, restored: true,
    }].slice(-MEMORY_HISTORY);
    memory.index = memory.history.length - 1;
    memoryEls.savedView.hidden = true;
    memorySavedOpen = null;
    memoryEls.dialog.close();
    openMemoryKeepingDraw();
  } catch (error) {
    statusText(memoryEls.status, `無法載入這個排版：${error.message}`, { warn: true });
  }
}

// 做拼貼 from the library selection: the chosen photos, in the order they
// were picked, go into the memory layout without touching the random draws'
// settings (scope, count of the dice, pins).
async function collageFromSelection() {
  const ids = selectionStills();
  if (ids.length < 1 || ids.length > 6) return;
  const button = document.querySelector('#collage-selection');
  if (button) button.disabled = true;
  try {
    const byId = new Map(photos.map((photo) => [photo.id, photo]));
    const chosen = await Promise.all(ids.map(async (id) => ({ ...(byId.get(id) ?? (await requestJson(`/api/photos/${encodeURIComponent(id)}`)).photo) })));
    await memoryRecipeRevisions(chosen);
    memory.history = [...memory.history.slice(0, memory.index + 1), {
      photos: chosen, poolSize: chosen.length, reused: false, day: null, days: null, outfits: null, outfitSize: null, selected: true,
    }].slice(-MEMORY_HISTORY);
    memory.index = memory.history.length - 1;
    memoryCountOverride = chosen.length;
    openMemoryKeepingDraw();
  } catch (error) {
    setNotice(`無法開啟拼貼：${error.message}`);
  } finally {
    updateSelectionToolbar();
  }
}
document.querySelector('#collage-selection')?.addEventListener('click', collageFromSelection);

// 分享連結（D-084）：選取的照片做成秘密連結，由 Mac 的分享服務經固定網址提供。
const shareLinkEls = {
  dialog: document.querySelector('#share-link-dialog'),
  detail: document.querySelector('#share-link-detail'),
  name: document.querySelector('#share-link-name'),
  days: document.querySelector('#share-link-days'),
  create: document.querySelector('#share-link-create'),
  result: document.querySelector('#share-link-result'),
  url: document.querySelector('#share-link-url'),
  copy: document.querySelector('#share-link-copy'),
  status: document.querySelector('#share-link-status'),
  items: document.querySelector('#share-link-items'),
};
let shareLinkIds = [];

function shareDate(iso) {
  const date = new Date(iso);
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

async function loadShareLinks() {
  try {
    const { enabled, shares } = await requestJson('/api/shares');
    shareLinkEls.create.disabled = !enabled || !shareLinkIds.length;
    if (!enabled) shareLinkEls.status.textContent = '分享服務尚未在 Mac 上設定（LR_FILM_SHARE_PORT／LR_FILM_SHARE_BASE_URL）。';
    shareLinkEls.items.replaceChildren(...shares.map((share) => {
      const row = document.createElement('li');
      row.classList.toggle('ended', share.state !== 'active');
      const label = document.createElement('span');
      const state = share.state === 'active' ? `到 ${shareDate(share.expiresAt)}` : share.state === 'revoked' ? '已撤銷' : '已過期';
      label.textContent = `${share.title || '未命名'}・${share.count} 張・${state}`;
      row.append(label);
      if (share.state === 'active') {
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.textContent = '複製';
        copy.addEventListener('click', () => copyShareLink(share.url));
        const revoke = document.createElement('button');
        revoke.type = 'button';
        revoke.textContent = '撤銷';
        revoke.addEventListener('click', async () => {
          if (revoke.dataset.armed !== '1') { revoke.dataset.armed = '1'; revoke.textContent = '確定撤銷？'; return; }
          revoke.disabled = true;
          try {
            await requestJson(`/api/shares/${encodeURIComponent(share.id)}/revoke`, { method: 'POST' });
            await loadShareLinks();
          } catch (error) {
            shareLinkEls.status.textContent = `撤銷失敗：${error.message}`;
            revoke.disabled = false;
          }
        });
        row.append(copy, revoke);
      }
      return row;
    }));
  } catch (error) {
    shareLinkEls.status.textContent = `讀取分享清單失敗：${error.message}`;
  }
}

async function copyShareLink(url) {
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    shareLinkEls.status.textContent = '已複製連結。';
  } catch {
    shareLinkEls.url.select();
    shareLinkEls.status.textContent = '請長按網址手動複製。';
  }
}

function openShareLinks() {
  shareLinkIds = selectionStills().slice(0, SHARE_LINK_LIMIT);
  shareLinkEls.detail.textContent = `已選 ${shareLinkIds.length} 張照片（影片不分享）。`;
  shareLinkEls.result.hidden = true;
  shareLinkEls.status.textContent = '';
  shareLinkEls.create.disabled = !shareLinkIds.length;
  shareLinkEls.dialog.showModal();
  loadShareLinks();
}

shareLinkEls.create?.addEventListener('click', async () => {
  if (!shareLinkIds.length) return;
  shareLinkEls.create.disabled = true;
  shareLinkEls.status.textContent = '建立中…';
  try {
    const { share, skipped } = await requestJson('/api/shares', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mediaIds: shareLinkIds, days: Number(shareLinkEls.days.value), title: shareLinkEls.name.value }),
    });
    shareLinkEls.url.value = share.url ?? '';
    shareLinkEls.result.hidden = false;
    shareLinkEls.status.textContent = `已建立（${share.count} 張，到 ${shareDate(share.expiresAt)}）。編修成品在背景算圖，對方頁面會顯示「處理中」直到完成。`
      + (skipped.length ? `略過 ${skipped.length} 項：${skipped.map((entry) => `${entry.name || entry.mediaId}（${entry.reason}）`).join('、')}` : '');
    await loadShareLinks();
  } catch (error) {
    shareLinkEls.status.textContent = `建立失敗：${error.message}`;
    shareLinkEls.create.disabled = false;
  }
});
shareLinkEls.copy?.addEventListener('click', () => copyShareLink(shareLinkEls.url.value));
document.querySelector('#share-link-selection')?.addEventListener('click', openShareLinks);

memoryEls.save?.addEventListener('click', saveMemoryLayout);
memoryEls.savedClose?.addEventListener('click', () => { memoryEls.savedView.hidden = true; memorySavedOpen = null; });
memoryEls.savedShare?.addEventListener('click', () => shareOrDownload(memorySavedOpen?.files));
memoryEls.savedEdit?.addEventListener('click', editSavedMemoryLayout);
memoryEls.savedDelete?.addEventListener('click', async () => {
  if (!memorySavedOpen) return;
  // Two taps instead of a confirm dialog.
  if (!memorySavedOpen.deleteArmed) {
    memorySavedOpen.deleteArmed = true;
    memoryEls.savedDelete.textContent = '再按一次刪除';
    setTimeout(() => {
      if (memorySavedOpen) { memorySavedOpen.deleteArmed = false; memoryEls.savedDelete.textContent = '刪除'; }
    }, 4000);
    return;
  }
  try {
    await requestJson(`/api/memory-layouts/${memorySavedOpen.layout.id}`, { method: 'DELETE' });
    memoryEls.savedView.hidden = true;
    memorySavedOpen = null;
    loadSavedMemoryLayouts();
  } catch (error) {
    statusText(memoryEls.status, `刪除失敗：${error.message}`, { warn: true });
  }
});
window.addEventListener('online', updateMemoryDock);
window.addEventListener('offline', updateMemoryDock);
updateMemoryDock();

document.querySelector('#apply-previous')?.addEventListener('click', applyPreviousRecipe);

// Long press on a photo (touch): starts multi-select with that photo; while
// selecting, a long press selects the run from the last picked photo to it.
(() => {
  let press = null;
  const cancel = () => { if (press) clearTimeout(press.timer); press = null; };
  elements.gallery.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse') return;
    const card = event.target.closest('.card[data-id]');
    if (!card) return;
    cancel();
    press = {
      x: event.clientX, y: event.clientY, id: card.dataset.id,
      timer: setTimeout(() => {
        const id = press?.id;
        press = null;
        if (!id) return;
        suppressCardClickUntil = performance.now() + 700;
        navigator.vibrate?.(15);
        if (!selectionMode) {
          toggleSelectionMode();
          togglePhotoSelection(id);
          selectionAnchor = id;
        } else {
          selectRangeTo(id);
        }
      }, 500),
    };
  });
  elements.gallery.addEventListener('pointermove', (event) => {
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) cancel();
  });
  for (const type of ['pointerup', 'pointercancel', 'scroll']) elements.gallery.addEventListener(type, cancel, { passive: true });
  // The long press is ours: no image menu on top of it.
  elements.gallery.addEventListener('contextmenu', (event) => {
    if (event.target.closest('.card') && (press || performance.now() < suppressCardClickUntil)) event.preventDefault();
  });
})();

// 多選操作 drawer: the less frequent batch actions, opened from the bar.
// It lives at the top of the page: inside the sticky bar (which has a
// backdrop filter) a fixed element would be confined to the bar.
for (const id of ['batch-drawer-scrim', 'batch-drawer']) {
  const element = document.querySelector(`#${id}`);
  if (element) document.body.append(element);
}
function setBatchDrawerOpen(open) {
  const drawer = document.querySelector('#batch-drawer');
  if (!drawer) return;
  drawer.hidden = !open;
  document.querySelector('#batch-drawer-scrim').hidden = !open;
  document.querySelector('#open-batch-drawer')?.setAttribute('aria-expanded', String(open));
  if (open) drawer.querySelector('#close-batch-drawer')?.focus();
}
document.querySelector('#open-batch-drawer')?.addEventListener('click', () => {
  // While saving to the album, the button leads to its progress panel.
  if (iphoneBatch && !elements.iphoneBatchPanel.hidden) {
    revealIphoneBatch();
    return;
  }
  setBatchDrawerOpen(true);
});
document.querySelector('#close-batch-drawer')?.addEventListener('click', () => setBatchDrawerOpen(false));
document.querySelector('#batch-drawer-scrim')?.addEventListener('click', () => setBatchDrawerOpen(false));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !document.querySelector('#batch-drawer')?.hidden) setBatchDrawerOpen(false);
});
// Actions that open their own panel or dialog put the drawer away first;
// marking, styles and copy/paste keep it open for the next step.
for (const id of ['share-batch-iphone', 'collage-selection', 'share-link-selection', 'analyze-similar', 'open-location',
  'open-time-correction', 'download-manifest', 'create-portability-package', 'discard-batch']) {
  document.querySelector(`#${id}`)?.addEventListener('click', () => setBatchDrawerOpen(false));
}

// Closing the viewer: stay where the gallery was, or bring the last photo
// looked at into view if it is off screen; focus its card without scrolling
// (the browser would otherwise jump to the card that opened the viewer, or
// to the top when that card was redrawn).
elements.viewer.addEventListener('close', () => {
  const lastId = visiblePhotos[selectedIndex]?.id;
  const returnScroll = viewerReturnScroll;
  viewerReturnScroll = null;
  requestAnimationFrame(() => {
    const card = lastId ? elements.gallery.querySelector(`.card[data-id="${CSS.escape(lastId)}"]`) : null;
    if (returnScroll !== null) window.scrollTo(0, returnScroll);
    if (!card) return;
    card.focus({ preventScroll: true });
    const box = card.getBoundingClientRect();
    if (box.bottom < 0 || box.top > window.innerHeight) card.scrollIntoView({ block: 'center' });
  });
});

// ---------------------------------------------------------------------------
// 挑片快捷鍵 (Lightroom keys): P 精選, X 淘汰候選, U 取消旗幟, 0–5 星等,
// 6–9 紅黃綠藍. In the viewer they mark the photo shown (and move on when
// 自動跳下一張 is on); in the grid they mark the focused card, and the arrow
// keys move between cards.
// ---------------------------------------------------------------------------

const AUTO_ADVANCE_KEY = 'lr-film-auto-advance';
const MARKER_COLOR_KEYS = { 6: 'red', 7: 'yellow', 8: 'green', 9: 'blue' };

function markerShortcut(event) {
  if (event.shiftKey && !/^[0-9]$/u.test(event.key)) return null;
  const key = event.key.toLowerCase();
  if (key === 'p') return ['flag', 'pick'];
  if (key === 'x') return ['flag', 'reject'];
  if (key === 'u') return ['flag', 'none'];
  if (/^[0-5]$/u.test(key)) return ['rating', key];
  if (MARKER_COLOR_KEYS[key]) return ['color', MARKER_COLOR_KEYS[key]];
  return null;
}

function autoAdvance() {
  try { return localStorage.getItem(AUTO_ADVANCE_KEY) === '1'; } catch { return false; }
}

function setAutoAdvance(on) {
  try { localStorage.setItem(AUTO_ADVANCE_KEY, on ? '1' : '0'); } catch { /* per device */ }
  const box = document.querySelector('#auto-advance');
  if (box) box.checked = on;
  showToast(on ? '自動跳下一張：開（標記後跳到下一張）' : '自動跳下一張：關');
}

document.querySelector('#auto-advance')?.addEventListener('change', (event) => setAutoAdvance(event.target.checked));
if (document.querySelector('#auto-advance')) document.querySelector('#auto-advance').checked = autoAdvance();

function gridColumns() {
  const cards = [...elements.gallery.querySelectorAll('.card')];
  if (cards.length < 2) return 1;
  const top = cards[0].offsetTop;
  const index = cards.findIndex((card) => card.offsetTop !== top);
  return index < 0 ? cards.length : index;
}

document.addEventListener('keydown', (event) => {
  if (elements.viewer.open || typingTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
  if (document.querySelector('dialog[open]')) return;
  // Shift+A toggles 自動跳下一張 anywhere outside text fields.
  if (event.shiftKey && event.key.toLowerCase() === 'a') {
    event.preventDefault();
    setAutoAdvance(!autoAdvance());
    return;
  }
  const card = event.target.closest?.('.card[data-id]');
  const arrows = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -gridColumns(), ArrowDown: gridColumns() };
  if (event.key in arrows) {
    const cards = [...elements.gallery.querySelectorAll('.card[data-id]')];
    if (!cards.length) return;
    const index = card ? cards.indexOf(card) : -1;
    const next = cards[Math.min(cards.length - 1, Math.max(0, index < 0 ? 0 : index + arrows[event.key]))];
    event.preventDefault();
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'nearest' });
    // Near the end of what is loaded, fetch the next page.
    if (hasMore && cards.indexOf(next) > cards.length - gridColumns() * 2) loadPage({ quiet: true });
    return;
  }
  if (!card) return;
  const change = markerShortcut(event);
  if (!change) return;
  const photo = photos.find((item) => item.id === card.dataset.id);
  if (!photo) return;
  event.preventDefault();
  queueMarkerChanges([photo], [change], { redraw: false }).then(() => {
    const cards = [...elements.gallery.querySelectorAll('.card[data-id]')];
    const current = elements.gallery.querySelector(`.card[data-id="${CSS.escape(photo.id)}"]`);
    const target = autoAdvance() ? cards[cards.indexOf(current) + 1] ?? current : current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  });
});

// ---------------------------------------------------------------------------
// 比較 (survey): the selected 2–8 photos side by side. Mark them where they
// are, drop the weaker ones from the view until the keeper is left, and
// double-click to zoom all of them to the same spot.
// ---------------------------------------------------------------------------

const surveyEls = {
  dialog: document.querySelector('#survey-dialog'),
  grid: document.querySelector('#survey-grid'),
  title: document.querySelector('#survey-title'),
};
let survey = null; // { ids, active, zoomed }

function surveyLayout(count, wide) {
  if (count <= 1) return [1, 1];
  if (count === 2) return wide ? [2, 1] : [1, 2];
  if (count === 3) return wide ? [3, 1] : [1, 3];
  if (count <= 4) return [2, 2];
  if (count <= 6) return wide ? [3, 2] : [2, 3];
  return wide ? [4, 2] : [2, 4];
}

function openSurvey() {
  const ids = selectionStills();
  if (ids.length < 2 || ids.length > 8) return;
  survey = { ids, active: 0, zoomed: false };
  setBatchDrawerOpen(false);
  surveyEls.dialog.showModal();
  renderSurvey();
}

function renderSurvey() {
  if (!survey) return;
  const wide = window.innerWidth >= window.innerHeight;
  const [columns, rows] = surveyLayout(survey.ids.length, wide);
  surveyEls.grid.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
  surveyEls.grid.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
  surveyEls.grid.classList.toggle('zoomed', survey.zoomed);
  surveyEls.title.textContent = `比較 ${survey.ids.length} 張`;
  surveyEls.grid.replaceChildren(...survey.ids.map((id, index) => surveyPane(id, index)));
}

function surveyPane(id, index) {
  const photo = photos.find((item) => item.id === id);
  const marker = photo?.marker ?? defaultMarker(id);
  const pane = document.createElement('section');
  pane.className = `survey-pane${index === survey.active ? ' active' : ''}${marker.flag === 'reject' ? ' reject' : ''}`;
  pane.dataset.id = id;
  const frame = document.createElement('div');
  frame.className = 'survey-image';
  const image = Object.assign(document.createElement('img'), { src: previewUrl(id, 1600), alt: photo?.name ?? '', decoding: 'async', draggable: false });
  frame.append(image);
  frame.addEventListener('click', () => { survey.active = index; renderSurveyActive(); });
  frame.addEventListener('dblclick', (event) => {
    const box = image.getBoundingClientRect();
    surveyEls.grid.style.setProperty('--zx', `${((event.clientX - box.left) / box.width) * 100}%`);
    surveyEls.grid.style.setProperty('--zy', `${((event.clientY - box.top) / box.height) * 100}%`);
    for (const other of surveyEls.grid.querySelectorAll('.survey-image img')) {
      other.style.setProperty('--zx', surveyEls.grid.style.getPropertyValue('--zx'));
      other.style.setProperty('--zy', surveyEls.grid.style.getPropertyValue('--zy'));
    }
    survey.zoomed = !survey.zoomed;
    surveyEls.grid.classList.toggle('zoomed', survey.zoomed);
  });
  const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'survey-remove', textContent: '✕', title: '移出比較（不刪除照片）' });
  remove.addEventListener('click', (event) => {
    event.stopPropagation();
    survey.ids = survey.ids.filter((item) => item !== id);
    survey.active = Math.min(survey.active, survey.ids.length - 1);
    if (survey.ids.length < 1) { surveyEls.dialog.close(); return; }
    renderSurvey();
  });
  const meta = document.createElement('div');
  meta.className = 'survey-meta';
  meta.append(Object.assign(document.createElement('span'), { className: 'survey-name', textContent: photo?.name ?? id }));
  const button = (label, field, value, title) => {
    const element = Object.assign(document.createElement('button'), { type: 'button', textContent: label, title });
    element.classList.toggle('on', String(marker[field]) === String(value) && !(field === 'flag' && value === 'none'));
    element.addEventListener('click', (event) => { event.stopPropagation(); markSurvey(id, field, value); });
    return element;
  };
  meta.append(button('↑', 'flag', 'pick', '精選（P）'), button('×', 'flag', 'reject', '淘汰候選（X）'));
  for (let stars = 1; stars <= 5; stars += 1) {
    const star = button(`${stars}★`, 'rating', stars, `${stars} 星（${stars}）`);
    star.classList.toggle('on', Number(marker.rating) === stars);
    meta.append(star);
  }
  pane.append(frame, remove, meta);
  return pane;
}

function renderSurveyActive() {
  surveyEls.grid.querySelectorAll('.survey-pane').forEach((pane, index) => pane.classList.toggle('active', index === survey.active));
}

async function markSurvey(id, field, value) {
  const photo = photos.find((item) => item.id === id);
  if (!photo) return;
  const marker = photo.marker ?? defaultMarker(id);
  // Pressing the current value again clears it (like the viewer).
  const next = field === 'rating'
    ? (Number(marker.rating) === Number(value) ? 0 : Number(value))
    : (marker.flag === value ? 'none' : value);
  await queueMarkerChanges([photo], [[field, next]], { redraw: false });
  renderSurvey();
}

document.querySelector('#survey-selection')?.addEventListener('click', openSurvey);
document.querySelector('#survey-close')?.addEventListener('click', () => surveyEls.dialog.close());
surveyEls.dialog?.addEventListener('close', () => { survey = null; });
window.addEventListener('resize', () => { if (survey) renderSurvey(); });
document.addEventListener('keydown', (event) => {
  if (!survey || !surveyEls.dialog.open || event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    event.preventDefault();
    survey.active = (survey.active + (event.key === 'ArrowRight' ? 1 : -1) + survey.ids.length) % survey.ids.length;
    renderSurveyActive();
    return;
  }
  const change = markerShortcut(event);
  if (!change) return;
  event.preventDefault();
  const [field, value] = change;
  const photo = photos.find((item) => item.id === survey.ids[survey.active]);
  if (!photo) return;
  queueMarkerChanges([photo], [[field, field === 'rating' ? Number(value) : value]], { redraw: false }).then(renderSurvey);
});

// ---------------------------------------------------------------------------
// Editor sections: a dot marks a section whose settings differ from the
// photo's defaults, and 套用這區 switches a section off (its settings go back
// to the defaults in the draft; switching it on brings them back). Saving
// while a section is off saves it off, like Lightroom's panel switches.
// ---------------------------------------------------------------------------

let currentDefaults = null;
let toolStash = { photoId: null, stashes: new Map() };
const TOOL_SECTIONS = Object.freeze({
  geometry: { label: '裁切與拉直', fields: ['cropEnabled', 'cropAspect', 'cropLeft', 'cropTop', 'cropRight', 'cropBottom', 'straighten', 'coarseRotation'] },
  wb: { label: '白平衡', fields: ['whiteBalance', 'temperature', 'tint'] },
  light: { label: '光線', fields: ['exposure', 'brightness', 'contrast', 'highlightCompression', 'shadowCompression', 'black', 'toneContrast', 'highlights', 'shadows', 'whites', 'blacks'] },
  color: { label: '色彩', fields: ['profile', 'vibrance', 'saturation'] },
  hsl: { label: 'HSL', fields: ['hslHue', 'hslSaturation', 'hslLuminance'] },
  grade: { label: '顏色分級', prefix: 'grade' },
  detail: { label: '細節', fields: ['denoise', 'noiseLuminance', 'noiseDetail', 'noiseColor', 'sharpen', 'skinSmoothing', 'skinSmoothingAreas'] },
  lens: { label: '鏡頭', fields: ['lensCorrection', 'lensDistortion', 'lensVignette', 'lensChromaticAberration'] },
  masks: { label: 'AI 遮罩', fields: ['masks'] },
});

function sectionFields(tool, recipe) {
  const section = TOOL_SECTIONS[tool];
  if (!section) return [];
  if (section.prefix) return Object.keys(recipe ?? {}).filter((field) => field.startsWith(section.prefix));
  return section.fields.filter((field) => field in (recipe ?? {}));
}

function sectionChanged(tool, draft) {
  if (!currentDefaults) return false;
  return sectionFields(tool, { ...currentDefaults, ...draft })
    .some((field) => JSON.stringify(draft[field] ?? null) !== JSON.stringify(currentDefaults[field] ?? null));
}

function initializeToolSwitches() {
  for (const [tool, section] of Object.entries(TOOL_SECTIONS)) {
    const group = elements.editor.querySelector(`.tool-group[data-tool="${tool}"]`);
    if (!group || group.querySelector('.tool-switch')) continue;
    const row = document.createElement('div');
    row.className = 'tool-switch';
    const label = document.createElement('label');
    const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: true });
    box.dataset.toolSwitch = tool;
    label.append(box, document.createTextNode(` 套用${section.label}`));
    const state = Object.assign(document.createElement('span'), { className: 'tool-switch-state' });
    // 區塊重設 (D-107): only this section goes back to the photo's defaults.
    const reset = Object.assign(document.createElement('button'), {
      type: 'button', className: 'tool-reset', textContent: '↺ 重設', title: `把${section.label}恢復成未調整（⌘Z 可退回）`,
    });
    reset.dataset.toolReset = tool;
    reset.addEventListener('click', () => resetSection(tool));
    row.append(label, state, reset);
    group.querySelector('summary')?.after(row);
    box.addEventListener('change', () => setSectionEnabled(tool, box.checked));
  }
}

function setSectionEnabled(tool, enabled) {
  if (!currentRecipe || !currentDefaults) return;
  if (toolStash.photoId !== currentRecipe.photoId) toolStash = { photoId: currentRecipe.photoId, stashes: new Map() };
  const saved = currentRecipe;
  const draft = draftRecipe();
  let patch;
  if (!enabled) {
    const fields = sectionFields(tool, { ...currentDefaults, ...draft });
    toolStash.stashes.set(tool, Object.fromEntries(fields.map((field) => [field, draft[field]])));
    patch = Object.fromEntries(fields.map((field) => [field, currentDefaults[field]]));
  } else {
    patch = toolStash.stashes.get(tool) ?? {};
    toolStash.stashes.delete(tool);
  }
  setRecipe({ ...saved, ...draft, ...patch, photoId: saved.photoId, revision: saved.revision, updatedAt: saved.updatedAt });
  currentRecipe = saved;
  applyApproximateRecipe();
  statusText(elements.recipeStatus, enabled ? `已重新套用${TOOL_SECTIONS[tool].label}（尚未儲存）` : `已暫時關閉${TOOL_SECTIONS[tool].label}（尚未儲存；再勾回即恢復）`);
}

function updateToolIndicators() {
  if (!elements.editor) return;
  initializeToolSwitches();
  const draft = currentRecipe ? draftRecipe() : {};
  const samePhoto = toolStash.photoId === currentRecipe?.photoId;
  for (const tool of Object.keys(TOOL_SECTIONS)) {
    const changed = Boolean(currentRecipe) && sectionChanged(tool, draft);
    const off = samePhoto && toolStash.stashes.has(tool);
    const group = elements.editor.querySelector(`.tool-group[data-tool="${tool}"]`);
    group?.classList.toggle('section-changed', changed);
    group?.classList.toggle('section-off', off);
    const box = group?.querySelector('[data-tool-switch]');
    if (box) {
      box.checked = !off;
      box.disabled = !currentDefaults || (!changed && !off);
    }
    const state = group?.querySelector('.tool-switch-state');
    if (state) state.textContent = off ? '已關閉' : changed ? '已調整' : '未調整';
    const reset = group?.querySelector('[data-tool-reset]');
    if (reset) reset.disabled = !currentDefaults || (!changed && !off);
    document.querySelector(`[data-mobile-tool="${tool}"]`)?.classList.toggle('section-changed', changed || off);
  }
  updateEditorExtras();
}

// 風格縮圖: each style drawn on this photo's 320 px camera preview (the same
// colour maths as the style preview), kept per photo for the session.
const styleThumbs = { photoId: null, images: new Map(), running: null };
async function refreshStyleThumbs() {
  const photo = visiblePhotos[selectedIndex];
  if (!elements.viewer.open || !photo || photo.mediaType !== 'raw' || !styleLibrary.length) return;
  if (styleThumbs.photoId !== photo.id) {
    styleThumbs.photoId = photo.id;
    styleThumbs.images = new Map();
    styleThumbs.running = null;
  }
  paintStyleThumbs();
  if (styleThumbs.running) return;
  const photoId = photo.id;
  styleThumbs.running = (async () => {
    let base;
    try {
      const response = await fetch(`/api/photos/${encodeURIComponent(photoId)}/preview?size=320&v=${PREVIEW_VERSION}`);
      if (!response.ok) return;
      const blob = await response.blob();
      base = (await blobToBase64(blob)).replace(/^data:[^,]+,/u, '');
      styleThumbs.images.set('', `data:image/jpeg;base64,${base}`);
      paintStyleThumbs();
    } catch { return; }
    for (const style of styleLibrary) {
      if (styleThumbs.photoId !== photoId) return;
      if (styleThumbs.images.has(style.id)) continue;
      try {
        const result = await requestJson('/api/style-preview', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ styleId: style.id, image: base }),
        });
        styleThumbs.images.set(style.id, `data:image/jpeg;base64,${result.image}`);
        paintStyleThumbs();
      } catch { styleThumbs.images.set(style.id, null); }
    }
  })().finally(() => { if (styleThumbs.photoId === photoId) styleThumbs.running = null; });
}

function paintStyleThumbs() {
  for (const item of elements.styleList.querySelectorAll('.style-item')) {
    const src = styleThumbs.images.get(item.dataset.styleId ?? '');
    let image = item.querySelector('.style-thumb');
    if (!src) { image?.remove(); continue; }
    if (!image) {
      image = Object.assign(document.createElement('img'), { className: 'style-thumb', alt: '', decoding: 'async' });
      item.prepend(image);
    }
    if (image.src !== src) image.src = src;
  }
}

// ---------------------------------------------------------------------------
// 工作中心: one place for background work (auto-pick analysis, Mac exports,
// album renders, video exports, edited thumbnails). The count on the button
// is what is running or waiting; open it for details.
// ---------------------------------------------------------------------------

let activityTimer = null;
async function refreshActivity() {
  clearTimeout(activityTimer);
  const details = document.querySelector('#activity');
  if (!details) return;
  if (!navigator.onLine) {
    activityTimer = setTimeout(refreshActivity, 30_000);
    return;
  }
  try {
    const activity = await requestJson('/api/activity');
    const busy = (job) => job.running + job.queued;
    const total = busy(activity.exports) + busy(activity.iphone) + busy(activity.videos)
      + activity.editedThumbs.queued + (activity.editedThumbs.running ? 1 : 0);
    const count = document.querySelector('#activity-count');
    count.hidden = total === 0;
    count.textContent = String(total);
    const row = (title, detail, { on = false, warn = false } = {}) => {
      const element = document.createElement('div');
      element.className = `activity-row${on ? ' busy' : ''}${warn ? ' warn' : ''}`;
      element.append(Object.assign(document.createElement('strong'), { textContent: title }), Object.assign(document.createElement('span'), { textContent: detail }));
      return element;
    };
    const jobText = (job, unit) => {
      if (!busy(job) && !job.failed) return '沒有進行中的工作';
      return [job.running ? `處理中${job.current ? `：${job.current}` : ''}` : '', job.queued ? `排隊 ${job.queued} ${unit}` : '', job.failed ? `失敗 ${job.failed}` : ''].filter(Boolean).join(' · ');
    };
    document.querySelector('#activity-panel').replaceChildren(
      row('NAS', activity.library.online ? '已連線' : `離線：${activity.library.error ?? '相片來源未掛載'}`, { warn: !activity.library.online }),
      row('自動精選分析', activity.autoPick.enabled
        ? (activity.autoPick.running ? `分析中${activity.autoPick.current ? `：${activity.autoPick.current}` : ''}` : '待命（Mac 閒置時進行）')
          + (activity.autoPick.pending ? ` · 尚有 ${activity.autoPick.pending.toLocaleString()} 項` : ' · 已全部完成')
        : '背景分析已關閉', { on: activity.autoPick.running }),
      row('Mac 輸出', jobText(activity.exports, '張'), { on: busy(activity.exports) > 0, warn: activity.exports.failed > 0 }),
      row('存相簿（iPhone 成品）', jobText(activity.iphone, '張'), { on: busy(activity.iphone) > 0 }),
      row('影片輸出', jobText(activity.videos, '支'), { on: busy(activity.videos) > 0 }),
      row('編修縮圖', activity.editedThumbs.running || activity.editedThumbs.queued
        ? `算圖中 · 排隊 ${activity.editedThumbs.queued} 張` : '沒有待算的縮圖', { on: activity.editedThumbs.running }),
    );
  } catch { /* try again later */ }
  activityTimer = setTimeout(refreshActivity, document.querySelector('#activity').open ? 4000 : 20_000);
}
document.querySelector('#activity')?.addEventListener('toggle', refreshActivity);
refreshActivity();

// ---------------------------------------------------------------------------
// Viewer layout (desktop and iPad): the film strip runs under the photo and
// can be put away (B, or the 底片帶 tool); culling marks sit under the photo.
// Phone: one tap on the photo hides everything around it (純淨檢視), another
// brings it back.
// ---------------------------------------------------------------------------

const STRIP_KEY = 'lr-film-viewer-strip';
function setStripOpen(open) {
  elements.viewer.classList.toggle('strip-collapsed', !open);
  document.querySelector('#strip-toggle')?.setAttribute('aria-pressed', String(open));
  try { localStorage.setItem(STRIP_KEY, open ? '1' : '0'); } catch { /* per device */ }
  if (open) requestAnimationFrame(() => elements.viewerFilmstrip.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'center' }));
}
try { if (localStorage.getItem(STRIP_KEY) === '0') elements.viewer.classList.add('strip-collapsed'); } catch { /* default open */ }
document.querySelector('#strip-toggle')?.setAttribute('aria-pressed', String(!elements.viewer.classList.contains('strip-collapsed')));
document.querySelector('#strip-toggle')?.addEventListener('click', () => setStripOpen(elements.viewer.classList.contains('strip-collapsed')));
document.addEventListener('keydown', (event) => {
  if (!elements.viewer.open || typingTarget(event.target) || cropMode || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  if (document.querySelector('dialog[open]:not(#viewer)')) return;
  if (event.key.toLowerCase() === 'b' && !phoneLayout()) {
    event.preventDefault();
    setStripOpen(elements.viewer.classList.contains('strip-collapsed'));
  }
});

(() => {
  let tap = null;
  let pending = null;
  elements.viewerStage.addEventListener('pointerdown', (event) => {
    if (!phoneLayout() || elements.viewer.classList.contains('show-editor') || cropMode) return;
    if (event.target.closest('button, input, select, .mobile-marker-dock, .stage-tools, .histogram-panel')) return;
    tap = { x: event.clientX, y: event.clientY, at: performance.now(), id: event.pointerId, multi: !event.isPrimary };
  });
  elements.viewerStage.addEventListener('pointerup', (event) => {
    if (!tap || event.pointerId !== tap.id) return;
    const quick = performance.now() - tap.at < 300 && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) < 8 && !tap.multi;
    tap = null;
    if (!quick) return;
    // A second tap soon after is a double tap (zoom): not a clean-view toggle.
    if (pending) { clearTimeout(pending); pending = null; return; }
    pending = setTimeout(() => {
      pending = null;
      elements.viewer.classList.toggle('clean-view');
    }, 280);
  });
  elements.viewer.addEventListener('close', () => elements.viewer.classList.remove('clean-view'));
})();

// ---- 偏好設定 (D-101) ----------------------------------------------------
// One place for the settings worth changing. Device settings reuse the same
// setters (and storage keys) as the controls scattered around the app; server
// settings are only the bounded cache limits; everything the .env file decides
// is shown read-only.

const prefEls = {
  dialog: document.querySelector('#preferences-dialog'),
  open: document.querySelector('#open-preferences'),
  tabs: [...document.querySelectorAll('[data-pref-tab]')],
  panels: [...document.querySelectorAll('[data-pref-panel]')],
  thumbSize: document.querySelector('#pref-thumb-size'),
  thumbSizeValue: document.querySelector('#pref-thumb-size-value'),
  thumbFit: document.querySelector('#pref-thumb-fit'),
  thumbInfo: document.querySelector('#pref-thumb-info'),
  librarySort: document.querySelector('#pref-library-sort'),
  includeSubfolders: document.querySelector('#pref-include-subfolders'),
  showHints: document.querySelector('#pref-show-hints'),
  autoAdvance: document.querySelector('#pref-auto-advance'),
  histogram: document.querySelector('#pref-histogram'),
  cropOverlay: document.querySelector('#pref-crop-overlay'),
  videoMuted: document.querySelector('#pref-video-muted'),
  viewerStrip: document.querySelector('#pref-viewer-strip'),
  cacheMax: document.querySelector('#pref-cache-max'),
  videoCacheMax: document.querySelector('#pref-video-cache-max'),
  storageSave: document.querySelector('#pref-storage-save'),
  storageStatus: document.querySelector('#pref-storage-status'),
  folders: document.querySelector('#pref-folders'),
  sources: document.querySelector('#pref-sources'),
  access: document.querySelector('#pref-access'),
  camera: document.querySelector('#pref-camera'),
  rejects: document.querySelector('#pref-rejects'),
  trashUnderstand: document.querySelector('#pref-trash-understand'),
  trashDownload: document.querySelector('#pref-trash-download'),
  trashCommand: document.querySelector('#pref-trash-command'),
  trashCopy: document.querySelector('#pref-trash-copy'),
  about: document.querySelector('#pref-about'),
};

function showPrefTab(name) {
  for (const tab of prefEls.tabs) {
    const selected = tab.dataset.prefTab === name;
    tab.setAttribute('aria-selected', String(selected));
    // On a phone the tabs scroll sideways: keep the chosen one in view.
    if (selected) tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  for (const panel of prefEls.panels) {
    panel.hidden = panel.dataset.prefPanel !== name;
    if (!panel.hidden) panel.scrollTop = 0;
  }
  // 每次切到 LRC 分頁都重新讀狀態，掃描是否過期才會是最新的。
  if (name === 'lrc') loadLrc();
}

function prefList(target, rows) {
  target.replaceChildren(...rows.flatMap(([term, value, tone]) => {
    const dt = Object.assign(document.createElement('dt'), { textContent: term });
    const dd = Object.assign(document.createElement('dd'), { textContent: value });
    if (tone) dd.className = tone === 'ok' ? 'pref-ok' : 'pref-warn';
    return [dt, dd];
  }));
}

function fillDevicePreferences() {
  prefEls.thumbSize.value = String(thumbSize);
  prefEls.thumbSizeValue.textContent = `${thumbSize}px`;
  prefEls.thumbFit.value = elements.gallery.classList.contains('fit-contain') ? 'contain' : 'cover';
  prefEls.thumbInfo.checked = !elements.gallery.classList.contains('info-hidden');
  if (!prefEls.librarySort.options.length) {
    prefEls.librarySort.append(...[...elements.librarySort.options].map((option) => new Option(option.textContent, option.value)));
  }
  prefEls.librarySort.value = elements.librarySort.value;
  prefEls.includeSubfolders.checked = elements.includeSubfolders.checked;
  prefEls.showHints.checked = document.body.classList.contains('show-hints');
  prefEls.autoAdvance.checked = autoAdvance();
  prefEls.histogram.checked = histogramOpen;
  if (!prefEls.cropOverlay.options.length) {
    prefEls.cropOverlay.append(...[...elements.cropOverlayMode.options].map((option) => new Option(option.textContent, option.value)));
  }
  prefEls.cropOverlay.value = cropOverlayMode;
  try { prefEls.videoMuted.checked = localStorage.getItem('lr-film-video-muted') === 'true'; } catch { prefEls.videoMuted.checked = false; }
  prefEls.viewerStrip.checked = !elements.viewer.classList.contains('strip-collapsed');
}

function formatMb(mb) {
  return mb >= 1024 ? `${(mb / 1024).toFixed(mb % 1024 ? 1 : 0)} GB` : `${mb} MB`;
}

async function loadServerPreferences() {
  const data = await requestJson('/api/preferences');
  prefEls.cacheMax.value = String(data.editable.cacheMaxMb);
  prefEls.videoCacheMax.value = String(data.editable.videoCacheMaxMb);
  prefList(prefEls.folders, [
    ['索引與設定', data.folders.data],
    ['快取', data.folders.cache],
    ['輸出', data.folders.output],
    ['風格收件', data.folders.styleInbox],
    ['設定備份', data.folders.backup ?? '未設定', data.folders.backup ? null : 'warn'],
  ]);
  prefList(prefEls.sources, data.sources.map((source) => [source.name, `${source.online ? '在線' : '離線'}・${source.path}`, source.online ? 'ok' : 'warn']));
  prefList(prefEls.access, [
    ['本機埠號', String(data.access.port)],
    ['Tailscale 入口', data.access.tailscale ? '已設定' : '未設定（只能在這台主機開啟）', data.access.tailscale ? 'ok' : null],
    ['允許的 Tailscale 帳號', data.access.tailscale ? `${data.access.allowedLogins} 個` : '—'],
    ['密碼頁', data.access.passwordGate ? '開啟' : '關閉（只靠 Tailscale 帳號檢查）'],
    ['分享連結', data.access.shareLinks ? '已啟用' : '未啟用'],
  ]);
  prefList(prefEls.camera, data.cameraProfiles.map((camera) => [
    camera.model,
    camera.missing.length ? `有 ${camera.available.join(' ') || '（無）'}；缺 ${camera.missing.join(' ')}` : `完整（${camera.available.join(' ')}）`,
    camera.missing.length ? 'warn' : 'ok',
  ]));
  prefList(prefEls.rejects, [
    ['隔離中', `${data.rejects.quarantined.toLocaleString()} 張`],
    ['已滿 30 天', `${data.rejects.eligible.toLocaleString()} 張`],
  ]);
  prefList(prefEls.about, [
    ['名稱', data.appName],
    ['版本', data.version],
    ['介面版本', (await caches.keys().catch(() => [])).find((key) => key.startsWith('lr-film-shell-')) ?? '—'],
    ['原始照片', '唯讀：LR film 不會刪除、搬移或改名'],
  ]);
}

async function openPreferences() {
  fillDevicePreferences();
  statusText(prefEls.storageStatus, '');
  prefEls.trashUnderstand.checked = false;
  prefEls.trashDownload.disabled = true;
  if (!prefEls.dialog.open) prefEls.dialog.showModal();
  try {
    await loadServerPreferences();
  } catch (error) {
    statusText(prefEls.storageStatus, `讀取主機設定失敗：${error.message}`, { warn: true });
  }
}

prefEls.open?.addEventListener('click', openPreferences);
for (const tab of prefEls.tabs) tab.addEventListener('click', () => showPrefTab(tab.dataset.prefTab));
document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === ',' && !event.altKey) {
    event.preventDefault();
    openPreferences();
  }
});

prefEls.thumbSize?.addEventListener('input', () => {
  setThumbSize(Number(prefEls.thumbSize.value));
  prefEls.thumbSizeValue.textContent = `${prefEls.thumbSize.value}px`;
});
prefEls.thumbFit?.addEventListener('change', () => setThumbFit(prefEls.thumbFit.value));
prefEls.thumbInfo?.addEventListener('change', () => setThumbInfo(prefEls.thumbInfo.checked));
prefEls.librarySort?.addEventListener('change', () => {
  elements.librarySort.value = prefEls.librarySort.value;
  elements.librarySort.dispatchEvent(new Event('change'));
});
prefEls.includeSubfolders?.addEventListener('change', () => {
  elements.includeSubfolders.checked = prefEls.includeSubfolders.checked;
  elements.includeSubfolders.dispatchEvent(new Event('change'));
});
prefEls.showHints?.addEventListener('change', () => {
  applyHints(prefEls.showHints.checked);
  storeJson('lr-film-show-hints', prefEls.showHints.checked);
});
prefEls.autoAdvance?.addEventListener('change', () => setAutoAdvance(prefEls.autoAdvance.checked));
prefEls.histogram?.addEventListener('change', () => setHistogramOpen(prefEls.histogram.checked));
prefEls.cropOverlay?.addEventListener('change', () => setCropOverlayMode(prefEls.cropOverlay.value));
prefEls.videoMuted?.addEventListener('change', () => {
  try { localStorage.setItem('lr-film-video-muted', String(prefEls.videoMuted.checked)); } catch { /* per device */ }
  elements.viewerVideo.muted = prefEls.videoMuted.checked;
});
prefEls.viewerStrip?.addEventListener('change', () => setStripOpen(prefEls.viewerStrip.checked));

prefEls.storageSave?.addEventListener('click', async () => {
  try {
    const body = { cacheMaxMb: Number(prefEls.cacheMax.value), videoCacheMaxMb: Number(prefEls.videoCacheMax.value) };
    const data = await requestJson('/api/preferences', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    statusText(prefEls.storageStatus, `已儲存：預覽 ${formatMb(data.editable.cacheMaxMb)}、影片 ${formatMb(data.editable.videoCacheMaxMb)}`);
  } catch (error) {
    statusText(prefEls.storageStatus, `無法儲存：${error.message}`, { warn: true });
  }
});

function trashScope() {
  return document.querySelector('input[name="pref-trash-scope"]:checked')?.value === 'all' ? 'all' : 'eligible';
}

function trashFileName() {
  return `lr-film-trash-list-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}.json`;
}

prefEls.trashUnderstand?.addEventListener('change', () => { prefEls.trashDownload.disabled = !prefEls.trashUnderstand.checked; });
prefEls.trashDownload?.addEventListener('click', () => {
  if (!prefEls.trashUnderstand.checked) return;
  const link = Object.assign(document.createElement('a'), {
    href: `/api/reject-review/trash-list?scope=${trashScope()}`, download: trashFileName(),
  });
  document.body.append(link);
  link.click();
  link.remove();
  prefEls.trashCommand.textContent = `node scripts/trash-rejected.js ~/Downloads/${trashFileName()}`;
  prefEls.trashUnderstand.checked = false;
  prefEls.trashDownload.disabled = true;
  showToast('已下載待刪清單；還沒有任何檔案被搬動');
});
prefEls.trashCopy?.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(prefEls.trashCommand.textContent);
    showToast('已複製指令');
  } catch {
    showToast('無法複製，請手動選取指令');
  }
});

// ---- LRC 星等／色標匯入 (D-103) -------------------------------------------
const lrcEls = {
  enabled: document.querySelector('#pref-lrc-enabled'),
  off: document.querySelector('#pref-lrc-off'),
  scan: document.querySelector('#pref-lrc-scan'),
  status: document.querySelector('#pref-lrc-status'),
  summary: document.querySelector('#pref-lrc-summary'),
  confirmRow: document.querySelector('#pref-lrc-confirm-row'),
  understand: document.querySelector('#pref-lrc-understand'),
  apply: document.querySelector('#pref-lrc-apply'),
  last: document.querySelector('#pref-lrc-last'),
  undo: document.querySelector('#pref-lrc-undo'),
};
let lrcPoll = null;
let lrcScanId = null;
let lrcImportId = null;

function renderLrc(data) {
  lrcEls.enabled.checked = data.enabled;
  lrcEls.off.hidden = data.enabled;
  const busy = data.state === 'scanning' || data.state === 'applying';
  lrcEls.scan.disabled = !data.enabled || busy;
  if (data.state === 'scanning') {
    const { done = 0, total = 0 } = data.progress ?? {};
    statusText(lrcEls.status, `掃描中… ${done.toLocaleString()} / ${total.toLocaleString()}`);
  } else if (data.error) {
    statusText(lrcEls.status, `掃描失敗：${data.error}`, { warn: true });
  } else if (!data.scan) {
    statusText(lrcEls.status, '');
  }
  const scan = data.state === 'ready' ? data.scan : null;
  const pending = Boolean(scan && scan.changes > 0 && !scan.expired);
  lrcScanId = pending ? scan.scanId : null;
  lrcEls.summary.hidden = !scan;
  lrcEls.confirmRow.hidden = !pending;
  lrcEls.apply.hidden = !pending;
  if (scan) {
    const sum = scan.summary;
    const unknown = Object.entries(sum.unknownLabels ?? {}).map(([label, count]) => `${label}（${count}）`).join('、');
    prefList(lrcEls.summary, [
      ['掃描的照片', `${sum.candidates.toLocaleString()} 張，${sum.folders.toLocaleString()} 個資料夾`],
      ['找到 XMP', `${(sum.sidecars + sum.embedded).toLocaleString()} 個（RAW 旁的 .xmp ${sum.sidecars.toLocaleString()}、JPEG 內 ${sum.embedded.toLocaleString()}）`],
      ['會補上星等', `${sum.rating.toLocaleString()} 張`, sum.rating ? 'ok' : null],
      ['會補上色標', `${sum.color.toLocaleString()} 張`, sum.color ? 'ok' : null],
      ['已經一樣', `${sum.same.toLocaleString()} 項`],
      ['LR film 已標不同（保留）', `${sum.kept.toLocaleString()} 項`, sum.kept ? 'warn' : null],
      ...(unknown ? [['認不得的色標名稱', unknown, 'warn']] : []),
      ...(sum.unreadableFolders || sum.unreadableFiles ? [['讀不到', `${sum.unreadableFolders} 個資料夾、${sum.unreadableFiles} 個檔案（例如 NAS 離線）`, 'warn']] : []),
    ]);
    const at = new Date(scan.scannedAt).toLocaleString();
    if (!scan.changes) statusText(lrcEls.status, '掃描完成：沒有需要補上的星等或色標。');
    else if (scan.expired) statusText(lrcEls.status, `這次掃描（${at}）超過 1 小時，還沒套用，為了不寫入過時的資料已失效。請按「掃描 XMP」重新掃描，再套用。`, { warn: true });
    else statusText(lrcEls.status, `掃描完成（${at}），還沒寫入：確認下面的數字，勾選「我了解」後按「套用到 LR film」。掃描結果 1 小時內有效。`);
  }
  lrcEls.apply.disabled = !pending || !lrcEls.understand.checked || !data.enabled;
  const last = data.lastImport;
  lrcImportId = last && !last.undoneAt ? last.importId : null;
  lrcEls.last.hidden = !last;
  lrcEls.undo.hidden = !lrcImportId;
  lrcEls.undo.disabled = !data.enabled || busy;
  if (last) {
    prefList(lrcEls.last, [
      ['上次匯入', new Date(last.appliedAt).toLocaleString()],
      ['內容', `星等 ${last.rating.toLocaleString()}、色標 ${last.color.toLocaleString()}`],
      ...(last.undoneAt ? [['狀態', `已於 ${new Date(last.undoneAt).toLocaleString()} 復原`]] : []),
    ]);
  }
  clearTimeout(lrcPoll);
  if (data.state === 'scanning' && prefEls.dialog.open) lrcPoll = setTimeout(loadLrc, 1000);
}

async function loadLrc() {
  try {
    renderLrc(await requestJson('/api/lrc-xmp'));
  } catch (error) {
    statusText(lrcEls.status, `讀取失敗：${error.message}`, { warn: true });
  }
}

async function lrcPost(pathname, body = {}) {
  return requestJson(pathname, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

lrcEls.enabled?.addEventListener('change', async () => {
  const wanted = lrcEls.enabled.checked;
  try {
    await requestJson('/api/preferences', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lrcXmpImport: wanted }),
    });
    lrcEls.understand.checked = false;
  } catch (error) {
    lrcEls.enabled.checked = !wanted;
    statusText(lrcEls.status, `無法切換：${error.message}`, { warn: true });
  }
  await loadLrc();
});
lrcEls.scan?.addEventListener('click', async () => {
  lrcEls.understand.checked = false;
  try { renderLrc(await lrcPost('/api/lrc-xmp/scan')); } catch (error) { statusText(lrcEls.status, error.message, { warn: true }); }
});
lrcEls.understand?.addEventListener('change', () => { lrcEls.apply.disabled = !lrcEls.understand.checked || !lrcScanId; });
lrcEls.apply?.addEventListener('click', async () => {
  if (!lrcScanId || !lrcEls.understand.checked) return;
  lrcEls.apply.disabled = true;
  try {
    const result = await lrcPost('/api/lrc-xmp/apply', { scanId: lrcScanId });
    lrcEls.understand.checked = false;
    renderLrc(result.status);
    statusText(lrcEls.status, `已套用 ${result.applied.toLocaleString()} 項${result.skipped ? `；${result.skipped} 項在掃描後已被改過，保留不動` : ''}。`);
    loadPage({ reset: true });
  } catch (error) {
    // 先重畫再顯示錯誤，免得錯誤訊息被「掃描完成」蓋掉。
    await loadLrc();
    statusText(lrcEls.status, `無法套用：${error.message}`, { warn: true });
  }
});
lrcEls.undo?.addEventListener('click', async () => {
  if (!lrcImportId) return;
  lrcEls.undo.disabled = true;
  try {
    const result = await lrcPost('/api/lrc-xmp/undo', { importId: lrcImportId });
    renderLrc(result.status);
    statusText(lrcEls.status, `已復原 ${result.reverted.toLocaleString()} 項${result.kept ? `；${result.kept} 項之後又在 LR film 改過，保留不動` : ''}。`);
    loadPage({ reset: true });
  } catch (error) {
    await loadLrc();
    statusText(lrcEls.status, `無法復原：${error.message}`, { warn: true });
  }
});
prefEls.open?.addEventListener('click', loadLrc);
document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === ',' && !event.altKey) loadLrc();
});

// ---- 簡易／專業、自動修正、區塊重設、快照與歷程 (D-107) ---------------------------
// State lives in one lazily built object: updateToolIndicators (which calls
// updateEditorExtras) can run before this part of the module has executed.
/* eslint-disable no-var */
var editorExtras;
var PRO_TOOLS = ['hsl', 'grade', 'detail', 'lens'];
var AUTO_TONE_LABELS = { exposure: '曝光度', toneContrast: '對比', highlights: '亮部', shadows: '陰影', whites: '白色', blacks: '黑色', vibrance: '自然飽和度' };
/* eslint-enable no-var */

function extras() {
  if (editorExtras) return editorExtras;
  const q = (selector) => document.querySelector(selector);
  let mode = null;
  try { mode = localStorage.getItem('lr-film-edit-mode'); } catch { /* optional */ }
  editorExtras = {
    modeButtons: [...document.querySelectorAll('[data-edit-mode]')],
    modeNote: q('#edit-mode-note'), modeNoteText: q('#edit-mode-note-text'), showPro: q('#edit-mode-show-pro'),
    autoButton: q('#auto-tone'), autoRow: q('#auto-tone-strength-row'), autoStrength: q('#auto-tone-strength'),
    autoValue: q('#auto-tone-strength-value'), autoStatus: q('#auto-tone-status'),
    versions: q('.tool-group[data-tool="versions"]'), snapshotName: q('#snapshot-name'), snapshotSave: q('#snapshot-save'),
    snapshotList: q('#snapshot-list'), snapshotEmpty: q('#snapshot-empty'), historyList: q('#history-list'), versionsStatus: q('#versions-status'),
    // Phones start in 簡易, wider screens in 專業; the choice is kept per device.
    mode: mode === 'simple' || mode === 'pro' ? mode : (matchMedia('(pointer: coarse)').matches ? 'simple' : 'pro'),
    auto: null, // { photoId, before, target, applied }
    versionsKey: null,
  };
  return editorExtras;
}

function editableRaw() {
  const photo = visiblePhotos[selectedIndex];
  return Boolean(photo && photo.mediaType === 'raw' && currentRecipe && currentCameraSupported && !recipeSaving);
}

// Puts values into the draft (not saved), the same way 貼上設定 does.
function loadIntoDraft(patch, { checkpoint = true } = {}) {
  const saved = currentRecipe;
  if (!saved) return false;
  if (checkpoint) draftCheckpoint();
  setRecipe({ ...saved, ...draftRecipe(), ...patch, photoId: saved.photoId, revision: saved.revision, updatedAt: saved.updatedAt });
  currentRecipe = saved;
  applyApproximateRecipe();
  return true;
}

function recipeValues(recipe) {
  const { photoId: _p, revision: _r, updatedAt: _u, isEdited: _e, ...values } = recipe ?? {};
  return values;
}

function changedSections(before, after) {
  return Object.keys(TOOL_SECTIONS).filter((tool) => sectionFields(tool, { ...before, ...after })
    .some((field) => JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null)))
    .map((tool) => TOOL_SECTIONS[tool].label);
}

function shortTime(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

// 區塊重設
function resetSection(tool) {
  if (!editableRaw() || !currentDefaults) return;
  const photoId = currentRecipe.photoId;
  const draft = draftRecipe();
  const fields = sectionFields(tool, { ...currentDefaults, ...draft });
  const before = Object.fromEntries(fields.map((field) => [field, draft[field]]));
  if (toolStash.photoId === photoId) toolStash.stashes.delete(tool);
  loadIntoDraft(Object.fromEntries(fields.map((field) => [field, currentDefaults[field]])));
  const label = TOOL_SECTIONS[tool].label;
  statusText(elements.recipeStatus, `已重設${label}（尚未儲存）`);
  showUndoToast(`已重設${label}`, async () => {
    if (currentRecipe?.photoId === photoId) loadIntoDraft(before);
  });
}

// 簡易／專業
function setEditMode(mode, { remember = true } = {}) {
  const x = extras();
  x.mode = mode === 'simple' ? 'simple' : 'pro';
  if (remember) try { localStorage.setItem('lr-film-edit-mode', x.mode); } catch { /* optional */ }
  elements.editor.classList.toggle('edit-simple', x.mode === 'simple');
  for (const button of x.modeButtons) button.setAttribute('aria-checked', String(button.dataset.editMode === x.mode));
  if (x.mode === 'simple' && PRO_TOOLS.includes(mobileTool)) setMobileTool('light');
  updateEditorExtras();
}

function updateEditorExtras() {
  if (!PRO_TOOLS) return; // this part of the module has not run yet
  const x = extras();
  if (!x.modeNote) return;
  const draft = currentRecipe ? draftRecipe() : null;
  // Simple mode never hides an adjustment silently: say which tools still have one.
  const hidden = x.mode === 'simple' && draft && currentDefaults
    ? PRO_TOOLS.filter((tool) => sectionChanged(tool, draft)).map((tool) => TOOL_SECTIONS[tool].label) : [];
  x.modeNote.hidden = !hidden.length;
  x.modeNoteText.textContent = hidden.length ? `專業工具裡還有調整：${hidden.join('、')}（照常套用）` : '';
  // The strength slider only makes sense until the photo or a light slider changes.
  if (x.auto) {
    const same = draft && currentRecipe.photoId === x.auto.photoId && x.auto.applied
      && AUTO_TONE_FIELDS.every((field) => Number(draft[field] ?? 0) === Number(x.auto.applied[field] ?? 0));
    if (!same) {
      x.auto = null;
      statusText(x.autoStatus, '');
    }
  }
  x.autoRow.hidden = !x.auto;
  x.autoButton.disabled = !editableRaw();
  x.snapshotSave.disabled = !editableRaw();
  if (x.versions.open && x.versions.offsetParent !== null && currentRecipe) {
    const key = `${currentRecipe.photoId}:${currentRecipe.revision}`;
    if (key !== x.versionsKey) refreshVersions();
  }
}

// 自動修正
async function runAutoTone() {
  const x = extras();
  const photo = visiblePhotos[selectedIndex];
  if (!editableRaw()) return;
  const photoId = photo.id;
  x.autoButton.disabled = true;
  statusText(x.autoStatus, '分析照片中…');
  try {
    const response = await fetch(`/api/photos/${encodeURIComponent(photoId)}/preview?size=320&v=${PREVIEW_VERSION}`);
    if (!response.ok) throw new Error(`讀不到預覽（${response.status}）`);
    const bitmap = await createImageBitmap(await response.blob());
    const canvas = Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    bitmap.close?.();
    const target = autoToneFromStats(analyzePixels(context.getImageData(0, 0, canvas.width, canvas.height).data));
    if (currentRecipe?.photoId !== photoId || !editableRaw()) return;
    const draft = draftRecipe();
    const before = Object.fromEntries(AUTO_TONE_FIELDS.map((field) => [field, Number(draft[field] ?? 0)]));
    const changes = AUTO_TONE_FIELDS.filter((field) => target[field] !== before[field]);
    if (!changes.length) {
      statusText(x.autoStatus, '目前的設定已經和自動修正的建議一樣。');
      return;
    }
    x.auto = { photoId, before, target, applied: null };
    x.autoStrength.value = '100';
    applyAutoStrength({ checkpoint: true });
    const sign = (field, value) => (field === 'exposure' ? `${value > 0 ? '+' : ''}${value.toFixed(2)}` : `${value > 0 ? '+' : ''}${value}`);
    statusText(x.autoStatus, `已調整：${changes.map((field) => `${AUTO_TONE_LABELS[field]} ${sign(field, target[field])}`).join('、')}。用下面的強度調多少，按「儲存」才生效。`);
    showUndoToast('已自動修正光線（尚未儲存）', async () => {
      if (currentRecipe?.photoId === photoId) loadIntoDraft(before);
    });
  } catch (error) {
    statusText(x.autoStatus, `無法自動修正：${error.message}`, { warn: true });
  } finally {
    x.autoButton.disabled = !editableRaw();
  }
}

function applyAutoStrength({ checkpoint = false } = {}) {
  const x = extras();
  if (!x.auto || currentRecipe?.photoId !== x.auto.photoId) return;
  const strength = Number(x.autoStrength.value) / 100;
  x.autoValue.textContent = `${Math.round(strength * 100)}%`;
  const values = blendAutoTone(x.auto.before, x.auto.target, strength);
  x.auto.applied = values;
  loadIntoDraft(values, { checkpoint });
}

// 快照與歷程
async function refreshVersions() {
  const x = extras();
  const photo = visiblePhotos[selectedIndex];
  if (!photo || photo.mediaType !== 'raw' || !currentRecipe) {
    x.snapshotList.replaceChildren();
    x.historyList.replaceChildren();
    return;
  }
  const key = `${currentRecipe.photoId}:${currentRecipe.revision}`;
  x.versionsKey = key;
  const id = encodeURIComponent(currentRecipe.photoId);
  try {
    const [history, snapshots] = await Promise.all([
      requestJson(`/api/photos/${id}/recipe/history`),
      requestJson(`/api/photos/${id}/recipe/snapshots`),
    ]);
    if (x.versionsKey !== key) return;
    renderSnapshots(snapshots.snapshots);
    renderHistory(history.revisions);
    statusText(x.versionsStatus, '');
  } catch (error) {
    statusText(x.versionsStatus, `讀取失敗：${error.message}`, { warn: true });
  }
}

function versionItem({ title, detail, current = false, actions = [] }) {
  const item = document.createElement('li');
  item.classList.toggle('current', current);
  const text = Object.assign(document.createElement('span'), { className: 'version-text' });
  text.append(Object.assign(document.createElement('strong'), { textContent: title }), Object.assign(document.createElement('small'), { textContent: detail }));
  const buttons = Object.assign(document.createElement('span'), { className: 'version-actions' });
  for (const { label, onClick, className = '', disabled = false } of actions) {
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: label, className, disabled });
    button.addEventListener('click', () => onClick(button));
    buttons.append(button);
  }
  item.append(text, buttons);
  return item;
}

function loadVersion(values, label) {
  if (!editableRaw()) return;
  const photoId = currentRecipe.photoId;
  const before = draftRecipe();
  loadIntoDraft(values);
  statusText(elements.recipeStatus, `已載入${label}（尚未儲存）`);
  showUndoToast(`已載入${label}，按「儲存」才生效`, async () => {
    if (currentRecipe?.photoId === photoId) loadIntoDraft(before);
  });
}

function renderSnapshots(snapshots) {
  const x = extras();
  x.snapshotEmpty.hidden = snapshots.length > 0;
  x.snapshotList.replaceChildren(...snapshots.map((snapshot) => versionItem({
    title: snapshot.name,
    detail: shortTime(snapshot.createdAt),
    actions: [
      { label: '載入', onClick: () => loadVersion(snapshot.recipe, `快照「${snapshot.name}」`) },
      { label: '刪除', className: 'danger-action', onClick: (button) => deleteSnapshot(snapshot, button) },
    ],
  })));
}

function renderHistory(revisions) {
  const x = extras();
  const items = revisions.map((revision, index) => {
    const previous = revisions[index + 1] ?? (revision.revision === 1 ? currentDefaults : null);
    const changes = previous ? changedSections(recipeValues(previous), recipeValues(revision)) : null;
    const what = revision.revision === 1 ? '第一次儲存' : changes == null ? '' : changes.length ? `改了${changes.join('、')}` : '沒有變更';
    const current = revision.revision === currentRecipe?.revision;
    return versionItem({
      title: `版本 ${revision.revision}${current ? '（目前）' : ''}`,
      detail: [shortTime(revision.updatedAt), what].filter(Boolean).join(' · '),
      current,
      actions: [{ label: '載入', onClick: () => loadVersion(recipeValues(revision), `版本 ${revision.revision}`) }],
    });
  });
  if (currentDefaults) {
    items.push(versionItem({
      title: '未編修',
      detail: '相機原始設定',
      actions: [{ label: '載入', onClick: () => loadVersion(recipeValues(currentDefaults), '未編修的設定') }],
    }));
  }
  x.historyList.replaceChildren(...items);
}

async function saveSnapshot() {
  const x = extras();
  if (!editableRaw()) return;
  const photoId = currentRecipe.photoId;
  const name = x.snapshotName.value.trim() || `快照 ${shortTime(new Date().toISOString())}`;
  x.snapshotSave.disabled = true;
  try {
    const result = await requestJson(`/api/photos/${encodeURIComponent(photoId)}/recipe/snapshots`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, recipe: draftRecipe() }),
    });
    if (currentRecipe?.photoId !== photoId) return;
    x.snapshotName.value = '';
    renderSnapshots(result.snapshots);
    statusText(x.versionsStatus, `已存快照「${result.snapshot.name}」`);
  } catch (error) {
    statusText(x.versionsStatus, `無法存快照：${error.message}`, { warn: true });
  } finally {
    x.snapshotSave.disabled = !editableRaw();
  }
}

// Deleting asks twice on the button itself (no browser dialog).
async function deleteSnapshot(snapshot, button) {
  const x = extras();
  if (button.dataset.armed !== '1') {
    button.dataset.armed = '1';
    button.textContent = '確定刪除？';
    setTimeout(() => { if (button.isConnected) { button.dataset.armed = ''; button.textContent = '刪除'; } }, 3000);
    return;
  }
  const photoId = currentRecipe?.photoId;
  if (!photoId) return;
  button.disabled = true;
  try {
    const result = await requestJson(`/api/photos/${encodeURIComponent(photoId)}/recipe/snapshots/${encodeURIComponent(snapshot.id)}`, { method: 'DELETE' });
    if (currentRecipe?.photoId !== photoId) return;
    renderSnapshots(result.snapshots);
    statusText(x.versionsStatus, `已刪除快照「${snapshot.name}」`);
  } catch (error) {
    button.disabled = false;
    statusText(x.versionsStatus, `無法刪除：${error.message}`, { warn: true });
  }
}

(() => {
  const x = extras();
  if (!x.modeNote) return;
  for (const button of x.modeButtons) button.addEventListener('click', () => setEditMode(button.dataset.editMode));
  x.showPro.addEventListener('click', () => setEditMode('pro'));
  x.autoButton.addEventListener('click', runAutoTone);
  x.autoStrength.addEventListener('input', () => applyAutoStrength());
  x.autoStrength.addEventListener('change', () => scheduleDraftCheckpoint());
  x.autoStrength.addEventListener('dblclick', () => { x.autoStrength.value = '100'; applyAutoStrength({ checkpoint: true }); });
  x.versions.addEventListener('toggle', () => { if (x.versions.open) { x.versionsKey = null; updateEditorExtras(); } });
  document.querySelector('[data-mobile-tool="versions"]')?.addEventListener('click', () => requestAnimationFrame(() => {
    x.versionsKey = null;
    updateEditorExtras();
  }));
  x.snapshotSave.addEventListener('click', saveSnapshot);
  x.snapshotName.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); saveSnapshot(); }
  });
  setEditMode(x.mode, { remember: false });
})();

// ---- AI 局部遮罩 (D-108, D-110, D-111, D-112) ------------------------------
// 遮罩由最多 4 塊組成（人物、主體、線性／放射漸層；加入／減去／交集）。AI 塊在 Mac 上
// 用 Apple Vision 偵測（即時預覽的 RAW 底圖、快取），可點選單一人物／物件；漸層與點都記在
// 底圖座標。這裡組合、羽化／反轉後交給 WebGL 預覽；成品會在 RawTherapee 輸出上重新偵測。
// var without initialisers: setMobileTool() and setRecipe() can run before this block.
var draftLocalMasks;
var localMaskUi;
draftLocalMasks ??= [];

function maskUi() {
  if (localMaskUi) return localMaskUi;
  const list = document.querySelector('#mask-list');
  if (!list) return null;
  localMaskUi = {
    list,
    editor: document.querySelector('#mask-editor'),
    parts: document.querySelector('#mask-parts'),
    partMode: document.querySelector('#mask-part-mode'),
    partButtons: [...document.querySelectorAll('[data-part-add]')],
    draw: document.querySelector('#mask-draw'),
    drawText: document.querySelector('#mask-draw-text'),
    drawCancel: document.querySelector('#mask-draw-cancel'),
    brushPanel: document.querySelector('#mask-brush'),
    brushModes: [...document.querySelectorAll('[data-brush-erase]')],
    brushInputs: Object.fromEntries(['size', 'soft', 'flow'].map((name) => [name, {
      input: document.querySelector(`#mask-brush-${name}`), output: document.querySelector(`#mask-brush-${name}-value`),
    }])),
    brush: loadBrushSettings(),
    brushCursor: null,
    invert: document.querySelector('#mask-invert'),
    overlay: document.querySelector('#mask-overlay'),
    feather: document.querySelector('#mask-feather'),
    featherValue: document.querySelector('#mask-feather-value'),
    sliders: document.querySelector('#mask-sliders'),
    status: document.querySelector('#mask-status'),
    addButtons: [...document.querySelectorAll('[data-mask-add]')],
    inputs: {},
    selected: null,
    detections: new Map(),
    resampled: new Map(),
    layers: new Map(),
    coverage: new Map(),
    interaction: null,
  };
  for (const [field, [minimum, maximum]] of Object.entries(LOCAL_ADJUST_FIELDS)) {
    const label = document.createElement('label');
    label.className = 'control';
    const caption = document.createElement('span');
    const output = document.createElement('output');
    output.textContent = '0';
    caption.append(`${LOCAL_ADJUST_LABELS[field]} `, output);
    const input = Object.assign(document.createElement('input'), {
      type: 'range', min: String(minimum), max: String(maximum), step: field === 'exposure' ? '0.05' : '1', value: '0',
    });
    input.dataset.maskField = field;
    input.addEventListener('input', () => updateSelectedMask({ [field]: Number(input.value) }));
    input.addEventListener('dblclick', () => { input.value = '0'; updateSelectedMask({ [field]: 0 }); });
    label.append(caption, input);
    localMaskUi.sliders.append(label);
    localMaskUi.inputs[field] = { input, output };
  }
  return localMaskUi;
}

// ---- 筆刷設定 (D-112)：大小、柔邊、濃度、畫／擦，記在這台裝置上 ----

function loadBrushSettings() {
  const fallback = { size: 30, soft: 50, flow: 100, erase: false };
  try {
    const saved = JSON.parse(localStorage.getItem('lrFilm.maskBrush') || '{}');
    const clamp = (value, minimum, maximum, otherwise) => (Number.isFinite(Number(value)) ? Math.min(maximum, Math.max(minimum, Math.round(Number(value)))) : otherwise);
    return {
      size: clamp(saved.size, 1, 100, fallback.size), soft: clamp(saved.soft, 0, 100, fallback.soft),
      flow: clamp(saved.flow, 5, 100, fallback.flow), erase: false,
    };
  } catch { return fallback; }
}

function saveBrushSettings() {
  const { size, soft, flow } = maskUi().brush;
  try { localStorage.setItem('lrFilm.maskBrush', JSON.stringify({ size, soft, flow })); } catch { /* private mode */ }
}

/** Brush radius in base-image heights for the size slider (1–100). */
// Size 30 is about 3 % of the photo's height, 100 is 30 %.
function brushRadius(size) {
  const minimum = BRUSH_RADIUS[0] + 0.001;
  return Math.round((minimum + ((size / 100) ** 2) * (0.3 - minimum)) * 1e4) / 1e4;
}

function renderBrushControls() {
  const ui = maskUi();
  for (const button of ui.brushModes) button.setAttribute('aria-pressed', String((button.dataset.brushErase === '1') === ui.brush.erase));
  for (const [name, { input, output }] of Object.entries(ui.brushInputs)) {
    input.value = String(ui.brush[name]);
    output.textContent = String(ui.brush[name]);
  }
}

function maskLabel(mask) {
  return `${maskPartsLabel(mask)}${mask.invert ? '（反轉）' : ''}`;
}

function signed(value, digits = 0) {
  const number = Number(value);
  const text = digits ? number.toFixed(digits) : String(Math.round(number));
  return number > 0 ? `+${text}` : text;
}

function selectedMask() {
  const ui = maskUi();
  return draftLocalMasks.find((mask) => mask.id === ui?.selected) ?? null;
}

function partName(part) {
  if (part.kind === 'brush') return `筆刷（${part.strokes.length ? `${part.strokes.length} 筆` : '還沒畫'}）`;
  if (!isAiComponent(part)) return MASK_COMPONENT_KINDS[part.kind];
  if (part.kind === 'face') return `臉部（${part.pick ? '點選的那張臉' : '所有臉'}）`;
  if (part.kind === 'sky') return `天空（${part.pick ? '從點選處長出' : '自動'}）`;
  return `${MASK_COMPONENT_KINDS[part.kind]}（${part.pick ? '點選的那個' : '全部'}）`;
}

// Share of the frame for list notes and status lines.
function coverageText(coverage) {
  if (coverage < MASK_EMPTY_COVERAGE) return '沒選到';
  return coverage < 0.01 ? '不到 1%' : `${Math.round(coverage * 100)}%`;
}

function detectionName(part) {
  if (part.kind !== 'face') return MASK_COMPONENT_KINDS[part.kind];
  return `臉部${part.parts.map((name) => FACE_PARTS[name]).join('、')}`;
}

function renderLocalMasks() {
  const ui = maskUi();
  if (!ui) return;
  draftLocalMasks ??= [];
  if (!draftLocalMasks.some((mask) => mask.id === ui.selected)) ui.selected = draftLocalMasks[0]?.id ?? null;
  if (ui.interaction && !draftLocalMasks.some((mask) => mask.id === ui.interaction.maskId)) endMaskInteraction();
  const editable = editableRaw();
  ui.list.replaceChildren(...draftLocalMasks.map((mask, index) => {
    const item = document.createElement('li');
    item.className = 'mask-item';
    item.classList.toggle('is-selected', mask.id === ui.selected);
    item.classList.toggle('is-off', !mask.enabled);
    const pick = Object.assign(document.createElement('button'), { type: 'button', className: 'mask-pick' });
    pick.textContent = `${index + 1}. ${maskLabel(mask)}`;
    pick.title = pick.textContent;
    pick.setAttribute('aria-pressed', String(mask.id === ui.selected));
    pick.addEventListener('click', () => { ui.selected = mask.id; endMaskInteraction(); renderLocalMasks(); updateLocalMaskPreview(); });
    const note = Object.assign(document.createElement('span'), { className: 'mask-note' });
    const coverage = ui.coverage.get(mask.id);
    note.textContent = coverage == null ? '' : coverageText(coverage);
    const toggle = Object.assign(document.createElement('button'), {
      type: 'button', className: 'mask-toggle', textContent: mask.enabled ? '隱藏' : '顯示', disabled: !editable,
    });
    toggle.title = mask.enabled ? '暫時不套用這個遮罩' : '重新套用這個遮罩';
    toggle.addEventListener('click', () => changeMasks((masks) => masks.map((entry) => (
      entry.id === mask.id ? { ...entry, enabled: !entry.enabled } : entry))));
    const remove = Object.assign(document.createElement('button'), {
      type: 'button', className: 'mask-remove', textContent: '刪除', disabled: !editable,
    });
    remove.addEventListener('click', () => {
      changeMasks((masks) => masks.filter((entry) => entry.id !== mask.id));
      showToast(`已刪除${maskLabel(mask)}（⌘Z 可退回）`);
    });
    item.append(pick, note, toggle, remove);
    return item;
  }));
  const mask = selectedMask();
  ui.editor.hidden = !mask;
  for (const button of ui.addButtons) button.disabled = !editable || draftLocalMasks.length >= LOCAL_MASK_LIMIT;
  if (!mask) return;
  ui.parts.replaceChildren(...mask.components.map((part, index) => {
    const row = document.createElement('li');
    row.className = 'mask-part';
    const active = ui.interaction?.maskId === mask.id && ui.interaction.partIndex === index;
    row.classList.toggle('is-active', active);
    if (index > 0) {
      const mode = Object.assign(document.createElement('select'), { className: 'mask-part-mode', disabled: !editable });
      mode.setAttribute('aria-label', '合併方式');
      for (const [value, text] of Object.entries(MASK_COMPONENT_MODES)) mode.append(new Option(text, value, false, value === part.mode));
      mode.addEventListener('change', () => updatePart(mask.id, index, { mode: mode.value }));
      row.append(mode);
    }
    const name = Object.assign(document.createElement('span'), { className: 'mask-part-name', textContent: partName(part) });
    row.append(name);
    const action = Object.assign(document.createElement('button'), { type: 'button', className: 'mask-part-action', disabled: !editable });
    if (isAiComponent(part)) {
      action.textContent = active ? '點照片…' : part.pick ? '改點' : '點選';
      action.title = {
        face: '點照片上的一張臉，只選那張臉',
        sky: '點照片上的天空，從那裡長出範圍（自動找不到、或要選窗外的天空時用）',
      }[part.kind] ?? '點照片上的一個人或物件，只選那一個';
      action.addEventListener('click', () => startMaskInteraction(mask.id, index, 'pick'));
      row.append(action);
      if (part.pick) {
        const all = Object.assign(document.createElement('button'), { type: 'button', className: 'mask-part-action', textContent: '全部', disabled: !editable });
        all.title = { face: '改回選取所有的臉', sky: '改回自動找天空' }[part.kind] ?? `改回選取全部的${MASK_COMPONENT_KINDS[part.kind]}`;
        all.addEventListener('click', () => updatePart(mask.id, index, { pick: null }));
        row.append(all);
      }
    } else if (part.kind === 'brush') {
      action.textContent = active ? '塗抹中…' : part.strokes.length ? '繼續畫' : '畫';
      action.title = '在照片上塗出要調整的地方';
      action.addEventListener('click', () => startMaskInteraction(mask.id, index, 'brush'));
      row.append(action);
      if (part.strokes.length) {
        const clear = Object.assign(document.createElement('button'), { type: 'button', className: 'mask-part-action', textContent: '清除', disabled: !editable });
        clear.title = '擦掉這塊筆刷的所有筆觸（⌘Z 可退回）';
        clear.addEventListener('click', () => updatePart(mask.id, index, { strokes: [] }));
        row.append(clear);
      }
    } else {
      action.textContent = active ? '拖曳…' : '重畫';
      action.title = part.kind === 'linear' ? '在照片上從要全套用的地方拖到要淡出的地方' : '在照片上從中心往外拖曳';
      action.addEventListener('click', () => startMaskInteraction(mask.id, index, part.kind));
      row.append(action);
    }
    if (mask.components.length > 1) {
      const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'mask-part-remove', textContent: '×', disabled: !editable });
      remove.setAttribute('aria-label', `移除${partName(part)}`);
      remove.addEventListener('click', () => changeMasks((masks) => masks.map((entry) => {
        if (entry.id !== mask.id) return entry;
        const components = entry.components.filter((_, partIndex) => partIndex !== index);
        components[0] = { ...components[0], mode: 'add' };
        return { ...entry, components };
      })));
      row.append(remove);
    }
    if (part.kind !== 'face') return row;
    // 臉部五官 (D-111)：選要哪些部位，改了就重新偵測。
    const chips = Object.assign(document.createElement('div'), { className: 'mask-face-parts' });
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', '臉部的哪些部位');
    for (const [name, text] of Object.entries(FACE_PARTS)) {
      const on = part.parts.includes(name);
      const chip = Object.assign(document.createElement('button'), { type: 'button', textContent: text, disabled: !editable });
      chip.dataset.facePart = name;
      chip.setAttribute('aria-pressed', String(on));
      chip.addEventListener('click', () => {
        const parts = on ? part.parts.filter((entry) => entry !== name) : [...part.parts, name];
        if (!parts.length) { statusText(ui.status, '臉部至少要選一個部位。', { warn: true }); return; }
        const next = Object.keys(FACE_PARTS).filter((entry) => parts.includes(entry));
        updatePart(mask.id, index, { parts: next });
        loadMaskDetection(currentRecipe.photoId, { ...part, parts: next });
      });
      chips.append(chip);
    }
    row.classList.add('has-face-parts');
    row.append(chips);
    return row;
  }));
  for (const button of ui.partButtons) button.disabled = !editable || mask.components.length >= MASK_COMPONENT_LIMIT;
  ui.partMode.disabled = !editable || mask.components.length >= MASK_COMPONENT_LIMIT;
  ui.invert.checked = mask.invert;
  ui.invert.disabled = !editable;
  ui.feather.value = String(mask.feather);
  ui.feather.disabled = !editable;
  ui.featherValue.textContent = String(mask.feather);
  for (const [field, { input, output }] of Object.entries(ui.inputs)) {
    input.value = String(mask[field]);
    input.disabled = !editable;
    output.textContent = signed(mask[field], field === 'exposure' ? 2 : 0);
  }
}

function changeMasks(transform, { checkpoint = true, render = true } = {}) {
  if (!editableRaw()) return;
  if (checkpoint) draftCheckpoint();
  draftLocalMasks = transform(draftLocalMasks.map((mask) => ({ ...mask, components: mask.components.map((part) => ({ ...part })) })));
  if (render) renderLocalMasks();
  applyApproximateRecipe();
}

function updateSelectedMask(patch) {
  const ui = maskUi();
  if (!ui?.selected) return;
  changeMasks((masks) => masks.map((mask) => (mask.id === ui.selected ? { ...mask, ...patch } : mask)), { checkpoint: false });
}

function updatePart(maskId, index, patch, options = {}) {
  changeMasks((masks) => masks.map((mask) => {
    if (mask.id !== maskId) return mask;
    const components = mask.components.map((part, partIndex) => (partIndex === index ? { ...part, ...patch } : part));
    return { ...mask, components };
  }), options);
}

function newMaskId() {
  const used = new Set(draftLocalMasks.map((mask) => mask.id));
  for (;;) {
    const id = Math.random().toString(36).slice(2, 8);
    if (/^[a-z0-9]{1,12}$/u.test(id) && !used.has(id)) return id;
  }
}

function addLocalMask(kind) {
  const ui = maskUi();
  if (!ui || !editableRaw() || draftLocalMasks.length >= LOCAL_MASK_LIMIT) return;
  const mask = newLocalMask(kind, newMaskId());
  ui.selected = mask.id;
  ui.overlay.checked = true;
  changeMasks((masks) => [...masks, mask]);
  if (isAiComponent(mask.components[0])) loadMaskDetection(currentRecipe.photoId, mask.components[0]);
  else startMaskInteraction(mask.id, 0, kind);
}

function addMaskPart(kind) {
  const ui = maskUi();
  const mask = selectedMask();
  if (!ui || !mask || !editableRaw() || mask.components.length >= MASK_COMPONENT_LIMIT) return;
  const part = newMaskComponent(kind, ui.partMode.value);
  const index = mask.components.length;
  changeMasks((masks) => masks.map((entry) => (entry.id === mask.id ? { ...entry, components: [...entry.components, part] } : entry)));
  if (isAiComponent(part)) loadMaskDetection(currentRecipe.photoId, part);
  else startMaskInteraction(mask.id, index, kind);
}

// ---- 在照片上點選／拖曳 ----

function startMaskInteraction(maskId, partIndex, action) {
  const ui = maskUi();
  if (!ui || !editableRaw()) return;
  if (!lookPreviewActive() || elements.viewerCanvas.hidden) {
    statusText(ui.status, 'RAW 色彩預覽載入後才能在照片上點選或拖曳。', { warn: true });
    return;
  }
  if (cropMode) exitCropMode();
  setWbPicking(false);
  setDetailPicking(false);
  ui.interaction = { maskId, partIndex, action, drag: null };
  ui.drawText.textContent = {
    pick: { face: '點一下照片上要選的那張臉', sky: '點一下照片上的天空，從那裡長出範圍' }[draftLocalMasks.find((mask) => mask.id === maskId)?.components[partIndex]?.kind] ?? '點一下照片上要選的那個人或物件',
    linear: '在照片上拖曳：起點全套用，終點淡出',
    radial: '在照片上從中心往外拖曳出範圍',
    brush: matchMedia('(pointer: coarse)').matches ? '在照片上塗抹要調整的地方' : '在照片上塗抹；按住 Option 暫時改擦，[ ] 調大小',
  }[action];
  ui.drawCancel.textContent = action === 'brush' ? '完成' : '取消';
  ui.brushPanel.hidden = action !== 'brush';
  if (action === 'brush') renderBrushControls();
  ui.draw.hidden = false;
  elements.viewerStage.classList.add('mask-drawing');
  elements.viewerStage.classList.toggle('mask-brushing', action === 'brush');
  renderLocalMasks();
}

function endMaskInteraction() {
  const ui = maskUi();
  if (!ui?.interaction) return;
  ui.interaction = null;
  ui.draw.hidden = true;
  ui.brushPanel.hidden = true;
  if (ui.brushCursor) ui.brushCursor.hidden = true;
  elements.viewerStage.classList.remove('mask-drawing', 'mask-brushing');
  updateLocalMaskPreview();
}

/** Ring under the pointer showing the brush size (outer) and its hard core (inner). */
function placeBrushCursor(event) {
  const ui = maskUi();
  if (!ui.brushCursor) {
    ui.brushCursor = Object.assign(document.createElement('div'), { className: 'mask-brush-cursor', hidden: true });
    ui.brushCursor.setAttribute('aria-hidden', 'true');
    elements.viewerStage.append(ui.brushCursor);
  }
  const cursor = ui.brushCursor;
  const canvas = elements.viewerCanvas;
  const height = parseFloat(canvas.style.height) * zoom.scale;
  if (!event || !height || ui.interaction?.action !== 'brush') { cursor.hidden = true; return; }
  const stage = elements.viewerStage.getBoundingClientRect();
  const diameter = Math.max(4, 2 * brushRadius(ui.brush.size) * height);
  const erase = ui.brush.erase !== Boolean(event.altKey);
  Object.assign(cursor.style, {
    width: `${diameter}px`, height: `${diameter}px`,
    left: `${event.clientX - stage.left}px`, top: `${event.clientY - stage.top}px`,
  });
  cursor.style.setProperty('--brush-inner', `${(ui.brush.soft / 200) * 100}%`);
  cursor.classList.toggle('is-erase', erase);
  cursor.hidden = false;
}

function brushPart(interaction) {
  const mask = draftLocalMasks.find((entry) => entry.id === interaction.maskId);
  const part = mask?.components[interaction.partIndex];
  return part?.kind === 'brush' ? part : null;
}

function brushStrokeStart(event, interaction, point) {
  const ui = maskUi();
  const part = brushPart(interaction);
  if (!part) { endMaskInteraction(); renderLocalMasks(); return; }
  if (part.strokes.length >= BRUSH_STROKE_LIMIT || brushPointCount(part.strokes) >= BRUSH_POINT_LIMIT - 1) {
    statusText(ui.status, '這塊筆刷已經畫滿了；請按「筆刷」另加一塊，或另開一個遮罩。', { warn: true });
    return;
  }
  const round = (value) => Math.round(Math.min(2, Math.max(-1, value)) * 1e4) / 1e4;
  const stroke = {
    r: brushRadius(ui.brush.size), soft: ui.brush.soft, flow: ui.brush.flow / 100,
    erase: ui.brush.erase !== Boolean(event.altKey), pts: [round(point.u), round(point.v)],
  };
  draftCheckpoint();
  updatePart(interaction.maskId, interaction.partIndex, { strokes: [...part.strokes, stroke] }, { checkpoint: false, render: false });
  interaction.drag = { pointerId: event.pointerId, brush: true, last: point };
  elements.viewerStage.setPointerCapture?.(event.pointerId);
}

function brushStrokeMove(interaction, point) {
  const part = brushPart(interaction);
  const stroke = part?.strokes.at(-1);
  if (!stroke) return;
  const canvas = elements.viewerCanvas;
  const aspect = canvas.width / canvas.height || 1;
  const { last } = interaction.drag;
  // A new point every fifth of the radius keeps strokes smooth and small.
  if (Math.hypot((point.u - last.u) * aspect, point.v - last.v) < Math.max(stroke.r * 0.2, 0.0015)) return;
  if (brushPointCount(part.strokes) >= BRUSH_POINT_LIMIT) return;
  interaction.drag.last = point;
  const round = (value) => Math.round(Math.min(2, Math.max(-1, value)) * 1e4) / 1e4;
  const strokes = [...part.strokes.slice(0, -1), { ...stroke, pts: [...stroke.pts, round(point.u), round(point.v)] }];
  updatePart(interaction.maskId, interaction.partIndex, { strokes }, { checkpoint: false, render: false });
}

/** Where a pointer lands on the RAW base (uv 0–1, may be outside), or null. */
function viewerPointToBase(event) {
  const canvas = elements.viewerCanvas;
  if (canvas.hidden) return null;
  const rect = canvas.getBoundingClientRect();
  const width = parseFloat(canvas.style.width) * zoom.scale;
  const height = parseFloat(canvas.style.height) * zoom.scale;
  if (!width || !height) return null;
  const angle = (-(draftCoarseRotation + draftStraighten) * Math.PI) / 180;
  const dx = event.clientX - (rect.left + rect.width / 2);
  const dy = event.clientY - (rect.top + rect.height / 2);
  return {
    u: (dx * Math.cos(angle) - dy * Math.sin(angle)) / width + 0.5,
    v: (dx * Math.sin(angle) + dy * Math.cos(angle)) / height + 0.5,
  };
}

function maskPointerDown(event) {
  const ui = maskUi();
  const interaction = ui?.interaction;
  if (!interaction || !event.isPrimary) return;
  if (event.target.closest('button, input, select, .detail-panel, .histogram-panel, .stage-tools, .mobile-marker-dock')) return;
  if (wbPicking || detailPicking || cropMode) { endMaskInteraction(); renderLocalMasks(); return; }
  const point = viewerPointToBase(event);
  if (!point) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (interaction.action === 'brush') { brushStrokeStart(event, interaction, point); placeBrushCursor(event); return; }
  if (interaction.action === 'pick') {
    if (point.u < 0 || point.u > 1 || point.v < 0 || point.v > 1) return;
    const pick = { x: Math.round(point.u * 1e4) / 1e4, y: Math.round(point.v * 1e4) / 1e4 };
    const mask = draftLocalMasks.find((entry) => entry.id === interaction.maskId);
    const part = mask?.components[interaction.partIndex];
    endMaskInteraction();
    if (!part) return;
    updatePart(mask.id, interaction.partIndex, { pick });
    loadMaskDetection(currentRecipe.photoId, { ...part, pick });
    return;
  }
  draftCheckpoint();
  interaction.drag = { pointerId: event.pointerId, start: point };
  elements.viewerStage.setPointerCapture?.(event.pointerId);
}

function maskShape(action, start, end) {
  const round = (value) => Math.round(Math.min(2, Math.max(-1, value)) * 1e4) / 1e4;
  if (action === 'linear') {
    return { x1: round(start.u), y1: round(start.v), x2: round(end.u), y2: round(end.v) };
  }
  // Radius from the drag distance in pixels, so the drawn shape is a circle.
  const canvas = elements.viewerCanvas;
  const aspect = canvas.width / canvas.height || 1;
  const distance = Math.hypot((end.u - start.u) * aspect, end.v - start.v);
  const radius = Math.max(0.01, distance);
  return { cx: round(start.u), cy: round(start.v), rx: round(Math.min(3, radius / aspect)), ry: round(Math.min(3, radius)) };
}

function maskPointerMove(event) {
  const interaction = maskUi()?.interaction;
  if (interaction?.action === 'brush' && event.isPrimary) placeBrushCursor(event);
  if (!interaction?.drag || interaction.drag.pointerId !== event.pointerId) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const point = viewerPointToBase(event);
  if (!point) return;
  if (interaction.drag.brush) { brushStrokeMove(interaction, point); return; }
  const { start } = interaction.drag;
  const far = Math.hypot(point.u - start.u, point.v - start.v) >= 0.01;
  if (!far) return;
  interaction.drag.moved = true;
  updatePart(interaction.maskId, interaction.partIndex, maskShape(interaction.action, start, point), { checkpoint: false, render: false });
}

function maskPointerUp(event) {
  const interaction = maskUi()?.interaction;
  if (!interaction?.drag || interaction.drag.pointerId !== event.pointerId) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (interaction.drag.brush) {
    // The brush stays on for the next stroke until 完成 or Esc.
    interaction.drag = null;
    if (event.pointerType !== 'mouse') placeBrushCursor(null);
    renderLocalMasks();
    renderMaskCoverage();
    return;
  }
  const moved = interaction.drag.moved;
  endMaskInteraction();
  renderLocalMasks();
  if (!moved) statusText(maskUi().status, '拖曳得太短，範圍沒有改；按「重畫」再試一次。', { warn: true });
}

// ---- 偵測與組合 ----

function detectionKey(photoId, part) {
  return `${photoId}:${detectorKind(part)}:${part.pick ? `${part.pick.x},${part.pick.y}` : 'all'}`;
}

/** Raw (refined) AI mask for the preview, fetched once per photo, kind and point. */
async function loadMaskDetection(photoId, part) {
  const ui = maskUi();
  const key = detectionKey(photoId, part);
  const known = ui.detections.get(key);
  if (known?.promise) return known.promise;
  if (known && 'found' in known) return known;
  const name = detectionName(part);
  const promise = (async () => {
    statusText(ui.status, `正在偵測${name}…（第一次約需數秒）`);
    try {
      const params = new URLSearchParams();
      if (part.pick) { params.set('x', String(part.pick.x)); params.set('y', String(part.pick.y)); }
      if (part.kind === 'face') params.set('parts', part.parts.join(','));
      const query = params.size ? `?${params}` : '';
      const response = await fetch(`/api/photos/${encodeURIComponent(photoId)}/local-mask/${part.kind}${query}`);
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || `偵測失敗（${response.status}）`);
      }
      const found = response.headers.get('X-Mask-Found') === '1';
      const coverage = Number(response.headers.get('X-Mask-Coverage') ?? 0);
      const instances = Number(response.headers.get('X-Mask-Instances') ?? 0);
      const bitmap = await createImageBitmap(await response.blob());
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      const bytes = new Uint8Array(bitmap.width * bitmap.height);
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = pixels[i * 4];
      bitmap.close?.();
      const result = { found, coverage, instances, bytes, width: canvas.width, height: canvas.height };
      ui.detections.set(key, result);
      if (currentRecipe?.photoId === photoId) {
        if (found) {
          const unit = part.kind === 'face' ? '張臉' : '個';
          const many = part.pick && instances > 1 ? `（這張共偵測到 ${instances} ${unit}）` : '';
          const faces = part.kind === 'face' && !part.pick && instances > 1 ? `（${instances} 張臉）` : '';
          const share = coverageText(coverage);
          statusText(ui.status, `已選取${part.pick ? '點選的' : ''}${name}${faces}：約占畫面 ${share}${many}`);
        } else if (part.kind === 'sky') {
          statusText(ui.status, part.pick
            ? '那個位置看起來不像天空（要平滑、偏亮的區域）；換個地方點'
            : '沒有自動找到天空（室內、天空太小或被樹遮住時找不到）；可以按「點選」再點天空', { warn: true });
        } else if (part.kind === 'face') {
          statusText(ui.status, part.pick ? '那個位置沒有偵測到臉；請點在臉上' : '這張照片裡找不到臉（太小、側臉或被遮住時偵測不到）', { warn: true });
        } else if (part.pick) {
          statusText(ui.status, `那個位置沒有偵測到${name}；換個地方點，或改用${part.kind === 'person' ? '「主體」' : '「人物」'}`, { warn: true });
        } else {
          statusText(ui.status, part.kind === 'person' ? '這張照片裡找不到人物；可以改用「主體」' : '這張照片裡找不到明顯的主體', { warn: true });
        }
      }
      return result;
    } catch (error) {
      ui.detections.delete(key);
      if (currentRecipe?.photoId === photoId) statusText(ui.status, error.message, { warn: true });
      return null;
    } finally {
      if (currentRecipe?.photoId === photoId) { updateLocalMaskPreview(); renderLocalMasks(); }
    }
  })();
  ui.detections.set(key, { promise });
  return promise;
}

function previewGrid() {
  const canvas = elements.viewerCanvas;
  const width = canvas.width || 1;
  const height = canvas.height || 1;
  const scale = Math.min(1, 800 / Math.max(width, height)); // preview mask grid edge
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), aspect: width / height };
}

/** Feathered, inverted, combined weights of one mask on the preview grid, or null while detecting. */
function maskLayer(photoId, mask, grid) {
  const ui = maskUi();
  const aiWeights = [];
  const pending = [];
  for (const part of mask.components) {
    if (!isAiComponent(part)) { aiWeights.push(null); continue; }
    const key = detectionKey(photoId, part);
    const detection = ui.detections.get(key);
    if (!detection || !('found' in detection)) { pending.push(part); aiWeights.push(null); continue; }
    if (!detection.found) { aiWeights.push(null); continue; }
    const gridKey = `${key}:${grid.width}x${grid.height}`;
    let weights = ui.resampled.get(gridKey);
    if (!weights) {
      weights = resampleMask(detection.bytes, detection.width, detection.height, grid.width, grid.height);
      if (ui.resampled.size > 16) ui.resampled.clear();
      ui.resampled.set(gridKey, weights);
    }
    aiWeights.push(weights);
  }
  if (pending.length) {
    for (const part of pending) if (!ui.detections.get(detectionKey(photoId, part))) loadMaskDetection(photoId, part);
    return null;
  }
  const key = JSON.stringify([photoId, grid.width, grid.height, mask.components, mask.feather, mask.invert]);
  let layer = ui.layers.get(key);
  if (!layer) {
    const combined = composeMaskParts(mask.components, grid.width, grid.height, aiWeights, { aspect: grid.aspect, reuseBrush: true });
    const weights = finishWeights(combined, grid.width, grid.height, { feather: mask.feather, invert: mask.invert });
    layer = { key, bytes: weightsToBytes(weights), coverage: weightCoverage(weights) };
    if (ui.layers.size > 24) ui.layers.clear();
    ui.layers.set(key, layer);
  }
  return layer;
}

function updateLocalMaskPreview() {
  const ui = maskUi();
  if (!ui || !lookPreview?.supported) return;
  const photoId = currentRecipe?.photoId;
  const selected = ui.selected;
  const grid = previewGrid();
  const layers = [];
  let overlay = -1;
  let coverageChanged = false;
  for (const mask of draftLocalMasks ?? []) {
    const isSelected = mask.id === selected;
    if (!photoId) continue;
    const layer = maskLayer(photoId, mask, grid);
    if (!layer) continue;
    if (ui.coverage.get(mask.id) !== layer.coverage) { ui.coverage.set(mask.id, layer.coverage); coverageChanged = true; }
    if (!mask.enabled && !isSelected) continue;
    if (!localMaskHasEffect(mask) && !isSelected) continue;
    const adjust = mask.enabled ? mask : Object.fromEntries(Object.keys(LOCAL_ADJUST_FIELDS).map((field) => [field, 0]));
    if (isSelected && (ui.overlay.checked || ui.interaction) && !maskPanelHidden()) overlay = layers.length;
    layers.push({ key: layer.key, weights: layer.bytes, width: grid.width, height: grid.height, adjust });
  }
  lookPreview.setLocalMasks(layers, overlay);
  if (coverageChanged && !ui.interaction?.drag) renderMaskCoverage();
}

// Coverage numbers only: re-rendering the whole list mid-drag would steal focus.
function renderMaskCoverage() {
  const ui = maskUi();
  draftLocalMasks.forEach((mask, index) => {
    const note = ui.list.children[index]?.querySelector('.mask-note');
    const coverage = ui.coverage.get(mask.id);
    if (note) note.textContent = coverage == null ? '' : coverageText(coverage);
  });
}

// The red selection tint shows only while the mask panel is in view.
function maskPanelHidden() {
  const group = document.querySelector('.tool-group[data-tool="masks"]');
  return !group || !group.open || group.offsetParent === null;
}

(function initializeLocalMasks() {
  const ui = maskUi();
  if (!ui) return;
  for (const button of ui.addButtons) button.addEventListener('click', () => addLocalMask(button.dataset.maskAdd));
  for (const button of ui.partButtons) button.addEventListener('click', () => addMaskPart(button.dataset.partAdd));
  ui.drawCancel.addEventListener('click', () => { endMaskInteraction(); renderLocalMasks(); updateLocalMaskPreview(); });
  ui.invert.addEventListener('change', () => { draftCheckpoint(); updateSelectedMask({ invert: ui.invert.checked }); });
  ui.overlay.addEventListener('change', updateLocalMaskPreview);
  ui.feather.addEventListener('input', () => updateSelectedMask({ feather: Number(ui.feather.value) }));
  ui.feather.addEventListener('dblclick', () => updateSelectedMask({ feather: DEFAULT_FEATHER }));
  document.querySelector('.tool-group[data-tool="masks"]')?.addEventListener('toggle', updateLocalMaskPreview);
  // Capture phase: while picking or drawing, the photo's own gestures (swipe,
  // zoom, press-to-compare) must not see these pointers.
  elements.viewerStage.addEventListener('pointerdown', maskPointerDown, { capture: true });
  elements.viewerStage.addEventListener('pointermove', maskPointerMove, { capture: true });
  for (const type of ['pointerup', 'pointercancel']) elements.viewerStage.addEventListener(type, maskPointerUp, { capture: true });
  elements.viewerStage.addEventListener('pointerleave', () => { if (!ui.interaction?.drag) placeBrushCursor(null); });
  // 筆刷 (D-112)
  for (const button of ui.brushModes) {
    button.addEventListener('click', () => { ui.brush.erase = button.dataset.brushErase === '1'; renderBrushControls(); });
  }
  for (const [name, { input }] of Object.entries(ui.brushInputs)) {
    input.addEventListener('input', () => { ui.brush[name] = Number(input.value); renderBrushControls(); saveBrushSettings(); });
  }
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && ui.interaction) { event.preventDefault(); endMaskInteraction(); renderLocalMasks(); updateLocalMaskPreview(); return; }
    if (ui.interaction?.action !== 'brush' || event.metaKey || event.ctrlKey || event.target.closest?.('input[type="text"], input[type="search"], textarea')) return;
    if (event.key === '[' || event.key === ']') {
      event.preventDefault();
      event.stopImmediatePropagation();
      const step = Math.max(2, Math.round(ui.brush.size * 0.12));
      ui.brush.size = Math.min(100, Math.max(1, ui.brush.size + (event.key === ']' ? step : -step)));
      renderBrushControls();
      saveBrushSettings();
      if (ui.brushCursor && !ui.brushCursor.hidden) {
        const height = parseFloat(elements.viewerCanvas.style.height) * zoom.scale;
        const diameter = Math.max(4, 2 * brushRadius(ui.brush.size) * height);
        Object.assign(ui.brushCursor.style, { width: `${diameter}px`, height: `${diameter}px` });
      }
    }
  }, { capture: true });
  renderLocalMasks();
})();

// ---- 新手教學 (D-105) -----------------------------------------------------
// Shown once on a device's first visit; 設定 → 顯示與操作 → 新手教學 reopens it.
const TOUR_KEY = 'lr-film-tour-done';
const tourEls = {
  dialog: document.querySelector('#tour-dialog'),
  count: document.querySelector('#tour-step-count'),
  icon: document.querySelector('#tour-icon'),
  title: document.querySelector('#tour-title'),
  text: document.querySelector('#tour-text'),
  dots: document.querySelector('#tour-dots'),
  prev: document.querySelector('#tour-prev'),
  next: document.querySelector('#tour-next'),
  skip: document.querySelector('#tour-skip'),
};
const touchFirst = matchMedia('(pointer: coarse)').matches;
const tourAppName = () => document.title.trim() || 'LR film';
const TOUR_STEPS = [
  {
    icon: '◎',
    title: () => `歡迎使用 ${tourAppName()}`,
    html: () => `<p>在瀏覽器裡瀏覽 NAS 上的照片、挑片、編修 RAW，手機、平板、電腦都能用。</p>
      <p><strong>原始照片是唯讀的</strong>：${tourAppName()} 不會刪除、搬移或改名任何原始檔，所有標記和編修都另外存。</p>
      <p>接下來用幾頁簡單介紹，隨時可以按「略過」。</p>`,
  },
  {
    icon: '▦',
    title: () => '找照片',
    html: () => `<ul>
      <li><strong>相片目錄</strong>：${touchFirst ? '點上方「相片目錄」方塊' : '左側欄'}選資料夾，並用格式、相機、星等、旗幟等條件篩選。</li>
      <li><strong>時段</strong>：把一個資料夾依拍攝時間分段，快速跳到某一段。</li>
      <li><strong>縮圖大小</strong>：下方工具列的滑桿${touchFirst ? '，或雙指捏合' : '，或 <kbd>+</kbd> <kbd>−</kbd>'}。</li>
    </ul>`,
  },
  {
    icon: '★',
    title: () => '挑片',
    html: () => `<p>點一張照片放大檢視，${touchFirst ? '左右滑動' : '用 <kbd>←</kbd> <kbd>→</kbd>'}換下一張。</p>
      <ul>
        <li><strong>旗幟</strong>：精選／淘汰候選${touchFirst ? '' : '（<kbd>P</kbd>／<kbd>X</kbd>）'}</li>
        <li><strong>星等</strong>：1–5 星${touchFirst ? '' : '（<kbd>1</kbd>–<kbd>5</kbd>）'}；<strong>色標</strong>：紅黃綠藍紫${touchFirst ? '' : '（<kbd>6</kbd>–<kbd>9</kbd>）'}</li>
      </ul>
      <p>${touchFirst ? '照片下方的按鈕就能標記' : '多選後也能一次標好幾張'}。淘汰的照片只是先隱藏，30 天內都能復原。</p>`,
  },
  {
    icon: '◐',
    title: () => '編修',
    html: () => `<p>RAW 照片可以按「<strong>編修</strong>」：套用相機風格或自己存的風格，再調白平衡、曝光、色彩、裁切。</p>
      <ul>
        <li>${touchFirst ? '長按照片' : '按住 <kbd>\\</kbd>'}可以暫看編修前。</li>
        <li>編修只存成設定，不會改原始檔；需要時再輸出成 JPEG。</li>
        <li>「簡易／專業」切換工具多寡；「自動修正」先調一版，「快照」保存想比較的版本。</li>
      </ul>`,
  },
  {
    icon: '⚙︎',
    title: () => '工作與設定',
    html: () => `<ul>
      <li><strong>工作</strong>：看掃描、輸出、分析等背景工作的進度。</li>
      <li><strong>設定</strong>${touchFirst ? '（右上角 ⚙︎）' : '（<kbd>⌘</kbd>/<kbd>Ctrl</kbd>＋<kbd>,</kbd>）'}：顯示方式、手勢與快捷鍵、快取、照片來源狀態、LRC 星等匯入、清理淘汰照片。</li>
    </ul>
    <p>想再看一次這份教學：<strong>設定 → 顯示與操作 → 新手教學</strong>。</p>`,
  },
];
let tourStep = 0;

function renderTour() {
  const step = TOUR_STEPS[tourStep];
  const last = tourStep === TOUR_STEPS.length - 1;
  tourEls.count.textContent = `${tourStep + 1} / ${TOUR_STEPS.length}`;
  tourEls.icon.textContent = step.icon;
  tourEls.title.textContent = step.title();
  tourEls.text.innerHTML = step.html();
  tourEls.dots.replaceChildren(...TOUR_STEPS.map((_, index) => {
    const dot = document.createElement('span');
    if (index === tourStep) dot.className = 'active';
    return dot;
  }));
  tourEls.prev.disabled = tourStep === 0;
  tourEls.next.textContent = last ? '開始使用' : '下一步';
  tourEls.skip.hidden = last;
  tourEls.text.parentElement.scrollTop = 0;
}

function markTourDone() {
  try { localStorage.setItem(TOUR_KEY, '1'); } catch { /* per device */ }
}

function openTour() {
  tourStep = 0;
  renderTour();
  if (!tourEls.dialog.open) tourEls.dialog.showModal();
  tourEls.next.focus();
}

function closeTour() {
  markTourDone();
  if (tourEls.dialog.open) tourEls.dialog.close();
}

tourEls.next?.addEventListener('click', () => {
  if (tourStep === TOUR_STEPS.length - 1) return closeTour();
  tourStep += 1;
  renderTour();
});
tourEls.prev?.addEventListener('click', () => {
  if (tourStep === 0) return;
  tourStep -= 1;
  renderTour();
});
tourEls.skip?.addEventListener('click', closeTour);
tourEls.dialog?.addEventListener('close', markTourDone);
tourEls.dialog?.addEventListener('keydown', (event) => {
  // Keep the gallery's own arrow / letter shortcuts out of the tour.
  if (event.key === 'ArrowRight') { event.preventDefault(); tourEls.next.click(); }
  else if (event.key === 'ArrowLeft') { event.preventDefault(); tourEls.prev.click(); }
  if (event.key !== 'Escape' && event.key !== 'Tab' && event.key !== 'Enter' && event.key !== ' ') event.stopPropagation();
});
document.querySelector('#pref-open-tour')?.addEventListener('click', () => {
  prefEls.dialog.close();
  openTour();
});

let tourSeen = false;
try { tourSeen = localStorage.getItem(TOUR_KEY) === '1'; } catch { tourSeen = true; }
if (!tourSeen && tourEls.dialog && !document.querySelector('dialog[open]')) setTimeout(() => {
  if (!document.querySelector('dialog[open]')) openTour();
}, 600);

// 2027-01-02 防誤觸：🧭 第一下只變成「回 Hub？」，再點一次才離開；0.6 秒內的連點不算，4 秒後或點別處還原
(() => {
  let armed = null, at = 0, timer = 0;
  const reset = () => {
    if (!armed) return;
    clearTimeout(timer);
    armed.textContent = '🧭';
    armed.setAttribute('aria-label', '回 Project Hub');
    for (const p of ['width', 'paddingLeft', 'paddingRight', 'fontSize', 'whiteSpace']) armed.style[p] = '';
    armed = null;
  };
  document.addEventListener('click', e => {
    const a = e.target.closest ? e.target.closest('a.hub-back') : null;
    if (!a) { reset(); return; }
    if (a === armed && Date.now() - at > 600) { reset(); return; }
    e.preventDefault();
    if (a === armed) return;
    reset();
    armed = a; at = Date.now();
    a.textContent = '回 Hub？';
    a.setAttribute('aria-label', '再點一次回 Project Hub');
    Object.assign(a.style, {width: 'auto', paddingLeft: '10px', paddingRight: '10px', fontSize: '13px', whiteSpace: 'nowrap'});
    timer = setTimeout(reset, 4000);
  }, true);
  window.addEventListener('pagehide', reset);
})();
