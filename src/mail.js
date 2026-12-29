import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { convert } from 'html-to-text';
import { account, provider, testImapPort } from './config.js';

const MAX_TEXT = 30000, MAX_BYTES = 25 * 1024 * 1024;

// Apple asks for the part before "@" first, then the full address if that fails.
async function connect() {
  const { mailUser, pass } = account();
  const names = /@(icloud|me|mac)\.com$/i.test(mailUser) ? [mailUser.split('@')[0], mailUser] : [mailUser];
  for (const [i, user] of names.entries()) {
    try { return await connectAs(user, pass); }
    catch (e) { if (!e.authenticationFailed || i === names.length - 1) throw e; }
  }
}
async function connectAs(user, pass) {
  const c = new ImapFlow({
    ...(testImapPort ? { host: '127.0.0.1', port: testImapPort, secure: false, doSTARTTLS: false } : { host: provider.host, port: 993, secure: true }),
    auth: { user, pass }, logger: false, connectionTimeout: 20000, greetingTimeout: 15000, socketTimeout: 60000,
  });
  c.on('error', () => {});
  try { await c.connect(); } catch (e) { c.close(); throw e; }
  return c;
}
export async function withMail(fn) {
  const c = await connect();
  try { return await fn(c); } finally { await c.logout().catch(() => c.close()); }
}
// readOnly opens the folder with EXAMINE, so the server itself refuses changes.
export const inFolder = (folder, fn) => withMail(async (c) => {
  const lock = await c.getMailboxLock(folder, { readOnly: true });
  try { return await fn(c); } finally { lock.release(); }
});
export const people = (l) => (l || []).map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(', ');

export const folders = () => withMail(async (c) => (await c.list()).map((f) => ({ path: f.path, use: f.specialUse || undefined })));

export const search = (a) => inFolder(a.folder, async (c) => {
  const q = {};
  if (a.text) q.text = a.text;
  if (a.from) q.from = a.from;
  if (a.subject) q.subject = a.subject;
  if (a.since) q.since = new Date(a.since);
  if (a.before) q.before = new Date(a.before);
  if (a.unread_only) q.seen = false;
  if (!Object.keys(q).length) q.all = true;
  const uids = await c.search(q, { uid: true });
  if (uids === false) throw new Error('The mail server could not run that search. Try fewer or simpler words.');
  const pick = uids.sort((x, y) => y - x).slice(0, a.limit);
  const messages = [];
  if (pick.length) for await (const m of c.fetch(pick, { uid: true, envelope: true, flags: true }, { uid: true }))
    messages.push({ id: m.uid, folder: a.folder, date: m.envelope.date, from: people(m.envelope.from), to: people(m.envelope.to), subject: m.envelope.subject, unread: !m.flags.has('\\Seen'), flagged: m.flags.has('\\Flagged') || undefined });
  return { total_matches: uids.length, messages: messages.sort((x, y) => y.id - x.id) };
});

export const read = ({ id, folder }) => inFolder(folder, async (c) => {
  const info = await c.fetchOne(id, { uid: true, size: true, flags: true }, { uid: true });
  if (!info) throw new Error('That email was not found in this folder.');
  if (info.size > MAX_BYTES) throw new Error('That email is too large to read here (over 25 MB).');
  const { source } = await c.fetchOne(id, { source: true }, { uid: true });
  const p = await simpleParser(source, { skipHtmlToText: true });
  const text = p.text?.trim() ? p.text : p.html ? convert(p.html, { wordwrap: false, selectors: [{ selector: 'img', format: 'skip' }, { selector: 'a', options: { hideLinkHrefIfSameAsText: true } }] }) : '';
  return {
    id, folder, date: p.date, from: p.from?.text, to: [].concat(p.to || []).map((t) => t.text).join(', '), cc: [].concat(p.cc || []).map((t) => t.text).join(', ') || undefined,
    subject: p.subject, unread: !info.flags.has('\\Seen'), text: text.slice(0, MAX_TEXT), shortened: text.length > MAX_TEXT || undefined,
    attachments: p.attachments.map((x) => ({ name: x.filename, type: x.contentType, bytes: x.size })),
  };
});
