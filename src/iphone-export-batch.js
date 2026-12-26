// Batch planning for "share to iPhone Photos": validates the requested ids and
// decides which items may be exported. Only edited RAW photos qualify; videos,
// camera JPEGs and unedited RAWs are reported as skipped instead of guessed.

export const IPHONE_BATCH_LIMIT = 50;

export const IPHONE_BATCH_SKIP_REASONS = Object.freeze({
  missing: '找不到這個項目，請重新整理',
  video: '影片不能存成照片',
  notRaw: '只分享已編輯的 RAW',
  unedited: '尚未編輯',
});

export function normalizeBatchIds(value, limit = IPHONE_BATCH_LIMIT) {
  if (!Array.isArray(value)) throw new TypeError('mediaIds must be an array');
  const ids = [];
  for (const raw of value) {
    if (typeof raw !== 'string' || !raw.trim()) throw new TypeError('mediaIds must contain non-empty strings');
    if (!ids.includes(raw)) ids.push(raw);
  }
  if (ids.length === 0) throw new TypeError('mediaIds must not be empty');
  if (ids.length > limit) throw new TypeError(`一次最多 ${limit} 張`);
  return ids;
}

// isEdited(item) resolves the authoritative recipe state (async allowed).
// includeUnedited: the library's 分享到相簿 also takes unedited RAWs (rendered
// with the default recipe, the camera look) and camera JPEGs; only videos are
// skipped. Without it (隨機回憶) only edited RAWs are rendered and the caller
// uses previews for the rest.
export async function planIphoneBatch(mediaIds, { getItem, isEdited, limit = IPHONE_BATCH_LIMIT, includeUnedited = false }) {
  const ids = normalizeBatchIds(mediaIds, limit);
  const accepted = [];
  const skipped = [];
  for (const mediaId of ids) {
    const item = getItem(mediaId);
    let reason = null;
    if (!item) reason = 'missing';
    else if (item.mediaType === 'video') reason = 'video';
    else if (includeUnedited) reason = null;
    else if (item.mediaType !== 'raw' || !item.raw) reason = 'notRaw';
    else if (!(await isEdited(item))) reason = 'unedited';
    if (reason) skipped.push({ mediaId, name: item?.name ?? null, reason, message: IPHONE_BATCH_SKIP_REASONS[reason] });
    else accepted.push(item);
  }
  return { accepted, skipped };
}
