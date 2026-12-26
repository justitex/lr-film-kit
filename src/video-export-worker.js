import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { resolveInside } from './path-policy.js';
import { assertOutputOutsideLibraries, sha256File } from './portability-worker.js';
import { probeVideo } from './video-proxy.js';

const execFileAsync = promisify(execFile);

function mobileArguments(source, output) {
  return [
    '-hide_banner', '-loglevel', 'error', '-i', source,
    '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', 'scale=1920:1080:force_original_aspect_ratio=decrease:force_divisible_by=2',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '21', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-map_metadata', '0',
    '-y', output,
  ];
}

async function copySource(source, destination) {
  await pipeline(createReadStream(source), createWriteStream(destination, { flags: 'wx' }));
}

export class VideoExporter {
  constructor({ catalog, outputRoot, ffmpegPath, ffprobePath, runner = execFileAsync }) {
    this.catalog = catalog;
    this.outputRoot = path.join(outputRoot, 'video');
    this.ffmpegPath = ffmpegPath;
    this.ffprobePath = ffprobePath;
    this.runner = runner;
  }

  outputPath(job) { return resolveInside(this.outputRoot, job.outputRelativePath); }
  manifestPath(job) { return resolveInside(this.outputRoot, job.manifestRelativePath); }

  async recover(job, store) {
    try {
      const manifest = JSON.parse(await readFile(this.manifestPath(job), 'utf8'));
      const output = this.outputPath(job);
      const outputStat = await stat(output);
      const outputSha256 = await sha256File(output);
      if (!outputStat.isFile() || outputStat.size === 0 || outputSha256 !== manifest.output.sha256) {
        throw new Error('Published video export does not match its manifest');
      }
      return store.complete(job.id, {
        sourceBytes: manifest.source.bytes, outputBytes: outputStat.size,
        sourceSha256: manifest.source.sha256, outputSha256,
        engine: manifest.engine, command: ['recovered-existing-output'],
      });
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async process(job, store) {
    const recovered = await this.recover(job, store);
    if (recovered) return recovered;
    const item = this.catalog.get(job.mediaId);
    if (!item || item.mediaType !== 'video') throw new Error('Video is no longer present in the catalog');
    await assertOutputOutsideLibraries(this.catalog, this.outputRoot);
    const source = this.catalog.sourcePath(item);
    const sourceBefore = await stat(source, { bigint: true });
    if (!sourceBefore.isFile()) throw new Error('Video source is not a regular file');
    const sourceSha256 = await sha256File(source);
    const output = this.outputPath(job);
    const manifest = this.manifestPath(job);
    const finalDirectory = path.dirname(output);
    const parent = path.dirname(finalDirectory);
    const workDirectory = resolveInside(parent, `.${job.id}.partial`);
    await mkdir(parent, { recursive: true });
    await rm(workDirectory, { recursive: true, force: true });
    await mkdir(workDirectory);
    const temporaryOutput = path.join(workDirectory, path.basename(output));
    const command = job.mode === 'mobile'
      ? [this.ffmpegPath, ...mobileArguments(source, temporaryOutput)]
      : ['copy-byte-for-byte', source, temporaryOutput];
    try {
      if (job.mode === 'mobile') {
        await this.runner(this.ffmpegPath, command.slice(1), { maxBuffer: 4 * 1024 * 1024, timeout: 6 * 60 * 60_000 });
      } else {
        await copySource(source, temporaryOutput);
      }
      const sourceAfter = await stat(source, { bigint: true });
      const verifiedSourceSha256 = await sha256File(source);
      const sourceVerified = await stat(source, { bigint: true });
      if (sourceBefore.dev !== sourceVerified.dev || sourceBefore.ino !== sourceVerified.ino
          || sourceBefore.size !== sourceAfter.size || sourceBefore.mtimeNs !== sourceAfter.mtimeNs
          || sourceBefore.ctimeNs !== sourceVerified.ctimeNs || sourceSha256 !== verifiedSourceSha256) {
        throw new Error('Video source changed during export');
      }
      const outputStat = await stat(temporaryOutput);
      const outputSha256 = await sha256File(temporaryOutput);
      const [sourceVideo, outputVideo] = await Promise.all([
        probeVideo(source, { ffprobePath: this.ffprobePath }),
        probeVideo(temporaryOutput, { ffprobePath: this.ffprobePath }),
      ]);
      const createdAt = new Date().toISOString();
      const expiresAt = new Date(new Date(job.startedAt).getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
      const body = {
        schemaVersion: 1, jobId: job.id, mode: job.mode, createdAt, expiresAt,
        source: { mediaId: item.id, relativePath: item.relativePath, name: item.name,
          bytes: Number(sourceBefore.size), sha256: sourceSha256, video: sourceVideo },
        output: { relativePath: job.outputRelativePath, bytes: outputStat.size,
          sha256: outputSha256, video: outputVideo },
        engine: job.mode === 'mobile' ? 'ffmpeg' : 'byte-for-byte-copy',
      };
      await writeFile(path.join(workDirectory, 'manifest.json'), `${JSON.stringify(body, null, 2)}\n`, { flag: 'wx' });
      await rename(workDirectory, finalDirectory);
      return store.complete(job.id, {
        sourceBytes: Number(sourceBefore.size), outputBytes: outputStat.size,
        sourceSha256, outputSha256, engine: body.engine, command,
      });
    } finally {
      await rm(workDirectory, { recursive: true, force: true });
    }
  }

  async cleanup(job, store, now = new Date()) {
    if (job.status !== 'completed' || !job.expiresAt || new Date(job.expiresAt) > now) return false;
    const output = this.outputPath(job);
    const manifest = this.manifestPath(job);
    const parsed = JSON.parse(await readFile(manifest, 'utf8'));
    if (parsed.jobId !== job.id || parsed.output.relativePath !== job.outputRelativePath
        || await sha256File(output) !== job.outputSha256) {
      throw new Error('Expired output does not match its registered manifest');
    }
    await rm(output);
    await rm(manifest);
    try { await rmdir(path.dirname(output)); } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
    }
    store.markCleaned(job.id, now);
    return true;
  }
}

export { mobileArguments };
