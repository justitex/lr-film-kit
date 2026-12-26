import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { StyleInbox } from '../src/style-inbox.js';
import { StyleStore } from '../src/styles.js';

const filmLabXmp = await readFile(new URL('./fixtures/film-lab-preset.xmp', import.meta.url), 'utf8');

function withFilmLabMeta(xmp, { name, jobId = '8a6d3d93740e', exposure = '+0.45' } = {}) {
  let body = xmp.replace('xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"',
    `xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" xmlns:filmlab="https://film-lab.local/ns/1.0/"
   filmlab:JobId="${jobId}" filmlab:SourceUrl="https://www.facebook.com/share/r/x/" filmlab:Creator="frieren" filmlab:Mode="observed_unverified"`);
  body = body.replace('crs:Exposure2012="+0.45"', `crs:Exposure2012="${exposure}"`);
  if (name) body = body.replace(/crs:Name="[^"]*"/u, `crs:Name="${name}"`);
  return body;
}

async function setup() {
  const directory = await mkdtemp(path.join(tmpdir(), 'lr-film-style-inbox-'));
  const store = new StyleStore();
  const inbox = new StyleInbox(path.join(directory, 'styles'), store, { minIntervalMs: 0 });
  return { directory, inboxDir: inbox.directory, store, inbox };
}

test('imports Film Lab presets from the inbox once, with their source', async (t) => {
  const { directory, inboxDir, store, inbox } = await setup();
  t.after(() => rm(directory, { recursive: true, force: true }));
  assert.deepEqual(await inbox.scan(), { imported: [], updated: [], errors: [] }); // creates the folder
  await writeFile(path.join(inboxDir, 'filmlab-8a6d3d93740e.xmp'), withFilmLabMeta(filmLabXmp, { name: 'frieren (8a6d3d93740e)' }));
  await writeFile(path.join(inboxDir, '.filmlab-tmp.xmp'), filmLabXmp); // in-progress write
  await writeFile(path.join(inboxDir, 'notes.txt'), 'not a preset');

  const first = await inbox.scan();
  assert.equal(first.imported.length, 1);
  assert.equal(first.errors.length, 0);
  const [style] = store.list();
  assert.equal(style.name, 'frieren (8a6d3d93740e)');
  assert.equal(style.settings.exposure, 0.45);
  assert.deepEqual(style.source, {
    kind: 'film-lab', label: 'filmlab-8a6d3d93740e.xmp', url: 'https://www.facebook.com/share/r/x/',
    jobId: '8a6d3d93740e', creator: 'frieren', mode: 'observed_unverified', ignored: [],
  });

  assert.deepEqual(await inbox.scan(), { imported: [], updated: [], errors: [] });
  // The same content under another name is not a second style.
  await writeFile(path.join(inboxDir, 'copy.xmp'), withFilmLabMeta(filmLabXmp, { name: 'frieren (8a6d3d93740e)' }));
  assert.equal((await inbox.scan()).imported.length, 0);
  assert.equal(store.list().length, 1);
  store.close();
});

test('an edited file updates its style and keeps a name chosen in LR film', async (t) => {
  const { directory, inboxDir, store, inbox } = await setup();
  t.after(() => rm(directory, { recursive: true, force: true }));
  await inbox.scan();
  const file = path.join(inboxDir, 'filmlab-a.xmp');
  await writeFile(file, withFilmLabMeta(filmLabXmp, { name: 'Look A', jobId: 'aaaaaaaaaaaa' }));
  await inbox.scan();
  const [style] = store.list();

  await writeFile(file, withFilmLabMeta(filmLabXmp, { name: 'Look A2', jobId: 'aaaaaaaaaaaa', exposure: '+1.00' }));
  const updated = await inbox.scan();
  assert.equal(updated.updated.length, 1);
  assert.equal(store.get(style.id).name, 'Look A2');
  assert.equal(store.get(style.id).settings.exposure, 1);

  store.rename(style.id, 'My favourite');
  await writeFile(file, withFilmLabMeta(filmLabXmp, { name: 'Look A3', jobId: 'aaaaaaaaaaaa', exposure: '+0.20' }));
  await inbox.scan();
  assert.equal(store.get(style.id).name, 'My favourite');
  assert.equal(store.get(style.id).settings.exposure, 0.2);
  assert.equal(store.list().length, 1);
  store.close();
});

