import assert from 'node:assert/strict';
import test from 'node:test';
import { dcpIdentity, planCameraProfiles, pp3For } from '../scripts/setup-camera-profiles.js';

// Minimal little-endian DCP: "IIRC" header and one IFD with the two ASCII tags.
function fakeDcp(model, profileName) {
  const strings = [Buffer.from(`${model}\0`, 'latin1'), Buffer.from(`${profileName}\0`, 'latin1')];
  const ifdOffset = 8;
  const dataOffset = ifdOffset + 2 + (2 * 12) + 4;
  const buffer = Buffer.alloc(dataOffset + strings[0].length + strings[1].length);
  buffer.write('IIRC', 0, 'latin1');
  buffer.writeUInt32LE(ifdOffset, 4);
  buffer.writeUInt16LE(2, ifdOffset);
  let offset = dataOffset;
  [[50708, strings[0]], [50936, strings[1]]].forEach(([tag, value], index) => {
    const entry = ifdOffset + 2 + (index * 12);
    buffer.writeUInt16LE(tag, entry);
    buffer.writeUInt16LE(2, entry + 2);
    buffer.writeUInt32LE(value.length, entry + 4);
    buffer.writeUInt32LE(offset, entry + 8);
    value.copy(buffer, offset);
    offset += value.length;
  });
  return buffer;
}

test('reads the camera model and profile name inside a DCP', () => {
  assert.deepEqual(dcpIdentity(fakeDcp('Sony ILCE-7CR', 'Camera FL3')),
    { cameraModel: 'Sony ILCE-7CR', profileName: 'Camera FL3' });
  assert.equal(dcpIdentity(Buffer.from('not a dcp at all')), null);
});

test('matches DCPs to supported camera looks by tag, keeping FL apart from FL2/FL3', () => {
  const profileFiles = { 'ILCE-7CR': { FL: 'a-FL.pp3', FL3: 'a-FL3.pp3', IN: 'a-IN.pp3' } };
  const { found, missing } = planCameraProfiles([
    { path: '/x/fl3.dcp', cameraModel: 'Sony ILCE-7CR', profileName: 'Camera FL3' },
    { path: '/x/fl.dcp', cameraModel: 'Sony ILCE-7CR', profileName: 'Camera FL' },
    { path: '/x/other.dcp', cameraModel: 'Sony ILCE-7RM5', profileName: 'Camera IN' },
  ], profileFiles);
  assert.deepEqual(found.map((item) => [item.look, item.dcp]), [['FL', '/x/fl.dcp'], ['FL3', '/x/fl3.dcp']]);
  assert.deepEqual(missing.map((item) => item.look), ['IN']);
});

test('writes a RawTherapee base profile pointing at the DCP', () => {
  const pp3 = pp3For('/Users/friend/LR film/LR-film-handoff/camera-profiles/x.dcp');
  assert.match(pp3, /^InputProfile=file:\/Users\/friend\/LR film\/LR-film-handoff\/camera-profiles\/x\.dcp$/mu);
  assert.match(pp3, /ApplyLookTable=true/u);
});
