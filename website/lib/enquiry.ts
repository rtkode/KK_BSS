// Shared by the form's server route and the tests.
import { VISIT_KEYS, tidy, type Visit } from './campaign.ts';
type Asked = { name: string; email: string; company: string; country: string; market: string; size: string; message: string; brand: string; page: string };
export type Enquiry = Asked & Visit;
const LIMITS: Record<keyof Asked, number> = { name: 100, email: 200, company: 150, country: 80, market: 60, size: 40, message: 3000, brand: 40, page: 120 };

export const looksLikeEmail = (s: string) => /^[^\s@<>,;:"]+@[^\s@<>,;:"]+\.[^\s@<>,;:"]{2,}$/.test(s);

export function readEnquiry(body: unknown): { ok: true; value: Enquiry } | { ok: false; field: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, field: 'form' };
  const v = {} as Enquiry;
  for (const k of Object.keys(LIMITS) as (keyof Asked)[]) {
    const raw = (body as Record<string, unknown>)[k] ?? '';
    if (typeof raw !== 'string') return { ok: false, field: k };
    // control characters never belong in a form field; only the message keeps its line breaks
    const s = raw.replace(k === 'message' ? /[\u0000-\u0009\u000b-\u001f\u007f]/g : /[\u0000-\u001f\u007f]/g, ' ').trim();
    if (s.length > LIMITS[k]) return { ok: false, field: k };
    v[k] = s;
  }
  if (!v.name) return { ok: false, field: 'name' };
  if (!looksLikeEmail(v.email)) return { ok: false, field: 'email' };
  // Where the visitor came from is only shortened: a strange link must never cost us an enquiry.
  for (const k of VISIT_KEYS) v[k] = tidy((body as Record<string, unknown>)[k]);
  return { ok: true, value: v };
}

/** One CSV cell. A leading = + - @ would run as a formula in Excel, so it gets a quote mark in front. */
export const cell = (s: string) => `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;

/** At most `max` calls per key in `ms`. */
export function limiter(max: number, ms: number) {
  const seen = new Map<string, number[]>();
  return (key: string, now = Date.now()) => {
    const t = (seen.get(key) || []).filter(x => now - x < ms);
    if (seen.size > 5000) seen.clear();
    if (t.length >= max) { seen.set(key, t); return false; }
    t.push(now); seen.set(key, t); return true;
  };
}
