import { SMTPServer } from 'smtp-server'; import http from 'node:http'; import assert from 'node:assert'; import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { testTools } from './tools.mjs';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const hoodie = createRequire(import.meta.url)('hoodiecrow-imap');
const PASS = 'abcd-efgh-ijkl-mnop';
const mk = (f, s, b, extra = '') => `From: ${f}\r\nTo: test.user@icloud.com\r\nDate: Mon, 28 Dec 2026 10:00:00 +0100\r\nSubject: ${s}\r\n${extra}\r\n${b}`;
const multi = mk('Lea <lea@example.com>', '=?utf-8?Q?R=C3=A9servation?=', '--b\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n<p>D=C3=AEner <b>vendredi</b></p>\r\n--b\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename="menu.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\nAAAA\r\n--b--', 'MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n');
const imap = hoodie({ plugins: ['ID', 'SPECIAL-USE', 'LOGINDISABLED'].slice(0, 2), users: { 'test.user@icloud.com': { password: PASS } }, storage: { INBOX: { messages: [{ raw: mk('Bank <bank@example.com>', 'Statement', 'Your statement') }, { raw: multi }] }, '': { separator: '/', folders: { Sent: { 'special-use': '\\Sent' }, Drafts: { 'special-use': '\\Drafts' } } } } });
await new Promise((r) => imap.listen(0, r)); const iport = imap.server.address().port;

const ev = (x) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nBEGIN:VTIMEZONE\r\nTZID:America/New_York\r\nBEGIN:STANDARD\r\nDTSTART:20071104T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU\r\nTZOFFSETFROM:-0400\r\nTZOFFSETTO:-0500\r\nEND:STANDARD\r\nBEGIN:DAYLIGHT\r\nDTSTART:20070311T020000\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU\r\nTZOFFSETFROM:-0500\r\nTZOFFSETTO:-0400\r\nEND:DAYLIGHT\r\nEND:VTIMEZONE\r\n${x}END:VCALENDAR\r\n`;
const objs = {
  a: ev('BEGIN:VEVENT\r\nUID:a\r\nSUMMARY:Call NY\r\nDTSTART;TZID=America/New_York:20270104T090000\r\nDTEND;TZID=America/New_York:20270104T100000\r\nEND:VEVENT\r\n'),
  b: ev('BEGIN:VEVENT\r\nUID:b\r\nSUMMARY:Weekly\r\nDTSTART:20261201T080000Z\r\nDTEND:20261201T083000Z\r\nRRULE:FREQ=WEEKLY\r\nEXDATE:20270112T080000Z\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:b\r\nRECURRENCE-ID:20270105T080000Z\r\nSUMMARY:Weekly moved\r\nDTSTART:20270106T080000Z\r\nDTEND:20270106T083000Z\r\nEND:VEVENT\r\n'),
  c: ev('BEGIN:VEVENT\r\nUID:c\r\nSUMMARY:Holiday\r\nDTSTART;VALUE=DATE:20270107\r\nDTEND;VALUE=DATE:20270109\r\nEND:VEVENT\r\n'),
};
const methods = new Set(); let p1, p2;
const dav = http.createServer((q, r) => { let b = ''; q.on('data', (d) => b += d).on('end', () => {
  methods.add(q.method);
  if (q.headers.authorization !== 'Basic ' + Buffer.from('test.user@icloud.com:' + PASS).toString('base64')) { r.writeHead(401); return r.end(); }
  const X = (rs) => { r.writeHead(207, { 'content-type': 'application/xml' }); r.end(`<?xml version="1.0"?><multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${rs.map(([h, p]) => `<response><href>${h}</href><propstat><prop>${p}</prop><status>HTTP/1.1 200 OK</status></propstat></response>`).join('')}</multistatus>`); };
  const u = q.url;
  if (q.method === 'REPORT') return X(Object.entries(objs).map(([k, v]) => [`/1/calendars/home/${k}.ics`, `<getetag>"1"</getetag><C:calendar-data>${v}</C:calendar-data>`]));
  if (u === '/1/calendars/') return X([[u, '<resourcetype><collection/></resourcetype>'], ['/1/calendars/home/', '<displayname>Home</displayname><resourcetype><collection/><C:calendar/></resourcetype><C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set>'], ['/1/calendars/todo/', '<displayname>Tasks</displayname><resourcetype><collection/><C:calendar/></resourcetype><C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set>']]);
  X([[u, `<current-user-principal><href>/1/principal/</href></current-user-principal><C:calendar-home-set><href>http://localhost:${p2}/1/calendars/</href></C:calendar-home-set>`]]);
}); });
const dav2 = http.createServer((q, r) => dav.emit('request', q, r));
await new Promise((r) => dav.listen(0, r)); await new Promise((r) => dav2.listen(0, r)); p1 = dav.address().port; p2 = dav2.address().port;

