// 待刪清單: the quarantined rejects as a JSON list for scripts/trash-rejected.js.
// LR film itself never touches originals; the list only names them, with the
// size and modification time seen now, so the script can refuse any file that
// changed (or was swapped) after the list was made.

import { lstat } from 'node:fs/promises';
import path from 'node:path';

export const TRASH_LIST_KIND = 'lr-film-trash-list';
export const TRASH_LIST_VERSION = 1;

/**
 * reviews: markers.listRejectReviews('quarantined')
 * resolve(mediaId) → { item, path } | null   (catalog lookup + source path)
 * roots: [{ name, path }] every photo source, so the script can check containment
 */
export async function buildTrashList({ reviews, resolve, roots, scope = 'eligible', appName = 'LR film', now = new Date(), statFile = lstat }) {
  if (!['eligible', 'all'].includes(scope)) throw new TypeError('scope must be eligible or all');
  const items = [];
  const skipped = [];
  for (const review of reviews) {
    if (review.status !== 'quarantined') continue;
    const eligible = Boolean(review.deleteEligibleAt) && Date.parse(review.deleteEligibleAt) <= now.getTime();
    if (scope === 'eligible' && !eligible) continue;
    const found = resolve(review.mediaId);
    if (!found) {
      skipped.push({ mediaId: review.mediaId, reason: '索引中找不到這張照片' });
      continue;
    }
    let info;
    try {
      info = await statFile(found.path);
    } catch (error) {
      skipped.push({ mediaId: review.mediaId, reason: error.code === 'ENOENT' ? '檔案已不存在' : `無法讀取（${error.code ?? error.message}）` });
      continue;
    }
    if (!info.isFile()) {
      skipped.push({ mediaId: review.mediaId, reason: '不是一般檔案' });
      continue;
    }
    items.push({
      mediaId: review.mediaId,
      path: found.path,
      relativePath: found.item.relativePath,
      size: info.size,
      mtimeMs: Math.trunc(info.mtimeMs),
      quarantinedAt: review.quarantinedAt,
      deleteEligibleAt: review.deleteEligibleAt,
      eligible,
    });
  }
  return {
    kind: TRASH_LIST_KIND,
    version: TRASH_LIST_VERSION,
    createdAt: now.toISOString(),
    appName,
    scope,
    roots: roots.map((root) => ({ name: root.name, path: path.resolve(root.path) })),
    count: items.length,
    totalBytes: items.reduce((sum, item) => sum + item.size, 0),
    items,
    skipped,
  };
}
