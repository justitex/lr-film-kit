import assert from 'node:assert/strict';
import test from 'node:test';
import { ancestorsOf, buildFolderTree, countsFor, visibleFolderRows } from '../public/folder-tree.js';

const records = [
  { folder: '20260721', count: 5, editable: 5, edited: 1, unedited: 4 },
  { folder: '20260721/C2/直幅', count: 2, editable: 2, edited: 0, unedited: 2 },
  { folder: '20260721/CR', count: 3, editable: 3, edited: 3, unedited: 0, namingStatus: 'invalid' },
  { folder: '20260831/CR/DCIM/10060831', count: 7, editable: 7, edited: 0, unedited: 7 },
  { folder: '20260831/C2/DCIM/10060831', count: 1, editable: 0, edited: 0, unedited: 0 },
];

test('builds a hierarchy with implicit parents and rolled-up counts', () => {
  const tree = buildFolderTree(records);
  assert.deepEqual(tree.root.children.map((node) => node.name), ['20260721', '20260831']);
  const july = tree.nodes.get('20260721');
  assert.deepEqual(july.children.map((node) => node.name), ['C2', 'CR']);
  assert.equal(countsFor(july, false).count, 5);
  assert.deepEqual(countsFor(july, true), { count: 10, editable: 10, edited: 4, unedited: 6 });
  const implicit = tree.nodes.get('20260831/CR/DCIM');
  assert.equal(implicit.direct.count, 0);
  assert.equal(implicit.total.count, 7);
  assert.equal(implicit.depth, 2);
  assert.equal(tree.nodes.get('20260721/CR').namingInvalid, true);
  assert.equal(tree.root.total.count, 18);
});

test('lists only expanded branches in display order', () => {
  const tree = buildFolderTree(records);
  assert.deepEqual(visibleFolderRows(tree, new Set()).map((node) => node.path), ['20260721', '20260831']);
  assert.deepEqual(
    visibleFolderRows(tree, new Set(['20260721', '20260721/C2'])).map((node) => node.path),
    ['20260721', '20260721/C2', '20260721/C2/直幅', '20260721/CR', '20260831'],
  );
  assert.deepEqual(ancestorsOf('20260831/CR/DCIM/10060831'), ['20260831', '20260831/CR', '20260831/CR/DCIM']);
  assert.deepEqual(ancestorsOf(''), []);
});
