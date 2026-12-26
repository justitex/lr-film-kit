import { inputLocalTimestamp, wallClockToUtc } from './capture-time.js';
import { normalizeOffsetSeconds } from './time-corrections.js';

// Works out a time correction from a request, without changing anything.
//
// body: {
//   referenceMediaId,                    the photo whose camera is corrected
//   referenceTime: 'YYYY-MM-DDTHH:MM:SS' what the phone clock in that photo
//                                        showed (capture time zone), or
//   offsetSeconds: n                     the correction typed directly,
//   scope: 'folder' | 'selection', mediaIds (for selection)
// }
// Only photos from the reference's camera model are corrected; the others
// are counted so the person can see what was left out.
export function planTimeCorrection(body, { catalog }) {
  if (!body || typeof body !== 'object') throw new TypeError('請求內容須為 JSON 物件');
  const reference = catalog.get(String(body.referenceMediaId ?? ''));
  if (!reference) throw new RangeError('找不到參考照片');
  if (!reference.capturedAtCamera) throw new TypeError('參考照片沒有拍攝時間，無法校正');
  if (!reference.cameraModel) throw new TypeError('參考照片沒有相機機型，無法分辨要校正哪一台');

  let offsetSeconds;
  let referenceTime = null;
  if (body.referenceTime !== undefined && body.referenceTime !== null && body.referenceTime !== '') {
    const actual = wallClockToUtc(body.referenceTime, reference.captureTimezone);
    offsetSeconds = Math.round((actual.getTime() - Date.parse(reference.capturedAtCamera)) / 1000);
    referenceTime = String(body.referenceTime);
  } else {
    offsetSeconds = body.offsetSeconds;
  }
  offsetSeconds = normalizeOffsetSeconds(offsetSeconds);

  const scope = body.scope === 'selection' ? 'selection' : 'folder';
  let candidates;
  if (scope === 'selection') {
    if (!Array.isArray(body.mediaIds) || body.mediaIds.length === 0) throw new TypeError('請先選取照片');
    if (body.mediaIds.length > 20_000) throw new TypeError('一次最多校正 20,000 張');
    candidates = catalog.timeCorrectionCandidates({ mediaIds: [...body.mediaIds, reference.id] });
  } else {
    candidates = catalog.timeCorrectionCandidates({ folder: reference.folder });
  }

  const matched = [];
  let otherCamera = 0;
  let noTime = 0;
  let replacing = 0;
  for (const item of candidates) {
    if (item.cameraModel !== reference.cameraModel) { otherCamera += 1; continue; }
    if (!item.capturedAtCamera) { noTime += 1; continue; }
    if (item.captureOffsetSeconds !== 0 && item.captureOffsetSeconds !== offsetSeconds) replacing += 1;
    matched.push(item);
  }
  matched.sort((a, b) => String(a.capturedAtCamera).localeCompare(String(b.capturedAtCamera)));
  const zone = reference.captureTimezone;
  const shifted = (item) => new Date(Date.parse(item.capturedAtCamera) + offsetSeconds * 1000);
  return {
    reference: {
      id: reference.id,
      name: reference.name,
      folder: reference.folder,
      cameraModel: reference.cameraModel,
      captureTimezone: zone,
      cameraTime: inputLocalTimestamp(reference.capturedAtCamera, zone),
      currentOffsetSeconds: reference.captureOffsetSeconds,
      referenceTime,
    },
    offsetSeconds,
    scope,
    mediaIds: matched.map((item) => item.id),
    count: matched.length,
    skipped: { otherCamera, noTime },
    replacing,
    range: matched.length ? {
      firstBefore: inputLocalTimestamp(matched[0].capturedAtCamera, zone),
      firstAfter: inputLocalTimestamp(shifted(matched[0]), zone),
      lastBefore: inputLocalTimestamp(matched.at(-1).capturedAtCamera, zone),
      lastAfter: inputLocalTimestamp(shifted(matched.at(-1)), zone),
    } : null,
  };
}