test('deleted styles stay deleted, removed files keep their style, bad files are reported', async (t) => {
  const { directory, inboxDir, store, inbox } = await setup();
  t.after(() => rm(directory, { recursive: true, force: true }));
  await inbox.scan();
  await writeFile(path.join(inboxDir, 'keep.xmp'), filmLabXmp);
  await writeFile(path.join(inboxDir, 'gone.xmp'), withFilmLabMeta(filmLabXmp, { jobId: 'bbbbbbbbbbbb', exposure: '-1.00' }));
  await writeFile(path.join(inboxDir, 'clarity-only.xmp'), filmLabXmp.replace(/crs:Exposure2012[\s\S]*?\/>/u, 'crs:Clarity2012="+20"/>'));
  await symlink(path.join(inboxDir, 'keep.xmp'), path.join(inboxDir, 'link.xmp'));

  const result = await inbox.scan();
  assert.equal(result.imported.length, 2);
  assert.deepEqual(result.errors.map((entry) => entry.file), ['clarity-only.xmp']);
  // keep.xmp has no Film Lab metadata, so it uses its crs:Name.
  assert.ok(store.list().some((style) => style.name.startsWith('Film Lab 8a6d3d93740e')));

  // A broken file is reported once, and again only after it changes.
  assert.deepEqual((await inbox.scan()).errors, []);
  await writeFile(path.join(inboxDir, 'clarity-only.xmp'), 'not xmp');
  assert.deepEqual((await inbox.scan()).errors.map((entry) => entry.file), ['clarity-only.xmp']);

  const keep = store.list().find((style) => style.source.label === 'keep.xmp');
  store.delete(keep.id);
  await rm(path.join(inboxDir, 'gone.xmp'));
  await inbox.scan();
  assert.deepEqual(store.list().map((style) => style.source.label), ['gone.xmp']);
  store.close();
});

test('files imported by an older parser are read again once, without reviving deleted styles', async (t) => {
  const { createHash } = await import('node:crypto');
  const { directory, inboxDir, store, inbox } = await setup();
  t.after(() => rm(directory, { recursive: true, force: true }));
  await inbox.scan();
  const graded = withFilmLabMeta(filmLabXmp).replace('crs:Exposure2012="+0.45"',
    'crs:Exposure2012="+0.45" crs:SplitToningShadowHue="216" crs:SplitToningShadowSaturation="67" crs:ColorGradeMidtoneHue="54" crs:ColorGradeMidtoneSat="51"');
  const deleted = withFilmLabMeta(graded, { jobId: 'cccccccccccc' });
  await writeFile(path.join(inboxDir, 'kept.xmp'), graded);
  await writeFile(path.join(inboxDir, 'deleted.xmp'), deleted);
  // State left by the pre-grading parser: settings without grade fields, bare content hash.
  const old = store.create({ name: '我的風格', settings: { exposure: 0.45 }, source: { kind: 'xmp', label: 'kept.xmp', ignored: ['SplitToningShadowHue=216'] } });
  store.recordInbox({ fileName: 'kept.xmp', hash: createHash('sha256').update(graded).digest('hex'), styleName: 'Film Lab 8a6d3d93740e', styleId: old.id });
  const gone = store.create({ name: 'gone', settings: { exposure: 0.45 }, source: { kind: 'xmp', label: 'deleted.xmp' } });
  store.recordInbox({ fileName: 'deleted.xmp', hash: createHash('sha256').update(deleted).digest('hex'), styleName: 'gone', styleId: gone.id });
  store.delete(gone.id);

  const result = await inbox.scan();
  assert.deepEqual(result.updated.map((entry) => entry.file), ['kept.xmp']);
  assert.deepEqual(result.imported, []);
  const refreshed = store.get(old.id);
  assert.equal(refreshed.name, '我的風格', 'a name chosen in LR film is kept');
  assert.equal(refreshed.settings.gradeShadowHue, 216);
  assert.equal(refreshed.settings.gradeShadowSat, 67);
  assert.equal(refreshed.settings.gradeMidtoneHue, 54);
  assert.equal(refreshed.settings.gradeMidtoneSat, 51);
  assert.ok(!refreshed.source.ignored.some((entry) => entry.startsWith('SplitToning')));
  assert.equal(store.list().length, 1, 'the deleted style stays deleted');
  // Nothing more happens on the next scan.
  assert.deepEqual(await inbox.scan(), { imported: [], updated: [], errors: [] });
  store.close();
});
