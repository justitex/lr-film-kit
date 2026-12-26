import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, lstat, mkdir, readFile, readdir, realpath, rm, stat, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { isInside, resolveInside } from './path-policy.js';
import { markerXmp, mergePortableXmp, portabilityManifest, sidecarNameFor } from './portability.js';
import { ExifToolJpegMetadataEmbedder } from './jpeg-metadata.js';

const execFileAsync = promisify(execFile);

export async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function portablePath(...segments) {
  return path.join(...segments).split(path.sep).join('/');
}

async function existingSidecar(source) {
  const parsed = path.parse(source);
  const expected = `${parsed.name}.xmp`.toLocaleLowerCase('en-US');
  const found = (await readdir(parsed.dir))
    .filter((name) => name.toLocaleLowerCase('en-US') === expected)
    .map((name) => path.join(parsed.dir, name));
  if (found.length > 1) throw new Error(`Both lowercase and uppercase XMP sidecars exist for ${path.basename(source)}`);
  if (found.length === 0) return null;
  const details = await lstat(found[0]);
  if (!details.isFile()) throw new Error(`Existing XMP sidecar must be a regular file: ${found[0]}`);
  if (details.size > 16 * 1024 * 1024) throw new Error(`Existing XMP sidecar is too large: ${found[0]}`);
  return readFile(found[0], 'utf8');
}

