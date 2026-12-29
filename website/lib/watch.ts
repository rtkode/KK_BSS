// Counts what is looked at on this page: seconds per part, and a few things people do. No cookies, and no number that
// recognises a visitor. The server gets a short note when the page is left or put aside. Kept out: browsers that ask not to
// be tracked, and those that opened any page with ?count=off (the team).
import type { Deed } from '@/content/parts';
import { PREVIEW } from './links';
import { rememberVisit } from './campaign';

const IDLE = 60_000, TRAIL = 'tl-trail';
let deed: (d: Deed) => void = () => {};
export const did = (d: Deed) => deed(d);

const asked = () => { const n = navigator as Navigator & { globalPrivacyControl?: boolean }; return n.globalPrivacyControl === true || n.doNotTrack === '1'; };
function off() {
  try {
    const q = new URLSearchParams(location.search).get('count');
    if (q === 'off') localStorage.setItem('tl-count', 'off'); else if (q === 'on') localStorage.removeItem('tl-count');
    return localStorage.getItem('tl-count') === 'off';
  } catch { return false; }
}

const readTrail = (): Record<string, number> => { try { return JSON.parse(sessionStorage.getItem(TRAIL) || '{}') || {}; } catch { return {}; } };
let unsaved = () => {};
/** The pages read in this tab, longest first: "/fintech:130 /:40". It leaves the browser only with an enquiry. */
export function trail() {
  unsaved();
  return Object.entries(readTrail()).filter(([, s]) => s > 1).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([p, s]) => `${p}:${s}`).join(' ');
}

export function watch() {
  if (PREVIEW || asked() || off()) return () => {};
  const page = location.pathname.replace(/(.)\/+$/, '$1');
  let view = '', first = true, seen = false, secs = 0, kept = 0, parts: Record<string, number> = {}, deeds = new Set<Deed>(), told = new Set<Deed>(), last = Date.now();
  const fresh = () => { view = Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join(''); first = true; seen = document.visibilityState === 'visible'; secs = kept = 0; parts = {}; deeds = new Set(); told = new Set(); last = Date.now(); };
  const save = () => {
    if (secs === kept) return;
    const t = readTrail(); t[page] = (t[page] || 0) + secs - kept; kept = secs;
    try { sessionStorage.setItem(TRAIL, JSON.stringify(t)); } catch { /* private window */ }
  };
  const tell = () => {
    save();
    if (!seen || (!first && !secs && !deeds.size)) return;
    const { source, medium, campaign } = rememberVisit();
    let zone = ''; try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* old browser */ }
    const note = { view, first, page, secs, parts, deeds: [...deeds], source, medium, campaign, zone, wide: screen.width };
    if (!navigator.sendBeacon?.('/api/seen', new Blob([JSON.stringify(note)], { type: 'application/json' }))) return;
    first = false; secs = kept = 0; parts = {}; deeds.forEach(d => told.add(d)); deeds = new Set();
  };
  const tick = () => {
    if (document.visibilityState !== 'visible') return;
    seen = true;
    const film = document.querySelector<HTMLVideoElement>('dialog[open] video');
    if (film && !film.paused) last = Date.now();
    if (Date.now() - last > IDLE) return; // left open, nobody there
    secs++;
    if (document.querySelector('dialog[open]')) return;
    const mid = innerHeight / 2;
    for (const el of document.querySelectorAll<HTMLElement>('[data-part]')) {
      const r = el.getBoundingClientRect(), id = el.dataset.part!;
      if (r.top <= mid && r.bottom > mid) { parts[id] = (parts[id] || 0) + 1; break; }
    }
  };
  const alive = () => { last = Date.now(); };
  const hide = () => { if (document.visibilityState === 'hidden') tell(); };
  const again = (e: PageTransitionEvent) => { if (e.persisted) fresh(); };
  const press = (e: MouseEvent) => {
    const a = (e.target as Element).closest?.('a[href]') as HTMLAnchorElement | null;
    if (a?.hasAttribute('download')) did('download'); else if (a?.protocol === 'mailto:') did('mail');
  };
  fresh(); deed = d => { if (!told.has(d)) deeds.add(d); }; unsaved = save;
  const clock = setInterval(tick, 1000), signs = ['pointerdown', 'pointermove', 'keydown', 'scroll', 'touchstart'] as const;
  signs.forEach(s => addEventListener(s, alive, { passive: true, capture: true }));
  document.addEventListener('visibilitychange', hide); addEventListener('pagehide', tell); addEventListener('pageshow', again); addEventListener('click', press, true);
  return () => {
    tell(); clearInterval(clock); deed = () => {}; unsaved = () => {}; signs.forEach(s => removeEventListener(s, alive, { capture: true }));
    document.removeEventListener('visibilitychange', hide); removeEventListener('pagehide', tell); removeEventListener('pageshow', again); removeEventListener('click', press, true);
  };
}
