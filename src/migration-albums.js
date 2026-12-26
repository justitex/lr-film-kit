import { createHash } from 'node:crypto';
import { validateMigrationInventory } from './migration-inventory.js';

const MANIFEST_SCHEMA = 'https://lr-film.local/schema/lightroom-albums/v1';
const RESOLUTION_SCHEMA = 'https://lr-film.local/schema/lightroom-album-resolution/v1';

function text(value, field, maximum = 200) {
  const normalized = String(value ?? '').normalize('NFC').trim();
  if (!normalized || normalized.length > maximum || /[\x00-\x1f]/u.test(normalized)) {
    throw new TypeError(`${field} must contain 1–${maximum} printable characters`);
  }
  return normalized;
}

function safeRelativePath(value) {
  const relativePath = String(value ?? '').normalize('NFC');
  if (!relativePath || relativePath.startsWith('/') || relativePath.split('/').includes('..')) {
    throw new TypeError('Album member contains an unsafe relative path');
  }
  return relativePath;
}

function contentKey(file) {
  return `${file.bytes}:${file.sha256}`;
}

function albumDefinition(value) {
  if (!value || value.schemaVersion !== 1 || !Array.isArray(value.albums)) {
    throw new TypeError('Unsupported album definition');
  }
  const albums = value.albums.map((album) => ({
    id: text(album?.id, 'album id'),
    name: text(album?.name, 'album name'),
    parentId: album?.parentId === null || album?.parentId === undefined
      ? null : text(album.parentId, 'album parent id'),
    members: Array.isArray(album?.members)
      ? album.members.map(safeRelativePath)
      : (() => { throw new TypeError('album members must be an array'); })(),
  }));
  const byId = new Map();
  for (const album of albums) {
    if (byId.has(album.id)) throw new TypeError('Album definition contains duplicate ids');
    if (new Set(album.members).size !== album.members.length) {
      throw new TypeError(`Album ${album.id} contains duplicate members`);
    }
    byId.set(album.id, album);
  }
  for (const album of albums) {
    if (album.parentId === album.id) throw new TypeError(`Album ${album.id} cannot contain itself`);
    if (album.parentId && !byId.has(album.parentId)) {
      throw new TypeError(`Album ${album.id} has an unknown parent`);
    }
    const seen = new Set([album.id]);
    let parentId = album.parentId;
    while (parentId) {
      if (seen.has(parentId)) throw new TypeError('Album definition contains a parent cycle');
      seen.add(parentId);
      parentId = byId.get(parentId)?.parentId ?? null;
    }
  }
  return albums;
}

function sourceIdentity(inventory) {
  const hash = createHash('sha256');
  const files = [...inventory.files]
    .sort((left, right) => left.relativePath.localeCompare(right.relativePath, 'zh-Hant'));
  for (const file of files) {
    hash.update(file.relativePath).update('\0').update(String(file.bytes)).update('\0')
      .update(file.sha256).update('\0');
  }
  return hash.digest('hex');
}

export function buildAlbumManifest(inventoryInput, definitionInput) {
  const inventory = validateMigrationInventory(inventoryInput);
  const definitions = albumDefinition(definitionInput);
  const filesByPath = new Map(inventory.files.map((file) => [file.relativePath, file]));
  const uniqueFiles = new Set();
  let memberships = 0;
  const albums = definitions.map((album) => ({
    id: album.id,
    name: album.name,
    parentId: album.parentId,
    members: album.members.map((relativePath) => {
      const file = filesByPath.get(relativePath);
      if (!file) throw new TypeError(`Album member is absent from inventory: ${relativePath}`);
      uniqueFiles.add(relativePath);
      memberships += 1;
      return {
        sourceRelativePath: relativePath,
        extension: String(file.extension ?? '').toUpperCase(),
        bytes: file.bytes,
        sha256: file.sha256,
      };
    }),
  }));
  return {
    schema: MANIFEST_SCHEMA,
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    sourceInventory: {
      label: inventory.label ?? null,
      generatedAt: inventory.generatedAt ?? null,
      files: inventory.files.length,
      identity: sourceIdentity(inventory),
    },
    policy: {
      absolutePathsStored: false,
      primaryMatch: 'bytes+SHA-256',
      duplicateContent: 'exact-relative-path-or-ambiguous',
    },
    counts: { albums: albums.length, memberships, uniqueSourceFiles: uniqueFiles.size },
    albums,
  };
}

