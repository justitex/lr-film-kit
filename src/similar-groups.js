import { createHash } from 'node:crypto';
import { hammingDistance } from './similarity-features.js';

const DEFAULTS = Object.freeze({
  maximumGapSeconds: 10,
  maximumSpanSeconds: 30,
  minimumGroupSize: 2,
  focalLengthToleranceRatio: 0.12,
  focalLengthToleranceMillimeters: 5,
});

function boundedNumber(value, fallback, minimum, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(maximum, Math.max(minimum, number));
}

function stableId(captureIds, version = 'metadata-v1') {
  return createHash('sha256')
    .update(`similar-candidates:${version}:${captureIds.join('\n')}`)
    .digest('base64url')
    .slice(0, 24);
}

function cameraKey(photo) {
  const make = String(photo.cameraMake ?? '').trim().toLocaleLowerCase('en-US');
  const model = String(photo.cameraModel ?? '').trim().toLocaleLowerCase('en-US');
  if (!make && !model) return null;
  return `${make}\u0000${model}`;
}

function captureFor(assets) {
  const ordered = [...assets].sort((left, right) => {
    const priority = (asset) => asset.mediaType === 'raw' ? 0 : 1;
    return priority(left) - priority(right) || String(left.name).localeCompare(String(right.name));
  });
  const primary = ordered[0];
  const capturedAtMs = Date.parse(primary.capturedAt);
  if (!Number.isFinite(capturedAtMs)) return null;
  const focalLength = Number(primary.focalLength);
  return {
    captureId: String(primary.captureGroupId || primary.id),
    primary,
    assets: ordered,
    folder: String(primary.folder ?? ''),
    cameraKey: cameraKey(primary),
    capturedAtMs,
    focalLength: Number.isFinite(focalLength) && focalLength > 0 ? focalLength : null,
  };
}

function collapseCapturePairs(photos) {
  const captures = new Map();
  for (const photo of photos) {
    if (!photo || photo.mediaType === 'video') continue;
    const captureId = String(photo.captureGroupId || photo.id || '');
    if (!captureId) continue;
    const assets = captures.get(captureId) ?? [];
    assets.push(photo);
    captures.set(captureId, assets);
  }
  return [...captures.values()].map(captureFor).filter(Boolean);
}

function focalLengthsAreCompatible(left, right, options) {
  if (left === null || right === null) return true;
  const tolerance = Math.max(
    options.focalLengthToleranceMillimeters,
    Math.min(left, right) * options.focalLengthToleranceRatio,
  );
  return Math.abs(left - right) <= tolerance;
}

function publicCapture(capture) {
  return {
    captureId: capture.captureId,
    primaryMediaId: capture.primary.id,
    name: capture.primary.name,
    folder: capture.folder,
    capturedAt: new Date(capture.capturedAtMs).toISOString(),
    cameraMake: capture.primary.cameraMake ?? null,
    cameraModel: capture.primary.cameraModel ?? null,
    focalLength: capture.focalLength,
    assetIds: capture.assets.map((asset) => asset.id),
    formats: capture.assets.map((asset) => asset.format),
  };
}

function finishGroup(groups, current, options) {
  if (current.length < options.minimumGroupSize) return;
  const first = current[0];
  const last = current.at(-1);
  let maximumGapSeconds = 0;
  for (let index = 1; index < current.length; index += 1) {
    maximumGapSeconds = Math.max(
      maximumGapSeconds,
      (current[index].capturedAtMs - current[index - 1].capturedAtMs) / 1000,
    );
  }
  groups.push({
    id: stableId(current.map((capture) => capture.captureId)),
    kind: 'burst-candidate',
    confidence: maximumGapSeconds <= 2 ? 'high' : 'medium',
    captureCount: current.length,
    assetCount: current.reduce((total, capture) => total + capture.assets.length, 0),
    startedAt: new Date(first.capturedAtMs).toISOString(),
    endedAt: new Date(last.capturedAtMs).toISOString(),
    spanSeconds: (last.capturedAtMs - first.capturedAtMs) / 1000,
    maximumGapSeconds,
    reasons: ['same-folder', 'same-camera', 'nearby-capture-time'],
    imageSimilarity: 'pending',
    captures: current.map(publicCapture),
  });
}

/**
 * Finds conservative burst candidates from already indexed metadata. This is
 * intentionally not a visual-similarity verdict: proxy-image features are the
 * next stage, and callers must not delete or change markers from this result.
 */
