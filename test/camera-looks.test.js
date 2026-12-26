import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import {
  buildPreviewLut, CameraLookCatalog, createLookTransform, encodeProfileData, parseDcp, PROPHOTO_TO_SRGB,
  srgbDecode, srgbEncode,
} from '../src/camera-looks.js';
import { lookBasePp3, stripJpegIcc } from '../src/precise-preview.js';

// Builds a minimal little-endian DCP with the tags LR film reads.
function syntheticDcp({ hueShift = 0, satScale = 1, valScale = 1, curve = [0, 0, 1, 1], exposure = [-35, 100] } = {}) {
  const [hues, sats, vals] = [6, 2, 2];
  const look = new Float32Array(hues * sats * vals * 3);
  for (let index = 0; index < look.length; index += 3) look.set([hueShift, satScale, valScale], index);
  const rational = (values) => {
    const buffer = Buffer.alloc(values.length * 8);
    values.forEach((value, index) => {
      buffer.writeInt32LE(Math.round(value * 10000), index * 8);
      buffer.writeInt32LE(10000, index * 8 + 4);
    });
    return buffer;
  };
  const short = (value) => {
    const buffer = Buffer.alloc(4);
    buffer.writeUInt16LE(value);
    return buffer;
  };
  const tags = [
    [50721, 10, 9, rational([1.1024, -0.6394, 0.0712, -0.3853, 1.169, 0.2455, -0.0199, 0.0751, 0.6729])],
    [50722, 10, 9, rational([0.9034, -0.349, -0.0777, -0.4004, 1.1841, 0.2448, -0.0484, 0.1352, 0.5552])],
    [50778, 3, 1, short(17)],
    [50779, 3, 1, short(21)],
    [50940, 11, curve.length, Buffer.from(new Float32Array(curve).buffer)],
    [50964, 10, 9, rational([0.7978, 0.1352, 0.0313, 0.288, 0.7119, 0.0001, 0, 0, 0.8251])],
    [50981, 4, 3, Buffer.from(new Uint32Array([hues, sats, vals]).buffer)],
    [50982, 11, look.length, Buffer.from(look.buffer)],
    [51108, 4, 1, Buffer.from(new Uint32Array([1]).buffer)],
    [51109, 10, 1, Buffer.from(new Int32Array(exposure).buffer)],
  ].sort((left, right) => left[0] - right[0]);
  const header = Buffer.alloc(8);
  header.write('IIRC', 0, 'ascii');
  header.writeUInt32LE(8, 4);
  const directory = Buffer.alloc(2 + tags.length * 12 + 4);
  directory.writeUInt16LE(tags.length, 0);
  let dataOffset = 8 + directory.length;
  const payloads = [];
  tags.forEach(([tag, type, count, data], index) => {
    const entry = 2 + index * 12;
    directory.writeUInt16LE(tag, entry);
    directory.writeUInt16LE(type, entry + 2);
    directory.writeUInt32LE(count, entry + 4);
    if (data.length <= 4) {
      data.copy(directory, entry + 8);
    } else {
      directory.writeUInt32LE(dataOffset, entry + 8);
      payloads.push(data);
      dataOffset += data.length;
    }
  });
  return Buffer.concat([header, directory, ...payloads]);
}

test('parses the DCP look table, tone curve and baseline exposure offset', () => {
  const profile = parseDcp(syntheticDcp({ satScale: 0.5 }));
  assert.equal(profile.baselineExposureOffset, -0.35);
  assert.deepEqual(
    [profile.lookTable.hueDivisions, profile.lookTable.satDivisions, profile.lookTable.valDivisions, profile.lookTable.srgbEncoded],
    [6, 2, 2, true],
  );
  assert.equal(profile.lookTable.data[1], 0.5);
  assert.deepEqual([...profile.toneCurve], [0, 0, 1, 1]);
  assert.equal(profile.hasHueSatMap, false);
  assert.throws(() => parseDcp(Buffer.from('not a dcp')));
});

