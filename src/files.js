import { readFile, writeFile, realpath, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join, basename, extname, isAbsolute, sep } from 'node:path';
import { simpleParser } from 'mailparser';
import { inFolder } from './mail.js';
import { fail } from './common.js';

const MB = 1024 * 1024, MAX_FILES = 25 * MB, MAX_EMAIL = 50 * MB;

// Files from the user's own folders or an external disk only. Hidden files and app data hold keys and passwords.
function allowed(path, home) {
  const p = path.toLowerCase(), h = home.toLowerCase() + sep;
  if (p.split(sep).some((s) => s.startsWith('.'))) return false;
  if (p.startsWith('/volumes/')) return true;
  return p.startsWith(h) && (!p.startsWith(h + 'library/') || p.startsWith(h + 'library/mobile documents/'));
}
export async function readFiles(paths = []) {
  const out = []; let total = 0;
  const home = await realpath(homedir());
  for (const given of paths) {
    const full = given.startsWith('~/') ? join(home, given.slice(2)) : given;
    if (!isAbsolute(full)) throw fail(`Give the full path of the file, for example ~/Documents/file.pdf (got "${given}"). Nothing was changed.`);
    try {
      const path = await realpath(full);
      if (!allowed(path, home)) throw fail(`"${given}" cannot be attached. Only normal files in your own folders can, not hidden files or app data. Nothing was changed.`);
      const s = await stat(path);
      if (!s.isFile()) throw fail(`"${given}" is a folder, not a file. Compress it to a .zip first. Nothing was changed.`);
      if ((total += s.size) > MAX_FILES) throw fail('The files are too large for one email (over 25 MB together). Nothing was changed.');
      out.push({ filename: basename(full), content: await readFile(path), contentDisposition: 'attachment' });
    } catch (e) {
      if (e.friendly) throw e;
      if (e.code === 'ENOENT') throw fail(`The file "${given}" was not found. Nothing was changed.`);
      if (e.code === 'EPERM' || e.code === 'EACCES') throw fail(`macOS did not allow reading "${given}". Allow Claude in System Settings > Privacy & Security > Files and Folders, then try again. Nothing was changed.`);
      throw e;
    }
  }
  return out;
}

// The name comes from the sender, so it must not be able to point outside Downloads, hide itself or fake its ending.
function safeName(name, n) {
  const s = (name || '').normalize('NFC').replace(/[/\\:\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '_').replace(/^[.\s]+/, '').trim() || `attachment-${n}`;
  const ext = extname(s).slice(0, 20);
  return [...basename(s, extname(s))].slice(0, 50).join('') + ext;
}
async function saveNew(dir, name, data) {
  const ext = extname(name), base = basename(name, ext);
  for (let i = 0; i < 1000; i++) {
    const path = join(dir, i ? `${base} (${i})${ext}` : name);
    try { await writeFile(path, data, { flag: 'wx' }); return path; } // wx: never replaces a file
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  throw fail('Too many files with that name are already in Downloads.');
}
// Same "downloaded from the internet" mark a browser sets, so macOS checks the file before it opens.
const quarantine = (path) => new Promise((ok) => execFile('/usr/bin/xattr', ['-w', 'com.apple.quarantine', `0083;${Math.floor(Date.now() / 1000).toString(16)};Claude;`, path], (e) => ok(!e)));

export const saveAttachments = ({ id, folder, names }) => inFolder(folder, async (c) => {
  const info = await c.fetchOne(id, { uid: true, size: true }, { uid: true });
  if (!info) throw fail('That email was not found in this folder.');
  if (info.size > MAX_EMAIL) throw fail('That email is too large to open here (over 50 MB).');
  const { source } = await c.fetchOne(id, { source: true }, { uid: true });
  const all = (await simpleParser(source, { skipHtmlToText: true })).attachments.map((x, i) => ({ name: x.filename || `attachment-${i + 1}`, content: x.content }));
  if (!all.length) throw fail('That email has no attachments.');
  const missing = (names || []).filter((n) => !all.some((x) => x.name === n));
  if (missing.length) throw fail(`Not attached to this email: ${missing.join(', ')}. It has: ${all.map((x) => x.name).join(', ')}. Nothing was saved.`);
  const dir = join(homedir(), 'Downloads'), saved = [];
  try {
    for (const [i, x] of all.entries()) {
      if (names && !names.includes(x.name)) continue;
      const path = await saveNew(dir, safeName(x.name, i + 1), x.content);
      saved.push({ path, bytes: x.content.length, macos_safety_check: await quarantine(path) });
    }
  } catch (e) {
    if (e.friendly) throw e;
    throw fail(`${saved.length ? `Saved ${saved.map((s) => s.path).join(', ')}, then stopped. ` : ''}Could not write to Downloads (${e.code || 'unknown reason'}). Check System Settings > Privacy & Security > Files and Folders for Claude.`);
  }
  return { saved };
});
