import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { VideoExportJobStore } from '../src/video-export-jobs.js';
import { VideoExporter } from '../src/video-export-worker.js';

const execFileAsync = promisify(execFile);

test('copies an original video with hashes and only cleans registered expired files', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-video-export-'));
  const library = path.join(root, 'library');
  const outputRoot = path.join(root, 'outputs');
  await mkdir(path.join(library, '活動'), { recursive: true });
  const source = path.join(library, '活動', 'C0001.MP4');
  await writeFile(source, 'original-video-bytes');
  const item = { id: 'media-video-01', name: 'C0001.MP4', folder: '活動', relativePath: '活動/C0001.MP4', mediaType: 'video' };
  const catalog = { root: library, get: () => item, sourcePath: () => source };
  const store = new VideoExportJobStore();
  const queued = store.enqueue({ mediaId: item.id, mediaName: item.name, folder: item.folder, mode: 'original' });
  const running = store.claimNext();
  const exporter = new VideoExporter({ catalog, outputRoot, ffmpegPath: '/unused', ffprobePath: '/missing' });
  const completed = await exporter.process(running, store);
  assert.equal(completed.status, 'completed');
  assert.equal(await readFile(exporter.outputPath(completed), 'utf8'), 'original-video-bytes');
  assert.equal(completed.sourceSha256, completed.outputSha256);
  const manifest = JSON.parse(await readFile(exporter.manifestPath(completed), 'utf8'));
  assert.equal(manifest.jobId, queued.id);
  assert.equal(manifest.output.sha256, completed.outputSha256);

  const unknown = path.join(path.dirname(exporter.outputPath(completed)), 'keep-me.txt');
  await writeFile(unknown, 'unknown');
  const future = new Date(new Date(completed.expiresAt).getTime() + 1);
  assert.equal(await exporter.cleanup(completed, store, future), true);
  assert.equal(store.get(completed.id).status, 'cleaned');
  assert.equal(await readFile(unknown, 'utf8'), 'unknown');
  await assert.rejects(stat(exporter.outputPath(completed)), /ENOENT/);
  store.close();
});

test('refuses video export output nested inside the read-only library', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-video-export-boundary-'));
  const source = path.join(root, 'C0001.MP4');
  await writeFile(source, 'video');
  const item = { id: 'media-video-01', name: 'C0001.MP4', folder: '', relativePath: 'C0001.MP4', mediaType: 'video' };
  const store = new VideoExportJobStore();
  store.enqueue({ mediaId: item.id, mediaName: item.name, mode: 'original' });
  const running = store.claimNext();
  const exporter = new VideoExporter({
    catalog: { root, get: () => item, sourcePath: () => source },
    outputRoot: path.join(root, 'unsafe-output'), ffmpegPath: '/unused', ffprobePath: '/missing',
  });
  await assert.rejects(() => exporter.process(running, store), /outside the read-only source library/);
  store.close();
});

test('real ffmpeg publishes a verified 1080p H.264/AAC mobile export', async (context) => {
  const ffmpegPath = '/opt/homebrew/bin/ffmpeg';
  const ffprobePath = '/opt/homebrew/bin/ffprobe';
  try { await Promise.all([access(ffmpegPath), access(ffprobePath)]); } catch {
    context.skip('ffmpeg and ffprobe are not installed');
    return;
  }
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-video-mobile-'));
  const library = path.join(root, 'library');
  await mkdir(library);
  const source = path.join(library, 'C0002.MP4');
  await execFileAsync(ffmpegPath, [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
    '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-metadata', 'creation_time=2026-10-07T01:02:03Z', '-movflags', '+faststart', '-y', source,
  ]);
  const item = { id: 'media-video-02', name: 'C0002.MP4', folder: '', relativePath: 'C0002.MP4', mediaType: 'video' };
  const store = new VideoExportJobStore();
  store.enqueue({ mediaId: item.id, mediaName: item.name, mode: 'mobile' });
  const running = store.claimNext();
  const exporter = new VideoExporter({
    catalog: { root: library, get: () => item, sourcePath: () => source },
    outputRoot: path.join(root, 'outputs'), ffmpegPath, ffprobePath,
  });
  const completed = await exporter.process(running, store);
  assert.notEqual(completed.sourceSha256, completed.outputSha256);
  const manifest = JSON.parse(await readFile(exporter.manifestPath(completed), 'utf8'));
  assert.equal(manifest.output.video.videoCodec, 'h264');
  assert.equal(manifest.output.video.audioCodec, 'aac');
  assert.equal(manifest.output.video.width, 1920);
  assert.equal(manifest.output.video.height, 1080);
  assert.equal(manifest.output.video.creationTime, '2026-10-07T01:02:03.000000Z');
  store.close();
});
