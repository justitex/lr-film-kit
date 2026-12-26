const REASON_LABELS = Object.freeze({
  'same-folder': '同一資料夾',
  'same-camera': '同一相機',
  'nearby-capture-time': '拍攝時間接近',
  'proxy-perceptual-hash': '代理圖畫面相似',
});

export function similaritySelectionKey(mediaIds) {
  if (!mediaIds || typeof mediaIds[Symbol.iterator] !== 'function') return '';
  return [...mediaIds].map(String).sort().join('\n');
}

export function presentSimilarityResult(result) {
  if (!result || !Array.isArray(result.groups)) {
    throw new TypeError('similarity result must contain groups');
  }
  const visuallyAnalyzed = result.analysis === 'proxy-visual-v1';
  return {
    visuallyAnalyzed,
    referenceSearch: result.scope?.type === 'reference',
    groupCount: result.groups.length,
    captureCount: Number(result.captureCount) || 0,
    discardedSingletons: Number(result.discardedSingletons) || 0,
    notice: String(result.notice ?? ''),
    groups: result.groups.map((group, index) => ({
      id: String(group.id),
      number: index + 1,
      captureCount: Number(group.captureCount) || group.captures.length,
      assetCount: Number(group.assetCount) || 0,
      spanSeconds: Number(group.spanSeconds) || 0,
      confidence: group.confidence === 'high' ? 'high' : 'medium',
      reasons: (group.reasons ?? []).map((reason) => REASON_LABELS[reason] ?? reason),
      captures: group.captures.map((capture) => ({
        captureId: String(capture.captureId),
        mediaId: String(capture.primaryMediaId),
        assetIds: [...(capture.assetIds ?? [])].map(String),
        name: String(capture.name ?? ''),
        capturedAt: capture.capturedAt ?? null,
        visualDistanceFromPrevious: Number.isFinite(capture.visualDistanceFromPrevious)
          ? capture.visualDistanceFromPrevious
          : null,
      })),
    })),
  };
}

export function similarityGroupById(review, groupId) {
  if (!review || !Array.isArray(review.groups)) return null;
  return review.groups.find((group) => group.id === groupId) ?? null;
}

