import { createHash } from 'node:crypto';

// An error whose text is already written for the user, so index.js passes it on unchanged.
export const fail = (text) => Object.assign(new Error(text), { friendly: true });

// A short code tied to the exact action. A changed email list, folder, text or file gives another code,
// so an action can only run in the form that was previewed.
export const codeFor = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 10);

export const special = (list, use) => list.find((f) => f.specialUse === use)?.path;
export function findFolder(list, name) {
  const f = list.find((x) => x.path === name) || (/^inbox$/i.test(name) && list.find((x) => /^inbox$/i.test(x.path)));
  if (!f) throw fail(`The folder "${name}" was not found. Nothing was changed. Use list_mail_folders to see the exact names.`);
  if (f.flags?.has('\\Noselect') || f.flags?.has('\\NonExistent')) throw fail(`"${name}" only groups other folders and cannot hold emails. Nothing was changed.`);
  return f;
}

// A server without MOVE and UIDPLUS can only remove every email marked "deleted" in a folder at once.
// Stop if that would take emails nobody asked to remove (for example ones another mail app marked).
export async function guardOthers(c, ids) {
  if (c.capabilities.has('UIDPLUS')) return;
  const marked = await c.search({ deleted: true }, { uid: true });
  if (marked === false) throw fail('The mail server could not confirm that other emails are safe. Nothing was changed.');
  if (marked.some((id) => !ids.includes(id))) throw fail('Another mail app has marked other emails in this folder for removal, and this server would remove them too. Nothing was changed. Do this one in your mail app.');
}
// Removes exactly these emails for good from the open folder.
export async function removeExactly(c, ids) {
  await guardOthers(c, ids);
  return c.messageDelete(ids.join(','), { uid: true });
}
