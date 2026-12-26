import assert from 'node:assert/strict';
import test from 'node:test';
import { captureMetadataFor, parseExifDate } from '../src/metadata-indexer.js';

test('parses EXIF local time as Taipei while preserving explicit offsets', () => {
  assert.deepEqual(parseExifDate('2026:08:31 18:15:00'), {
    iso: '2026-08-31T10:15:00.000Z',
    timezone: 'Asia/Taipei',
    assumedTimezone: true,
  });
  assert.deepEqual(parseExifDate('2026:08:31 18:15:00+09:00'), {
    iso: '2026-08-31T09:15:00.000Z',
    timezone: '+09:00',
    assumedTimezone: false,
  });
  assert.equal(parseExifDate('0000:00:00 00:00:00'), null);
});

test('uses capture metadata candidates in format-specific priority order', () => {
  assert.deepEqual(captureMetadataFor({
    DateTimeOriginal: '2026:08:31 18:15:00',
    OffsetTimeOriginal: '+09:00',
    FileModifyDate: '2026:09:01 12:00:00+08:00',
    Make: 'SONY', Model: 'ILCE-7CR', LensModel: 'FE 20-70mm F4 G', FocalLength: 35, FocalLengthIn35mmFormat: 35,
    ExposureTime: 0.004, FNumber: 4, ISO: 400, GPSLatitude: 25.0332, GPSLongitude: 121.5356,
  }, 'raw'), {
    capturedAt: '2026-08-31T09:15:00.000Z',
    source: 'DateTimeOriginal',
    original: '2026:08:31 18:15:00',
    timezone: '+09:00',
    confidence: 'high',
    cameraMake: 'SONY',
    cameraModel: 'ILCE-7CR',
    lensModel: 'FE 20-70mm F4 G',
    focalLength: 35,
    focalLength35mm: 35,
    exposureTime: '0.004',
    aperture: 4,
    iso: 400,
    gpsLatitude: 25.0332,
    gpsLongitude: 121.5356,
  });
  assert.deepEqual(captureMetadataFor({
    MediaCreateDate: '2026:08:31 10:20:00Z',
    FileModifyDate: '2026:09:02 12:00:00+08:00',
    VideoDuration: 12.5, VideoWidth: 3840, VideoHeight: 2160,
    VideoCodec: 'hevc', AudioCodec: 'aac', VideoFrameRate: 59.94,
  }, 'video'), {
    capturedAt: '2026-08-31T10:20:00.000Z',
    source: 'MediaCreateDate',
    original: '2026:08:31 10:20:00Z',
    timezone: 'Z',
    confidence: 'medium',
    duration: 12.5,
    videoWidth: 3840,
    videoHeight: 2160,
    videoCodec: 'hevc',
    audioCodec: 'aac',
    frameRate: 59.94,
  });
  assert.deepEqual(captureMetadataFor({}, 'video'), { confidence: 'missing' });
});

test('keeps the 35mm-equivalent focal length only when EXIF gives a real value', () => {
  assert.equal(captureMetadataFor({ FocalLength: 6.86, FocalLengthIn35mmFormat: 26 }, 'jpeg').focalLength35mm, 26);
  assert.equal(captureMetadataFor({ FocalLength: 18.3, FocalLengthIn35mmFormat: 0 }, 'jpeg').focalLength35mm, undefined);
  assert.equal(captureMetadataFor({ FocalLength: 50 }, 'raw').focalLength35mm, undefined);
});
