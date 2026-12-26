#!/usr/bin/env node
// Builds LR film's RawTherapee camera profiles (LR-film-handoff/local-profiles/*.pp3)
// from Adobe Camera Matching DCPs that are already installed on this Mac, e.g. by
// the free Adobe DNG Converter or by Lightroom Classic / Camera Raw. LR film does
// not ship Adobe's DCP files; each user points this script at their own copy.
//
//   node scripts/setup-camera-profiles.js            # search the usual Adobe folders
//   node scripts/setup-camera-profiles.js --from <folder> [--from <folder> …]
//   node scripts/setup-camera-profiles.js --dry-run  # only report what was found
//
// Matching uses the tags inside each DCP (UniqueCameraModel + ProfileName, e.g.
// "Sony ILCE-7CR" + "Camera FL3"), not the file names. The DCPs found are copied
// to LR-film-handoff/camera-profiles/ so an Adobe update cannot break renders.

import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROFILE_FILES } from '../src/precise-preview.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const DEFAULT_SOURCES = Object.freeze([
  '/Library/Application Support/Adobe/CameraRaw/CameraProfiles',
  path.join(os.homedir(), 'Library/Application Support/Adobe/CameraRaw/CameraProfiles'),
]);

const TAG_UNIQUE_CAMERA_MODEL = 50708;
const TAG_PROFILE_NAME = 50936;

/** UniqueCameraModel and ProfileName of a DCP buffer, or null when it is not a DCP. */
export function dcpIdentity(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) return null;
  const order = buffer.toString('latin1', 0, 2);
  if (order !== 'II' && order !== 'MM') return null;
  const little = order === 'II';
  const u16 = (offset) => (little ? buffer.readUInt16LE(offset) : buffer.readUInt16BE(offset));
  const u32 = (offset) => (little ? buffer.readUInt32LE(offset) : buffer.readUInt32BE(offset));
  if (u16(2) !== 0x4352 && u16(2) !== 42) return null; // "RC" (DCP) or a plain TIFF
  const directory = u32(4);
  if (directory + 2 > buffer.length) return null;
  const found = {};
  for (let index = 0; index < u16(directory); index += 1) {
    const entry = directory + 2 + (index * 12);
    if (entry + 12 > buffer.length) return null;
    const tag = u16(entry);
    if (tag !== TAG_UNIQUE_CAMERA_MODEL && tag !== TAG_PROFILE_NAME) continue;
    const count = u32(entry + 4);
    const offset = count <= 4 ? entry + 8 : u32(entry + 8);
    if (offset + count > buffer.length) return null;
    found[tag] = buffer.toString('latin1', offset, offset + count).replace(/\0+$/u, '').trim();
  }
  if (!found[TAG_UNIQUE_CAMERA_MODEL] || !found[TAG_PROFILE_NAME]) return null;
  return { cameraModel: found[TAG_UNIQUE_CAMERA_MODEL], profileName: found[TAG_PROFILE_NAME] };
}

/**
 * Which supported (model, look) pairs the given DCPs cover.
 * `dcps`: [{ path, cameraModel: 'Sony ILCE-7CR', profileName: 'Camera FL3' }].
 */
export function planCameraProfiles(dcps, profileFiles = PROFILE_FILES) {
  const found = [];
  const missing = [];
  for (const [model, looks] of Object.entries(profileFiles)) {
    for (const [look, pp3] of Object.entries(looks)) {
      const dcp = dcps.find((candidate) => candidate.cameraModel.split(/\s+/u).at(-1) === model
        && candidate.profileName === `Camera ${look}`);
      if (dcp) found.push({ model, look, pp3, dcp: dcp.path });
      else missing.push({ model, look, pp3 });
    }
  }
  return { found, missing };
}

export function pp3For(dcpPath) {
  return `[Version]
AppVersion=5.13
Version=352

[Exposure]
Auto=false
Compensation=0

[White Balance]
Enabled=true
Setting=Camera

[Color Management]
InputProfile=file:${dcpPath}
ToneCurve=true
ApplyLookTable=true
ApplyBaselineExposureOffset=true
ApplyHueSatMap=true
DCPIlluminant=0
WorkingProfile=ProPhoto
OutputProfile=RTv4_sRGB

[Resize]
Enabled=true
Scale=1
AppliesTo=Full image
Method=Lanczos
DataSpecified=3
Width=1365
Height=2048
AllowUpscaling=false
`;
}

async function findDcps(root) {
  const results = [];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EACCES') return results;
    throw error;
  }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) results.push(...await findDcps(full));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.dcp')) {
      const identity = dcpIdentity(await readFile(full));
      if (identity) results.push({ path: full, ...identity });
    }
  }
  return results;
}

async function main(argv) {
  const sources = [];
  let dryRun = false;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--from') sources.push(path.resolve(argv[++index] ?? ''));
    else if (argv[index] === '--dry-run') dryRun = true;
    else if (argv[index] === '--help' || argv[index] === '-h') {
      console.log('用法：node scripts/setup-camera-profiles.js [--from <資料夾>]… [--dry-run]');
      return 0;
    } else {
      console.error(`不認得的參數：${argv[index]}`);
      return 2;
    }
  }
  const roots = sources.length ? sources : DEFAULT_SOURCES;
  const dcps = (await Promise.all(roots.map(findDcps))).flat();
  const { found, missing } = planCameraProfiles(dcps);
  console.log(`搜尋：${roots.join('、')}`);
  console.log(`找到 ${dcps.length} 個 DCP，可用的相機風格 ${found.length} 個，缺 ${missing.length} 個。`);
  for (const model of Object.keys(PROFILE_FILES)) {
    const have = found.filter((item) => item.model === model).map((item) => item.look);
    const lack = missing.filter((item) => item.model === model).map((item) => item.look);
    console.log(`  ${model}：有 ${have.join(' ') || '（無）'}${lack.length ? `；缺 ${lack.join(' ')}` : ''}`);
  }
  if (found.length === 0) {
    console.log('\n沒有找到可用的 Adobe 相機風格檔。請安裝免費的 Adobe DNG Converter（或 Lightroom Classic），再執行一次；'
      + '或用 --from 指定放 DCP 的資料夾。詳見 docs/FRIEND_SETUP.md。');
    return 1;
  }
  if (dryRun) return 0;
  const dcpRoot = path.join(projectRoot, 'LR-film-handoff', 'camera-profiles');
  const pp3Root = path.join(projectRoot, 'LR-film-handoff', 'local-profiles');
  await mkdir(dcpRoot, { recursive: true });
  await mkdir(pp3Root, { recursive: true });
  for (const item of found) {
    const target = path.join(dcpRoot, item.pp3.replace(/\.pp3$/u, '.dcp'));
    await copyFile(item.dcp, target);
    await writeFile(path.join(pp3Root, item.pp3), pp3For(target), 'utf8');
  }
  console.log(`\n已寫入 ${found.length} 個設定檔到 ${pp3Root}`);
  console.log('重新啟動 LR film 後，這些相機的 RAW 就能使用相機風格與精準預覽。');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