const got = [];
const smtp = new SMTPServer({ authOptional: false, allowInsecureAuth: true, disabledCommands: ['STARTTLS'], logger: false, onAuth: (a, s, cb) => cb(a.username === 'test.user@icloud.com' && a.password === PASS ? null : Object.assign(new Error('Authentication failed'), { responseCode: 535 }), { user: 1 }), onData: (st, s, cb) => { let d = ''; st.on('data', (x) => d += x).on('end', () => { got.push({ rcpt: s.envelope.rcptTo.map((r) => r.address), d }); cb(d.includes('BREAK') ? Object.assign(new Error('Message rejected'), { responseCode: 550 }) : null); }); } });
await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
const INFO = process.argv[2] === 'infomaniak';
const go = async (pass) => { const c = new Client({ name: 't', version: '1' }); await c.connect(new StdioClientTransport({ command: 'node', args: [new URL(INFO ? '../build/infomaniak/server/index.mjs' : '../build/icloud/server/index.mjs', import.meta.url).pathname], stderr: 'inherit', env: { PATH: process.env.PATH, TZ: 'Europe/Zurich', INFOMANIAK_EMAIL: 'test.user@icloud.com', INFOMANIAK_PASSWORD: pass, ICLOUD_APPLE_ACCOUNT: 'test.user@icloud.com', ICLOUD_PASSWORD: pass, ICLOUD_MAIL_ADDRESS: '${user_config.mail_address}', ICLOUD_TEST_IMAP_PORT: String(iport), ICLOUD_TEST_SMTP_PORT: String(smtp.server.address().port), MAIL_SENDER_NAME: 'Test User', ICLOUD_TEST_CALDAV_URL: `http://localhost:${p1}` } })); return c; };
const c = await go(PASS);
const call = async (name, args = {}, cl = c) => { const r = await cl.callTool({ name, arguments: args }); const t = r.content[0].text; if (r.isError) return { error: t }; return JSON.parse(t.slice(t.indexOf('\n'))); };
// Sending always takes two steps: a preview that sends nothing, then the same call with its code.
const send = async (args) => { const n = got.length, p = await call('send_mail', args); if (p.error) return p; assert(p.nothing_sent && p.confirm_code); assert.equal(got.length, n, 'a preview must not send'); return call('send_mail', { ...args, confirm_code: p.confirm_code }); };
const { tools } = await c.listTools(); assert(tools.length === (INFO ? 13 : 15) && tools.every((t) => t.annotations.readOnlyHint === ['list_mail_folders', 'search_mail', 'read_mail', 'list_calendars', 'list_events'].includes(t.name)));
console.log(await call('list_mail_folders'));
const s = await call('search_mail'); console.log(s); assert.equal(s.messages.length, 2);
assert.equal((await call('search_mail', { from: 'bank' })).total_matches, 1);
const m = await call('read_mail', { id: s.messages[0].id }); console.log(m); assert(/Dîner vendredi/.test(m.text)); assert.equal(m.attachments[0].name, 'menu.pdf');
assert.equal((await call('search_mail', { unread_only: true })).total_matches, 2, 'reading must not mark as read');
const d1 = await call('save_draft', { to: ['lea@example.com'], text: 'Oui à vendredi', reply_to_id: s.messages[0].id }); console.log(d1); assert.equal(d1.subject, 'Re: Réservation');
const d2 = await call('save_draft', { to: ['lea@example.com'], bcc: ['b@example.com'], subject: 'Re: Réservation', text: 'Oui, à 19h', replace_draft_id: (await call('search_mail', { folder: 'Drafts' })).messages[0].id }); console.log(d2);
const dl = await call('search_mail', { folder: 'Drafts' }); assert.equal(dl.total_matches, 1); assert.equal((await call('read_mail', { folder: 'Drafts', id: dl.messages[0].id })).text.trim(), 'Oui, à 19h'); assert.equal(got.length, 0, 'drafts must not be sent');
const sm = await send( { to: ['lea@example.com'], bcc: ['b@example.com'], text: 'Oui, à 19h', reply_to_id: s.messages[0].id, draft_id: dl.messages[0].id }); console.log(sm);
assert.equal(got.length, 1); assert.deepEqual(got[0].rcpt, ['lea@example.com', 'b@example.com']); assert(!/^bcc:/im.test(got[0].d)); assert(/From: "?Test User"? <test.user@icloud.com>/.test(got[0].d));
assert.equal((await call('search_mail', { folder: 'Drafts' })).total_matches, 0); assert.equal((await call('search_mail', { folder: 'Sent' })).total_matches, 1); assert.equal((await call('search_mail')).total_matches, 2);
const miss = await send( { to: ['lea@example.com'], subject: 'x', text: 'y', draft_id: 99 }); assert(/not found/.test(miss.error)); assert.equal(got.length, 1);
const rej = await send( { to: ['lea@example.com'], subject: 'x', text: 'BREAK' }); console.log(rej); assert(/refused this email, so it was not sent/.test(rej.error)); assert.equal((await call('search_mail', { folder: 'Sent' })).total_matches, 1);
assert((await call('send_mail', { to: ['not-an-address'], subject: 'x', text: 'y' }).catch((e) => ({ error: e.message }))).error);
if (INFO) { const bad = await go('wrong-pass'); const r = await call('search_mail', {}, bad); assert(/Infomaniak refused/.test(r.error)); await testTools(true); console.log('ALL PASSED infomaniak'); process.exit(0); }
console.log(await call('list_calendars'));
const e = await call('list_events', { start: '2027-01-04', end: '2027-01-19' }); console.log(e);
assert.deepEqual(e.events.map((x) => [x.title, x.start]), [['Call NY', '2027-01-04 15:00'], ['Weekly moved', '2027-01-06 09:00'], ['Holiday', '2027-01-07'], ['Weekly', '2027-01-19 09:00']]);
assert.equal(e.events[2].end, '2027-01-08');
assert.deepEqual([...methods].filter((x) => !['PROPFIND', 'REPORT', 'GET'].includes(x)), []);
const bad = await go('wrong-pass'); for (const [n, a] of [['search_mail', {}], ['list_calendars', {}]]) { const r = await call(n, a, bad); console.log(n, r); assert(/Apple refused/.test(r.error)); }
await c.close(); await bad.close(); await testTools(false); console.log('ALL PASSED'); process.exit(0);
