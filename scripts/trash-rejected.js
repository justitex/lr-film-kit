#!/usr/bin/env node
// 把 LR film「已刪除（隔離中）」的照片搬到待刪資料夾。LR film 網頁本身不會動原始照片；
// 這支腳本要你在終端機自己執行，經兩次確認後才搬移，而且是「搬」不是「刪」：
//
//   node scripts/trash-rejected.js <待刪清單.json>          # 先列出要搬的檔案，確認兩次後才搬
//   node scripts/trash-rejected.js --restore <批次資料夾>    # 依搬移紀錄全部搬回原位
//
// 為什麼不是 Mac 的垃圾桶：NAS（SMB）上的檔案沒有 Mac 垃圾桶，Finder 會直接永久刪除。
// 所以檔案會搬到照片資料夾旁邊的 `_LR-film-待刪/<時間>/`（同一顆磁碟，搬移是改名、瞬間完成、可還原）。
// 確定不要之後，再自己在 Finder 刪掉那個批次資料夾。
//
// 防呆：
//  1. 只能在互動式終端機執行（不能被其他程式或排程自動呼叫）。
//  2. 清單必須是 LR film 產生的格式、7 天內建立；一次最多 500 張（--max 可調，上限 5000）。
//  3. 每個檔案都要在清單記錄的照片來源之內（解析捷徑後）、是一般檔案（不是捷徑或資料夾）、
//     副檔名是照片或影片，而且大小與修改時間和產生清單時完全相同；不符合的一律跳過。
//  4. 先列出摘要；第一次確認輸入 yes，第二次確認輸入要搬移的確切張數。
//  5. 待刪資料夾必須和照片在同一顆磁碟（改名搬移），也不能在任何照片來源裡面。
//  6. 每搬一個檔案就寫入搬移紀錄；--restore 會逐一檢查後搬回，原位置已有檔案時不覆蓋。

import { lstatSync, realpathSync } from 'node:fs';
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { stdin, stdout } from 'node:process';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

export const HOLDING_FOLDER = '_LR-film-待刪';
export const RECORD_FILE = '搬移紀錄.json';
const MEDIA_EXTENSIONS = new Set(['.arw', '.dng', '.cr2', '.cr3', '.nef', '.raf', '.orf', '.rw2', '.pef', '.srw',
  '.jpg', '.jpeg', '.heic', '.heif', '.png', '.tif', '.tiff', '.mp4', '.mov', '.m4v']);
const MAX_LIST_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX = 500;
const HARD_MAX = 5000;

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function realOrNull(target) {
  try {
    return realpathSync(target);
  } catch {
    return null;
  }
}

/** Validate the list as a whole; returns problems (empty when usable). */
export function validateList(list, { now = new Date(), max = DEFAULT_MAX } = {}) {
  const problems = [];
  if (list?.kind !== 'lr-film-trash-list' || list?.version !== 1) problems.push('不是 LR film 產生的待刪清單');
  const created = Date.parse(list?.createdAt);
  if (!Number.isFinite(created)) problems.push('清單沒有建立時間');
  else if (created > now.getTime() + 5 * 60 * 1000) problems.push('清單的建立時間在未來');
  else if (now.getTime() - created > MAX_LIST_AGE_MS) problems.push('清單超過 7 天，請回 LR film 重新匯出');
  if (!Array.isArray(list?.roots) || list.roots.length === 0) problems.push('清單沒有照片來源');
  if (!Array.isArray(list?.items)) problems.push('清單沒有項目');
  else if (list.items.length > max) problems.push(`清單有 ${list.items.length} 張，超過一次上限 ${max} 張（可用 --max 調整，最多 ${HARD_MAX}）`);
  return problems;
}

