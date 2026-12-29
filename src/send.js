import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { simpleParser } from 'mailparser';
import { convert } from 'html-to-text';
import { randomUUID, createHash } from 'node:crypto';
import { account, provider, testSmtpPort } from './config.js';
import { withMail } from './mail.js';
import { fail, codeFor, special, removeExactly } from './common.js';
import { readFiles } from './files.js';

const MAX_DRAFT = 50 * 1024 * 1024;
const folderFor = async (c, use, fallback) => special(await c.list(), use) || fallback;
const show = (l) => (l?.length ? l.map((a) => (typeof a === 'string' ? a : a.name ? `${a.name} <${a.address}>` : a.address)) : undefined);
const address = (a) => (typeof a === 'string' ? a : a.address);
const listFiles = (l) => (l.length ? l.map((x) => ({ name: x.filename, bytes: x.content.length })) : undefined);

// Reads a draft so that anything the user does not change is kept: people, text, layout, attachments and reply links.
async function loadDraft(c, drafts, id) {
  const lock = await c.getMailboxLock(drafts, { readOnly: true });
  try {
    const info = await c.fetchOne(id, { uid: true, size: true }, { uid: true });
    if (!info) throw fail('That draft was not found in the Drafts folder. Nothing was changed.');
    if (info.size > MAX_DRAFT) throw fail('That draft is too large to change here (over 50 MB). Nothing was changed.');
    const p = await simpleParser((await c.fetchOne(id, { source: true }, { uid: true })).source, { skipHtmlToText: true, keepCidLinks: true });
    const all = (f) => [].concat(f || []).flatMap((x) => x.value).flatMap((x) => x.group || [x]).filter((x) => x.address).map(({ name, address: a }) => ({ name, address: a }));
    const text = (p.text?.trim() ? p.text : p.html ? convert(p.html, { wordwrap: false, selectors: [{ selector: 'img', format: 'skip' }] }) : '').trimEnd();
    return {
      to: all(p.to), cc: all(p.cc), bcc: all(p.bcc), subject: p.subject, text, html: p.html || undefined,
      inReplyTo: p.inReplyTo, references: p.references,
      attachments: p.attachments.map((x, i) => ({ filename: x.filename || `attachment-${i + 1}`, content: x.content, contentType: x.contentType, cid: x.related ? x.cid : undefined, contentDisposition: x.related ? 'inline' : 'attachment' })),
    };
  } finally { lock.release(); }
}

async function compose(c, a, old) {
  const { mailUser, senderName } = account();
  const pick = (k) => a[k] ?? old?.[k];
  const html = a.text === undefined ? old?.html : undefined; // new text replaces the old layout
  let kept = old?.attachments || [];
  const gone = a.remove_attachments || [], unknown = gone.filter((n) => !kept.some((x) => x.filename === n));
  if (unknown.length) throw fail(`Not attached to that draft: ${unknown.join(', ')}. Nothing was changed.`);
  kept = kept.filter((x) => !gone.includes(x.filename));
  if (!html) kept = kept.map((x) => ({ ...x, cid: undefined, contentDisposition: 'attachment' }));
  const msg = {
    from: senderName ? { name: senderName, address: mailUser } : mailUser, to: pick('to'), cc: pick('cc'), bcc: pick('bcc'), subject: pick('subject'), text: pick('text'), html,
    attachments: [...kept, ...await readFiles(a.attach_files)], inReplyTo: old?.inReplyTo, references: old?.references,
    date: new Date(), messageId: `<${randomUUID()}@${mailUser.split('@')[1]}>`, disableFileAccess: true, disableUrlAccess: true,
  };
  if (a.reply_to_id) {
    const lock = await c.getMailboxLock(a.reply_to_folder, { readOnly: true });
    try {
      const m = await c.fetchOne(a.reply_to_id, { envelope: true, headers: ['references'] }, { uid: true });
      if (!m) throw fail('The email to reply to was not found in that folder.');
      const id = m.envelope.messageId, refs = m.headers?.toString().replace(/\r?\n\s+/g, ' ').match(/<[^<>\s]+>/g) || [];
      if (id) { msg.inReplyTo = id; msg.references = [...refs, id]; }
      if (!msg.subject) msg.subject = /^re:/i.test(m.envelope.subject || '') ? m.envelope.subject : `Re: ${m.envelope.subject || ''}`;
    } finally { lock.release(); }
  }
  return msg;
}
const build = (msg, keepBcc) => new Promise((ok, no) => { const m = new MailComposer(msg).compile(); m.keepBcc = keepBcc; m.build((e, b) => (e ? no(e) : ok(b))); });
const describe = (msg) => ({ to: show(msg.to), cc: show(msg.cc), bcc: show(msg.bcc), subject: msg.subject, text: msg.text, keeps_original_layout: msg.html ? true : undefined, attachments: listFiles(msg.attachments) });