export function groupBurstCandidates(photos, settings = {}) {
  if (!Array.isArray(photos)) throw new TypeError('photos must be an array');
  const options = {
    maximumGapSeconds: boundedNumber(settings.maximumGapSeconds, DEFAULTS.maximumGapSeconds, 0.1, 30),
    maximumSpanSeconds: boundedNumber(settings.maximumSpanSeconds, DEFAULTS.maximumSpanSeconds, 1, 120),
    minimumGroupSize: Math.round(boundedNumber(settings.minimumGroupSize, DEFAULTS.minimumGroupSize, 2, 20)),
    focalLengthToleranceRatio: boundedNumber(
      settings.focalLengthToleranceRatio,
      DEFAULTS.focalLengthToleranceRatio,
      0,
      0.5,
    ),
    focalLengthToleranceMillimeters: boundedNumber(
      settings.focalLengthToleranceMillimeters,
      DEFAULTS.focalLengthToleranceMillimeters,
      0,
      50,
    ),
  };
  const captures = collapseCapturePairs(photos)
    .filter((capture) => capture.cameraKey)
    .sort((left, right) => left.folder.localeCompare(right.folder)
      || left.cameraKey.localeCompare(right.cameraKey)
      || left.capturedAtMs - right.capturedAtMs
      || left.captureId.localeCompare(right.captureId));
  const groups = [];
  let current = [];
  for (const capture of captures) {
    const previous = current.at(-1);
    const first = current[0];
    const compatible = previous
      && capture.folder === previous.folder
      && capture.cameraKey === previous.cameraKey
      && (capture.capturedAtMs - previous.capturedAtMs) / 1000 <= options.maximumGapSeconds
      && (capture.capturedAtMs - first.capturedAtMs) / 1000 <= options.maximumSpanSeconds
      && focalLengthsAreCompatible(previous.focalLength, capture.focalLength, options);
    if (!compatible) {
      finishGroup(groups, current, options);
      current = [capture];
    } else {
      current.push(capture);
    }
  }
  finishGroup(groups, current, options);
  return {
    version: 1,
    analysis: 'metadata-candidates',
    destructiveActions: false,
    captureCount: captures.length,
    groupCount: groups.length,
    options: {
      maximumGapSeconds: options.maximumGapSeconds,
      maximumSpanSeconds: options.maximumSpanSeconds,
      minimumGroupSize: options.minimumGroupSize,
    },
    groups,
  };
}

export function limitGroupsToReference(result, referenceMediaId) {
  if (!result || !Array.isArray(result.groups)) {
    throw new TypeError('result must contain groups');
  }
  const reference = String(referenceMediaId ?? '');
  if (!reference) throw new TypeError('referenceMediaId is required');
  const groups = result.groups.filter((group) => group.captures.some((capture) => (
    capture.primaryMediaId === reference || capture.assetIds.includes(reference)
  )));
  return {
    ...result,
    captureCount: groups.reduce((total, group) => total + group.captureCount, 0),
    groupCount: groups.length,
    groups,
  };
}

function visualGroup(parent, captures, threshold) {
  const distances = captures.slice(1).map((capture) => capture.visualDistanceFromPrevious);
  const maximumVisualDistance = distances.length ? Math.max(...distances) : 0;
  return {
    ...parent,
    id: stableId(captures.map((capture) => capture.captureId), 'visual-v1'),
    parentCandidateId: parent.id,
    confidence: maximumVisualDistance <= Math.floor(threshold / 2) ? 'high' : 'medium',
    captureCount: captures.length,
    assetCount: captures.reduce((total, capture) => total + capture.assetIds.length, 0),
    startedAt: captures[0].capturedAt,
    endedAt: captures.at(-1).capturedAt,
    spanSeconds: (Date.parse(captures.at(-1).capturedAt) - Date.parse(captures[0].capturedAt)) / 1000,
    maximumVisualDistance,
    reasons: [...new Set([...parent.reasons, 'proxy-perceptual-hash'])],
    imageSimilarity: 'analyzed',
    captures,
  };
}

export function refineGroupsByVisualSimilarity(candidateResult, featuresByMediaId, settings = {}) {
  if (!candidateResult || !Array.isArray(candidateResult.groups)) {
    throw new TypeError('candidateResult must contain groups');
  }
  const threshold = Math.round(boundedNumber(settings.maximumHammingDistance, 12, 0, 32));
  const lookup = featuresByMediaId instanceof Map
    ? featuresByMediaId
    : new Map(Object.entries(featuresByMediaId ?? {}));
  const groups = [];
  let discardedSingletons = 0;
  for (const parent of candidateResult.groups) {
    let segment = [];
    const flush = () => {
      if (segment.length >= 2) groups.push(visualGroup(parent, segment, threshold));
      else if (segment.length === 1) discardedSingletons += 1;
      segment = [];
    };
    for (const capture of parent.captures) {
      const feature = lookup.get(capture.primaryMediaId);
      if (!feature) {
        flush();
        continue;
      }
      const previous = segment.at(-1);
      const distance = previous
        ? hammingDistance(lookup.get(previous.primaryMediaId).pHash, feature.pHash)
        : 0;
      if (previous && distance > threshold) flush();
      segment.push({
        ...capture,
        visualDistanceFromPrevious: segment.length ? distance : null,
        qualitySignals: {
          proxySharpness: feature.sharpness,
          meanLuma: feature.meanLuma,
          darkClipFraction: feature.darkClipFraction,
          brightClipFraction: feature.brightClipFraction,
        },
      });
    }
    flush();
  }
  return {
    ...candidateResult,
    analysis: 'proxy-visual-v1',
    groupCount: groups.length,
    groups,
    visualOptions: { maximumHammingDistance: threshold },
    discardedSingletons,
  };
}

