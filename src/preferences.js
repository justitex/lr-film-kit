// Server preferences a user may change from the 偏好設定 dialog while LR film
// runs. Only harmless, bounded numbers live here; anything that decides what
// LR film may read or who may connect (photo sources, ports, Tailscale,
// password) stays in the .lr-film-*.env file and needs a restart.

import { readFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const PREFERENCE_LIMITS = Object.freeze({
  cacheMaxMb: [256, 1024 * 1024],
  videoCacheMaxMb: [256, 1024 * 1024],
});
// On/off switches. lrcXmpImport (D-103) lets LR film read Lightroom Classic
// ratings and colour labels from XMP; off by default.
export const PREFERENCE_SWITCHES = Object.freeze({ lrcXmpImport: false });

export class PreferencesStore {
  constructor(dataRoot, defaults) {
    this.file = path.join(dataRoot, 'preferences.json');
    this.defaults = Object.freeze({ ...PREFERENCE_SWITCHES, ...defaults });
    this.values = { ...this.defaults };
    try {
      const stored = JSON.parse(readFileSync(this.file, 'utf8'));
      this.values = { ...this.defaults, ...normalizePreferences(stored, { partial: true }) };
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn(`偏好設定讀取失敗，改用預設值：${error.message}`);
    }
  }

  get() {
    return { ...this.values };
  }

  async update(input) {
    const next = { ...this.values, ...normalizePreferences(input, { partial: true }) };
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.file);
    this.values = next;
    return this.get();
  }
}

export function normalizePreferences(input, { partial = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Preferences must be an object');
  const result = {};
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(PREFERENCE_LIMITS, key) && !Object.hasOwn(PREFERENCE_SWITCHES, key)) throw new TypeError(`Unknown preference: ${key}`);
  }
  for (const key of Object.keys(PREFERENCE_SWITCHES)) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== 'boolean') throw new TypeError(`${key} must be true or false`);
    result[key] = input[key];
  }
  for (const [key, [minimum, maximum]] of Object.entries(PREFERENCE_LIMITS)) {
    if (input[key] === undefined) {
      if (!partial) throw new TypeError(`${key} is required`);
      continue;
    }
    const value = Number(input[key]);
    if (!Number.isInteger(value) || value < minimum || value > maximum) {
      throw new TypeError(`${key} must be a whole number between ${minimum} and ${maximum}`);
    }
    result[key] = value;
  }
  return result;
}