/** Check each item against the disk now; returns { ready, rejected }. */
export function checkItems(list, { lstatFile = lstatSync, realpath = realOrNull } = {}) {
  const roots = list.roots.map((root) => ({ ...root, real: realpath(root.path) })).filter((root) => root.real && root.real !== path.parse(root.real).root);
  const ready = [];
  const rejected = [];
  const seen = new Set();
  for (const item of list.items) {
    const reject = (reason) => rejected.push({ path: item?.path ?? '(無路徑)', reason });
    if (typeof item?.path !== 'string' || !path.isAbsolute(item.path) || path.resolve(item.path) !== item.path) { reject('路徑不是完整的絕對路徑'); continue; }
    if (seen.has(item.path)) { reject('清單裡重複'); continue; }
    seen.add(item.path);
    const base = path.basename(item.path);
    if (base.startsWith('.')) { reject('隱藏檔'); continue; }
    if (!MEDIA_EXTENSIONS.has(path.extname(base).toLowerCase())) { reject('不是照片或影片格式'); continue; }
    let info;
    try {
      info = lstatFile(item.path);
    } catch {
      reject('檔案不存在（可能已經搬走或刪除）');
      continue;
    }
    if (info.isSymbolicLink()) { reject('是捷徑（symlink），不處理'); continue; }
    if (!info.isFile()) { reject('不是一般檔案'); continue; }
    if (info.size !== item.size || Math.trunc(info.mtimeMs) !== item.mtimeMs) { reject('檔案在匯出清單後被改過（大小或修改時間不同）'); continue; }
    const real = realpath(item.path);
    const root = real && roots.find((candidate) => inside(candidate.real, real));
    if (!root) { reject('不在清單記錄的照片來源之內'); continue; }
    ready.push({ ...item, real, root, dev: info.dev });
  }
  return { ready, rejected, roots };
}

/** Where a root's batch goes: a sibling of the photo source, never inside any source. */
export function holdingFolderFor(root, batchId, roots) {
  const holding = path.join(path.dirname(root.real), HOLDING_FOLDER, batchId);
  if (roots.some((candidate) => inside(candidate.real, holding) || candidate.real === holding)) {
    throw new Error(`待刪資料夾 ${holding} 會落在照片來源裡面，停止`);
  }
  return holding;
}

