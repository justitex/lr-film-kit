// Lightroom-style thumbnail sizing for the library grid. Sizes are the
// minimum cell width in CSS pixels; the grid stretches cells to fill rows.
export const THUMB_MIN = 100;
export const THUMB_MAX = 720;
export const THUMB_STEP = 10;

export function clampThumbSize(value, fallback = 220) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.round(Math.min(THUMB_MAX, Math.max(THUMB_MIN, number)) / THUMB_STEP) * THUMB_STEP;
}

// Actual rendered cell width for `repeat(auto-fill, minmax(size, 1fr))`.
export function gridCellWidth(galleryWidth, size, gap) {
  const width = Math.max(0, Number(galleryWidth));
  const minimum = Math.min(size, width || size);
  const columns = Math.max(1, Math.floor((width + gap) / (minimum + gap)));
  return { columns, cellWidth: (width - gap * (columns - 1)) / columns };
}

// Server preview sizes are 320 / 640 / 1600 px on the long edge.
export function previewSizeForCell(cellWidth, devicePixelRatio = 1) {
  return cellWidth * Math.min(Math.max(devicePixelRatio, 1), 3) > 380 ? 640 : 320;
}

export function pinchSize(startSize, startDistance, currentDistance) {
  if (!(startDistance > 0) || !(currentDistance > 0)) return clampThumbSize(startSize);
  return clampThumbSize(startSize * (currentDistance / startDistance));
}

// Discrete steps for the keyboard / ± buttons, roughly one column at a time.
export function stepThumbSize(size, direction) {
  const factor = direction > 0 ? 1.25 : 0.8;
  const next = clampThumbSize(size * factor);
  if (next !== size) return next;
  return clampThumbSize(size + direction * THUMB_STEP);
}
