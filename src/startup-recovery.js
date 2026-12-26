import { writeFile } from 'node:fs/promises';

// Health fields that must match before and after a Mac reboot / NAS delayed
// mount. Paths are never recorded so the files can be shared for debugging.
export function baselineFromHealth(health, { now = new Date() } = {}) {
  const problems = settledProblems(health);
  if (problems.length > 0) throw new Error(`Service is not in a settled state: ${problems.join('; ')}`);
  return {
    format: 'lr-film-startup-baseline-v1',
    savedAt: now.toISOString(),
    count: health.scan.count,
    metadataIndexed: health.scan.metadataIndexed,
    lastScan: health.scan.lastScan,
  };
}

function settledProblems(health) {
  const problems = [];
  if (!health) return ['service unreachable'];
  if (!health.online) problems.push(`source offline${health.error ? ` (${health.error})` : ''}`);
  if (health.scan?.running) problems.push('scan running');
  if (!health.scan?.complete) problems.push('scan incomplete');
  if (health.scan?.error) problems.push(`scan error: ${health.scan.error}`);
  if (health.scan?.removalHold) problems.push('index removal is held for confirmation');
  if (health.scan?.metadataPending > 0) problems.push(`${health.scan.metadataPending} metadata pending`);
  return problems;
}

// Samples are `{ at: ISO string, health: object | null }` in chronological order.
export function evaluateRecovery(baseline, samples) {
  if (baseline?.format !== 'lr-film-startup-baseline-v1') throw new TypeError('Unsupported startup baseline');
  const firstAt = (predicate) => samples.find((sample) => sample.health && predicate(sample.health))?.at ?? null;
  const last = samples.at(-1)?.health ?? null;
  const offlineSeen = samples.some((sample) => sample.health && !sample.health.online);
  const shrinkSeen = samples.some((sample) => sample.health && sample.health.scan?.count < baseline.count);
  const problems = settledProblems(last);
  if (last && last.scan?.count !== baseline.count) {
    problems.push(`catalog count ${last.scan?.count} differs from baseline ${baseline.count}`);
  }
  if (shrinkSeen) problems.push('catalog count dropped below baseline while recovering');
  return {
    format: 'lr-film-startup-report-v1',
    passed: problems.length === 0,
    problems,
    baseline: { count: baseline.count, savedAt: baseline.savedAt },
    timeline: {
      firstSample: samples[0]?.at ?? null,
      serviceReachable: firstAt(() => true),
      sourceOnline: firstAt((health) => health.online),
      settled: firstAt((health) => settledProblems(health).length === 0 && health.scan.count === baseline.count),
      lastSample: samples.at(-1)?.at ?? null,
    },
    observed: {
      samples: samples.length,
      unreachableSamples: samples.filter((sample) => !sample.health).length,
      offlineSeen,
      removalHoldSeen: samples.some((sample) => sample.health?.scan?.removalHold),
      finalCount: last?.scan?.count ?? null,
      finalScanError: last?.scan?.error ?? null,
    },
  };
}

export async function fetchHealth(url, { fetchImpl = fetch, timeoutMs = 5000 } = {}) {
  try {
    const response = await fetchImpl(new URL('/api/health', url), { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

export async function waitForRecovery(baseline, {
  url, timeoutMs, intervalMs = 5000, fetchImpl = fetch, now = () => new Date(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const samples = [];
  const deadline = now().getTime() + timeoutMs;
  for (;;) {
    samples.push({ at: now().toISOString(), health: await fetchHealth(url, { fetchImpl }) });
    const report = evaluateRecovery(baseline, samples);
    if (report.passed || now().getTime() >= deadline) return report;
    await sleep(intervalMs);
  }
}

export async function writeNewJson(file, value) {
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
}
