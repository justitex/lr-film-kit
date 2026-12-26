import { stat, utimes } from 'node:fs/promises';
import { withTimeout } from './fs-watchdog.js';

const CACHE_STAT_TIMEOUT_MS = 5000;
// Background touches in flight: at most one per file and a few overall, so a
// hung disk cannot use up the worker threads one request at a time.
const MAX_PENDING_TOUCHES = 4;
const pendingTouches = new Set();

const OFFLINE_SOURCE_ERRORS = new Set(['EACCES', 'EPERM', 'ENOENT', 'ENOTCONN']);

/**
 * The catalog's last completed scan is the point at which source changes
 * become visible to the application. Artifacts written or revalidated after
 * that point can therefore be served without another NAS metadata round trip.
 */
export function catalogValidationEpoch(catalog) {
  const cached = Number(catalog?.cacheValidationEpoch);
  if (Number.isFinite(cached) && cached >= 0) return cached;
  const value = Date.parse(catalog?.state?.lastScan ?? '');
  return Number.isFinite(value) ? value : 0;
}

/**
 * Checks a local cache artifact while avoiding a source stat when the artifact
 * has already been validated since the last completed catalog scan.
 *
 * statFile and touchFile are injectable so the no-NAS-I/O path can be tested
 * directly without relying on timing.
 */
export async function cacheArtifactIsFresh(output, source, {
  validatedAfter = 0,
  statFile = stat,
  touchFile = utimes,
  now = () => new Date(),
  timeoutMs = CACHE_STAT_TIMEOUT_MS,
} = {}) {
  let outputStat;
  try {
    outputStat = await withTimeout(statFile(output), timeoutMs, '快取磁碟');
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  if (!outputStat.isFile?.() || outputStat.size <= 0) return false;
  if (validatedAfter > 0 && outputStat.mtimeMs >= validatedAfter) return true;

  try {
    const sourceStat = await withTimeout(statFile(source), timeoutMs, '相片來源');
    if (outputStat.mtimeMs < sourceStat.mtimeMs) return false;

    // A completed rescan made this comparison necessary. Touching the local
    // artifact records that validation, so later hits stay entirely local.
    // The touch only saves a later source stat; never let a request wait on it.
    if (validatedAfter > 0) {
      const checkedAt = now();
      if (!pendingTouches.has(output) && pendingTouches.size < MAX_PENDING_TOUCHES) {
        pendingTouches.add(output);
        Promise.resolve().then(() => touchFile(output, checkedAt, checkedAt))
          .catch(() => {})
          .finally(() => pendingTouches.delete(output));
      }
    }
    return true;
  } catch (error) {
    // Cached previews remain useful while a read-only NAS volume is offline.
    if (OFFLINE_SOURCE_ERRORS.has(error.code)) return true;
    throw error;
  }
}
