#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { baselineFromHealth, fetchHealth, waitForRecovery, writeNewJson } from '../src/startup-recovery.js';

function usage() {
  return `Usage:
  node scripts/startup-recovery.js baseline <new-baseline.json> [--url http://127.0.0.1:4173]
  node scripts/startup-recovery.js check <baseline.json> <new-report.json> [--url ...] [--timeout-minutes 30]`;
}

function option(args, name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const [value] = args.splice(index, 2).slice(1);
  if (value === undefined) throw new TypeError(usage());
  return value;
}

async function main() {
  const args = process.argv.slice(2);
  const url = option(args, '--url', 'http://127.0.0.1:4173');
  const timeoutMinutes = Number(option(args, '--timeout-minutes', '30'));
  const [command, ...paths] = args;
  if (command === 'baseline' && paths.length === 1) {
    const baseline = baselineFromHealth(await fetchHealth(url));
    await writeNewJson(paths[0], baseline);
    process.stdout.write(`Baseline saved: ${baseline.count} catalog entries\n`);
    return;
  }
  if (command === 'check' && paths.length === 2 && timeoutMinutes > 0) {
    const baseline = JSON.parse(await readFile(paths[0], 'utf8'));
    const report = await waitForRecovery(baseline, { url, timeoutMs: timeoutMinutes * 60_000 });
    await writeNewJson(paths[1], report);
    process.stdout.write(report.passed
      ? `PASS: settled at ${report.timeline.settled} with ${report.observed.finalCount} entries\n`
      : `FAIL: ${report.problems.join('; ')}\n`);
    process.exitCode = report.passed ? 0 : 2;
    return;
  }
  throw new TypeError(usage());
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
