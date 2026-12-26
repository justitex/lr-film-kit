function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, Number(value) || 0));
}

export function createSimilarityCompare(captureCount) {
  if (!Number.isInteger(captureCount) || captureCount < 2) return null;
  return { leftIndex: 0, rightIndex: 1, scale: 1, x: 0, y: 0 };
}

export function selectSimilarityCompare(state, side, requestedIndex, captureCount) {
  if (!state || !['left', 'right'].includes(side)
      || !Number.isInteger(captureCount) || captureCount < 2) return state;
  const index = clamp(Math.trunc(requestedIndex), 0, captureCount - 1);
  const next = { ...state, [`${side}Index`]: index, scale: 1, x: 0, y: 0 };
  const otherSide = side === 'left' ? 'right' : 'left';
  if (next.leftIndex === next.rightIndex) {
    next[`${otherSide}Index`] = index + 1 < captureCount ? index + 1 : index - 1;
  }
  return next;
}

export function transformSimilarityCompare(state, changes, width, height) {
  if (!state) return state;
  const scale = clamp(changes.scale ?? state.scale, 1, 4);
  const safeWidth = Math.max(0, Number(width) || 0);
  const safeHeight = Math.max(0, Number(height) || 0);
  const maximumX = safeWidth * (scale - 1) / 2;
  const maximumY = safeHeight * (scale - 1) / 2;
  return {
    ...state,
    scale,
    x: maximumX === 0 ? 0 : clamp(changes.x ?? state.x, -maximumX, maximumX),
    y: maximumY === 0 ? 0 : clamp(changes.y ?? state.y, -maximumY, maximumY),
  };
}

export function resetSimilarityCompare(state) {
  return state ? { ...state, scale: 1, x: 0, y: 0 } : state;
}
