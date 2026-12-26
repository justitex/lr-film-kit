import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { isShareToken } from './shares.js';

// 對外的分享服務（D-084）：只綁 127.0.0.1，由 Cloudflare 固定通道轉進來。
// 只有兩種路徑：/s/<連結碼> 相簿頁、/s/<連結碼>/<序號>.jpg 照片；其他一律 404。
// 不讀 cookie、不接受 POST，也不經過 LR film 主服務的路由。

const execFileAsync = promisify(execFile);
export const SHARE_LONG_EDGE = 2048;
export const SHARE_JPEG_QUALITY = 85;
const PAGE = /^\/s\/([A-Za-z0-9_-]{32})\/?$/u;
const IMAGE = /^\/s\/([A-Za-z0-9_-]{32})\/(\d{1,3})\.jpg$/u;

export const shareHeaders = Object.freeze({
  'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
});

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/gu, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

// exiftool: drop every metadata block (EXIF incl. GPS, XMP, IPTC, maker notes)
// but keep the colour profile so the colours stay the same.
export function stripMetadataArguments(file) {
  return ['-all=', '--ICC_Profile:all', '-overwrite_original', file];
}

export function downloadName(name, position) {
  const base = path.basename(String(name ?? ''), path.extname(String(name ?? '')))
    .replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 80) || `photo-${position + 1}`;
  return `${base}.jpg`;
}

// Builds (once per source version) the shared JPEG: long edge ≤ 2048, quality
// 85, no metadata. `source` is { path, resize } – resize only for full-size
// renders so small previews are never upscaled.
export class ShareImageCache {
  constructor(directory, { exiftoolPath = '/opt/homebrew/bin/exiftool', run = execFileAsync } = {}) {
    this.directory = directory;
    this.exiftoolPath = exiftoolPath;
    this.run = run;
    this.inFlight = new Map();
  }

  // A source with a stable `key` (a finished render) keeps its shared copy even
  // after the render itself is cleaned up; previews are keyed by file version.
  #keyedOutput(source) {
    const key = createHash('sha256').update(`key\0${source.key}\0${source.resize ? 1 : 0}\0v1`).digest('hex').slice(0, 32);
    return path.join(this.directory, `${key}.jpg`);
  }

  async has(source) {
    return Boolean(source.key) && stat(this.#keyedOutput(source)).then(() => true, () => false);
  }

  async ensure(source) {
    let identity = source.key ? `key\0${source.key}` : null;
    if (!identity) {
      const details = await stat(source.path);
      identity = `${source.path}\0${details.size}\0${details.mtimeMs}`;
    }
    const key = createHash('sha256').update(`${identity}\0${source.resize ? 1 : 0}\0v1`).digest('hex').slice(0, 32);
    const output = path.join(this.directory, `${key}.jpg`);
    if (await stat(output).then(() => true, () => false)) return output;
    if (this.inFlight.has(key)) return this.inFlight.get(key);
    const work = (async () => {
      await mkdir(this.directory, { recursive: true });
      const temporary = path.join(this.directory, `.${randomUUID()}.jpg`);
      try {
        await this.run('/usr/bin/sips', [
          '-s', 'format', 'jpeg', '-s', 'formatOptions', String(SHARE_JPEG_QUALITY),
          ...(source.resize ? ['-Z', String(SHARE_LONG_EDGE)] : []), source.path, '--out', temporary,
        ]);
        await this.run(this.exiftoolPath, stripMetadataArguments(temporary));
        await rename(temporary, output);
        return output;
      } finally {
        await rm(temporary, { force: true });
      }
    })();
    this.inFlight.set(key, work);
    try {
      return await work;
    } finally {
      this.inFlight.delete(key);
    }
  }
}

function sendText(response, status, text, extra = {}) {
  response.writeHead(status, {
    ...shareHeaders, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra,
  });
  response.end(text);
}

