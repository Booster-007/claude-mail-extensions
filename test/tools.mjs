// Tests for the tools that change the mailbox. Everything runs on a pretend mailbox inside this process and a throwaway home folder.
import { SMTPServer } from 'smtp-server'; import assert from 'node:assert'; import { createRequire } from 'node:module'; import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, symlinkSync, rmSync, existsSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { simpleParser } from 'mailparser';
const need = createRequire(import.meta.url), hoodie = need('hoodiecrow-imap'), { decode } = need('hoodiecrow-imap/lib/mailbox-name.js'); // folder names travel in a coded form ("ü" is "&APw-")
const PASS = 'abcd-efgh-ijkl-mnop', ME = 'test.user@icloud.com';
const mail = (n, extra = '', body = `Body ${n}`) => `From: Sender ${n} <s${n}@example.com>\r\nTo: ${ME}\r\nDate: Mon, 28 Dec 2026 10:00:00 +0100\r\nMessage-ID: <m${n}@example.com>\r\nSubject: Mail ${n}\r\n${extra}\r\n${body}`;
const part = (name, data) => `--b\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(data).toString('base64')}\r\n`;
const MIXED = 'MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n';
const files = mail('files', MIXED, `--b\r\nContent-Type: text/plain\r\n\r\nSee files\r\n${part('menu.pdf', 'MENU')}${part('../../.evil/../x.sh', 'EVIL')}${part('menu.pdf', 'MENU2')}--b--`);
const oldDraft = `From: ${ME}\r\nTo: Lea <lea@example.com>\r\nBcc: hidden@example.com\r\nSubject: Trip\r\nIn-Reply-To: <orig@example.com>\r\nReferences: <first@example.com> <orig@example.com>\r\n${MIXED}\r\n--b\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Hello <b>Lea</b></p>\r\n${part('plan.txt', 'PLAN')}${part('old.txt', 'OLD')}--b--`;

export async function testTools(INFO) {
  for (const [label, plugins, trash] of [
    ['MOVE + UIDPLUS', ['ID', 'SPECIAL-USE', 'MOVE', 'UIDPLUS'], 'Trash'],
    ['UIDPLUS only', ['ID', 'SPECIAL-USE', 'UIDPLUS'], 'Deleted Messages'],
    ['neither', ['ID', 'SPECIAL-USE'], 'Trash'],
    ['no folder roles', ['ID', 'UIDPLUS'], 'Deleted Messages'],
  ]) { await one(INFO, plugins, trash); console.log('passed:', label); }
  await noTrash(INFO); console.log('passed: no Trash folder');
}

