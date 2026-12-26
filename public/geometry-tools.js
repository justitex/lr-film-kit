function normalizeLineAngle(angle) {
  let value = angle;
  while (value <= -90) value += 180;
  while (value > 90) value -= 180;
  return value;
}

export function estimateHorizon(imageData, { maximumAngle = 12, binSize = 0.25 } = {}) {
  const { data, width, height } = imageData ?? {};
  if (!data || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 8 || height < 8) {
    throw new TypeError('A valid ImageData-like object is required');
  }

  const angleCount = Math.floor((maximumAngle * 2) / binSize) + 1;
  const interceptMargin = Math.ceil(Math.tan(maximumAngle * Math.PI / 180) * width);
  const interceptBinSize = 3;
  const interceptCount = Math.ceil((height + interceptMargin * 2) / interceptBinSize) + 1;
  const bins = new Float64Array(angleCount * interceptCount);
  const points = [];
  let candidateWeight = 0;
  let candidateCount = 0;
  const luminance = (x, y) => {
    const index = (y * width + x) * 4;
    return data[index] * 0.2126 + data[index + 1] * 0.7152 + data[index + 2] * 0.0722;
  };

  for (let y = 2; y < height - 2; y += 2) {
    for (let x = 2; x < width - 2; x += 2) {
      const gx = luminance(x + 1, y - 1) + 2 * luminance(x + 1, y) + luminance(x + 1, y + 1)
        - luminance(x - 1, y - 1) - 2 * luminance(x - 1, y) - luminance(x - 1, y + 1);
      const gy = luminance(x - 1, y + 1) + 2 * luminance(x, y + 1) + luminance(x + 1, y + 1)
        - luminance(x - 1, y - 1) - 2 * luminance(x, y - 1) - luminance(x + 1, y - 1);
      const magnitude = Math.hypot(gx, gy);
      if (magnitude < 180 || Math.abs(gy) < Math.abs(gx) * 0.7) continue;
      const weight = Math.min(magnitude, 1020);
      points.push({ x, y, weight });
      candidateWeight += weight;
      candidateCount += 1;
    }
  }

  if (candidateCount < 24 || candidateWeight === 0) return null;
  for (let angleIndex = 0; angleIndex < angleCount; angleIndex += 1) {
    const angle = angleIndex * binSize - maximumAngle;
    const slope = Math.tan(angle * Math.PI / 180);
    const offset = angleIndex * interceptCount;
    for (const point of points) {
      const intercept = point.y - slope * point.x;
      const interceptIndex = Math.round((intercept + interceptMargin) / interceptBinSize);
      if (interceptIndex >= 0 && interceptIndex < interceptCount) {
        bins[offset + interceptIndex] += point.weight;
      }
    }
  }

  let bestAngleIndex = 0;
  let bestWeight = 0;
  for (let angleIndex = 0; angleIndex < angleCount; angleIndex += 1) {
    const offset = angleIndex * interceptCount;
    for (let interceptIndex = 0; interceptIndex < interceptCount; interceptIndex += 1) {
      const score = (bins[offset + interceptIndex - 1] ?? 0)
        + bins[offset + interceptIndex]
        + (bins[offset + interceptIndex + 1] ?? 0);
      if (score > bestWeight) {
        bestAngleIndex = angleIndex;
        bestWeight = score;
      }
    }
  }
  const lineAngle = normalizeLineAngle(bestAngleIndex * binSize - maximumAngle);
  const concentration = Math.min(1, bestWeight / candidateWeight);
  const sampleConfidence = Math.min(1, candidateCount / 80);
  return {
    correctionAngle: Math.round(-lineAngle * 100) / 100,
    lineAngle: Math.round(lineAngle * 100) / 100,
    confidence: Math.round(concentration * sampleConfidence * 1000) / 1000,
    samples: candidateCount,
  };
}

// ---------------------------------------------------------------------------
// Lightroom-style crop geometry.
//
// A crop is stored as a normalized rectangle { left, top, right, bottom } inside
// the output frame: the RAW after EXIF orientation and the 90° coarse rotation,
// at its original size. `straighten` rotates the image clockwise (degrees) about
// the frame centre without scaling it, exactly like RawTherapee with AutoFill
// off. Every crop must stay inside the rotated image and the frame, so the
// rendered result never shows empty corners (Lightroom's "Constrain to image").
// ---------------------------------------------------------------------------

export const FULL_CROP = Object.freeze({ left: 0, top: 0, right: 1, bottom: 1 });

