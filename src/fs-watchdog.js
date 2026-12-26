import { opendir } from 'node:fs/promises';

// A filesystem call that hangs (an unresponsive USB disk, an SMB mount, or a
// macOS privacy prompt nobody has answered) holds one of libuv's worker
// threads until it returns. These helpers stop requests from waiting on such a
// call and keep the health endpoint answering, so one stuck volume no longer
// looks like the whole site being down.

export class FsTimeoutError extends Error {
  constructor(label, ms) {
    super(`${label} 沒有回應（超過 ${Math.round(ms / 100) / 10} 秒）`);
    this.name = 'FsTimeoutError';
    this.code = 'ETIMEDOUT_FS';
  }
}

/** Resolves like `promise`, or rejects with FsTimeoutError after `ms`. The call itself keeps running. */
export function withTimeout(promise, ms, label = '磁碟') {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new FsTimeoutError(label, ms)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Probes a set of directories with opendir at most once at a time each, and
 * remembers the last result. A probe that is still pending is reported as
 * stuck instead of starting another one (which would take another thread).
 */
export class VolumeProbe {
  constructor(volumes, {
    timeoutMs = 2500, slowMs = 800, open = opendir, now = () => Date.now(),
  } = {}) {
    this.volumes = volumes.filter((volume) => volume.path);
    this.timeoutMs = timeoutMs;
    this.slowMs = slowMs;
    this.open = open;
    this.now = now;
    this.pending = new Map();
    this.results = new Map();
  }

  async probe(volume) {
    if (this.pending.has(volume.name)) {
      const since = this.pending.get(volume.name);
      const result = { name: volume.name, state: 'stuck', ms: this.now() - since, checkedAt: new Date(this.now()).toISOString() };
      this.results.set(volume.name, result);
      return result;
    }
    const started = this.now();
    this.pending.set(volume.name, started);
    const attempt = (async () => {
      const directory = await this.open(volume.path);
      await directory.close().catch(() => {});
    })();
    // Clear the pending mark only when the call really returns, and record a
    // late recovery at once instead of waiting for the next round.
    attempt.then(
      () => {
        if (this.results.get(volume.name)?.state === 'stuck') {
          this.results.set(volume.name, { name: volume.name, state: 'slow', ms: this.now() - started, checkedAt: new Date(this.now()).toISOString() });
        }
      },
      () => {},
    ).finally(() => this.pending.delete(volume.name));
    let result;
    try {
      await withTimeout(attempt, this.timeoutMs, volume.name);
      const ms = this.now() - started;
      result = { name: volume.name, state: ms > this.slowMs ? 'slow' : 'ok', ms };
    } catch (error) {
      result = error instanceof FsTimeoutError
        ? { name: volume.name, state: 'stuck', ms: this.now() - started }
        : { name: volume.name, state: 'error', ms: this.now() - started, error: error?.code ?? error?.message ?? 'error' };
    }
    result.checkedAt = new Date(this.now()).toISOString();
    this.results.set(volume.name, result);
    return result;
  }

  probeAll() {
    return Promise.all(this.volumes.map((volume) => this.probe(volume)));
  }

  /** Last known state of every volume (never touches the disk). */
  snapshot() {
    return this.volumes.map((volume) => this.results.get(volume.name) ?? { name: volume.name, state: 'unknown' });
  }
}
