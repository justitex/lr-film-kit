import { ADOBE_SNAPSHOT_SCHEMA } from './migration-adobe-albums.js';

const ADOBE_API_ORIGIN = 'https://lr.adobe.io';
const JSON_GUARD = /^while\s*\(\s*1\s*\)\s*\{\s*\}\s*/u;

function credential(value, field) {
  const normalized = String(value ?? '').trim();
  if (!normalized || /[\r\n]/u.test(normalized)) {
    throw new TypeError(`${field} is required and must not contain newlines`);
  }
  return normalized;
}

function resourceId(value, field) {
  const normalized = String(value ?? '').normalize('NFC').trim();
  if (!normalized || normalized.length > 200 || /[\x00-\x1f]/u.test(normalized)) {
    throw new TypeError(`${field} must contain 1–200 printable characters`);
  }
  return normalized;
}

function adobeUrl(value, base = ADOBE_API_ORIGIN) {
  const url = new URL(value, base);
  if (url.origin !== ADOBE_API_ORIGIN || url.protocol !== 'https:'
      || url.username || url.password) {
    throw new TypeError(`Adobe API returned an unsafe URL: ${url.href}`);
  }
  return url;
}

async function requestJson(url, { apiKey, accessToken, fetchImpl }) {
  const response = await fetchImpl(url, {
    method: 'GET',
    redirect: 'error',
    headers: {
      Accept: 'application/json',
      'X-API-Key': apiKey,
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!response?.ok) {
    throw new Error(`Adobe API request failed (${response?.status ?? 'no response'}): ${url.href}`);
  }
  const body = (await response.text()).replace(JSON_GUARD, '');
  let value;
  try {
    value = JSON.parse(body);
  } catch {
    throw new Error(`Adobe API returned invalid JSON: ${url.href}`);
  }
  if (!value || typeof value !== 'object') {
    throw new Error(`Adobe API returned an invalid document: ${url.href}`);
  }
  return value;
}

async function fetchPages(initialUrl, options) {
  const pages = [];
  const seenUrls = new Set();
  let url = adobeUrl(initialUrl);
  while (url) {
    if (seenUrls.has(url.href)) throw new Error(`Adobe API pagination loop: ${url.href}`);
    seenUrls.add(url.href);
    const page = await requestJson(url, options);
    if (!Array.isArray(page.resources)) {
      throw new Error(`Adobe API page has no resources array: ${url.href}`);
    }
    if (page.base !== undefined) adobeUrl(page.base);
    pages.push(page);
    const next = page.links?.next?.href;
    if (!next) break;
    const base = page.base ? adobeUrl(page.base).href : url.href;
    url = adobeUrl(next, base);
  }
  return { complete: true, pages };
}

function albumList(section) {
  const albums = [];
  const seen = new Set();
  for (const page of section.pages) {
    for (const album of page.resources) {
      const id = resourceId(album?.id, 'Adobe album id');
      if (seen.has(id)) throw new Error(`Adobe API returned duplicate album ${id}`);
      seen.add(id);
      albums.push(album);
    }
  }
  return albums;
}

export async function captureAdobeLightroomSnapshot({ apiKey, accessToken,
  fetchImpl = globalThis.fetch, onProgress = () => {} } = {}) {
  const safeApiKey = credential(apiKey, 'Adobe API key');
  const safeAccessToken = credential(accessToken, 'Adobe access token');
  if (typeof fetchImpl !== 'function') throw new TypeError('fetch implementation is required');

  const options = { apiKey: safeApiKey, accessToken: safeAccessToken, fetchImpl };
  const catalog = await requestJson(adobeUrl('/v2/catalog'), options);
  const catalogId = resourceId(catalog?.id, 'Adobe catalog id');
  const albums = await fetchPages(adobeUrl(
    `/v2/catalogs/${encodeURIComponent(catalogId)}/albums?limit=100`), options);
  const resources = albumList(albums);
  const albumAssets = {};
  let completedAlbums = 0;
  for (const album of resources) {
    if (!String(album?.subtype ?? '').endsWith('_set')) {
      const albumId = resourceId(album.id, 'Adobe album id');
      albumAssets[albumId] = await fetchPages(adobeUrl(
        `/v2/catalogs/${encodeURIComponent(catalogId)}/albums/${encodeURIComponent(albumId)}/assets?embed=asset&limit=500`), options);
    }
    completedAlbums += 1;
    await onProgress({ completedAlbums, albums: resources.length, albumId: album.id });
  }

  return {
    schema: ADOBE_SNAPSHOT_SCHEMA,
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    catalog: { id: catalogId },
    albums,
    albumAssets,
  };
}

export { ADOBE_API_ORIGIN };
