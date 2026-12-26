export function horizontalSwipe(start, end, { threshold = 56, maximumDuration = 900 } = {}) {
  if (!start || !end) return 0;
  const deltaX = Number(end.x) - Number(start.x);
  const deltaY = Number(end.y) - Number(start.y);
  const elapsed = Number(end.time) - Number(start.time);
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY) || !Number.isFinite(elapsed)) return 0;
  if (elapsed < 0 || elapsed > maximumDuration) return 0;
  if (Math.abs(deltaX) < threshold || Math.abs(deltaX) <= Math.abs(deltaY) * 1.25) return 0;
  return deltaX < 0 ? 1 : -1;
}

// Nearest first: ±1, then ±2 … up to `radius`.
export function neighborIndexes(selectedIndex, length, radius = 1) {
  if (!Number.isInteger(selectedIndex) || !Number.isInteger(length) || length < 2) return [];
  const candidates = [];
  for (let step = 1; step <= radius; step += 1) candidates.push(selectedIndex - step, selectedIndex + step);
  return [...new Set(candidates.filter((index) => index >= 0 && index < length))];
}

export function viewerNavigationState(selectedIndex, loadedLength, totalLength = loadedLength) {
  const loaded = Number.isInteger(loadedLength) && loadedLength > 0 ? loadedLength : 0;
  const total = Number.isInteger(totalLength) && totalLength >= loaded ? totalLength : loaded;
  const valid = Number.isInteger(selectedIndex) && selectedIndex >= 0 && selectedIndex < loaded;
  return {
    position: valid ? selectedIndex + 1 : 0,
    total,
    canPrevious: valid && selectedIndex > 0,
    canNext: valid && selectedIndex + 1 < total,
    nextIsLoaded: valid && selectedIndex + 1 < loaded,
  };
}
