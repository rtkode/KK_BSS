// What a note from lib/watch.ts may hold, and how notes become the report. No files here, so the tests can use it.
import { DEEDS, PARTS, interestOf, pageName, type Deed } from '../content/parts.ts';
import { PAGES } from '../content/seo.ts';
import { tidy } from './campaign.ts';

/** One line in the file of a day. `who` is made from the address and browser with a secret of that day, which is thrown away the day after. */
export type Note = { at: string; who: string; view: string; first: boolean; page: string; secs: number; parts: Record<string, number>; deeds: Deed[]; source: string; medium: string; campaign: string; country: string; device: string };

const BOT = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|monitor|curl|wget|python|scrapy|facebookexternalhit|phantom/i;
export const isRobot = (agent: string) => !agent || BOT.test(agent);
const MOST = 6 * 3600, seconds = (v: unknown) => (typeof v === 'number' && v > 0 ? Math.min(MOST, Math.round(v)) : 0);

let zones: Map<string, string> | undefined;
/** The country a time zone belongs to, "" when it is not clear. */
export function countryOf(zone: unknown) {
  if (typeof zone !== 'string' || !zone.includes('/') || zone.length > 60) return '';
  if (!zones) {
    zones = new Map();
    for (let a = 65; a < 91; a++) for (let b = 65; b < 91; b++) {
      const c = String.fromCharCode(a, b);
      try {
        if (Intl.getCanonicalLocales(`und-${c}`)[0] !== `und-${c}`) continue; // DD, SU and other codes of the past
        const l = new Intl.Locale(`und-${c}`) as Intl.Locale & { getTimeZones?: () => string[] | undefined; timeZones?: string[] }; // a method in new versions of Node, a value in older ones
        for (const z of (l.getTimeZones ? l.getTimeZones() : l.timeZones) || []) zones.set(z, zones.has(z) && zones.get(z) !== c ? '' : c);
      } catch { /* no such country */ }
    }
  }
  try { return zones.get(zone) || zones.get(new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone) || ''; } catch { return ''; }
}

/** Only pages, parts and deeds of this site get through, so nobody can write their own words into the report. */
export function readNote(body: unknown, who: string, agent: string, now = new Date()): Note | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>, page = b.page;
  if (typeof page !== 'string' || !Object.hasOwn(PAGES, page) || typeof b.view !== 'string' || !/^[0-9a-f]{12}$/.test(b.view)) return null;
  const parts: Record<string, number> = {};
  if (b.parts && typeof b.parts === 'object') for (const [k, v] of Object.entries(b.parts)) if (Object.hasOwn(PARTS, k) && seconds(v)) parts[k] = seconds(v);
  const short = (v: unknown) => tidy(v).slice(0, 60);
  return {
    at: now.toISOString(), who, view: b.view, first: b.first === true, page, secs: seconds(b.secs), parts,
    deeds: Array.isArray(b.deeds) ? (Object.keys(DEEDS) as Deed[]).filter(d => (b.deeds as unknown[]).includes(d)) : [],
    source: short(b.source) || 'direct', medium: short(b.medium), campaign: short(b.campaign), country: countryOf(b.zone),
    device: /ipad|tablet/i.test(agent) || (/android/i.test(agent) && !/mobile/i.test(agent)) ? 'Tablet' : /mobi|iphone/i.test(agent) || (typeof b.wide === 'number' && b.wide < 600) ? 'Phone' : 'Computer',
  };
}

export const spell = (s: number) => (s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min${s < 600 && s % 60 ? ` ${s % 60} s` : ''}` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`);
/** For people: "Banks and fintech 2 min 10 s, Homepage 40 s". */
export const sayTrail = (t = '') => t.split(' ').filter(Boolean).map(x => { const i = x.lastIndexOf(':'); return `${pageName(x.slice(0, i))} ${spell(+x.slice(i + 1))}`; }).join(', ');

export type Visit = { who: string; at: string; end: string; secs: number; pages: { page: string; secs: number }[]; deeds: Set<Deed>; source: string; campaign: string; country: string; device: string };
export type Row = { name: string; under?: string; visitors: number; secs: number };
type Tally = Map<string, { name: string; under?: string; who: Set<string>; secs: number }>;
const add = (t: Tally, key: string, name: string, who: string, secs: number, under?: string) => { let r = t.get(key); if (!r) t.set(key, r = { name, under, who: new Set(), secs: 0 }); r.who.add(who); r.secs += secs; };
const rows = (t: Tally): Row[] => [...t.values()].map(r => ({ name: r.name, under: r.under, visitors: r.who.size, secs: r.secs })).sort((a, b) => b.visitors - a.visitors || b.secs - a.secs || a.name.localeCompare(b.name));
/** Less than this and somebody was only passing. */
export const LOOKED = 3;

export function report(notes: Note[]) {
  const visits = new Map<string, Visit>(), views = new Set<string>(), days = new Map<string, Set<string>>();
  const topics: Tally = new Map(), pages: Tally = new Map(), parts: Tally = new Map(), looked = new Map<string, { who: string; page: string; part: string; secs: number }>();
  for (const n of notes) {
    // `who` changes every day by itself; the day in front keeps two days apart in any case
    const day = n.at.slice(0, 10), who = `${day} ${n.who}`; let v = visits.get(who);
    if (!v) visits.set(who, v = { who, at: n.at, end: n.at, secs: 0, pages: [], deeds: new Set(), source: n.source, campaign: n.campaign, country: n.country, device: n.device });
    v.end = n.at; v.secs += n.secs; n.deeds.forEach(d => v.deeds.add(d));
    const p = v.pages.at(-1); if (p?.page === n.page) p.secs += n.secs; else v.pages.push({ page: n.page, secs: n.secs });
    views.add(n.view); if (!days.has(day)) days.set(day, new Set()); days.get(day)!.add(who);
    add(pages, n.page, pageName(n.page), who, n.secs);
    const topic = interestOf(n.page); if (topic) add(topics, topic, topic, who, n.secs);
    for (const [k, s] of Object.entries(n.parts)) { const key = `${who} ${n.page} ${k}`, l = looked.get(key); if (l) l.secs += s; else looked.set(key, { who, page: n.page, part: k, secs: s }); }
  }
  for (const l of looked.values()) if (l.secs >= LOOKED) add(parts, `${l.page} ${l.part}`, PARTS[l.part], l.who, l.secs, pageName(l.page));
  const all = [...visits.values()], group = (of: (v: Visit) => string) => { const t: Tally = new Map(); for (const v of all) add(t, of(v), of(v), v.who, v.secs); return rows(t); };
  return {
    visitors: all.length, views: views.size, secs: all.reduce((n, v) => n + v.secs, 0), days: new Map([...days].map(([d, s]) => [d, s.size])),
    interests: rows(topics), pages: rows(pages), parts: rows(parts), sources: group(v => v.source), campaigns: group(v => v.campaign).filter(r => r.name), countries: group(v => v.country), devices: group(v => v.device),
    deeds: (Object.keys(DEEDS) as Deed[]).map(d => ({ id: d, visitors: all.filter(v => v.deeds.has(d)).length })), visits: all.sort((a, b) => b.end.localeCompare(a.end)),
  };
}
