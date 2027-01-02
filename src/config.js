import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function commaSeparatedValues(value) {
  return Object.freeze((value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean));
}

// `label=/absolute/path` entries separated by `;` (paths may hold spaces and
// commas). Each becomes one top-level folder in the library.
function extraSources(value) {
  return Object.freeze((value ?? '')
    .split(';')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const separator = item.indexOf('=');
      if (separator <= 0) throw new TypeError(`LR_FILM_EXTRA_SOURCES entry needs label=path: ${item}`);
      return Object.freeze({ label: item.slice(0, separator).trim(), path: path.resolve(item.slice(separator + 1).trim()) });
    }));
}

const dataRoot = path.resolve(process.env.LR_FILM_DATA_ROOT ?? path.join(projectRoot, '.lr-film-data'));

export const config = Object.freeze({
  projectRoot,
  libraryRoot: path.resolve(
    process.env.LR_FILM_LIBRARY_ROOT ?? path.join(projectRoot, 'LR-film-handoff', 'samples'),
  ),
  extraSources: extraSources(process.env.LR_FILM_EXTRA_SOURCES),
  dataRoot,
  // Rebuildable previews and proxies; may live on an external work disk.
  cacheRoot: process.env.LR_FILM_CACHE_ROOT?.trim() ? path.resolve(process.env.LR_FILM_CACHE_ROOT) : dataRoot,
  outputRoot: path.resolve(process.env.LR_FILM_OUTPUT_ROOT ?? path.join(projectRoot, 'LR-film-handoff', 'outputs')),
  backupRoot: process.env.LR_FILM_BACKUP_ROOT?.trim()
    ? path.resolve(process.env.LR_FILM_BACKUP_ROOT)
    : null,
  lensfunRoot: path.resolve(
    process.env.LR_FILM_LENSFUN_ROOT
      ?? '/Applications/RawTherapee.app/Contents/Resources/share/lensfun',
  ),
  adobeLensProfileRoot: path.resolve(
    process.env.LR_FILM_ADOBE_LCP_ROOT
      ?? path.join(process.env.LR_FILM_DATA_ROOT ?? path.join(projectRoot, '.lr-film-data'), 'profile-inbox', 'lenses'),
  ),
  // Drop .xmp presets here (Film Lab writes here too); they become styles.
  styleInboxRoot: path.resolve(
    process.env.LR_FILM_STYLE_INBOX ?? path.join(dataRoot, 'profile-inbox', 'styles'),
  ),
  ffmpegPath: path.resolve(process.env.LR_FILM_FFMPEG ?? '/opt/homebrew/bin/ffmpeg'),
  ffprobePath: path.resolve(process.env.LR_FILM_FFPROBE ?? '/opt/homebrew/bin/ffprobe'),
  // Shown in the tab title, the header and the installed app name, so several
  // instances (e.g. one per photo collection) can be told apart.
  appName: (process.env.LR_FILM_APP_NAME ?? '').trim().slice(0, 40) || 'LR film',
  // Optional https link to your own start page, shown as a compass button in the header.
  hubUrl: /^https:\/\/[^\s"<>]+$/u.test((process.env.LR_FILM_HUB_URL ?? '').trim()) ? process.env.LR_FILM_HUB_URL.trim() : '',
  host: process.env.LR_FILM_HOST ?? '127.0.0.1',
  port: positiveInteger(process.env.LR_FILM_PORT, 4173),
  // 分享相簿（D-084）：對外服務只綁 127.0.0.1；0 = 不啟動。網址給 UI 組連結用。
  sharePort: Number.parseInt(process.env.LR_FILM_SHARE_PORT ?? '0', 10) || 0,
  shareBaseUrl: (process.env.LR_FILM_SHARE_BASE_URL ?? '').trim().replace(/\/+$/u, ''),
  tailscaleHostname: process.env.LR_FILM_TAILSCALE_HOSTNAME?.trim() ?? '',
  // Password page in front of Tailscale Serve visitors (on by default). With it off,
  // the Tailscale identity check (and LR_FILM_TAILSCALE_ALLOWED_LOGINS) still applies.
  passwordGate: !['off', '0', 'false', 'no'].includes(String(process.env.LR_FILM_PASSWORD_GATE ?? 'on').trim().toLowerCase()),
  tailscaleAllowedLogins: commaSeparatedValues(process.env.LR_FILM_TAILSCALE_ALLOWED_LOGINS),
  maxCatalogFiles: positiveInteger(process.env.LR_FILM_SCAN_BATCH_FILES, 5000),
  maxScanDepth: positiveInteger(process.env.LR_FILM_MAX_DEPTH, 8),
  cacheMaxBytes: positiveInteger(process.env.LR_FILM_CACHE_MAX_MB, 4096) * 1024 * 1024,
  videoCacheMaxBytes: positiveInteger(process.env.LR_FILM_VIDEO_CACHE_MAX_MB, 2048) * 1024 * 1024,
  portabilityReserveBytes: positiveInteger(process.env.LR_FILM_PORTABILITY_RESERVE_MB, 2048) * 1024 * 1024,
});