test('identity looks only apply the baseline exposure offset', () => {
  const transform = createLookTransform(parseDcp(syntheticDcp({ exposure: [0, 1] })));
  const [r, g, b] = transform(0.4, 0.2, 0.1);
  assert.ok(Math.abs(r - 0.4) < 1e-6 && Math.abs(g - 0.2) < 1e-6 && Math.abs(b - 0.1) < 1e-6);
  const darker = createLookTransform(parseDcp(syntheticDcp({ exposure: [-1, 1] })));
  assert.ok(Math.abs(darker(0.4, 0.4, 0.4)[0] - 0.2) < 1e-6);
  const offset = createLookTransform(parseDcp(syntheticDcp({ exposure: [-35, 100] })), { exposureOffset: 0.35 });
  assert.ok(Math.abs(offset(0.4, 0.4, 0.4)[0] - 0.4) < 1e-6);
});

test('look tables scale saturation and the RGB tone curve keeps hue', () => {
  const desaturate = createLookTransform(parseDcp(syntheticDcp({ satScale: 0, exposure: [0, 1] })));
  const [r, g, b] = desaturate(0.6, 0.3, 0.1);
  assert.ok(Math.abs(r - g) < 1e-6 && Math.abs(g - b) < 1e-6);
  const brighten = createLookTransform(parseDcp(syntheticDcp({ curve: [0, 0, 0.5, 0.75, 1, 1], exposure: [0, 1] })));
  const [hr, hg, hb] = brighten(0.5, 0.25, 0);
  assert.ok(Math.abs(hr - 0.75) < 1e-3);
  assert.ok(hb < 1e-6);
  // The middle channel keeps its relative position between max and min (hue).
  assert.ok(Math.abs((hg - hb) / (hr - hb) - 0.5) < 1e-3);
});

test('preview LUT maps the encoded ProPhoto base to encoded sRGB', () => {
  const lut = buildPreviewLut(parseDcp(syntheticDcp({ exposure: [0, 1] })), 9);
  assert.equal(lut.length, 9 ** 3 * 4);
  const at = (r, g, b) => lut.subarray(((b * 9 + g) * 9 + r) * 4, ((b * 9 + g) * 9 + r) * 4 + 3);
  assert.deepEqual([...at(0, 0, 0)], [0, 0, 0]);
  assert.deepEqual([...at(8, 8, 8)].map((value) => Math.abs(value - 255) <= 1), [true, true, true]);
  const gray = srgbDecode(4 / 8);
  const expected = Math.round(srgbEncode(PROPHOTO_TO_SRGB.slice(3, 6).reduce((sum, value) => sum + value * gray, 0)) * 255);
  assert.ok(Math.abs(at(4, 4, 4)[1] - expected) <= 1);
});

test('catalog memoises profiles and serves the browser profile data', async () => {
  let reads = 0;
  const catalog = new CameraLookCatalog({
    resolveDcpPath: async (model, profile) => `${model}/${profile}.dcp`,
    readDcp: async () => { reads += 1; return syntheticDcp({ satScale: 0.5 }); },
    exposureOffsetFor: () => 0.35,
    calibrationFor: () => [1.092, 1, 0.9533],
  });
  const first = await catalog.profile('ILCE-7CR', 'FL');
  assert.equal(first, await catalog.profile('ILCE-7CR', 'FL'));
  assert.equal(reads, 1);
  assert.equal(first.illuminant1, 17);
  assert.ok(Math.abs(first.forwardMatrix[0] - 0.7978) < 1e-9);
  const data = await catalog.profileData('ILCE-7CR', 'FL');
  const headerLength = data.readUInt32LE(0);
  assert.equal((4 + headerLength) % 4, 0);
  const header = JSON.parse(data.subarray(4, 4 + headerLength).toString());
  assert.equal(header.exposureOffset, 0.35);
  assert.deepEqual(header.calibration, [1.092, 1, 0.9533]);
  assert.equal(new Float32Array(data.buffer.slice(data.byteOffset + 4 + headerLength, data.byteOffset + data.length))[1], 0.5);
  assert.ok(encodeProfileData(first).length > first.lookTable.data.byteLength);
});

