export const PORTRAIT_REFERENCE_EDGE = 1600;

export function portraitRadiusScale(widthInput, heightInput = 0) {
  const width = Number(widthInput);
  const height = Number(heightInput);
  const longEdge = Math.max(
    Number.isFinite(width) && width > 0 ? width : PORTRAIT_REFERENCE_EDGE,
    Number.isFinite(height) && height > 0 ? height : 0,
  );
  // A bilateral filter's visible effect grows much faster than its pixel
  // radius. Scaling it with the rendered image keeps the blur footprint
  // proportional across previews, mobile exports, and full-size exports.
  return Math.min(8, Math.max(0.25, longEdge / PORTRAIT_REFERENCE_EDGE));
}

export function portraitSpatialSigma(amountInput, widthInput = PORTRAIT_REFERENCE_EDGE, heightInput = 0) {
  const amount = Math.min(100, Math.max(0, Number(amountInput) || 0));
  return (3 + amount * 0.04) * portraitRadiusScale(widthInput, heightInput);
}
