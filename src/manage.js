// Everything that changes existing emails or folders. Every action works on an explicit list of ids.
import { withMail, people } from './mail.js';
import { fail, codeFor, special, findFolder, guardOthers, removeExactly } from './common.js';

export const FREE_LIMIT = 10; // above this, a preview and its code are required

const emails = (n) => `${n} email${n === 1 ? '' : 's'}`;
const present = async (c, ids) => {
  const left = await c.search({ uid: ids.join(',') }, { uid: true });
  if (left === false) throw new Error('No answer from the server');
  return ids.filter((id) => left.includes(id));
};

// plan(list) returns { folder, action(n), key, always, run(c, ids) }. Nothing changes before run().
const bulk = (a, plan) => withMail(async (c) => {
  const p = plan(await c.list());
  const ids = [...new Set(a.ids)].sort((x, y) => x - y);
  const needsCode = p.always || ids.length > FREE_LIMIT;
  const lock = await c.getMailboxLock(p.folder, { readOnly: a.preview || (needsCode && !a.confirm_code) });
  try {
    const rows = [];
    for await (const m of c.fetch(ids.join(','), { uid: true, envelope: true }, { uid: true }))
      rows.push({ id: m.uid, date: m.envelope.date, from: people(m.envelope.from), subject: m.envelope.subject });
    rows.sort((x, y) => x.id - y.id);
    const missing = ids.filter((id) => !rows.some((r) => r.id === id));
    if (missing.length) throw fail(`These ids are not in "${p.folder}": ${missing.join(', ')}. Nothing was changed. Search the folder again to get current ids.`);
    const code = codeFor(p.key, p.folder, String(c.mailbox.uidValidity), ids);
    if (a.preview || (needsCode && a.confirm_code !== code)) return {
      preview: true, nothing_changed: true, will_do: p.action(emails(ids.length)), emails: rows,
      confirm_code: needsCode ? code : undefined,
      next_step: `Show the user this action and the full list, and wait for a clear yes in the chat. Then call again with the same input${needsCode ? ' plus this confirm_code' : ''} and without preview.`,
    };
    let extra;
    try { extra = await p.run(c, ids); }
    catch (e) {
      if (e.friendly) throw e;
      throw fail('The connection or the server failed during the change, so it may be only partly done. Look at the folders before trying again.');
    }
    return { done: p.action(emails(ids.length)), ...extra, emails: rows };
  } finally { lock.release(); }
});

async function relocate(c, ids, to) {
  if (!c.capabilities.has('MOVE')) await guardOthers(c, ids);
  const r = await c.messageMove(ids.join(','), to, { uid: true });
  const left = await present(c, ids);
  if (!r || left.length) {
    // Without MOVE the server copies first, then removes. Undo a leftover "deleted" mark so nothing disappears later.
    if (left.length) await c.messageFlagsRemove(left.join(','), ['\\Deleted'], { uid: true }).catch(() => {});
    throw fail(`${ids.length - left.length} of ${ids.length} emails were moved to "${to}". Still in the first folder: ${left.join(', ') || 'none'}. Nothing was lost, but look in "${to}" for copies before trying again.`);
  }
  const map = r.uidMap;
  return { now_in: to, new_ids: map?.size ? ids.map((id) => map.get(id)) : undefined, new_ids_note: map?.size ? undefined : `Search "${to}" to get the new ids.` };
}

const needTrash = (list) => {
  const t = special(list, '\\Trash');
  if (!t) throw fail('No Trash folder was found in this mailbox. Nothing was changed.');
  return t;
};

export const move = (a) => bulk(a, (list) => {
  const from = findFolder(list, a.folder).path, to = findFolder(list, a.to_folder).path;
  if (from === to) throw fail('The emails are already in that folder. Nothing was changed.');
  return { folder: from, key: ['move', to], action: (n) => `Move ${n} from "${from}" to "${to}"`, run: (c, ids) => relocate(c, ids, to) };
});

export const trash = (a) => bulk(a, (list) => {
  const from = findFolder(list, a.folder).path, to = needTrash(list);
  if (from === to) throw fail('These emails are already in the Trash. Nothing was changed. Only delete_forever removes them for good.');
  return { folder: from, key: ['trash', to], action: (n) => `Move ${n} from "${from}" to the Trash ("${to}")`,
    run: async (c, ids) => ({ ...await relocate(c, ids, to), to_undo: `restore_mail with new_ids and to_folder "${from}"` }) };
});

export const restore = (a) => bulk(a, (list) => {
  const from = needTrash(list), to = findFolder(list, a.to_folder).path;
  if (from === to) throw fail('Choose a folder other than the Trash. Nothing was changed.');
  return { folder: from, key: ['restore', to], action: (n) => `Restore ${n} from the Trash to "${to}"`, run: (c, ids) => relocate(c, ids, to) };
});

