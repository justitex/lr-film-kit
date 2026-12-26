import { opendir } from 'node:fs/promises';
import path from 'node:path';
import { FsTimeoutError, withTimeout } from './fs-watchdog.js';

export function messageFor(error) {
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return 'macOS 尚未允許此服務讀取 NAS 網路卷宗';
  if (error?.code === 'ENOENT' || error?.code === 'ENOTCONN') return '相片來源目前離線或尚未掛載';
  if (error?.code === 'ETIMEDOUT_FS') return `${error.message}（磁碟或網路卷宗卡住，或 macOS 正在等待權限確認）`;
  return error instanceof Error ? error.message : '未知錯誤';
}

const LIBRARY_PROBE_TIMEOUT_MS = 2500;
const pendingProbes = new Map();

export async function libraryStatus(libraryRoot, { timeoutMs = LIBRARY_PROBE_TIMEOUT_MS, open = opendir } = {}) {
  const name = path.basename(libraryRoot) || 'Library';
  let pending = pendingProbes.get(libraryRoot);
  if (!pending) {
    const attempt = (async () => {
      // SMB mounts can allow stat/access while denying directory enumeration.
      // Opening the directory mirrors the first real operation performed by a scan.
      const directory = await open(libraryRoot);
      await directory.close().catch(() => {});
    })();
    pending = { attempt, started: Date.now() };
    pendingProbes.set(libraryRoot, pending);
    attempt.catch(() => {}).finally(() => pendingProbes.delete(libraryRoot));
  }
  // Concurrent callers share one probe; a probe already older than the
  // timeout is stuck, so report that at once instead of opening another.
  const remaining = Math.max(0, timeoutMs - (Date.now() - pending.started));
  try {
    if (remaining === 0) throw new FsTimeoutError('相片來源', timeoutMs);
    await withTimeout(pending.attempt, remaining, '相片來源');
    return { online: true, name };
  } catch (error) {
    return { online: false, name, error: messageFor(error) };
  }
}
