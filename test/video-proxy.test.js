import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  parseByteRange, parseIso6709, posterArguments, probeVideo, proxyArguments,
  VideoProxyManager, videoInfoFromProbe,
} from '../src/video-proxy.js';

test('normalizes ffprobe video metadata and preserves rational frame rate', () => {
  assert.deepEqual(videoInfoFromProbe({
    streams: [
      { codec_type: 'video', codec_name: 'hevc', width: 3840, height: 2160, avg_frame_rate: '60000/1001', tags: { creation_time: '2026-10-07T01:02:03Z' } },
      { codec_type: 'audio', codec_name: 'pcm_s16le' },
    ],
    format: { duration: '12.5' },
  }), {
    duration: 12.5, width: 3840, height: 2160, videoCodec: 'hevc', audioCodec: 'pcm_s16le',
    frameRate: 60000 / 1001, creationTime: '2026-10-07T01:02:03Z',
    location: null,
  });
  assert.deepEqual(parseIso6709('+25.0332+121.5356/'), { latitude: 25.0332, longitude: 121.5356 });
});

test('reads ffprobe JSON through an injectable runner and tolerates a missing binary', async () => {
  const runner = async () => ({ stdout: JSON.stringify({
    streams: [{ codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30/1' }],
    format: { duration: '3.5', tags: { 'com.apple.quicktime.location.ISO6709': '+25.0332+121.5356/' } },
  }) });
  const result = await probeVideo('/clip.MP4', { runner });
  assert.equal(result.duration, 3.5);
  assert.deepEqual(result.location, { latitude: 25.0332, longitude: 121.5356 });
  assert.equal(await probeVideo('/clip.MP4', { runner: async () => { const error = new Error('missing'); error.code = 'ENOENT'; throw error; } }), null);
});

test('builds bounded 720p proxy and representative thumbnail commands', () => {
  const proxy = proxyArguments('/source/video.MP4', '/cache/proxy.mp4');
  assert.ok(proxy.includes("scale='if(gte(iw,ih),1280,720)':'if(gte(iw,ih),720,1280)':force_original_aspect_ratio=decrease:force_divisible_by=2"));
  assert.ok(proxy.includes('libx264'));
  assert.ok(proxy.includes('+faststart'));
  assert.deepEqual(posterArguments('/source/video.MP4', '/cache/poster.jpg', 320).slice(-4), ['1', '-q:v', '3', '-y', '/cache/poster.jpg'].slice(-4));
  assert.match(posterArguments('a', 'b', 320).join(' '), /thumbnail=90/);
});

test('parses HTTP ranges including suffixes and rejects unsatisfiable ranges', () => {
  assert.deepEqual(parseByteRange('bytes=10-19', 100), { start: 10, end: 19, length: 10 });
  assert.deepEqual(parseByteRange('bytes=90-', 100), { start: 90, end: 99, length: 10 });
  assert.deepEqual(parseByteRange('bytes=-8', 100), { start: 92, end: 99, length: 8 });
  assert.throws(() => parseByteRange('bytes=100-120', 100), /Invalid byte range/);
  assert.throws(() => parseByteRange('items=0-1', 100), /Invalid byte range/);
});

test('publishes generated artifacts atomically without changing the source', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-video-'));
  const library = path.join(root, 'library');
  await mkdir(library);
  const source = path.join(library, 'clip.MP4');
  await writeFile(source, 'source-video');
  const item = { id: 'media-video-01', mediaType: 'video' };
  const calls = [];
  const manager = new VideoProxyManager({
    cacheRoot: path.join(root, 'cache'),
    runner: async (binary, args) => {
      calls.push({ binary, args });
      await writeFile(args.at(-1), args.includes('libx264') ? 'proxy-video' : 'poster-jpeg');
    },
  });
  const catalog = { sourcePath: () => source };
  const proxy = await manager.ensureProxy(catalog, item);
  const poster = await manager.ensurePoster(catalog, item, 320);
  assert.equal(await readFile(source, 'utf8'), 'source-video');
  assert.equal(await readFile(proxy, 'utf8'), 'proxy-video');
  assert.equal(await readFile(poster, 'utf8'), 'poster-jpeg');
  assert.equal(calls.length, 2);
  await manager.ensureProxy(catalog, item);
  assert.equal(calls.length, 2);
});