export function validateAlbumManifest(value) {
  if (!value || value.schemaVersion !== 1 || !Array.isArray(value.albums)) {
    throw new TypeError('Unsupported album manifest');
  }
  const definitions = value.albums.map((album) => ({
    id: album?.id,
    name: album?.name,
    parentId: album?.parentId,
    members: Array.isArray(album?.members)
      ? album.members.map((member) => safeRelativePath(member?.sourceRelativePath))
      : album?.members,
  }));
  albumDefinition({ schemaVersion: 1, albums: definitions });
  const sourceAssets = new Map();
  for (const album of value.albums) {
    for (const member of album.members) {
      if (!Number.isSafeInteger(member.bytes) || member.bytes < 0
          || !/^[a-f0-9]{64}$/u.test(member.sha256)) {
        throw new TypeError('Album manifest contains invalid size or SHA-256');
      }
      const key = contentKey(member);
      const previous = sourceAssets.get(member.sourceRelativePath);
      if (previous && previous !== key) {
        throw new TypeError('Album manifest assigns conflicting content to one source path');
      }
      sourceAssets.set(member.sourceRelativePath, key);
    }
  }
  return value;
}

export function resolveAlbumManifest(manifestInput, targetInventoryInput) {
  const manifest = validateAlbumManifest(manifestInput);
  const target = validateMigrationInventory(targetInventoryInput);
  const targetByPath = new Map(target.files.map((file) => [file.relativePath, file]));
  const targetByContent = new Map();
  for (const file of target.files) {
    const key = contentKey(file);
    if (!targetByContent.has(key)) targetByContent.set(key, []);
    targetByContent.get(key).push(file);
  }
  for (const files of targetByContent.values()) {
    files.sort((left, right) => left.relativePath.localeCompare(right.relativePath, 'zh-Hant'));
  }

  const sourceAssets = new Map();
  for (const album of manifest.albums) {
    for (const member of album.members) {
      if (!sourceAssets.has(member.sourceRelativePath)) sourceAssets.set(member.sourceRelativePath, member);
    }
  }
  const resolution = new Map();
  const usedTargetPaths = new Set();
  const unresolvedByContent = new Map();
  for (const member of sourceAssets.values()) {
    const key = contentKey(member);
    const exact = targetByPath.get(member.sourceRelativePath);
    if (exact && contentKey(exact) === key) {
      resolution.set(member.sourceRelativePath, {
        status: 'resolved', targetRelativePath: exact.relativePath, matchedBy: 'exact-path',
      });
      usedTargetPaths.add(exact.relativePath);
      continue;
    }
    if (!unresolvedByContent.has(key)) unresolvedByContent.set(key, []);
    unresolvedByContent.get(key).push(member);
  }
  for (const [key, members] of unresolvedByContent) {
    const candidates = (targetByContent.get(key) ?? [])
      .filter((file) => !usedTargetPaths.has(file.relativePath));
    if (members.length === 1 && candidates.length === 1) {
      resolution.set(members[0].sourceRelativePath, {
        status: 'resolved', targetRelativePath: candidates[0].relativePath, matchedBy: 'content',
      });
      usedTargetPaths.add(candidates[0].relativePath);
      continue;
    }
    for (const member of members) {
      resolution.set(member.sourceRelativePath, candidates.length === 0
        ? { status: 'missing' }
        : { status: 'ambiguous', candidatePaths: candidates.slice(0, 20).map((file) => file.relativePath) });
    }
  }

  const missing = [];
  const ambiguous = [];
  let exactPathMatches = 0;
  let contentMatches = 0;
  const albums = manifest.albums.map((album) => ({
    id: album.id,
    name: album.name,
    parentId: album.parentId,
    members: album.members.flatMap((member) => {
      const result = resolution.get(member.sourceRelativePath);
      if (result.status === 'resolved') {
        if (result.matchedBy === 'exact-path') exactPathMatches += 1;
        else contentMatches += 1;
        return [{ sourceRelativePath: member.sourceRelativePath,
          targetRelativePath: result.targetRelativePath, matchedBy: result.matchedBy }];
      }
      const record = { albumId: album.id, sourceRelativePath: member.sourceRelativePath,
        bytes: member.bytes, sha256: member.sha256 };
      if (result.status === 'missing') missing.push(record);
      else ambiguous.push({ ...record, candidatePaths: result.candidatePaths });
      return [];
    }),
  }));
  const memberships = manifest.albums.reduce((sum, album) => sum + album.members.length, 0);
  return {
    schema: RESOLUTION_SCHEMA,
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    sourceInventory: manifest.sourceInventory ?? null,
    targetInventory: { label: target.label ?? null, files: target.files.length },
    summary: {
      albums: albums.length,
      memberships,
      resolvedMemberships: exactPathMatches + contentMatches,
      exactPathMatches,
      contentMatches,
      missingMemberships: missing.length,
      ambiguousMemberships: ambiguous.length,
      complete: missing.length === 0 && ambiguous.length === 0,
    },
    albums,
    missing,
    ambiguous,
  };
}

export { MANIFEST_SCHEMA, RESOLUTION_SCHEMA };
