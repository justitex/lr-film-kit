import assert from 'node:assert/strict';
import { mkdtemp, rename } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { libraryStatus, messageFor } from '../src/library-status.js';

test('reports a directory online only while it can be opened', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-status-'));
  assert.deepEqual(await libraryStatus(root), {
    online: true,
    name: path.basename(root),
  });

  await rename(root, `${root}-offline`);
  assert.deepEqual(await libraryStatus(root), {
    online: false,
    name: path.basename(root),
    error: '相片來源目前離線或尚未掛載',
  });
});

test('normalizes disconnected network-volume errors', () => {
  assert.equal(messageFor({ code: 'ENOTCONN' }), '相片來源目前離線或尚未掛載');
  assert.equal(messageFor({ code: 'EPERM' }), 'macOS 尚未允許此服務讀取 NAS 網路卷宗');
});