function page(title, body) {
  return `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)}</title><style>
body{margin:0;background:#111;color:#eee;font:15px/1.5 -apple-system,"PingFang TC","Microsoft JhengHei",sans-serif}
header{padding:16px 18px 6px}h1{font-size:20px;margin:0 0 4px}header p{margin:0;color:#aaa;font-size:13px}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px;padding:12px}
figure{margin:0;background:#1b1b1b;border-radius:8px;overflow:hidden}
figure a.v{display:block}figure img{display:block;width:100%;height:auto}
figcaption{display:flex;justify-content:flex-end;padding:6px 10px}figcaption a{color:#9cc8ff;font-size:13px;text-decoration:none}
.wait{padding:60px 10px;text-align:center;color:#999}.msg{padding:60px 20px;text-align:center;color:#bbb}
</style></head><body>${body}</body></html>`;
}

function sendPage(response, status, title, body) {
  response.writeHead(status, {
    ...shareHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
  });
  response.end(page(title, body));
}

// resolveImage(share, item) → { state: 'ready', source: { path, resize } } | { state: 'pending' } | { state: 'missing' }
export function createShareHandler({ shares, resolveImage, images, now = () => Date.now() }) {
  return async function handleShare(request, response) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return sendText(response, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
    }
    let url;
    try {
      url = new URL(request.url ?? '/', 'http://share.invalid');
    } catch {
      return sendText(response, 400, 'Bad request');
    }
    const pageMatch = url.pathname.match(PAGE);
    const imageMatch = url.pathname.match(IMAGE);
    const token = pageMatch?.[1] ?? imageMatch?.[1];
    if (!token || !isShareToken(token)) return sendText(response, 404, 'Not found');

    const { status, share } = shares.byToken(token);
    if (status !== 'active') {
      const gone = status === 'gone';
      return sendPage(response, gone ? 410 : 404, '分享連結', `<p class="msg">${gone
        ? '這個分享連結已過期或已被撤銷。' : '找不到這個分享連結。'}</p>`);
    }

    if (pageMatch) {
      const states = await Promise.all(share.items.map((item) => resolveImage(share, item).catch(() => ({ state: 'missing' }))));
      const expires = new Date(share.expiresAt);
      const until = `${expires.getFullYear()}/${expires.getMonth() + 1}/${expires.getDate()}`;
      const figures = share.items.map((item, index) => {
        const src = `/s/${token}/${item.position}.jpg`;
        if (states[index].state === 'pending') return '<figure><div class="wait">處理中，請稍後重新整理</div></figure>';
        if (states[index].state !== 'ready') return '';
        return `<figure><a class="v" href="${src}"><img src="${src}" loading="lazy" alt=""></a>`
          + `<figcaption><a href="${src}?dl=1">下載</a></figcaption></figure>`;
      }).join('');
      const title = share.title || '分享相簿';
      const remaining = Math.max(0, Math.ceil((expires.getTime() - now()) / 86_400_000));
      return sendPage(response, 200, title, `<header><h1>${escapeHtml(title)}</h1>`
        + `<p>${share.items.length} 張・連結有效到 ${until}（約 ${remaining} 天）</p></header><main>${figures}</main>`);
    }

    const position = Number(imageMatch[2]);
    const item = share.items.find((entry) => entry.position === position);
    if (!item) return sendText(response, 404, 'Not found');
    const resolved = await resolveImage(share, item).catch(() => ({ state: 'missing' }));
    if (resolved.state === 'pending') return sendText(response, 503, '處理中，請稍後再試', { 'Retry-After': '10' });
    if (resolved.state !== 'ready') return sendText(response, 404, 'Not found');
    let file;
    try {
      file = await images.ensure(resolved.source);
    } catch (error) {
      console.error(`Share image failed for ${share.id}#${position}: ${error.message}`);
      return sendText(response, 500, '照片暫時無法提供');
    }
    const details = await stat(file);
    const attachment = url.searchParams.get('dl') === '1';
    response.writeHead(200, {
      ...shareHeaders,
      'Content-Type': 'image/jpeg',
      'Content-Length': details.size,
      'Cache-Control': 'private, max-age=3600',
      ...(attachment ? {
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(downloadName(item.name, position))}`,
      } : {}),
    });
    if (request.method === 'HEAD') return response.end();
    return createReadStream(file).pipe(response);
  };
}
