import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

// Password gate for the remote (Tailscale Serve) entry. The password is only
// stored as a scrypt hash; sessions are HMAC-signed cookies whose key mixes in
// that hash, so changing or resetting the password signs everyone out.

const scryptAsync = promisify(scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };
export const SESSION_COOKIE = 'lrfilm_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MIN_PASSWORD_LENGTH = 6;
export const MAX_PASSWORD_LENGTH = 256;

export async function hashPassword(password, salt = randomBytes(16)) {
  const key = await scryptAsync(String(password).normalize('NFC'), salt, SCRYPT.keylen,
    { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 });
  return {
    algorithm: 'scrypt', ...SCRYPT,
    salt: salt.toString('base64'),
    hash: key.toString('base64'),
    sessionSecret: randomBytes(32).toString('base64'),
    updatedAt: new Date().toISOString(),
  };
}

export async function verifyPassword(password, record) {
  if (!record?.hash || !record?.salt) return false;
  const expected = Buffer.from(record.hash, 'base64');
  const key = await scryptAsync(String(password).normalize('NFC'), Buffer.from(record.salt, 'base64'), expected.length,
    { N: record.N, r: record.r, p: record.p, maxmem: 64 * 1024 * 1024 });
  return timingSafeEqual(key, expected);
}

function signature(record, expires) {
  return createHmac('sha256', Buffer.from(record.sessionSecret, 'base64'))
    .update(`${expires}.${record.hash}`)
    .digest('base64url');
}

export function createSessionToken(record, now = Date.now(), ttl = SESSION_TTL_MS) {
  const expires = now + ttl;
  return `${expires}.${signature(record, expires)}`;
}

export function verifySessionToken(token, record, now = Date.now()) {
  if (!record?.sessionSecret || typeof token !== 'string') return false;
  const match = token.match(/^(\d{10,16})\.([A-Za-z0-9_-]{20,})$/u);
  if (!match) return false;
  const expires = Number(match[1]);
  if (!Number.isSafeInteger(expires) || expires <= now) return false;
  const expected = Buffer.from(signature(record, expires));
  const given = Buffer.from(match[2]);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export function readCookie(header, name) {
  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

export function sessionCookie(token, { maxAgeSeconds = SESSION_TTL_MS / 1000 } = {}) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.round(maxAgeSeconds)}`;
}

export function validatePassword(password) {
  const value = String(password ?? '');
  if (value.length < MIN_PASSWORD_LENGTH) return `密碼至少 ${MIN_PASSWORD_LENGTH} 個字元`;
  if (value.length > MAX_PASSWORD_LENGTH) return '密碼太長';
  return null;
}

export class PasswordStore {
  constructor(dataRoot) {
    this.file = path.join(dataRoot, 'access-password.json');
    this.record = undefined;
  }

  async load() {
    if (this.record !== undefined) return this.record;
    try {
      const value = JSON.parse(await readFile(this.file, 'utf8'));
      this.record = value?.hash && value?.salt && value?.sessionSecret ? value : null;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.record = null;
    }
    return this.record;
  }

  async set(password) {
    const record = await hashPassword(password);
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.file);
    this.record = record;
    return record;
  }

  async reset() {
    await rm(this.file, { force: true });
    this.record = null;
  }
}

// Consecutive failures earn an exponential wait (30 s doubling, max 15 min).
export class FailureLimiter {
  constructor({ freeAttempts = 5, baseMs = 30_000, maxMs = 15 * 60_000 } = {}) {
    Object.assign(this, { freeAttempts, baseMs, maxMs, failures: 0, lockedUntil: 0 });
  }

  retryAfterMs(now = Date.now()) {
    return Math.max(0, this.lockedUntil - now);
  }

  fail(now = Date.now()) {
    this.failures += 1;
    const over = this.failures - this.freeAttempts;
    if (over >= 0) this.lockedUntil = now + Math.min(this.maxMs, this.baseMs * 2 ** over);
  }

  succeed() {
    this.failures = 0;
    this.lockedUntil = 0;
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/gu, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

// No script: the page is a plain form so it works under the strict CSP.
export function loginPage({ setup = false, message = '' } = {}) {
  const fields = setup
    ? `<input name="password" type="password" autocomplete="new-password" placeholder="設定密碼（至少 ${MIN_PASSWORD_LENGTH} 字元）" required minlength="${MIN_PASSWORD_LENGTH}" autofocus>
      <input name="confirm" type="password" autocomplete="new-password" placeholder="再輸入一次" required minlength="${MIN_PASSWORD_LENGTH}">`
    : '<input name="password" type="password" autocomplete="current-password" placeholder="密碼" required autofocus>';
  return `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#000000">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black">
<title>LR film</title>
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/icons/favicon-64.png" sizes="64x64">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<link rel="stylesheet" href="/login.css?v=1">
</head>
<body>
<main>
  <h1>LR film</h1>
  <form method="post" action="/login">
    ${setup ? '<input type="hidden" name="mode" value="setup">' : ''}
    ${fields}
    <button type="submit">${setup ? '設定並進入' : '進入'}</button>
    ${message ? `<p class="message" role="alert">${escapeHtml(message)}</p>` : ''}
  </form>
</main>
</body>
</html>
`;
}