test('render layer adds a white balance channel mixer and a recipe-specific DCP', async () => {
  const source = syntheticDcp();
  const catalog = new CameraLookCatalog({
    resolveDcpPath: async () => 'x.dcp',
    readDcp: async () => source,
    calibrationFor: () => [1, 1, 1],
  });
  const metadata = { Model: 'ILCE-7CR', WB_RGGBLevels: '2828 1024 1024 1642' };
  const plain = await catalog.renderLayer({ profile: 'FL', whiteBalance: 'asShot' }, metadata, { directory: os.tmpdir(), token: 'plain' });
  assert.deepEqual(plain, { pp3: '', files: [] });

  const layer = await catalog.renderLayer({
    profile: 'FL', whiteBalance: 'custom', temperature: 3200, tint: 0,
    hslSaturation: [0, 0, 0, 0, 0, -100, 0, 0],
  }, metadata, { directory: os.tmpdir(), token: `layer-${process.pid}` });
  try {
    assert.match(layer.pp3, /\[Channel Mixer\]\nEnabled=true\nRed=\d+;0;0\nGreen=0;1000;0\nBlue=0;0;\d+/);
    const [, red] = layer.pp3.match(/Red=(\d+)/);
    const [, blue] = layer.pp3.match(/Blue=0;0;(\d+)/);
    assert.ok(Number(red) < 1000 && Number(blue) > 1000, 'a lower temperature cools the image');
    assert.equal(layer.files.length, 1);
    assert.match(layer.pp3, new RegExp(`InputProfile=file:${layer.files[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    const written = parseDcp(await readFile(layer.files[0]));
    assert.equal(written.lookTable.data.length, parseDcp(source).lookTable.data.length);
    assert.notDeepEqual([...written.lookTable.data], [...parseDcp(source).lookTable.data]);
  } finally {
    await Promise.all(layer.files.map((file) => rm(file, { force: true })));
  }
  await assert.rejects(
    catalog.renderLayer({ profile: 'FL', whiteBalance: 'custom', temperature: 5000, tint: 0 }, { Model: 'ILCE-7CR' }, { directory: os.tmpdir(), token: 'x' }),
    /白平衡/,
  );
});

test('look base keeps matrices only and strips the embedded ICC profile', () => {
  const pp3 = lookBasePp3(1600);
  assert.match(pp3, /ToneCurve=false\nApplyLookTable=false\nApplyBaselineExposureOffset=false/);
  assert.match(pp3, /OutputProfile=RTv4_Large/);
  assert.match(pp3, /Compensation=-1/);
  const segment = (marker, body) => {
    const length = Buffer.alloc(2);
    length.writeUInt16BE(body.length + 2);
    return Buffer.concat([Buffer.from([0xff, marker]), length, body]);
  };
  const jpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, Buffer.from('JFIF\0')),
    segment(0xe2, Buffer.from('ICC_PROFILE\0\x01\x01data')),
    segment(0xda, Buffer.from([1, 2, 3])),
    Buffer.from([0x11, 0x22, 0xff, 0xd9]),
  ]);
  const stripped = stripJpegIcc(jpeg);
  assert.equal(stripped.includes(Buffer.from('ICC_PROFILE')), false);
  assert.equal(stripped.includes(Buffer.from('JFIF')), true);
  assert.deepEqual([...stripped.subarray(-4)], [0x11, 0x22, 0xff, 0xd9]);
});

test('as-shot white balance is the custom Temperature/Tint that changes nothing', async () => {
  const catalog = new CameraLookCatalog({
    resolveDcpPath: async () => 'x.dcp',
    readDcp: async () => syntheticDcp(),
    calibrationFor: () => [1, 1, 1],
  });
  const metadata = { Model: 'ILCE-7CR', WB_RGGBLevels: '2828 1024 1024 1642' };
  const asShot = await catalog.asShotWhiteBalance(metadata, 'FL');
  assert.ok(asShot.temperature > 2000 && asShot.temperature < 50000, `temperature ${asShot.temperature}`);
  const layer = await catalog.renderLayer({
    profile: 'FL', whiteBalance: 'custom', temperature: asShot.temperature, tint: asShot.tint,
  }, metadata, { directory: os.tmpdir(), token: 'as-shot' });
  const mixer = layer.pp3.match(/Red=(\d+);(\d+);(\d+)\nGreen=(\d+);(\d+);(\d+)\nBlue=(\d+);(\d+);(\d+)/);
  if (mixer) {
    const values = mixer.slice(1).map(Number);
    assert.deepEqual(values.map((value, index) => Math.abs(value - ([0, 4, 8].includes(index) ? 1000 : 0)) <= 2), new Array(9).fill(true));
  }
  assert.equal(await catalog.asShotWhiteBalance({ Model: 'ILCE-7CR' }, 'FL'), null);
});
