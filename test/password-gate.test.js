import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createSessionToken, FailureLimiter, loginPage, PasswordStore, readCookie,
  sessionCookie, validatePassword, verifyPassword, verifySessionToken,
} from '../src/password-gate.js';

test('stores only a scrypt hash and verifies the password', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-password-'));
  const store = new PasswordStore(root);
  assert.equal(await store.load(), null);
  const record = await store.set('暗房 secret');
  const raw = await readFile(store.file, 'utf8');
  assert.ok(!raw.includes('暗房 secret'));
  assert.equal((await stat(store.file)).mode & 0o777, 0o600);
  assert.equal(await verifyPassword('暗房 secret', record), true);
  assert.equal(await verifyPassword('wrong', record), false);
  assert.deepEqual(await new PasswordStore(root).load(), record);
  await store.reset();
  assert.equal(await new PasswordStore(root).load(), null);
});

test('session tokens expire and die when the password changes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lr-film-session-'));
  const store = new PasswordStore(root);
  const first = await store.set('first-pass');
  const token = createSessionToken(first, 1_700_000_000_000, 60_000);
  assert.equal(verifySessionToken(token, first, 1_700_000_000_001), true);
  assert.equal(verifySessionToken(token, first, 1_700_000_060_001), false);
  assert.equal(verifySessionToken(`${token}x`, first, 1_700_000_000_001), false);
  assert.equal(verifySessionToken(token.replace(/^\d+/u, '9999999999999'), first, 1_700_000_000_001), false);
  const second = await store.set('second-pass');
  assert.equal(verifySessionToken(token, second, 1_700_000_000_001), false);
  assert.equal(verifySessionToken(null, second), false);
});

test('cookie helpers, validation, limiter and lock page', () => {
  assert.equal(readCookie('a=1; lrfilm_session=abc.def; b=2', 'lrfilm_session'), 'abc.def');
  assert.equal(readCookie('', 'lrfilm_session'), null);
  assert.match(sessionCookie('t'), /HttpOnly; Secure; SameSite=Lax; Max-Age=2592000$/u);
  assert.equal(validatePassword('12345'), '密碼至少 6 個字元');
  assert.equal(validatePassword('123456'), null);

  const limiter = new FailureLimiter({ freeAttempts: 2, baseMs: 1000, maxMs: 5000 });
  limiter.fail(0);
  assert.equal(limiter.retryAfterMs(0), 0);
  limiter.fail(0);
  assert.equal(limiter.retryAfterMs(0), 1000);
  limiter.fail(0);
  assert.equal(limiter.retryAfterMs(0), 2000);
  for (let i = 0; i < 5; i += 1) limiter.fail(0);
  assert.equal(limiter.retryAfterMs(0), 5000);
  limiter.succeed();
  assert.equal(limiter.retryAfterMs(0), 0);

  const page = loginPage({ message: '<b>x</b>' });
  assert.ok(!page.includes('<script'));
  assert.ok(page.includes('&lt;b&gt;x&lt;/b&gt;'));
  assert.ok(loginPage({ setup: true }).includes('name="confirm"'));
});
