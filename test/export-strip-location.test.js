// Mac export "移除位置資訊": RawTherapee copies the RAW's EXIF into the JPEG, so
// the strip must clear every GPS tag (EXIF and XMP), not only the coordinates.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { writeAndVerifyPhotoMetadata } from '../src/photo-export-metadata.js';

const execFileAsync = promisify(execFile);
const ffmpeg = '/opt/homebrew/bin/ffmpeg';
const exiftool = '/opt/homebrew/bin/exiftool';

async function gpsTags(file) {
  const { stdout } = await execFileAsync(exiftool, ['-a', '-G1', '-s', file]);
  return stdout.split('\n').filter((line) => !line.startsWith('[System]') && /GPS/iu.test(line));
}

test('strip location leaves no GPS tag in the exported JPEG', async (context) => {
  try { await stat(ffmpeg); await stat(exiftool); } catch { context.skip('ffmpeg or exiftool unavailable'); return; }
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-strip-loc-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source.jpg');
  const output = path.join(root, 'output.jpg');
  await execFileAsync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
    '-i', 'color=c=gray:s=320x200', '-frames:v', '1', '-y', source]);
  await execFileAsync(exiftool, ['-overwrite_original', '-DateTimeOriginal=2026:10:07 12:34:56',
    '-Make=SONY', '-Model=ILCE-7CR', '-GPSLatitude#=24.1', '-GPSLatitudeRef=N', '-GPSLongitude#=120.2',
    '-GPSLongitudeRef=E', '-GPSAltitude=35', '-GPSDateStamp=2026:10:07',
    '-XMP-exif:GPSLatitude=24.1', '-XMP-exif:GPSLongitude=120.2', source]);
  // Stands in for RawTherapee, which carries the source EXIF over.
  await copyFile(source, output);
  assert.ok((await gpsTags(output)).length > 4, 'fixture really has GPS');

  const metadata = await writeAndVerifyPhotoMetadata(
    exiftool, source, output, null, null, execFileAsync, { stripLocation: true },
  );
  assert.deepEqual(await gpsTags(output), []);
  assert.equal(metadata.GPSLatitude, undefined);
  assert.equal(metadata.Model, 'ILCE-7CR', 'camera EXIF is kept');
});