function formatBytes(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

function batchStamp(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

// Lines are queued by the async iterator, so answers typed (or pasted) ahead of a
// prompt are not lost; end of input counts as "no".
function prompter() {
  const rl = readline.createInterface({ input: stdin, terminal: false });
  const lines = rl[Symbol.asyncIterator]();
  return {
    async ask(question) {
      stdout.write(question);
      const { value, done } = await lines.next();
      if (done) stdout.write('\n');
      return done ? '' : String(value).trim();
    },
    close: () => rl.close(),
  };
}

async function moveRejected(listPath, max) {
  const list = JSON.parse(await readFile(listPath, 'utf8'));
  const problems = validateList(list, { max });
  if (problems.length) {
    console.error(`無法使用這份清單：\n- ${problems.join('\n- ')}`);
    return 2;
  }
  const { ready, rejected, roots } = checkItems(list);
  console.log(`\n${list.appName ?? 'LR film'} 待刪清單（${new Date(list.createdAt).toLocaleString('zh-TW')} 建立，${list.scope === 'all' ? '全部隔離中' : '只含已滿 30 天'}）`);
  console.log(`可搬移：${ready.length} 張，共 ${formatBytes(ready.reduce((sum, item) => sum + item.size, 0))}`);
  if (rejected.length) {
    console.log(`跳過：${rejected.length} 張`);
    for (const entry of rejected.slice(0, 20)) console.log(`  - ${entry.path}：${entry.reason}`);
    if (rejected.length > 20) console.log(`  …另外 ${rejected.length - 20} 張`);
  }
  if (ready.length === 0) {
    console.log('\n沒有可以搬移的檔案，什麼都沒做。');
    return 0;
  }
  const byFolder = new Map();
  for (const item of ready) byFolder.set(path.dirname(item.path), (byFolder.get(path.dirname(item.path)) ?? 0) + 1);
  console.log('\n依資料夾：');
  for (const [folder, count] of [...byFolder].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  ${count.toString().padStart(4)}  ${folder}`);
  console.log('\n前 20 個檔案：');
  for (const item of ready.slice(0, 20)) console.log(`  ${item.path}`);

  const batchId = batchStamp();
  const plan = ready.map((item) => {
    const holding = holdingFolderFor(item.root, batchId, roots);
    return { ...item, holding, target: path.join(holding, path.relative(item.root.real, item.real)) };
  });
  const holdings = [...new Set(plan.map((item) => item.holding))];
  console.log(`\n會搬到：\n${holdings.map((folder) => `  ${folder}`).join('\n')}`);
  console.log('（搬移不是刪除；確定不要之後，再自己在 Finder 刪掉這個資料夾。可以用 --restore 搬回原位。）\n');

  const rl = prompter();
  try {
    if (await rl.ask('第一次確認：要把上面的檔案搬到待刪資料夾嗎？請輸入 yes 繼續：') !== 'yes') {
      console.log('已取消，什麼都沒做。');
      return 1;
    }
    if (await rl.ask(`第二次確認：請輸入要搬移的張數「${plan.length}」：`) !== String(plan.length)) {
      console.log('張數不符，已取消，什麼都沒做。');
      return 1;
    }
  } finally {
    rl.close();
  }

  const record = { kind: 'lr-film-trash-batch', version: 1, batchId, createdAt: new Date().toISOString(), list: path.resolve(listPath), moves: [] };
  const recordPaths = holdings.map((folder) => path.join(folder, RECORD_FILE));
  const saveRecord = () => Promise.all(recordPaths.map((file) => writeFile(file, `${JSON.stringify(record, null, 2)}\n`)));
  for (const folder of holdings) await mkdir(folder, { recursive: true });
  let moved = 0;
  for (const item of plan) {
    try {
      // Re-check right before moving: unchanged and still on the same disk as the batch folder.
      const now = await lstat(item.path);
      if (!now.isFile() || now.size !== item.size || Math.trunc(now.mtimeMs) !== item.mtimeMs) throw new Error('檔案剛剛被改過');
      if ((await lstat(item.holding)).dev !== now.dev) throw new Error('待刪資料夾不在同一顆磁碟，不搬（避免變成複製＋刪除）');
      try {
        await lstat(item.target);
        throw new Error('待刪資料夾裡已有同名檔案');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      await mkdir(path.dirname(item.target), { recursive: true });
      await rename(item.path, item.target);
      record.moves.push({ mediaId: item.mediaId, from: item.path, to: item.target, size: item.size });
      moved += 1;
      await saveRecord();
    } catch (error) {
      console.log(`  跳過 ${item.path}：${error.message}`);
    }
  }
  await saveRecord();
  console.log(`\n完成：搬移 ${moved}／${plan.length} 張。搬移紀錄：\n${recordPaths.map((file) => `  ${file}`).join('\n')}`);
  console.log(`要搬回原位：node scripts/trash-rejected.js --restore "${holdings[0]}"`);
  return 0;
}

async function restoreBatch(folder) {
  const recordPath = path.join(path.resolve(folder), RECORD_FILE);
  const record = JSON.parse(await readFile(recordPath, 'utf8'));
  if (record?.kind !== 'lr-film-trash-batch' || !Array.isArray(record.moves)) {
    console.error('這不是 LR film 的搬移紀錄');
    return 2;
  }
  const moves = record.moves.filter((move) => move.to.startsWith(path.resolve(folder) + path.sep));
  console.log(`批次 ${record.batchId}：要把 ${moves.length} 個檔案搬回原位（原位置已有檔案的會跳過，不覆蓋）。`);
  const rl = prompter();
  try {
    if (await rl.ask('請輸入 yes 開始搬回：') !== 'yes') {
      console.log('已取消。');
      return 1;
    }
  } finally {
    rl.close();
  }
  let restored = 0;
  for (const move of moves) {
    try {
      try {
        await lstat(move.from);
        throw new Error('原位置已有檔案，不覆蓋');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      const info = await lstat(move.to);
      if (!info.isFile() || info.size !== move.size) throw new Error('待刪資料夾裡的檔案不見了或大小不同');
      await mkdir(path.dirname(move.from), { recursive: true });
      await rename(move.to, move.from);
      restored += 1;
    } catch (error) {
      console.log(`  跳過 ${move.from}：${error.message}`);
    }
  }
  console.log(`完成：搬回 ${restored}／${moves.length} 個檔案。LR film 下次掃描會重新看到它們（隔離狀態仍在，可在「查看已刪除」裡復原）。`);
  return 0;
}

async function main(argv) {
  if (!stdin.isTTY || !stdout.isTTY) {
    console.error('這支腳本只能在終端機裡手動執行（需要你親自輸入確認）。');
    return 2;
  }
  let max = DEFAULT_MAX;
  const args = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--max') max = Math.min(HARD_MAX, Math.max(1, Number.parseInt(argv[++index] ?? '', 10) || DEFAULT_MAX));
    else args.push(argv[index]);
  }
  if (args[0] === '--restore' && args[1]) return restoreBatch(args[1]);
  if (args.length === 1 && !args[0].startsWith('--')) return moveRejected(args[0], max);
  console.log('用法：\n  node scripts/trash-rejected.js <待刪清單.json> [--max 張數]\n  node scripts/trash-rejected.js --restore <批次資料夾>');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
