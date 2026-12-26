import path from 'node:path';
import { buildAlbumManifest } from './migration-albums.js';
import { validateMigrationInventory } from './migration-inventory.js';

const ADOBE_SNAPSHOT_SCHEMA = 'https://lr-film.local/schema/adobe-lightroom-api-snapshot/v1';

function text(value, field, maximum = 1024) {
  const normalized = String(value ?? '').normalize('NFC').trim();
  if (!normalized || normalized.length > maximum || /[\x00-\x1f]/u.test(normalized)) {
    throw new TypeError(`${field} must contain 1–${maximum} printable characters`);
  }
  return normalized;
}

function pageResources(section, field) {
  if (!section || section.complete !== true || !Array.isArray(section.pages)
      || section.pages.length === 0) {
    throw new TypeError(`${field} must contain a complete, non-empty pages array`);
  }
  const resources = [];
  for (const [index, page] of section.pages.entries()) {
    if (!page || !Array.isArray(page.resources)) {
      throw new TypeError(`${field} page ${index + 1} has no resources array`);
    }
    const hasNext = Boolean(page.links?.next?.href);
    if (index < section.pages.length - 1 && !hasNext) {
      throw new TypeError(`${field} page ${index + 1} is not linked to the next captured page`);
    }
    if (index === section.pages.length - 1 && hasNext) {
      throw new TypeError(`${field} is incomplete; the final captured page still has a next link`);
    }
    resources.push(...page.resources);
  }
  return resources;
}

function uniqueResources(resources, field, resourceId = (resource) => resource?.id) {
  const result = new Map();
  for (const resource of resources) {
    const id = text(resourceId(resource), `${field} resource id`, 200);
    if (result.has(id)) throw new TypeError(`${field} contains duplicate resource id ${id}`);
    result.set(id, resource);
  }
  return result;
}

function assetIdentity(resource, assetId) {
  const source = resource?.payload?.importSource;
  const bytes = source?.fileSize;
  const sha256 = String(source?.sha256 ?? '').toLowerCase();
  if (!Number.isSafeInteger(bytes) || bytes < 0 || !/^[a-f0-9]{64}$/u.test(sha256)) {
    throw new TypeError(`Adobe asset ${assetId} has no valid original fileSize and SHA-256`);
  }
  return {
    id: assetId,
    bytes,
    sha256,
    fileName: text(source?.fileName, `Adobe asset ${assetId} fileName`),
  };
}

function sameAsset(left, right) {
  const leftSource = left?.payload?.importSource;
  const rightSource = right?.payload?.importSource;
  return leftSource?.fileSize === rightSource?.fileSize
    && String(leftSource?.sha256 ?? '').toLowerCase() === String(rightSource?.sha256 ?? '').toLowerCase()
    && String(leftSource?.fileName ?? '').normalize('NFC')
      === String(rightSource?.fileName ?? '').normalize('NFC');
}

function addAsset(assets, resource, field) {
  const id = text(resource?.id, `${field} asset id`, 200);
  const previous = assets.get(id);
  const hasIdentity = Boolean(resource?.payload?.importSource?.sha256);
  const previousHasIdentity = Boolean(previous?.payload?.importSource?.sha256);
  if (previousHasIdentity && hasIdentity && !sameAsset(previous, resource)) {
    throw new TypeError(`Adobe asset ${id} has conflicting metadata`);
  }
  if (!previous || (!previousHasIdentity && hasIdentity)) assets.set(id, resource);
  return id;
}