export const deleteForever = (a) => bulk(a, (list) => {
  const from = needTrash(list);
  return { folder: from, key: ['forever'], always: true, action: (n) => `Permanently delete ${n} from the Trash ("${from}"). This cannot be undone`,
    run: async (c, ids) => {
      const ok = await removeExactly(c, ids), left = await present(c, ids);
      if (!ok || left.length) {
        if (left.length) await c.messageFlagsRemove(left.join(','), ['\\Deleted'], { uid: true }).catch(() => {});
        throw fail(`${ids.length - left.length} of ${ids.length} emails were deleted for good. Still in the Trash: ${left.join(', ') || 'none'}.`);
      }
    } };
});

export const mark = (a) => bulk(a, (list) => {
  const { read, flagged } = a;
  if (read === undefined && flagged === undefined) throw fail('Say whether to mark as read or unread, or to flag or unflag. Nothing was changed.');
  const from = findFolder(list, a.folder).path;
  const words = [read === undefined ? '' : read ? 'read' : 'unread', flagged === undefined ? '' : flagged ? 'flagged' : 'not flagged'].filter(Boolean).join(' and ');
  const want = [['\\Seen', read], ['\\Flagged', flagged]].filter(([, v]) => v !== undefined);
  return { folder: from, key: ['mark', read ?? null, flagged ?? null], action: (n) => `Mark ${n} in "${from}" as ${words}`,
    run: async (c, ids) => {
      const range = ids.join(',');
      for (const [flag, on] of want) await (on ? c.messageFlagsAdd(range, [flag], { uid: true }) : c.messageFlagsRemove(range, [flag], { uid: true }));
      const wrong = [];
      for await (const m of c.fetch(range, { uid: true, flags: true }, { uid: true })) if (want.some(([flag, on]) => m.flags.has(flag) !== on)) wrong.push(m.uid);
      if (wrong.length) throw fail(`The mail server did not change these emails: ${wrong.join(', ')}. The others were changed.`);
    } };
});

function checkName(name, delimiter) {
  const n = name.trim();
  if (!n || /[\x00-\x1f\x7f*%]/.test(n) || (delimiter && n.includes(delimiter))) throw fail(`That folder name cannot be used. Leave out * and %${delimiter ? ` and ${delimiter}` : ''}. Nothing was changed.`);
  return n;
}
const taken = (list, path) => list.some((f) => f.path.toLowerCase() === path.toLowerCase());

export const createFolder = ({ name, inside }) => withMail(async (c) => {
  const list = await c.list();
  const delimiter = list.find((f) => f.delimiter)?.delimiter || '/';
  const parent = inside && list.find((f) => f.path === inside);
  if (inside && !parent) throw fail(`The folder "${inside}" was not found. Nothing was changed.`);
  const path = (parent ? parent.path + delimiter : '') + checkName(name, delimiter);
  if (taken(list, path)) throw fail(`The folder "${path}" already exists. Nothing was changed.`);
  const r = await c.mailboxCreate(path);
  if (!r?.created) throw fail(`The folder "${path}" already exists. Nothing was changed.`);
  return { created: r.path };
});

export const renameFolder = ({ folder, new_name }) => withMail(async (c) => {
  const list = await c.list(), f = list.find((x) => x.path === folder);
  if (!f) throw fail(`The folder "${folder}" was not found. Nothing was changed.`);
  const d = f.delimiter || '/', inner = list.filter((x) => x.path.startsWith(f.path + d));
  if (/^inbox$/i.test(f.path) || [f, ...inner].some((x) => x.specialUse)) throw fail('The Inbox, Sent, Drafts, Trash, Junk and Archive folders cannot be renamed. Nothing was changed.');
  const cut = f.path.lastIndexOf(d), path = f.path.slice(0, cut + 1) + checkName(new_name, d);
  if (path !== f.path && taken(list.filter((x) => x !== f), path) || path === f.path) throw fail(`The folder "${path}" already exists. Nothing was changed.`);
  const r = await c.mailboxRename(f.path, path);
  // Mail apps often show only "subscribed" folders, and servers keep that by name. Carry it over.
  for (const x of [f, ...inner]) if (x.subscribed) {
    await c.mailboxSubscribe(r.newPath + x.path.slice(f.path.length)).catch(() => {});
    await c.mailboxUnsubscribe(x.path).catch(() => {});
  }
  return { renamed: f.path, to: r.newPath, folders_inside_moved_too: inner.length || undefined };
});