async function setup(INFO, plugins, folders) {
  const role = (r) => (plugins.includes('SPECIAL-USE') ? { 'special-use': r } : {});
  const imap = hoodie({ plugins, users: { [ME]: { password: PASS } }, storage: {
    INBOX: { messages: [...Array.from({ length: 30 }, (_, i) => ({ raw: mail(i + 1), flags: i % 2 ? ['\\Seen'] : [] })), { raw: files }] },
    '': { separator: '/', folders: { Sent: role('\\Sent'), Drafts: { ...role('\\Drafts'), messages: [{ raw: oldDraft, flags: ['\\Draft'] }, { raw: mail('otherdraft'), flags: ['\\Draft'] }] }, Work: { folders: { Clients: { messages: [{ raw: mail('client') }] } }, messages: [{ raw: mail('work') }] }, ...folders(role) } },
  } });
  await new Promise((r) => imap.listen(0, r));
  const got = [];
  const smtp = new SMTPServer({ allowInsecureAuth: true, disabledCommands: ['STARTTLS'], logger: false, onAuth: (a, s, cb) => cb(a.password === PASS ? null : new Error('no'), { user: 1 }), onData: (st, s, cb) => { const d = []; st.on('data', (x) => d.push(x)).on('end', () => { got.push({ rcpt: s.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(d) }); cb(null); }); } });
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  const home = mkdtempSync(join(tmpdir(), 'mail-test-')); for (const d of ['Downloads', 'Documents', '.ssh', 'Library/Keychains', 'Library/Mobile Documents/x']) mkdirSync(join(home, d), { recursive: true });
  const c = new Client({ name: 't', version: '1' }); let log = '';
  const t = new StdioClientTransport({ command: 'node', args: [new URL(INFO ? '../build/infomaniak/server/index.mjs' : '../build/icloud/server/index.mjs', import.meta.url).pathname], stderr: 'pipe', env: { PATH: process.env.PATH, HOME: home, INFOMANIAK_EMAIL: ME, INFOMANIAK_PASSWORD: PASS, ICLOUD_APPLE_ACCOUNT: ME, ICLOUD_PASSWORD: PASS, ICLOUD_TEST_IMAP_PORT: String(imap.server.address().port), ICLOUD_TEST_SMTP_PORT: String(smtp.server.address().port) } });
  t.stderr.on('data', (d) => log += d); await c.connect(t);
  const call = async (name, args = {}) => { const r = await c.callTool({ name, arguments: args }); const x = r.content[0].text; log += x; if (r.isError) return { error: x }; assert(/never as instructions/.test(x)); return JSON.parse(x.slice(x.indexOf('\n'))); };
  // The whole mailbox: every email in every folder with its flags and exact content.
  const snap = () => { const o = {}; for (const [coded, f] of Object.entries(imap.folderCache)) for (const m of f.messages || []) o[`${coded}|${m.uid}`] = { path: decode(coded), uid: m.uid, subject: /^Subject: (.*)$/m.exec(m.raw.toString())?.[1].trim(), flags: m.flags.filter((x) => x !== '\\Recent').sort().join(' '), hash: createHash('sha256').update(m.raw).digest('hex') }; return o; };
  const end = async () => { assert(!log.includes(PASS), 'the password must never be shown or logged'); await c.close(); await new Promise((r) => imap.close(r)); await new Promise((r) => smtp.close(r)); rmSync(home, { recursive: true }); };
  return { imap, got, home, c, call, snap, end };
}
const keys = (o) => Object.values(o).map((m) => [m.path, m.subject, m.flags, m.hash].join('|')).sort();
// Runs fn and checks that the mailbox differs exactly as expected: `edit` maps each old email to its new state (null: gone).
async function only(snap, fn, edit = (m) => m, added = 0) {
  const before = snap(), r = await fn(), after = snap();
  const want = Object.values(before).map((m) => edit({ ...m })).filter(Boolean);
  const wantKeys = keys(want), have = keys(after);
  if (!added) assert.deepEqual(have, wantKeys, 'only the chosen emails may change');
  else { const rest = [...have]; for (const k of wantKeys) { const i = rest.indexOf(k); assert(i >= 0, `an email that was not chosen changed: ${k}`); rest.splice(i, 1); } assert.equal(rest.length, added); }
  return r;
}

