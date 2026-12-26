function outputFileName(job) {
  const path = String(job?.outputRelativePath ?? job?.outputName ?? 'LR-Film-iPhone.jpg');
  return path.split(/[\\/]/u).pop() || 'LR-Film-iPhone.jpg';
}

export function downloadIphoneExport(url, { documentObject = globalThis.document } = {}) {
  const anchor = documentObject.createElement('a');
  anchor.href = url;
  anchor.download = '';
  anchor.hidden = true;
  documentObject.body.append(anchor);
  anchor.click();
  anchor.remove();
}

export async function shareIphoneExport(job, {
  fetchImpl = globalThis.fetch,
  navigatorObject = globalThis.navigator,
  FileClass = globalThis.File,
  fallback = () => {},
} = {}) {
  if (!job?.downloadUrl) throw new TypeError('完成的 JPEG 成品沒有下載網址');
  if (typeof navigatorObject?.share !== 'function' || typeof FileClass !== 'function') {
    fallback(job.downloadUrl);
    return 'download';
  }

  const response = await fetchImpl(job.downloadUrl, { headers: { Accept: 'image/jpeg' } });
  if (!response.ok) throw new Error(`讀取 JPEG 成品失敗（HTTP ${response.status}）`);
  const file = new FileClass([await response.blob()], outputFileName(job), { type: 'image/jpeg' });
  const shareData = { files: [file] };
  if (typeof navigatorObject.canShare === 'function' && !navigatorObject.canShare(shareData)) {
    fallback(job.downloadUrl);
    return 'download';
  }
  await navigatorObject.share(shareData);
  return 'shared';
}

// Batch progress: done = completed jobs; failed jobs stop the wait so the user
// can retry or share the rest; cleaned jobs need a fresh export.
export function summarizeIphoneBatch(jobs) {
  const counts = { total: jobs.length, completed: 0, pending: 0, failed: 0 };
  for (const job of jobs) {
    if (job.status === 'completed') counts.completed += 1;
    else if (job.status === 'queued' || job.status === 'running') counts.pending += 1;
    else counts.failed += 1;
  }
  return { ...counts, settled: counts.pending === 0 };
}

// Files must be fetched before the tap: iOS only opens the share sheet while
// the button press is still "active", so no awaits may happen in between.
export async function prepareIphoneShareFiles(jobs, {
  fetchImpl = globalThis.fetch,
  FileClass = globalThis.File,
} = {}) {
  const files = [];
  const used = new Set();
  for (const job of jobs) {
    if (job.status !== 'completed' || !job.downloadUrl) continue;
    const response = await fetchImpl(job.downloadUrl, { headers: { Accept: 'image/jpeg' } });
    if (!response.ok) throw new Error(`讀取「${outputFileName(job)}」失敗（HTTP ${response.status}）`);
    let name = outputFileName(job);
    for (let n = 2; used.has(name); n += 1) name = outputFileName(job).replace(/(\.jpe?g)?$/iu, `-${n}$1`);
    used.add(name);
    files.push(new FileClass([await response.blob()], name, { type: 'image/jpeg' }));
  }
  return files;
}

export function canShareIphoneFiles(files, navigatorObject = globalThis.navigator) {
  if (!files.length || typeof navigatorObject?.share !== 'function') return false;
  return typeof navigatorObject.canShare !== 'function' || navigatorObject.canShare({ files });
}

// Call synchronously from the click handler (after prepareIphoneShareFiles).
export function shareIphoneFiles(files, jobs, {
  navigatorObject = globalThis.navigator,
  fallback = () => {},
} = {}) {
  if (!canShareIphoneFiles(files, navigatorObject)) {
    for (const job of jobs) if (job.status === 'completed' && job.downloadUrl) fallback(job.downloadUrl);
    return Promise.resolve('download');
  }
  return navigatorObject.share({ files }).then(() => 'shared');
}

export { outputFileName };