// Resolve existing ancestors before creating directories: a configured output
// symlink must not turn a local package build into a write to the source library.
// The library root must exist; an extra source that is offline right now
// cannot contain the output, so it is skipped.
export async function assertOutputOutsideLibraries(catalog, outputPath) {
  const [primary, ...extras] = catalog.roots ?? [catalog.root];
  await assertOutputOutsideLibrary(primary, outputPath);
  for (const root of extras) {
    try {
      await assertOutputOutsideLibrary(root, outputPath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

export async function assertOutputOutsideLibrary(libraryRoot, outputPath) {
  const library = await realpath(libraryRoot);
  let ancestor = path.resolve(outputPath);
  let suffix = '';
  while (true) {
    try {
      const resolvedOutput = path.resolve(await realpath(ancestor), suffix);
      if (isInside(library, resolvedOutput)) {
        throw new Error('Portability output must be outside the read-only source library');
      }
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      suffix = path.join(path.basename(ancestor), suffix);
      ancestor = path.dirname(ancestor);
    }
  }
}

async function copyAndHash(source, destination) {
  const before = await stat(source, { bigint: true });
  if (!before.isFile()) throw new Error('Catalog source is not a regular file');
  const hash = createHash('sha256');
  const meter = new Transform({
    transform(chunk, encoding, callback) {
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  await pipeline(createReadStream(source), meter, createWriteStream(destination, { flags: 'wx' }));
  const copiedSha256 = hash.digest('hex');
  const after = await stat(source, { bigint: true });
  if (before.size !== after.size || before.mtimeNs !== after.mtimeNs) {
    throw new Error('Source changed while the portability package was being copied');
  }
  const verifiedSourceSha256 = await sha256File(source);
  const verified = await stat(source, { bigint: true });
  if (before.dev !== verified.dev || before.ino !== verified.ino
      || before.size !== verified.size || before.mtimeNs !== verified.mtimeNs
      || before.ctimeNs !== verified.ctimeNs) {
    throw new Error('Source changed during portability checksum verification');
  }
  if (copiedSha256 !== verifiedSourceSha256) {
    throw new Error('Source checksum changed after the portability copy completed');
  }
  return { bytes: Number(before.size), sha256: copiedSha256 };
}

async function defaultArchiver(sourceDirectory, outputPath) {
  await execFileAsync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', sourceDirectory, outputPath], {
    maxBuffer: 4 * 1024 * 1024,
    timeout: 60 * 60_000,
  });
}

export class PortabilityPackageBuilder {
  constructor({
    catalog, markers, outputRoot, reserveBytes = 2 * 1024 ** 3,
    archiver = defaultArchiver, jpegMetadataEmbedder = new ExifToolJpegMetadataEmbedder(),
    recipeProvider = async () => null,
  }) {
    this.catalog = catalog;
    this.markers = markers;
    this.packageRoot = path.join(outputRoot, 'portability');
    this.reserveBytes = reserveBytes;
    this.archiver = archiver;
    this.jpegMetadataEmbedder = jpegMetadataEmbedder;
    this.recipeProvider = recipeProvider;
  }

  outputPath(job) {
    return resolveInside(this.packageRoot, job.outputName);
  }

  async process(job, store) {
    const finalArchive = this.outputPath(job);
    try {
      const existing = await lstat(finalArchive);
      if (existing.isFile() && existing.size > 0) {
        return store.complete(job.id, {
          outputBytes: existing.size,
          sha256: await sha256File(finalArchive),
          assetCount: job.assetCount,
          sourceBytes: job.estimatedSourceBytes,
          fileCount: job.fileCount,
        });
      }
      throw new Error('Existing portability output is not a non-empty regular file');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    // Published outputs can be recovered read-only while the NAS is offline.
    // New package writes require a resolved and separate output destination.
    await assertOutputOutsideLibraries(this.catalog, this.packageRoot);
    await mkdir(this.packageRoot, { recursive: true });

    const assets = this.catalog.assetsForFolder(job.folder);
    if (assets.length === 0) throw new Error('Folder has no indexed media');
    const sourceRecords = [];
    let sourceBytes = 0;
    for (const asset of assets) {
      const source = this.catalog.sourcePath(asset);
      const sourceStat = await stat(source);
      if (!sourceStat.isFile()) throw new Error(`Source is not a regular file: ${asset.name}`);
      sourceBytes += sourceStat.size;
      sourceRecords.push({ asset, source });
    }
    store.setEstimate(job.id, { assetCount: assets.length, estimatedSourceBytes: sourceBytes });

    const disk = await statfs(this.packageRoot, { bigint: true });
    const availableBytes = disk.bavail * disk.bsize;
    const requiredBytes = BigInt(sourceBytes) * 2n + BigInt(this.reserveBytes);
    if (availableBytes < requiredBytes) {
      const neededGiB = Number(requiredBytes) / 1024 ** 3;
      const availableGiB = Number(availableBytes) / 1024 ** 3;
      throw new Error(`可攜包空間不足：至少需要 ${neededGiB.toFixed(1)} GiB，目前可用 ${availableGiB.toFixed(1)} GiB`);
    }

    const workDirectory = resolveInside(this.packageRoot, `.${job.id}.partial`);
    const archiveTemporary = resolveInside(this.packageRoot, `.${job.id}.zip.partial`);
    await Promise.all([
      rm(workDirectory, { recursive: true, force: true }),
      rm(archiveTemporary, { force: true }),
    ]);
    await mkdir(workDirectory);

    const mediaIds = assets.map((asset) => asset.id);
    const manifest = portabilityManifest({
      assets,
      markerStates: this.markers.getMany(mediaIds),
      rejectReviews: this.markers.getRejectReviews(mediaIds),
      scope: { type: 'folder', folder: job.folder },
    });
    manifest.policy.sourceFilesIncluded = true;
    manifest.policy.sourceChecksumsComplete = true;
    manifest.policy.note = 'RAW and MP4 are byte-for-byte copies. JPEG package copies may contain verified embedded marker metadata; original source hashes are preserved separately.';
    manifest.policy.sourceVerification = 'SHA-256 while copying, then SHA-256 reread of the source';
    manifest.package = {
      jobId: job.id,
      archiveName: job.outputName,
      layout: 'media/<mediaId>/<originalName> with adjacent XMP for photos',
      manifestSelfHashExcluded: true,
      markerSnapshot: 'central synchronized state at package build start',
    };

    const manifestEntries = new Map(manifest.assets.map((entry) => [entry.mediaId, entry]));

    const files = [];
    let copiedBytes = 0;
    try {
      for (const { asset, source } of sourceRecords) {
        const mediaRelative = portablePath('media', asset.id, asset.name);
        const mediaDestination = resolveInside(workDirectory, mediaRelative);
        await mkdir(path.dirname(mediaDestination), { recursive: true });
        const copied = await copyAndHash(source, mediaDestination);
        copiedBytes += copied.bytes;

        const entry = manifestEntries.get(asset.id);
        const recipe = asset.mediaType === 'video' ? null : await this.recipeProvider(asset);
        entry.portability.sourceSha256 = copied.sha256;
        entry.portability.checksumStatus = 'complete';
        entry.portability.packageRelativePath = mediaRelative;
        let packageSha256 = copied.sha256;
        let packageBytes = copied.bytes;
        if (asset.mediaType === 'jpeg') {
          await this.jpegMetadataEmbedder.embed(mediaDestination, entry.marker, recipe);
          const embeddedStat = await stat(mediaDestination);
          packageBytes = embeddedStat.size;
          packageSha256 = await sha256File(mediaDestination);
          entry.portability.jpegMetadata = 'embedded-and-verified-in-package-copy';
          entry.portability.xmpAssociation = 'embedded-copy-and-adjacent-portable-record';
        }
        entry.portability.packageSha256 = packageSha256;
        files.push({
          kind: 'media-copy', mediaId: asset.id, path: mediaRelative,
          bytes: packageBytes, sha256: packageSha256,
          sourceBytes: copied.bytes, sourceSha256: copied.sha256,
          metadataEmbedded: asset.mediaType === 'jpeg',
        });
        if (asset.mediaType !== 'video') {
          const xmpRelative = portablePath('media', asset.id, sidecarNameFor(asset));
          const xmpDestination = resolveInside(workDirectory, xmpRelative);
          const generatedXmp = markerXmp(asset, entry.marker, {
            generatedAt: manifest.generatedAt, recipe,
          });
          const sourceXmp = await existingSidecar(source);
          const xmp = Buffer.from(sourceXmp ? mergePortableXmp(sourceXmp, generatedXmp) : generatedXmp, 'utf8');
          await writeFile(xmpDestination, xmp, { flag: 'wx' });
          files.push({
            kind: 'xmp-sidecar', mediaId: asset.id, path: xmpRelative,
            bytes: xmp.length, sha256: sha256Buffer(xmp),
          });
          entry.portability.xmpPackageRelativePath = xmpRelative;
          entry.portability.recipeMetadata = recipe
            ? 'camera-raw-settings-and-exact-lrfilm-json' : 'markers-only';
          entry.portability.existingXmpMerged = Boolean(sourceXmp);
        }
        store.setProgress(job.id, { copiedBytes, fileCount: files.length });
      }

      const listRows = [
        ['kind', 'mediaId', 'bytes', 'sha256', 'path', 'sourceSha256'].join('\t'),
        ...files.map((file) => [
          file.kind, file.mediaId ?? '', file.bytes, file.sha256, file.path, file.sourceSha256 ?? '',
        ].join('\t')),
      ];
      const listBody = Buffer.from(`${listRows.join('\n')}\n`, 'utf8');
      await writeFile(resolveInside(workDirectory, 'files.tsv'), listBody, { flag: 'wx' });
      files.push({
        kind: 'human-readable-file-list', mediaId: null, path: 'files.tsv',
        bytes: listBody.length, sha256: sha256Buffer(listBody),
      });

      const checksumBody = Buffer.from(`${files.map((file) => `${file.sha256}  ${file.path}`).join('\n')}\n`, 'utf8');
      await writeFile(resolveInside(workDirectory, 'SHA256SUMS'), checksumBody, { flag: 'wx' });
      files.push({
        kind: 'checksum-list', mediaId: null, path: 'SHA256SUMS',
        bytes: checksumBody.length, sha256: sha256Buffer(checksumBody),
      });

      manifest.files = files;
      manifest.package.checksumFile = 'SHA256SUMS (covers media, XMP, and files.tsv; excludes itself and manifest.json)';
      manifest.package.humanReadableList = 'files.tsv';
      const manifestBody = `${JSON.stringify(manifest, null, 2)}\n`;
      await writeFile(resolveInside(workDirectory, 'manifest.json'), manifestBody, { flag: 'wx' });
      store.setProgress(job.id, { copiedBytes, fileCount: files.length + 1 });
      await this.archiver(workDirectory, archiveTemporary);
      const archiveStat = await lstat(archiveTemporary);
      if (!archiveStat.isFile() || archiveStat.size === 0) {
        throw new Error('Portability archiver did not produce a non-empty regular file');
      }
      const archiveSha256 = await sha256File(archiveTemporary);
      // link publishes atomically and fails with EEXIST rather than replacing a
      // ZIP created after the initial existence check.
      await link(archiveTemporary, finalArchive);
      return store.complete(job.id, {
        outputBytes: archiveStat.size,
        sha256: archiveSha256,
        assetCount: assets.length,
        sourceBytes,
        fileCount: files.length + 1,
      });
    } finally {
      await Promise.allSettled([
        rm(workDirectory, { recursive: true, force: true }),
        rm(archiveTemporary, { force: true }),
      ]);
    }
  }
}
