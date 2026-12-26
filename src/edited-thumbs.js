import { execFile } from 'node:child_process';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// Gallery thumbnails that show the edit: crop, rotation, straightening and
// colour, from the same RawTherapee render as 精準預覽 (2048 px), scaled down.
// Made in the background after a recipe is saved, one at a time, and kept
// per recipe revision; until one is ready the camera preview is shown. The
// 1600 px viewer image is never replaced: the editor applies recipes to it.

export const EDITED_THUMB_SIZES = Object.freeze([320, 640]);
const THUMB_EDGE = 640;

export class EditedThumbs {
  constructor({ cacheRoot, render, sipsPath = '/usr/bin/sips', runner = execFileAsync, log = () => {} }) {
    this.root = path.join(cacheRoot, 'edited-thumbs');
    this.render = render; // async (mediaId) => { path, revision } of a fresh 2048 px render
    this.sipsPath = sipsPath;
    this.runner = runner;
    this.log = log;
    this.queue = new Map(); // mediaId → revision wanted
    this.running = null;
    this.failed = new Map(); // `${mediaId}:${revision}` → message (not retried)
  }

  pathFor(mediaId, revision, size = THUMB_EDGE) {
    if (!/^[A-Za-z0-9_-]{1,128}$/u.test(String(mediaId)) || !Number.isSafeInteger(Number(revision))) return null;
    return path.join(this.root, `${mediaId}-r${Number(revision)}${size === THUMB_EDGE ? '' : `-${size}`}.jpg`);
  }

  async ready(mediaId, revision) {
    try {
      return (await stat(this.pathFor(mediaId, revision))).isFile();
    } catch {
      return false;
    }
  }

  // The file for a size, made from the 640 px one on first use (320).
  async file(mediaId, revision, size) {
    const base = this.pathFor(mediaId, revision);
    if (!(await this.ready(mediaId, revision))) return null;
    if (size === THUMB_EDGE) return base;
    const sized = this.pathFor(mediaId, revision, size);
    try {
      if ((await stat(sized)).isFile()) return sized;
    } catch { /* make it */ }
    const temporary = `${sized}.${process.pid}.tmp.jpg`;
    await this.runner(this.sipsPath, ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', '-Z', String(size), base, '--out', temporary]);
    await rename(temporary, sized);
    return sized;
  }

  // Asks for the thumbnail of a revision; the newest request per photo wins.
  request(mediaId, revision) {
    if (this.failed.has(`${mediaId}:${revision}`)) return;
    this.queue.set(mediaId, Number(revision));
    this.kick();
  }

  kick() {
    if (this.running || !this.queue.size) return;
    this.running = this.work().finally(() => {
      this.running = null;
      if (this.queue.size) this.kick();
    });
  }

  async work() {
    while (this.queue.size) {
      const [mediaId, revision] = this.queue.entries().next().value;
      this.queue.delete(mediaId);
      if (await this.ready(mediaId, revision)) continue;
      try {
        const rendered = await this.render(mediaId);
        // The recipe moved on while queued: render what is current now.
        const target = this.pathFor(mediaId, rendered.revision);
        await mkdir(this.root, { recursive: true });
        const temporary = `${target}.${process.pid}.tmp.jpg`;
        await this.runner(this.sipsPath, ['-s', 'format', 'jpeg', '-s', 'formatOptions', '85', '-Z', String(THUMB_EDGE), rendered.path, '--out', temporary]);
        await rename(temporary, target);
        await this.dropOlder(mediaId, rendered.revision);
      } catch (error) {
        this.failed.set(`${mediaId}:${revision}`, error.message);
        this.log(`Edited thumbnail for ${mediaId} r${revision} failed: ${error.message}`);
      }
    }
  }

  async dropOlder(mediaId, revision) {
    let names;
    try { names = await readdir(this.root); } catch { return; }
    const prefix = `${mediaId}-r`;
    await Promise.all(names.filter((name) => name.startsWith(prefix) && !name.startsWith(`${prefix}${revision}.`) && !name.startsWith(`${prefix}${revision}-`))
      .map((name) => rm(path.join(this.root, name), { force: true })));
  }
}
