// Shared by the service worker and Node tests. Foreground requests promote
// matching queued work instead of starting a second download.
export function createPreviewQueue(limit = 2) {
  const pending = [];
  const jobs = new Map();
  let active = 0;
  function pump() {
    while (active < limit && pending.length) {
      const job = pending.shift();
      active++;
      Promise.resolve().then(job.work).then(job.resolve, job.reject).finally(() => {
        jobs.delete(job.key);
        active--;
        pump();
      });
    }
  }
  return (key, work, background = false) => {
    const existing = jobs.get(key);
    if (existing) {
      const index = pending.indexOf(existing);
      if (!background && index >= 0) {
        pending.splice(index, 1);
        pending.unshift(existing);
      }
      return existing.promise;
    }
    const job = { key, work };
    job.promise = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
    jobs.set(key, job);
    if (background) pending.push(job);
    else pending.unshift(job);
    pump();
    return job.promise;
  };
}
