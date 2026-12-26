// Lightroom-style folder hierarchy built from the flat per-folder catalog
// counts. Parent folders that hold no media directly still appear as nodes.
const COUNT_FIELDS = ['count', 'editable', 'edited', 'unedited'];

export function buildFolderTree(records) {
  const root = { path: '', name: '', depth: -1, children: [], direct: zeroCounts(), total: zeroCounts(), namingInvalid: false };
  const nodes = new Map([['', root]]);
  const ensure = (folderPath) => {
    if (nodes.has(folderPath)) return nodes.get(folderPath);
    const separator = folderPath.lastIndexOf('/');
    const parent = ensure(separator < 0 ? '' : folderPath.slice(0, separator));
    const node = {
      path: folderPath,
      name: folderPath.slice(separator + 1),
      depth: parent.depth + 1,
      children: [],
      direct: zeroCounts(),
      total: zeroCounts(),
      namingInvalid: false,
    };
    parent.children.push(node);
    nodes.set(folderPath, node);
    return node;
  };
  for (const record of records) {
    const node = ensure(record.folder ?? '');
    for (const field of COUNT_FIELDS) node.direct[field] += Number(record[field] ?? 0);
    if (record.namingStatus === 'invalid') node.namingInvalid = true;
  }
  const finish = (node) => {
    node.children.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    node.total = { ...node.direct };
    for (const child of node.children) {
      finish(child);
      for (const field of COUNT_FIELDS) node.total[field] += child.total[field];
    }
  };
  finish(root);
  return { root, nodes };
}

function zeroCounts() {
  return { count: 0, editable: 0, edited: 0, unedited: 0 };
}

export function ancestorsOf(folderPath) {
  const parts = String(folderPath).split('/').filter(Boolean);
  return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/'));
}

// Rows in display order, skipping descendants of collapsed folders.
export function visibleFolderRows(tree, expanded) {
  const rows = [];
  const walk = (node) => {
    for (const child of node.children) {
      rows.push(child);
      if (child.children.length > 0 && expanded.has(child.path)) walk(child);
    }
  };
  walk(tree.root);
  return rows;
}

export function countsFor(node, includeSubfolders) {
  return includeSubfolders ? node.total : node.direct;
}
