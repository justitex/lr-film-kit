import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PrecisePreviewRenderer } from '../src/precise-preview.js';

// Stands in for rawtherapee-cli: logs which RAW it was asked to render, takes
// RENDER_SECONDS, then writes a minimal JPEG to the `-o` path.
// 2 s, so a cancelled run (~1 render) and an uncancelled one (>= 2 renders)
// stay far apart even when a busy machine delays process start-up.
const RENDER_SECONDS = 2;

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-look-cancel-'));
  const log = path.join(root, 'renders.log');
  const executable = path.join(root, 'fake-rt.sh');
  await writeFile(executable, `#!/bin/sh
out=""; src=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift ;; -c) src="$2"; shift ;; esac
  shift
done
echo "$(basename "$src")" >> "${log}"
sleep ${RENDER_SECONDS}
printf '\\377\\330\\377\\331' > "$out"
`);
  await chmod(executable, 0o755);
  const catalog = { sourcePath: (item) => path.join(root, `${item.id}.ARW`), state: {} };
  for (const id of ['a', 'b', 'c']) await writeFile(catalog.sourcePath({ id }), 'raw');
  const renderer = new PrecisePreviewRenderer({
    projectRoot: root, dataRoot: path.join(root, 'data'), executable,
  });
  const render = (id, signal) => renderer.renderLookBase(
    catalog, { id, raw: `${id}.ARW` }, { Model: 'ILCE-7CR' }, { signal },
  );
  const rendered = async () => (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
  return { root, render, rendered };
}

test('look-base renders nobody waits for are skipped or killed', async () => {
  const { root, render, rendered } = await fixture();
  try {
    const running = new AbortController();
    const queued = new AbortController();
    const started = Date.now();
    const a = render('a', running.signal);
    const b = render('b', queued.signal);
    const c = render('c');
    for (const pending of [a, b]) pending.catch(() => {});
    queued.abort();
    await new Promise((resolve) => { setTimeout(resolve, 150); });
    running.abort();
    await assert.rejects(a);
    await assert.rejects(b);
    assert.match(await c, /c-v1\.jpg$/u);
    // Without cancellation c would wait behind at least two full renders.
    assert.ok(Date.now() - started < RENDER_SECONDS * 1000 * 1.75, 'c was not stuck behind stale renders');
    const log = await rendered();
    assert.ok(!log.includes('b.ARW'), 'queued render with no waiters never started');
    assert.ok(log.includes('c.ARW'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a shared look-base render survives while another requester still waits', async () => {
  const { root, render, rendered } = await fixture();
  try {
    const leaving = new AbortController();
    const first = render('a', leaving.signal);
    const second = render('a');
    first.catch(() => {});
    leaving.abort();
    await assert.rejects(first);
    assert.match(await second, /a-v1\.jpg$/u);
    assert.deepEqual(await rendered(), ['a.ARW']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
