import { createDAVClient } from 'tsdav';
import ICAL from 'ical.js';
import { account, caldavUrl } from './config.js';

const DAY = 86400000;
async function open() {
  const { user, pass } = account();
  const c = await createDAVClient({ serverUrl: caldavUrl, credentials: { username: user, password: pass }, authMethod: 'Basic', defaultAccountType: 'caldav' });
  const all = await c.fetchCalendars();
  return { c, list: all.filter((x) => !x.components || x.components.includes('VEVENT')) };
}
const label = (x) => (typeof x.displayName === 'string' ? x.displayName : 'Untitled');
export const calendars = async () => (await open()).list.map((x) => ({ name: label(x) }));

const pad = (n) => String(n).padStart(2, '0');
const local = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const show = (t) => (t.isDate ? t.toString() : local(t.toJSDate()));
const ms = (t) => (t.isDate ? new Date(t.year, t.month - 1, t.day) : t.toJSDate()).getTime();

export function expand(ics, from, to, calendar) {
  const root = new ICAL.Component(ICAL.parse(ics));
  for (const tz of root.getAllSubcomponents('vtimezone')) ICAL.TimezoneService.register(tz);
  const all = root.getAllSubcomponents('vevent').map((v) => new ICAL.Event(v));
  const out = [];
  const add = (ev, start, end) => {
    if (ev.component.getFirstPropertyValue('status') === 'CANCELLED') return;
    const s = ms(start), e = ms(end);
    if (s >= to || (e > s ? e <= from : s < from)) return;
    const last = end.clone(); if (end.isDate && e > s) last.adjust(-1, 0, 0, 0);
    out.push({ at: s, calendar, title: ev.summary || '(no title)', start: show(start), end: show(last), all_day: start.isDate || undefined, location: ev.location || undefined,
      notes: ev.description ? ev.description.slice(0, 1000) : undefined, repeats: ev.isRecurring() || ev.isRecurrenceException() || undefined });
  };
  const masters = all.filter((e) => !e.isRecurrenceException());
  for (const ev of masters) {
    for (const x of all) if (x.isRecurrenceException() && x.uid === ev.uid) ev.relateException(x);
    if (!ev.isRecurring()) { add(ev, ev.startDate, ev.endDate); continue; }
    const it = ev.iterator();
    // Look a little past the end: a moved occurrence can start earlier than its original slot.
    for (let n = 0, t; n < 20000 && (t = it.next()); n++) {
      if (ms(t) > to + 60 * DAY) break;
      const d = ev.getOccurrenceDetails(t);
      add(d.item, d.startDate, d.endDate);
    }
  }
  for (const x of all) if (x.isRecurrenceException() && !masters.some((m) => m.uid === x.uid)) add(x, x.startDate, x.endDate);
  return out;
}

export async function events({ start, end, calendar }) {
  const d = (s) => { const [y, m, n] = s.split('-').map(Number); return new Date(y, m - 1, n); };
  const from = d(start), to = d(end); to.setDate(to.getDate() + 1);
  if (to <= from) throw new Error('The end date must not be before the start date.');
  if (to - from > 370 * DAY) throw new Error('Ask for one year or less at a time.');
  const { c, list } = await open();
  const use = calendar ? list.filter((x) => label(x).toLowerCase() === calendar.toLowerCase()) : list;
  if (!use.length) throw new Error(`No calendar found. Available: ${list.map(label).join(', ') || 'none'}`);
  const out = []; let unreadable = 0;
  for (const k of use) {
    const objs = await c.fetchCalendarObjects({ calendar: k, timeRange: { start: from.toISOString(), end: to.toISOString() } });
    for (const o of objs) { if (!o.data) continue; try { out.push(...expand(o.data, +from, +to, label(k))); } catch { unreadable++; } }
  }
  out.sort((a, b) => a.at - b.at);
  return { time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone, total: out.length, unreadable: unreadable || undefined, events: out.slice(0, 300).map(({ at, ...e }) => e) };
}
