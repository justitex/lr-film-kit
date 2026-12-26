#!/usr/bin/env node
import { appendFile, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { captureAdobeLightroomSnapshot } from '../src/adobe-lightroom-snapshot.js';
import { buildAlbumDefinitionsFromAdobeSnapshot } from '../src/migration-adobe-albums.js';
import { buildAlbumManifest, resolveAlbumManifest } from '../src/migration-albums.js';
import { buildMigrationInventory, compareMigrationInventories } from '../src/migration-inventory.js';

function usage() {
  return `Usage:
  node scripts/lightroom-inventory.js create <directory> <inventory.json> [label]
  node scripts/lightroom-inventory.js compare <lightroom.json> <nas.json> <report.json>
  node scripts/lightroom-inventory.js adobe-snapshot <adobe-snapshot.json>
  node scripts/lightroom-inventory.js adobe-albums <inventory.json> <adobe-snapshot.json> <albums.json>
  node scripts/lightroom-inventory.js albums <inventory.json> <albums.json> <manifest.json>
  node scripts/lightroom-inventory.js resolve-albums <manifest.json> <target-inventory.json> <report.json>`;
}

async function writeNewJson(filePath, value) {
  await writeFile(path.resolve(filePath), `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
}

async function ensureOutputMissing(filePath) {
  try {
    await stat(path.resolve(filePath));
    throw new Error(`Output already exists: ${filePath}`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function loadCheckpoint(checkpointPath, root, label) {
  try {
    const lines = (await readFile(checkpointPath, 'utf8')).split('\n').filter(Boolean);
    const headerLine = lines.shift() ?? '{}';
    const header = JSON.parse(headerLine);
    if (header.schemaVersion !== 1 || header.root !== root || header.label !== label) {
      throw new Error('Inventory checkpoint belongs to a different root or label');
    }
    const cached = new Map();
    const validLines = [];
    let repaired = false;
    for (const [index, line] of lines.entries()) {
      try {
        const record = JSON.parse(line);
        cached.set(record.relativePath, record);
        validLines.push(line);
      } catch (error) {
        if (index !== lines.length - 1) throw error;
        repaired = true;
      }
    }
    if (repaired) await writeFile(checkpointPath, `${[headerLine, ...validLines].join('\n')}\n`);
    return cached;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await writeFile(checkpointPath, `${JSON.stringify({ schemaVersion: 1, root, label })}\n`, { flag: 'wx' });
    return new Map();
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'adobe-snapshot' && args.length === 1) {
    await ensureOutputMissing(args[0]);
    const snapshot = await captureAdobeLightroomSnapshot({
      apiKey: process.env.LR_FILM_ADOBE_API_KEY,
      accessToken: process.env.LR_FILM_ADOBE_ACCESS_TOKEN,
      onProgress: ({ completedAlbums, albums }) => {
        if (completedAlbums % 10 === 0 || completedAlbums === albums) {
          process.stderr.write(`Captured ${completedAlbums}/${albums} Adobe albums…\n`);
        }
      },
    });
    await writeNewJson(args[0], snapshot);
    const memberships = Object.values(snapshot.albumAssets).reduce((sum, section) => sum
      + section.pages.reduce((pageSum, page) => pageSum + page.resources.length, 0), 0);
    process.stdout.write(`Created ${args[0]}: ${snapshot.albums.pages
      .reduce((sum, page) => sum + page.resources.length, 0)} albums, ${memberships} memberships\n`);
    return;
  }
  if (command === 'create' && (args.length === 2 || args.length === 3)) {
    await ensureOutputMissing(args[1]);
    const root = await realpath(path.resolve(args[0]));
    const label = String(args[2] ?? path.basename(root)).trim();
    if (!label || label.length > 120) throw new TypeError('label must contain 1–120 characters');
    const checkpointPath = `${path.resolve(args[1])}.partial.jsonl`;
    const cachedFiles = await loadCheckpoint(checkpointPath, root, label);
    let lastReported = 0;
    const inventory = await buildMigrationInventory(args[0], {
      label, cachedFiles,
      onProgress: async ({ files, reused, checkpoint }) => {
        await appendFile(checkpointPath, `${JSON.stringify(checkpoint)}\n`);
        if (files - lastReported >= 100) {
          process.stderr.write(`Inventoried ${files} media files${reused ? ' (reusing unchanged hashes)' : ''}…\n`);
          lastReported = files;
        }
      },
    });
    await writeNewJson(args[1], inventory);
    await rm(checkpointPath);
    process.stdout.write(`Created ${args[1]}: ${inventory.counts.files} files, ${inventory.counts.totalBytes} bytes\n`);
    return;
  }
  if (command === 'compare' && args.length === 3) {
    const [expected, actual] = await Promise.all(args.slice(0, 2).map(async (file) => JSON.parse(await readFile(file, 'utf8'))));
    const report = compareMigrationInventories(expected, actual);
    await writeNewJson(args[2], report);
    process.stdout.write(`${report.summary.expectedContentCovered ? 'COVERED' : 'INCOMPLETE'}: ${report.summary.matchedFiles} matched, ${report.summary.missingFiles} missing, ${report.summary.extraFiles} extra\n`);
    if (!report.summary.expectedContentCovered) process.exitCode = 2;
    return;
  }
  if (command === 'adobe-albums' && args.length === 3) {
    const [inventory, snapshot] = await Promise.all(args.slice(0, 2)
      .map(async (file) => JSON.parse(await readFile(file, 'utf8'))));
    const definitions = buildAlbumDefinitionsFromAdobeSnapshot(inventory, snapshot);
    await writeNewJson(args[2], definitions);
    const memberships = definitions.albums.reduce((sum, album) => sum + album.members.length, 0);
    process.stdout.write(`Created ${args[2]}: ${definitions.albums.length} albums, ${memberships} memberships\n`);
    return;
  }
  if (command === 'albums' && args.length === 3) {
    const [inventory, definitions] = await Promise.all(args.slice(0, 2)
      .map(async (file) => JSON.parse(await readFile(file, 'utf8'))));
    const manifest = buildAlbumManifest(inventory, definitions);
    await writeNewJson(args[2], manifest);
    process.stdout.write(`Created ${args[2]}: ${manifest.counts.albums} albums, ${manifest.counts.memberships} memberships\n`);
    return;
  }
  if (command === 'resolve-albums' && args.length === 3) {
    const [manifest, target] = await Promise.all(args.slice(0, 2)
      .map(async (file) => JSON.parse(await readFile(file, 'utf8'))));
    const report = resolveAlbumManifest(manifest, target);
    await writeNewJson(args[2], report);
    process.stdout.write(`${report.summary.complete ? 'RESOLVED' : 'INCOMPLETE'}: ${report.summary.resolvedMemberships}/${report.summary.memberships} memberships\n`);
    if (!report.summary.complete) process.exitCode = 2;
    return;
  }
  throw new TypeError(usage());
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