export const CROP_ASPECT_RATIOS = Object.freeze({
  '1:1': 1,
  '5:4': 5 / 4,
  '7:5': 7 / 5,
  '3:2': 3 / 2,
  '4:3': 4 / 3,
  '16:10': 16 / 10,
  '16:9': 16 / 9,
});

const MIN_CROP_SIZE = 0.02;
const EPSILON = 1e-9;

function positiveSize(width, height) {
  const w = Number(width);
  const h = Number(height);
  return w > 0 && h > 0 ? { width: w, height: h } : null;
}

/** Pixel size of the image RawTherapee renders: oriented, then coarse-rotated. */
export function renderedImageSize(metadata, coarseRotation = 0) {
  if (!metadata) return null;
  // Sony ARW: ImageWidth/Height include the masked sensor border, while
  // RawTherapee renders (almost exactly) the SonyRawImageSize area.
  const sony = String(metadata.SonyRawImageSize ?? '').trim().split(/\s+/).map(Number);
  let size = sony.length === 2 ? positiveSize(sony[0], sony[1]) : null;
  size ??= positiveSize(metadata.ImageWidth, metadata.ImageHeight);
  if (!size) return null;
  let { width, height } = size;
  if ([5, 6, 7, 8].includes(Number(metadata.Orientation))) [width, height] = [height, width];
  if ([90, 270].includes(Number(coarseRotation))) [width, height] = [height, width];
  return { width, height };
}

export function isFullCrop(rect, epsilon = 1e-6) {
  return Math.abs(rect.left) < epsilon && Math.abs(rect.top) < epsilon
    && Math.abs(rect.right - 1) < epsilon && Math.abs(rect.bottom - 1) < epsilon;
}

export function hasCropRect(recipe) {
  return ['cropLeft', 'cropTop', 'cropRight', 'cropBottom']
    .every((field) => recipe?.[field] !== null && recipe?.[field] !== undefined && Number.isFinite(Number(recipe[field])));
}

/** Converts the first-generation aspect/scale/centre crop into a rectangle. */
export function legacyCropRect(recipe, frameAspect) {
  if (!recipe?.cropEnabled) return { ...FULL_CROP };
  const targetAspect = CROP_ASPECT_RATIOS[recipe.cropAspect] ?? frameAspect;
  const scale = Number(recipe.cropScale ?? 1) || 1;
  const width = Math.min(1, targetAspect / frameAspect) / scale;
  const height = Math.min(1, frameAspect / targetAspect) / scale;
  const left = Math.min(1 - width, Math.max(0, Number(recipe.cropCenterX ?? 0.5) - width / 2));
  const top = Math.min(1 - height, Math.max(0, Number(recipe.cropCenterY ?? 0.5) - height / 2));
  return { left, top, right: left + width, bottom: top + height };
}

/** The crop rectangle a recipe describes, before rotation constraints. */
export function recipeCropRect(recipe, frameAspect) {
  if (hasCropRect(recipe)) {
    return {
      left: Number(recipe.cropLeft),
      top: Number(recipe.cropTop),
      right: Number(recipe.cropRight),
      bottom: Number(recipe.cropBottom),
    };
  }
  return legacyCropRect(recipe, frameAspect);
}

// Half-planes n·p <= b in centred frame units (frame height = 1, width = aspect).
function constraintPlanes(angle, aspect) {
  const radians = angle * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const halfWidth = aspect / 2;
  return [
    // Rotated image edges.
    [cos, sin, halfWidth], [-cos, -sin, halfWidth],
    [-sin, cos, 0.5], [sin, -cos, 0.5],
    // Output frame edges.
    [1, 0, halfWidth], [-1, 0, halfWidth], [0, 1, 0.5], [0, -1, 0.5],
  ];
}

function toCentred(x, y, aspect) {
  return [(x - 0.5) * aspect, y - 0.5];
}

function corners(rect) {
  return [
    [rect.left, rect.top], [rect.right, rect.top],
    [rect.right, rect.bottom], [rect.left, rect.bottom],
  ];
}

/**
 * Largest t in [0, limit] such that every point base[i] + t * direction[i]
 * (normalized frame coordinates) stays inside the rotated image and the frame.
 */
function maxTravel(bases, directions, angle, aspect, limit = 1) {
  const planes = constraintPlanes(angle, aspect);
  let travel = limit;
  bases.forEach(([bx, by], index) => {
    const [cx, cy] = toCentred(bx, by, aspect);
    const dx = directions[index][0] * aspect;
    const dy = directions[index][1];
    for (const [nx, ny, bound] of planes) {
      const rate = nx * dx + ny * dy;
      if (rate <= EPSILON) continue;
      travel = Math.min(travel, (bound + EPSILON - (nx * cx + ny * cy)) / rate);
    }
  });
  return Math.max(0, travel);
}

