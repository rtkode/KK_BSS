// Where a visitor came from. Kept in the browser tab only, and sent to us only together with an enquiry.
export const VISIT_KEYS = ['source', 'medium', 'campaign', 'content', 'term', 'referrer', 'landing'] as const;
export type Visit = Record<(typeof VISIT_KEYS)[number], string>;
export const MAX = 120;
export const tidy = (v: unknown) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim().slice(0, MAX) : '');

const SEARCH: [RegExp, string][] = [[/(^|\.)google\./, 'google'], [/(^|\.)bing\.com$/, 'bing'], [/(^|\.)duckduckgo\.com$/, 'duckduckgo'], [/(^|\.)yahoo\./, 'yahoo'], [/(^|\.)yandex\./, 'yandex'], [/(^|\.)ecosia\.org$/, 'ecosia'], [/(^|\.)baidu\.com$/, 'baidu']];
const SOCIAL: [RegExp, string][] = [[/(^|\.)instagram\.com$/, 'instagram'], [/(^|\.)(facebook\.com|fb\.me)$/, 'facebook'], [/(^|\.)(linkedin\.com|lnkd\.in)$/, 'linkedin'], [/(^|\.)(youtube\.com|youtu\.be)$/, 'youtube'], [/(^|\.)(x\.com|twitter\.com|t\.co)$/, 'x'], [/(^|\.)tiktok\.com$/, 'tiktok'], [/(^|\.)threads\.(net|com)$/, 'threads'], [/(^|\.)(whatsapp\.com|wa\.me)$/, 'whatsapp'], [/(^|\.)reddit\.com$/, 'reddit']];
const AI: [RegExp, string][] = [[/(^|\.)(chatgpt|openai)\.com$/, 'chatgpt'], [/(^|\.)perplexity\.ai$/, 'perplexity'], [/^gemini\.google\.com$/, 'gemini'], [/(^|\.)claude\.ai$/, 'claude'], [/^copilot\.microsoft\.com$/, 'copilot']];
const find = (list: [RegExp, string][], host: string) => list.find(([r]) => r.test(host))?.[1];

/** Campaign parameters win, then ad click marks, then the site that sent the visitor. */
export function visitFrom(href: string, referrer: string): Visit {
  const u = new URL(href), q = (k: string) => tidy(u.searchParams.get(k)), from = URL.canParse(referrer) ? new URL(referrer).hostname.replace(/^www\./, '') : '';
  const host = from === u.hostname.replace(/^www\./, '') ? '' : from;
  const guess = (): [string, string] => {
    if (['gclid', 'gbraid', 'wbraid'].some(k => u.searchParams.has(k))) return ['google', 'cpc'];
    if (u.searchParams.has('msclkid')) return ['bing', 'cpc'];
    if (!host) return ['direct', ''];
    const ai = find(AI, host), search = find(SEARCH, host), social = find(SOCIAL, host);
    return ai ? [ai, 'ai'] : search ? [search, 'organic'] : social ? [social, 'social'] : [tidy(host), 'referral'];
  };
  const [source, medium] = q('utm_source') ? [q('utm_source').toLowerCase(), q('utm_medium').toLowerCase()] : guess();
  return { source, medium, campaign: q('utm_campaign'), content: q('utm_content'), term: q('utm_term'), referrer: tidy(host), landing: tidy(u.pathname) };
}

/** The first page of a visit decides. A new campaign link opened later in the same tab replaces it. */
export const keepVisit = (saved: Visit | null, href: string, referrer: string): Visit =>
  saved?.source && !new URL(href).searchParams.get('utm_source') ? saved : visitFrom(href, referrer);

const KEY = 'tl-from';
export function rememberVisit() {
  let saved: Visit | null = null;
  try { saved = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { /* broken or blocked */ }
  // A quick click can leave the first page before it was read. The page before, on this site, still tells.
  const before = document.referrer.startsWith(`${location.origin}/`) && document.referrer.includes('utm_source=') ? document.referrer : '';
  const v = !saved && before ? visitFrom(before, '') : keepVisit(saved, location.href, document.referrer);
  try { sessionStorage.setItem(KEY, JSON.stringify(v)); } catch { /* private window */ }
  return v;
}

/** "instagram, social, launch" for people to read. */
export const cameFrom = (v: Partial<Visit>) => [v.source, v.medium, v.campaign, v.content, v.term].filter(Boolean).join(', ');