// Only messages in the Drafts folder can ever be removed here, and only when a newer version replaces them or they are sent.
async function removeDraft(c, drafts, id) {
  const lock = await c.getMailboxLock(drafts);
  try { return await removeExactly(c, [id]); } finally { lock.release(); }
}

export const saveDraft = (a) => withMail(async (c) => {
  if (!a.replace_draft_id && !a.text) throw fail('Add the text of the email.');
  if (!a.replace_draft_id && a.remove_attachments?.length) throw fail('remove_attachments only works together with replace_draft_id. Nothing was changed.');
  const drafts = await folderFor(c, '\\Drafts', 'Drafts');
  const msg = await compose(c, a, a.replace_draft_id && await loadDraft(c, drafts, a.replace_draft_id));
  const r = await c.append(drafts, await build(msg, true), ['\\Draft', '\\Seen']);
  if (!r) throw fail('The draft could not be saved.');
  const old = a.replace_draft_id ? await removeDraft(c, drafts, a.replace_draft_id).catch(() => false) : undefined;
  return { saved: true, draft_id: r.uid, folder: drafts, old_version_removed: old, ...describe(msg) };
});

export const send = (a) => withMail(async (c) => {
  const { mailUser, pass } = account();
  if (!a.draft_id && a.remove_attachments?.length) throw fail('remove_attachments only works together with draft_id. Nothing was sent.');
  const drafts = await folderFor(c, '\\Drafts', 'Drafts');
  const msg = await compose(c, a, a.draft_id && await loadDraft(c, drafts, a.draft_id));
  const people = [msg.to, msg.cc, msg.bcc].flatMap((l) => (l || []).map(address));
  if (!msg.to?.length) throw fail('Add at least one recipient. Nothing was sent.');
  if (!msg.subject) throw fail('Add a subject. Nothing was sent.');
  if (!msg.text?.trim() && !msg.html) throw fail('Add the text of the email. Nothing was sent.');
  const details = { from: mailUser, ...describe(msg) };
  // The code covers the contents of the files and the layout too, so what is sent is exactly what was shown.
  const code = codeFor('send', details, msg.html || '', msg.inReplyTo || '', a.draft_id || 0, msg.attachments.map((x) => createHash('sha256').update(x.content).digest('hex')));
  if (a.confirm_code !== code) return {
    preview: true, nothing_sent: true, will_send: details, draft_removed_after_sending: a.draft_id ? true : undefined, confirm_code: code,
    next_step: 'Show the user the exact recipients, subject, text and attachments, and wait for a clear yes in the chat for this email. Then call again with the same input plus this confirm_code.',
  };
  const raw = await build(msg, false);
  const smtp = nodemailer.createTransport({
    ...(testSmtpPort ? { host: '127.0.0.1', port: testSmtpPort, secure: false, ignoreTLS: true } : provider.smtp),
    auth: { user: mailUser, pass }, connectionTimeout: 20000, greetingTimeout: 15000, socketTimeout: 60000, disableFileAccess: true, disableUrlAccess: true,
  });
  let info;
  try { info = await smtp.sendMail({ envelope: { from: mailUser, to: people }, raw }); }
  catch (e) {
    if (e.code === 'EAUTH') e.authenticationFailed = true;
    else if (e.responseCode >= 400) throw new Error(`The mail server refused this email, so it was not sent. Its answer: ${e.response || e.message}`);
    else if (e.command === 'DATA' || ['ETIMEDOUT', 'ESOCKET', 'ECONNECTION'].includes(e.code) && e.command !== 'CONN') throw fail('The connection broke while sending, so the email may or may not have gone out. Check with the recipient before sending again.');
    throw e;
  } finally { smtp.close(); }
  // From here the email is out: later problems are reported, never thrown, so nobody sends it twice.
  const sent = await folderFor(c, '\\Sent', 'Sent').catch(() => 'Sent');
  const copy = await c.append(sent, raw, ['\\Seen']).then(Boolean, () => false);
  const cleaned = a.draft_id ? await removeDraft(c, drafts, a.draft_id).catch(() => false) : undefined;
  return { sent: true, ...details, refused_recipients: info.rejected?.length ? info.rejected : undefined, copy_saved_in: copy ? sent : 'nowhere (the email was sent, but no copy could be saved)', draft_removed: cleaned };
});
