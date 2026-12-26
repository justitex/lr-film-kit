#!/usr/bin/env node
import process from 'node:process';
import {
  appDataBackupDue, createAppDataBackup, restoreAppDataBackup, runScheduledAppDataBackup, runScheduledFileBackup,
  verifyAppDataBackup,
} from '../src/appdata-backup.js';

function usage() {
  return `Usage:
  node scripts/appdata-backup.js create <data-root> <new-backup-directory>
  node scripts/appdata-backup.js verify <backup-directory>
  node scripts/appdata-backup.js restore <backup-directory> <new-target-directory>
  node scripts/appdata-backup.js scheduled <data-root> <backup-root>
  node scripts/appdata-backup.js files <backup-root> <path>...
  node scripts/appdata-backup.js due <data-root> <hours>   (exit 0 = due, 3 = not due)`;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'create' && args.length === 2) {
    const result = await createAppDataBackup(args[0], args[1]);
    process.stdout.write(`Created and verified ${result.backupRoot}: ${result.manifest.files.length} databases\n`);
    return;
  }
  if (command === 'verify' && args.length === 1) {
    const result = await verifyAppDataBackup(args[0]);
    process.stdout.write(`Verified ${result.backupRoot}: ${result.manifest.files.length} databases\n`);
    return;
  }
  if (command === 'restore' && args.length === 2) {
    const result = await restoreAppDataBackup(args[0], args[1]);
    process.stdout.write(`Restored and verified ${result.target}: ${result.manifest.files.length} databases\n`);
    return;
  }
  if (command === 'scheduled' && args.length === 2) {
    const result = await runScheduledAppDataBackup(args[0], args[1]);
    process.stdout.write(`Scheduled backup verified ${result.backupRoot}: ${result.manifest.files.length} databases\n`);
    if (result.pruned.length) process.stdout.write(`Pruned ${result.pruned.length} backups older than 30 days: ${result.pruned.join(', ')}\n`);
    return;
  }
  if (command === 'due' && args.length === 2) {
    const hours = Number(args[1]);
    if (!Number.isFinite(hours) || hours <= 0) throw new TypeError(usage());
    if (!await appDataBackupDue(args[0], { minAgeHours: hours })) process.exitCode = 3;
    return;
  }
  if (command === 'files' && args.length >= 2) {
    const result = await runScheduledFileBackup(args.slice(1), args[0]);
    process.stdout.write(`Copied ${result.copied.join(', ')} to ${result.backupRoot}\n`);
    if (result.missing.length) process.stderr.write(`Skipped missing: ${result.missing.join(', ')}\n`);
    if (result.pruned.length) process.stdout.write(`Pruned ${result.pruned.length} file backups older than 30 days: ${result.pruned.join(', ')}\n`);
    return;
  }
  throw new TypeError(usage());
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