export function cropFitsImage(rect, angle, aspect, tolerance = 1e-6) {
  const planes = constraintPlanes(angle, aspect);
  return corners(rect).every(([x, y]) => {
    const [cx, cy] = toCentred(x, y, aspect);
    return planes.every(([nx, ny, bound]) => nx * cx + ny * cy <= bound + tolerance);
  });
}

function clampUnit(value) {
  return Math.min(1, Math.max(0, value));
}

// Rounds to 6 decimals, always inward, so a feasible crop stays feasible.
function tidy(rect) {
  const up = (value) => Math.ceil(clampUnit(value) * 1e6 - 1e-6) / 1e6;
  const down = (value) => Math.floor(clampUnit(value) * 1e6 + 1e-6) / 1e6;
  return { left: up(rect.left), top: up(rect.top), right: down(rect.right), bottom: down(rect.bottom) };
}

/**
 * Lightroom behaviour when the angle changes: keep the crop's centre and
 * proportions, shrinking it just enough to stay inside the rotated image.
 */
export function fitCropToRotation(rect, angle, aspect) {
  let centerX = (rect.left + rect.right) / 2;
  let centerY = (rect.top + rect.bottom) / 2;
  // Pull the centre toward the middle if it fell outside the usable area.
  const reach = maxTravel([[0.5, 0.5]], [[centerX - 0.5, centerY - 0.5]], angle, aspect, 1);
  if (reach < 1) {
    centerX = 0.5 + (centerX - 0.5) * reach * 0.999;
    centerY = 0.5 + (centerY - 0.5) * reach * 0.999;
  }
  const halfWidth = (rect.right - rect.left) / 2;
  const halfHeight = (rect.bottom - rect.top) / 2;
  const signs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const scale = maxTravel(
    signs.map(() => [centerX, centerY]),
    signs.map(([sx, sy]) => [sx * halfWidth, sy * halfHeight]),
    angle, aspect, 1,
  );
  return tidy({
    left: centerX - halfWidth * scale,
    top: centerY - halfHeight * scale,
    right: centerX + halfWidth * scale,
    bottom: centerY + halfHeight * scale,
  });
}

/**
 * Largest crop of the given pixel aspect ratio (width / height) centred on
 * (centerX, centerY), as when an aspect preset is chosen.
 */
export function largestCropForRatio(ratio, angle, aspect, centerX = 0.5, centerY = 0.5) {
  const ratioInFrame = ratio / aspect; // normalized width / normalized height
  const unit = { left: centerX - ratioInFrame / 2, top: centerY - 0.5, right: centerX + ratioInFrame / 2, bottom: centerY + 0.5 };
  const reach = maxTravel([[0.5, 0.5]], [[centerX - 0.5, centerY - 0.5]], angle, aspect, 1);
  if (reach < 1) {
    return largestCropForRatio(ratio, angle, aspect, 0.5 + (centerX - 0.5) * reach * 0.999, 0.5 + (centerY - 0.5) * reach * 0.999);
  }
  const halfWidth = (unit.right - unit.left) / 2;
  const halfHeight = 0.5;
  const signs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const scale = maxTravel(
    signs.map(() => [centerX, centerY]),
    signs.map(([sx, sy]) => [sx * halfWidth, sy * halfHeight]),
    angle, aspect, 1e6,
  );
  return tidy({
    left: centerX - halfWidth * scale,
    top: centerY - halfHeight * scale,
    right: centerX + halfWidth * scale,
    bottom: centerY + halfHeight * scale,
  });
}

/** Pixel aspect ratio (width / height) of a crop inside a frame. */
export function cropPixelRatio(rect, aspect) {
  return ((rect.right - rect.left) * aspect) / (rect.bottom - rect.top);
}

// Moves from `from` toward `to` (both normalized rectangles whose corners move
// linearly), stopping at the first constraint. Applied per axis so a blocked
// axis does not freeze the other one, like dragging along an edge in Lightroom.
function travelBetween(from, to, angle, aspect) {
  const start = corners(from);
  const end = corners(to);
  const t = maxTravel(start, start.map(([x, y], index) => [end[index][0] - x, end[index][1] - y]), angle, aspect, 1);
  return {
    left: from.left + (to.left - from.left) * t,
    top: from.top + (to.top - from.top) * t,
    right: from.right + (to.right - from.right) * t,
    bottom: from.bottom + (to.bottom - from.bottom) * t,
  };
}

