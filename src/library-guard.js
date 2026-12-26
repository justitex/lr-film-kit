// The photo library is read-only to LR film: no API deletes, moves, renames or
// rewrites an original. The only files LR film ever removes are its own caches,
// work files and expired exports, so none of its writable folders may overlap a
// photo source; otherwise pruning a cache could reach real photos. Checked once
// at startup, before anything is written.

import { realpathSync } from 'node:fs';
import path from 'node:path';

function resolved(target) {
  try {
    return realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

function overlaps(a, b) {
  const relative = path.relative(a, b);
  const inside = (rel) => rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  return inside(relative) || inside(path.relative(b, a));
}

/** Throws when a writable LR film folder is inside, equal to, or contains a photo source. */
export function assertWritableFoldersOutsideLibraries(config) {
  const libraries = [
    { name: 'LR_FILM_LIBRARY_ROOT', path: config.libraryRoot },
    ...(config.extraSources ?? []).map((source) => ({ name: `LR_FILM_EXTRA_SOURCES（${source.label}）`, path: source.path })),
  ];
  const writable = [
    ['LR_FILM_DATA_ROOT', config.dataRoot],
    ['LR_FILM_CACHE_ROOT', config.cacheRoot],
    ['LR_FILM_OUTPUT_ROOT', config.outputRoot],
    ['LR_FILM_BACKUP_ROOT', config.backupRoot],
    ['LR_FILM_STYLE_INBOX', config.styleInboxRoot],
  ].filter(([, folder]) => folder);
  for (const library of libraries) {
    for (const [name, folder] of writable) {
      if (overlaps(resolved(library.path), resolved(folder))) {
        throw new Error(`${name}（${folder}）和照片來源 ${library.name}（${library.path}）重疊。`
          + 'LR film 會清理自己的快取與暫存，為了不碰到原始照片，這些資料夾必須放在照片資料夾之外。');
      }
    }
  }
}
