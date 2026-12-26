import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { brandedStatic } from '../src/branding.js';

const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const manifest = await readFile(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8');

test('LR_FILM_APP_NAME renames the tab title, header and installed app', () => {
  assert.equal(brandedStatic('/index.html', html, 'LR film'), null, 'default name serves the file as is');
  const branded = brandedStatic('/index.html', html, '隨手拍 & <b>');
  assert.match(branded, /<title>隨手拍 &amp; &lt;b&gt;<\/title>/u);
  assert.match(branded, /<h1>[\s\S]*?隨手拍 &amp; &lt;b&gt;<\/h1>/u);
  assert.doesNotMatch(branded.match(/<h1>[\s\S]*?<\/h1>/u)[0], /LR film/u);
  const app = JSON.parse(brandedStatic('/manifest.webmanifest', manifest, '隨手拍'));
  assert.equal(app.name, '隨手拍');
  assert.equal(app.short_name, '隨手拍');
  assert.match(brandedStatic('/index.html', html, 'A$&B$1'), /<title>A\$&amp;B\$1<\/title>/u);
  assert.equal(brandedStatic('/app.js', 'x', '隨手拍'), null);
});