function resolveAssets(inventory, adobeAssets) {
  const byContent = new Map();
  for (const file of inventory.files) {
    const key = `${file.bytes}:${file.sha256}`;
    if (!byContent.has(key)) byContent.set(key, []);
    byContent.get(key).push(file);
  }
  for (const files of byContent.values()) {
    files.sort((left, right) => left.relativePath.localeCompare(right.relativePath, 'zh-Hant'));
  }

  const resolved = new Map();
  const usedPaths = new Map();
  for (const [assetId, resource] of [...adobeAssets].sort(([left], [right]) => left.localeCompare(right))) {
    const asset = assetIdentity(resource, assetId);
    const candidates = byContent.get(`${asset.bytes}:${asset.sha256}`) ?? [];
    if (candidates.length === 0) {
      throw new TypeError(`Adobe asset ${assetId} (${asset.fileName}) is absent from the migration inventory`);
    }
    const normalizedName = asset.fileName.normalize('NFC');
    const named = candidates.filter((candidate) => path.posix.basename(candidate.relativePath)
      .normalize('NFC') === normalizedName);
    const availableNamed = named.filter((candidate) => !usedPaths.has(candidate.relativePath));
    const available = candidates.filter((candidate) => !usedPaths.has(candidate.relativePath));
    const match = availableNamed.length === 1
      ? availableNamed[0]
      : (named.length === 0 && available.length === 1 ? available[0] : null);
    if (!match) {
      const paths = (named.length ? named : candidates).map((candidate) => candidate.relativePath);
      throw new TypeError(`Adobe asset ${assetId} (${asset.fileName}) is ambiguous in the migration inventory: ${paths.join(', ')}`);
    }
    resolved.set(assetId, match.relativePath);
    usedPaths.set(match.relativePath, assetId);
  }
  return resolved;
}

function isContainerAlbum(album) {
  return String(album?.subtype ?? '').endsWith('_set');
}

export function buildAlbumDefinitionsFromAdobeSnapshot(inventoryInput, snapshot) {
  const inventory = validateMigrationInventory(inventoryInput);
  if (!snapshot || snapshot.schemaVersion !== 1 || snapshot.schema !== ADOBE_SNAPSHOT_SCHEMA) {
    throw new TypeError('Unsupported Adobe Lightroom API snapshot');
  }

  const albumResources = uniqueResources(pageResources(snapshot.albums, 'Adobe albums'), 'Adobe albums');
  const albums = [...albumResources].map(([id, resource]) => ({
    id,
    name: text(resource?.payload?.name, `Adobe album ${id} name`),
    parentId: resource?.payload?.parent?.id == null
      ? null : text(resource.payload.parent.id, `Adobe album ${id} parent id`, 200),
    subtype: text(resource?.subtype, `Adobe album ${id} subtype`, 80),
    members: [],
  }));
  const albumsById = new Map(albums.map((album) => [album.id, album]));
  for (const album of albums) {
    if (album.parentId && !albumsById.has(album.parentId)) {
      throw new TypeError(`Adobe album ${album.id} has an uncaptured parent ${album.parentId}`);
    }
  }

  if (!snapshot.albumAssets || typeof snapshot.albumAssets !== 'object'
      || Array.isArray(snapshot.albumAssets)) {
    throw new TypeError('Adobe snapshot must contain albumAssets page sets');
  }
  const adobeAssets = new Map();
  if (snapshot.assets !== undefined) {
    for (const resource of pageResources(snapshot.assets, 'Adobe assets')) {
      addAsset(adobeAssets, resource, 'Adobe assets');
    }
  }
  const memberships = new Map();
  for (const [albumId, section] of Object.entries(snapshot.albumAssets)) {
    if (!albumsById.has(albumId)) throw new TypeError(`Adobe snapshot has assets for unknown album ${albumId}`);
    const resources = pageResources(section, `Adobe album ${albumId} assets`);
    const seen = new Set();
    const assetIds = [];
    for (const membership of resources) {
      const assetId = addAsset(adobeAssets, membership?.asset, `Adobe album ${albumId}`);
      if (seen.has(assetId)) throw new TypeError(`Adobe album ${albumId} contains duplicate asset ${assetId}`);
      seen.add(assetId);
      assetIds.push(assetId);
    }
    memberships.set(albumId, assetIds);
  }
  for (const album of albums) {
    if (!isContainerAlbum(album) && !memberships.has(album.id)) {
      throw new TypeError(`Adobe album ${album.id} has no complete asset page set`);
    }
  }

  const referencedIds = new Set([...memberships.values()].flat());
  const referencedAssets = new Map([...adobeAssets].filter(([id]) => referencedIds.has(id)));
  const resolvedAssets = resolveAssets(inventory, referencedAssets);
  for (const album of albums) {
    album.members = (memberships.get(album.id) ?? []).map((assetId) => resolvedAssets.get(assetId));
    delete album.subtype;
  }

  const definitions = { schemaVersion: 1, albums };
  buildAlbumManifest(inventory, definitions);
  return definitions;
}

export { ADOBE_SNAPSHOT_SCHEMA };
