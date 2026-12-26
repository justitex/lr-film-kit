import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { VideoProxyManager, videoInfoFromProbe } from '../src/video-proxy.js';

const execFileAsync = promisify(execFile);
const ffmpeg = '/opt/homebrew/bin/ffmpeg';
const ffprobe = '/opt/homebrew/bin/ffprobe';

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

test('real ffmpeg creates a non-black poster and seekable H.264/AAC proxy without changing source', async (context) => {
  try {
    await Promise.all([access(ffmpeg), access(ffprobe)]);
  } catch {
    context.skip('ffmpeg and ffprobe are not installed');
    return;
  }

  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-video-real-'));
  const source = path.join(root, 'synthetic.MP4');
  await execFileAsync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=30:d=1',
    '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=3',
    '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=4',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
    '-map', '[v]', '-map', '2:a:0', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-movflags', '+faststart', '-y', source,
  ]);
  const sourceBefore = sha256(await readFile(source));
  const manager = new VideoProxyManager({ cacheRoot: path.join(root, 'cache'), ffmpegPath: ffmpeg });
  const catalog = { sourcePath: () => source };
  const item = { id: 'synthetic-video-01', mediaType: 'video' };
  const [poster, proxy] = await Promise.all([
    manager.ensurePoster(catalog, item, 320),
    manager.ensureProxy(catalog, item),
  ]);

  assert.equal(sha256(await readFile(source)), sourceBefore);
  const posterBytes = await readFile(poster);
  assert.deepEqual([...posterBytes.subarray(0, 2)], [0xff, 0xd8]);
  const signal = await execFileAsync(ffmpeg, [
    '-hide_banner', '-i', poster, '-vf', 'signalstats,metadata=print', '-frames:v', '1', '-f', 'null', '-',
  ]);
  const average = Number(signal.stderr.match(/lavfi\.signalstats\.YAVG=([0-9.]+)/u)?.[1]);
  assert.ok(average > 10, `poster luma should not be black; received ${average}`);

  const { stdout } = await execFileAsync(ffprobe, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', proxy,
  ]);
  const info = videoInfoFromProbe(stdout);
  assert.equal(info.videoCodec, 'h264');
  assert.equal(info.audioCodec, 'aac');
  assert.ok(info.width <= 1280 && info.height <= 720);
  assert.ok(info.duration >= 3.9 && info.duration <= 4.1);
});