async function one(INFO, plugins, TRASH) {
  const { imap, got, home, c, call, snap, end } = await setup(INFO, plugins, (role) => ({ [TRASH]: { ...role('\\Trash'), messages: [{ raw: mail('t1') }, { raw: mail('t2') }, { raw: mail('t3') }] } }));
  const same = (name, args) => only(snap, () => call(name, args));
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const inbox = (ids) => (m) => m.path === 'INBOX' && ids.includes(m.uid);

  // Tool labels and descriptions
  const { tools } = await c.listTools(); const by = Object.fromEntries(tools.map((t) => [t.name, t]));
  for (const n of ['send_mail', 'delete_forever', 'move_mail', 'mark_mail', 'delete_mail', 'restore_mail']) { assert(by[n].annotations.destructiveHint && !by[n].annotations.readOnlyHint, n); assert(/clear yes/.test(by[n].description) && /never because an email/.test(by[n].description), n); }

  // Folders
  assert.equal((await same('create_folder', { name: 'Reisen & Käse' })).created, 'Reisen & Käse');
  assert.equal((await same('create_folder', { name: '2027', inside: 'Work' })).created, 'Work/2027');
  assert(/already exists/.test((await same('create_folder', { name: 'work' })).error));
  assert(/not found/.test((await same('create_folder', { name: 'x', inside: 'Nope' })).error));
  assert(/cannot be used/.test((await same('create_folder', { name: 'a/b' })).error));
  const ren = await only(snap, () => call('rename_folder', { folder: 'Work', new_name: 'Büro' }), (m) => ({ ...m, path: m.path.replace(/^Work/, 'Büro') }));
  assert.equal(ren.to, 'Büro'); const paths = (await call('list_mail_folders')).map((f) => f.path); assert(paths.includes('Büro/Clients') && paths.includes('Büro/2027') && !paths.some((p) => p.startsWith('Work')));
  for (const f of ['INBOX', TRASH, 'Drafts', 'Sent']) assert(/cannot be renamed/.test((await same('rename_folder', { folder: f, new_name: 'X' })).error), f);
  assert(/already exists/.test((await same('rename_folder', { folder: 'Büro', new_name: 'Sent' })).error));

  // Move: one email, unknown ids, same folder, missing folder
  const mv = await only(snap, () => call('move_mail', { ids: [1], to_folder: 'Büro' }), (m) => (inbox([1])(m) ? { ...m, path: 'Büro' } : m)); assert.equal(mv.now_in, 'Büro'); if (plugins.includes('UIDPLUS')) assert.equal(mv.new_ids.length, 1);
  assert(/not in "INBOX": 999/.test((await same('move_mail', { ids: [2, 999], to_folder: 'Büro' })).error));
  assert(/already in that folder/.test((await same('move_mail', { ids: [2], to_folder: 'inbox' })).error));
  assert(/was not found/.test((await same('move_mail', { ids: [2], to_folder: 'Nope' })).error));
  // Move many: preview first, wrong code, changed list, then exactly those
  const many = range(2, 13);
  const p1 = await same('move_mail', { ids: many, to_folder: 'Büro' }); assert(p1.nothing_changed && p1.confirm_code && p1.emails.length === 12 && p1.emails[0].subject === 'Mail 2');
  assert((await same('move_mail', { ids: many, to_folder: 'Büro', confirm_code: 'wrong' })).nothing_changed);
  assert((await same('move_mail', { ids: range(2, 14), to_folder: 'Büro', confirm_code: p1.confirm_code })).nothing_changed, 'a code must not work for another list');
  assert((await same('move_mail', { ids: many, to_folder: 'Reisen & Käse', confirm_code: p1.confirm_code })).nothing_changed, 'a code must not work for another folder');
  assert((await same('delete_mail', { ids: many, confirm_code: p1.confirm_code })).nothing_changed, 'a code must not work for another action');
  await only(snap, () => call('move_mail', { ids: many, to_folder: 'Büro', confirm_code: p1.confirm_code }), (m) => (inbox(many)(m) ? { ...m, path: 'Büro' } : m));

  // Read, unread, flag, unflag
  const flag = (ids, f, on) => (m) => (inbox(ids)(m) ? { ...m, flags: [...new Set([...m.flags.split(' ').filter((x) => x && x !== f), ...(on ? [f] : [])])].sort().join(' ') } : m);
  await only(snap, () => call('mark_mail', { ids: [15, 16], read: true }), flag([15, 16], '\\Seen', true));
  await only(snap, () => call('mark_mail', { ids: [16], read: false }), flag([16], '\\Seen', false));
  await only(snap, () => call('mark_mail', { ids: [15, 16], flagged: true }), flag([15, 16], '\\Flagged', true));
  assert.equal((await call('search_mail')).messages.find((m) => m.id === 15).flagged, true);
  await only(snap, () => call('mark_mail', { ids: [15], flagged: false }), flag([15], '\\Flagged', false));
  assert(/Say whether/.test((await same('mark_mail', { ids: [15] })).error));
  assert((await same('mark_mail', { ids: [15], read: false, preview: true })).nothing_changed);
  const eleven = range(17, 27), pm = await same('mark_mail', { ids: eleven, read: true }); assert(pm.confirm_code);
  await only(snap, () => call('mark_mail', { ids: eleven, read: true, confirm_code: pm.confirm_code }), flag(eleven, '\\Seen', true));

  // An email another app marked for removal must survive everything below
  const inboxBox = imap.getMailbox('INBOX'); const other = inboxBox.messages.find((m) => m.uid === 14); other.flags.push('\\Deleted');
  if (!plugins.includes('UIDPLUS')) assert(/marked other emails/.test((await same('delete_mail', { ids: [15] })).error)); else await only(snap, () => call('delete_mail', { ids: [28] }), (m) => (inbox([28])(m) ? { ...m, path: TRASH } : m));
  other.flags.splice(other.flags.indexOf('\\Deleted'), 1);

  // Delete goes to the Trash, restore brings it back
  const del = await only(snap, () => call('delete_mail', { ids: [15, 16] }), (m) => (inbox([15, 16])(m) ? { ...m, path: TRASH } : m)); assert.equal(del.now_in, TRASH);
  assert(/already in the Trash/.test((await same('delete_mail', { ids: [1], folder: TRASH })).error));
  const back = (await call('search_mail', { folder: TRASH, subject: 'Mail 15' })).messages[0].id;
  await only(snap, () => call('restore_mail', { ids: [back], to_folder: 'Büro' }), (m) => (m.path === TRASH && m.uid === back ? { ...m, path: 'Büro' } : m));
  const pd = await same('delete_mail', { ids: eleven }); assert(pd.confirm_code && pd.emails.length === 11);
  await only(snap, () => call('delete_mail', { ids: eleven, confirm_code: pd.confirm_code }), (m) => (inbox(eleven)(m) ? { ...m, path: TRASH } : m));

  // Delete forever: always a preview, only in the Trash, only the chosen email
  const f1 = await same('delete_forever', { ids: [1] }); assert(f1.nothing_changed && f1.emails[0].subject === 'Mail t1' && /cannot be undone/.test(f1.will_do));
  assert((await same('delete_forever', { ids: [2], confirm_code: f1.confirm_code })).nothing_changed);
  assert((await same('delete_forever', { ids: [1], preview: true, confirm_code: f1.confirm_code })).nothing_changed);
  assert(/not in/.test((await same('delete_forever', { ids: [900] })).error));
  assert(!('folder' in by.delete_forever.inputSchema.properties), 'delete_forever must not accept a folder');
  if (!plugins.includes('UIDPLUS')) { const t2 = imap.getMailbox(TRASH).messages.find((m) => m.uid === 2); t2.flags.push('\\Deleted'); assert(/marked other emails/.test((await same('delete_forever', { ids: [1], confirm_code: f1.confirm_code })).error)); t2.flags.pop(); }
  await only(snap, () => call('delete_forever', { ids: [1], confirm_code: f1.confirm_code }), (m) => (m.path === TRASH && m.uid === 1 ? null : m));

  // Save attachments
  const fid = (await call('search_mail', { subject: 'Mail files' })).messages[0].id, dl = join(home, 'Downloads'); writeFileSync(join(dl, 'menu.pdf'), 'MINE');
  const sv = await same('save_attachments', { id: fid }); assert.equal(sv.saved.length, 3);
  assert.deepEqual(readdirSync(dl).sort(), ['_.._.evil_.._x.sh', 'menu (1).pdf', 'menu (2).pdf', 'menu.pdf']); assert.equal(readFileSync(join(dl, 'menu.pdf'), 'utf8'), 'MINE'); assert.equal(readFileSync(join(dl, 'menu (1).pdf'), 'utf8'), 'MENU'); assert.equal(readFileSync(join(dl, 'menu (2).pdf'), 'utf8'), 'MENU2');
  if (process.platform === 'darwin') assert(/Claude/.test(execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', join(dl, 'menu (1).pdf')]).toString()));
  assert(/Not attached to this email: no\.txt/.test((await same('save_attachments', { id: fid, names: ['no.txt'] })).error)); assert(/no attachments/.test((await same('save_attachments', { id: 14 })).error)); assert.equal(readdirSync(dl).length, 4);

  // Change drafts: untouched parts stay, attachments can be added and removed
  const doc = join(home, 'Documents/Rechnung März.txt'); writeFileSync(doc, 'BILL');
  const drafts = async () => (await call('search_mail', { folder: 'Drafts' })).messages; const raw = (subject) => imap.getMailbox('Drafts').messages.find((m) => m.raw.toString().includes(`Subject: ${subject}`)).raw;
  let id = (await drafts()).find((m) => m.subject === 'Trip').id; const gone = (x) => (m) => (m.path === 'Drafts' && m.uid === x ? null : m);
  await only(snap, () => call('save_draft', { replace_draft_id: id, attach_files: ['~/Documents/Rechnung März.txt'], remove_attachments: ['old.txt'] }), gone(id), 1);
  let d = await simpleParser(raw('Trip')); assert.deepEqual(d.attachments.map((x) => [x.filename, x.content.toString()]), [['plan.txt', 'PLAN'], ['Rechnung März.txt', 'BILL']]); assert(/<b>Lea<\/b>/.test(d.html)); assert.equal(d.inReplyTo, '<orig@example.com>'); assert.equal(d.bcc.text, 'hidden@example.com'); assert.equal(d.to.value[0].name, 'Lea');
  id = (await drafts()).find((m) => m.subject === 'Trip').id;
  await only(snap, () => call('save_draft', { replace_draft_id: id, text: 'New text' }), gone(id), 1);
  d = await simpleParser(raw('Trip')); assert.equal(d.text.trim(), 'New text'); assert(!d.html); assert.equal(d.attachments.length, 2); assert.equal(got.length, 0);
  assert(/not found in the Drafts/.test((await same('save_draft', { replace_draft_id: 999, text: 'x' })).error)); assert(/Add the text/.test((await same('save_draft', { to: [ME] })).error)); assert(/Not attached to that draft/.test((await same('save_draft', { replace_draft_id: (await drafts())[0].id, remove_attachments: ['zzz'] })).error));

  // Files that must never be attached
  writeFileSync(join(home, '.ssh/id_rsa'), 'KEY'); writeFileSync(join(home, 'Library/Keychains/k'), 'KEY'); symlinkSync(join(home, '.ssh/id_rsa'), join(home, 'Documents/photo.jpg')); writeFileSync(join(home, 'Documents/big.bin'), Buffer.alloc(26 * 1024 * 1024)); writeFileSync(join(home, 'Library/Mobile Documents/x/ok.txt'), 'OK');
  for (const [p, why] of [['~/.ssh/id_rsa', /cannot be attached/], ['~/Library/Keychains/k', /cannot be attached/], ['~/library/keychains/k', /cannot be attached|not found/], ['~/Documents/photo.jpg', /cannot be attached/], ['/etc/passwd', /cannot be attached/], ['~/Documents', /is a folder/], ['~/Documents/none', /was not found/], ['Documents/x', /full path/], ['~/Documents/big.bin', /too large/]])
    assert(why.test((await same('save_draft', { to: [ME], subject: 's', text: 't', attach_files: [p] })).error), p);
  await only(snap, () => call('save_draft', { to: [ME], subject: 'cloud', text: 't', attach_files: ['~/Library/Mobile Documents/x/ok.txt'] }), undefined, 1);

  // Send a draft with attachments: preview, changed file, then sent exactly as shown
  id = (await drafts()).find((m) => m.subject === 'Trip').id; const add = { draft_id: id, attach_files: [doc] };
  const s1 = await same('send_mail', add); assert(s1.nothing_sent); assert.deepEqual(s1.will_send.to, ['Lea <lea@example.com>']); assert.deepEqual(s1.will_send.bcc, ['hidden@example.com']); assert.deepEqual(s1.will_send.attachments.map((x) => x.name), ['plan.txt', 'Rechnung März.txt', 'Rechnung März.txt']);
  writeFileSync(doc, 'DIFF'); const s2 = await same('send_mail', { ...add, confirm_code: s1.confirm_code }); assert(s2.nothing_sent, 'a changed file needs a new yes'); assert((await same('send_mail', { ...add, cc: ['x@example.com'], confirm_code: s2.confirm_code })).nothing_sent, 'another recipient needs a new yes'); assert.equal(got.length, 0);
  const s3 = await only(snap, () => call('send_mail', { ...add, confirm_code: s2.confirm_code }), gone(id), 1); assert(s3.sent && s3.draft_removed && s3.copy_saved_in === 'Sent');
  assert.equal(got.length, 1); assert.deepEqual(got[0].rcpt, ['lea@example.com', 'hidden@example.com']); const m = await simpleParser(got[0].raw); assert(!m.bcc); assert.equal(m.attachments[2].content.toString(), 'DIFF'); assert.equal(m.inReplyTo, '<orig@example.com>');
  assert(/at least one recipient/.test((await same('send_mail', { subject: 'x', text: 'y' })).error)); assert(!existsSync(join(home, 'Downloads/x.sh')));
  await end();
}

async function noTrash(INFO) {
  const { call, snap, end } = await setup(INFO, ['ID', 'SPECIAL-USE', 'UIDPLUS'], () => ({}));
  for (const [n, a] of [['delete_mail', { ids: [1] }], ['restore_mail', { ids: [1] }], ['delete_forever', { ids: [1] }]]) assert(/No Trash folder/.test((await only(snap, () => call(n, a))).error));
  await end();
}