export function moveCrop(rect, deltaX, deltaY, angle, aspect) {
  const horizontal = travelBetween(rect, {
    ...rect, left: rect.left + deltaX, right: rect.right + deltaX,
  }, angle, aspect);
  return tidy(travelBetween(horizontal, {
    ...horizontal, top: horizontal.top + deltaY, bottom: horizontal.bottom + deltaY,
  }, angle, aspect));
}

/**
 * Drags a crop handle ('n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw') to a pointer
 * position in normalized frame coordinates. With a locked `ratio` (pixel
 * width / height) corners keep the opposite corner fixed and edges grow
 * symmetrically along the other axis, as in Lightroom.
 */
export function resizeCrop(rect, handle, pointerX, pointerY, { angle = 0, aspect = 1, ratio = null } = {}) {
  const west = handle.includes('w');
  const east = handle.includes('e');
  const north = handle.includes('n');
  const south = handle.includes('s');
  const minWidth = MIN_CROP_SIZE;
  const minHeight = MIN_CROP_SIZE;
  let target = { ...rect };

  if (!ratio) {
    if (west) target.left = Math.min(pointerX, rect.right - minWidth);
    if (east) target.right = Math.max(pointerX, rect.left + minWidth);
    if (north) target.top = Math.min(pointerY, rect.bottom - minHeight);
    if (south) target.bottom = Math.max(pointerY, rect.top + minHeight);
    const horizontal = travelBetween(rect, { ...rect, left: target.left, right: target.right }, angle, aspect);
    return tidy(travelBetween(horizontal, { ...horizontal, top: target.top, bottom: target.bottom }, angle, aspect));
  }

  const ratioInFrame = ratio / aspect; // normalized width per normalized height
  const minimum = Math.max(minHeight, minWidth / ratioInFrame);
  if ((west || east) && (north || south)) {
    const anchorX = west ? rect.right : rect.left;
    const anchorY = north ? rect.bottom : rect.top;
    const reachX = Math.abs(pointerX - anchorX) * aspect;
    const reachY = Math.abs(pointerY - anchorY);
    // Project the pointer onto the locked diagonal (in pixel space).
    const height = Math.max(minimum, (reachX * ratio + reachY) / (ratio * ratio + 1));
    const width = height * ratioInFrame;
    target = {
      left: west ? anchorX - width : anchorX,
      right: west ? anchorX : anchorX + width,
      top: north ? anchorY - height : anchorY,
      bottom: north ? anchorY : anchorY + height,
    };
  } else if (west || east) {
    const anchorX = west ? rect.right : rect.left;
    const width = Math.max(minimum * ratioInFrame, west ? anchorX - pointerX : pointerX - anchorX);
    const height = width / ratioInFrame;
    const centerY = (rect.top + rect.bottom) / 2;
    target = {
      left: west ? anchorX - width : anchorX,
      right: west ? anchorX : anchorX + width,
      top: centerY - height / 2,
      bottom: centerY + height / 2,
    };
  } else {
    const anchorY = north ? rect.bottom : rect.top;
    const height = Math.max(minimum, north ? anchorY - pointerY : pointerY - anchorY);
    const width = height * ratioInFrame;
    const centerX = (rect.left + rect.right) / 2;
    target = {
      left: centerX - width / 2,
      right: centerX + width / 2,
      top: north ? anchorY - height : anchorY,
      bottom: north ? anchorY : anchorY + height,
    };
  }
  return tidy(travelBetween(rect, target, angle, aspect));
}

/** Keeps a crop attached to the same image content through a 90° rotation. */
export function rotateCropQuarter(rect, direction) {
  return direction > 0
    ? { left: 1 - rect.bottom, top: rect.left, right: 1 - rect.top, bottom: rect.right }
    : { left: rect.top, top: 1 - rect.right, right: rect.bottom, bottom: 1 - rect.left };
}

/**
 * Lightroom's Straighten tool: given a line drawn on screen over the displayed
 * (already straightened) image, returns the angle that makes it level, or
 * plumb when the line is closer to vertical.
 */
export function straightenFromLine(currentAngle, x1, y1, x2, y2, maximum = 45) {
  if (Math.hypot(x2 - x1, y2 - y1) < 1) return null;
  let lineAngle = Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI;
  while (lineAngle <= -90) lineAngle += 180;
  while (lineAngle > 90) lineAngle -= 180;
  if (lineAngle > 45) lineAngle -= 90;
  else if (lineAngle < -45) lineAngle += 90;
  const next = Math.round((currentAngle - lineAngle) * 100) / 100;
  return Math.min(maximum, Math.max(-maximum, next));
}
