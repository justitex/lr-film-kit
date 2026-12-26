import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { isInside, resolveInside } from '../src/path-policy.js';

test('allows files under the configured root', () => {
  const root = path.resolve('/tmp/library');
  assert.equal(resolveInside(root, '2026/photo.ARW'), path.join(root, '2026/photo.ARW'));
  assert.equal(isInside(root, path.join(root, 'album')), true);
});

test('rejects absolute paths and traversal', () => {
  const root = path.resolve('/tmp/library');
  assert.throws(() => resolveInside(root, '/etc/passwd'));
  assert.throws(() => resolveInside(root, '../outside.ARW'));
  assert.equal(isInside(root, '/tmp/library-other/photo.ARW'), false);
});
