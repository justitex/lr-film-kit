import path from 'node:path';

export function isInside(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

export function resolveInside(root, relativePath) {
  if (typeof relativePath !== 'string' || path.isAbsolute(relativePath)) {
    throw new Error('Only relative paths are accepted');
  }

  const candidate = path.resolve(root, relativePath);
  if (!isInside(root, candidate)) {
    throw new Error('Path escapes the configured library root');
  }
  return candidate;
}
