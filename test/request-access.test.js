import assert from 'node:assert/strict';
import test from 'node:test';
import { authorizeRequest, normalizeHostname } from '../src/request-access.js';

const tailscaleConfig = {
  tailscaleHostname: 'lr-film.example.ts.net',
  tailscaleAllowedLogins: ['owner@example.com'],
};

test('normalizes hostnames with ports and mixed case', () => {
  assert.equal(normalizeHostname('LR-Film.Example.TS.NET:443'), 'lr-film.example.ts.net');
  assert.equal(normalizeHostname('127.0.0.1:4173'), '127.0.0.1');
  assert.equal(normalizeHostname(''), '');
});

test('allows direct localhost requests without trusting identity headers', () => {
  assert.deepEqual(authorizeRequest({ headers: { host: '127.0.0.1:4173' } }, tailscaleConfig), {
    allowed: true,
    mode: 'local',
    authenticated: false,
  });
});

test('requires identity for the configured Tailscale hostname', () => {
  const result = authorizeRequest({ headers: { host: 'lr-film.example.ts.net' } }, tailscaleConfig);
  assert.equal(result.allowed, false);
  assert.equal(result.statusCode, 401);
});

test('rejects a Tailscale login outside the allowlist', () => {
  const result = authorizeRequest({
    headers: {
      host: 'lr-film.example.ts.net',
      'tailscale-user-login': 'someone-else@example.com',
    },
  }, tailscaleConfig);
  assert.equal(result.allowed, false);
  assert.equal(result.statusCode, 403);
});

test('allows an allowlisted Tailscale login case-insensitively', () => {
  const result = authorizeRequest({
    headers: {
      host: 'lr-film.example.ts.net:443',
      'tailscale-user-login': 'OWNER@example.com',
      'tailscale-user-name': 'Owner',
    },
  }, tailscaleConfig);
  assert.deepEqual(result, {
    allowed: true,
    mode: 'tailscale-serve',
    authenticated: true,
    login: 'OWNER@example.com',
    displayName: 'Owner',
  });
});

test('allows any identified tailnet user when no login allowlist is configured', () => {
  const result = authorizeRequest({
    headers: {
      host: 'lr-film.example.ts.net',
      'tailscale-user-login': 'member@example.com',
    },
  }, { tailscaleHostname: 'lr-film.example.ts.net' });
  assert.equal(result.allowed, true);
  assert.equal(result.mode, 'tailscale-serve');
});
