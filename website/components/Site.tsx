'use client';
// What every page shares: the visitor's own brand name and colour, and the look of this week's edition.
import { createContext, useContext, useEffect, useState, type ReactNode, type CSSProperties } from 'react';
import { rememberVisit } from '@/lib/campaign';
import { did, watch } from '@/lib/watch';
import { editionOf, look, nextTurn } from '@/lib/edition';

type Site = { name: string; colour: string; setName: (s: string) => void; setColour: (s: string) => void; edition: number; turn: number; shuffle: () => void; ready: boolean };
const Ctx = createContext<Site>(null!);
export const useSite = () => useContext(Ctx);

export const COLOURS = ['#00857E', '#EF3938', '#2446E8', '#FF7A1A', '#8B2FD6', '#101615'];
/** Black or white text, whichever reads better on this colour. */
export const inkOn = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(i => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; });
  return .2126 * r + .7152 * g + .0722 * b > .3 ? '#06100F' : '#FFFFFF';
};
/** A SIM card stores a network name (SPN) of 16 characters at most, and that is also what fits on the phone. */
export const NAME_MAX = 16;
const clean = (s: string) => s.replace(/[\u0000-\u001f<>]/g, '').slice(0, NAME_MAX);
const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private window */ } };

export function SiteProvider({ built, children }: { built: number; children: ReactNode }) {
  const [name, nameSet] = useState(''), [colour, colourSet] = useState(COLOURS[0]);
  const [edition, setEdition] = useState(built), [turn, setTurn] = useState(0), [ready, setReady] = useState(false);
  useEffect(() => {
    rememberVisit();
    const q = new URLSearchParams(location.search), now = Date.now();
    const saved = (() => { try { return JSON.parse(read('tl-brand') || '{}'); } catch { return {}; } })();
    const n = q.get('brand') ?? saved.name, c = q.get('colour') ? `#${q.get('colour')}` : saved.colour;
    if (typeof n === 'string') nameSet(clean(n));
    if (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)) colourSet(c);
    const v = nextTurn(read('tl-visit'), now); write('tl-visit', JSON.stringify(v));
    setEdition(editionOf(now)); setTurn(v.turn); setReady(true);
  }, []);
  useEffect(() => watch(), []);
  useEffect(() => { if (ready) write('tl-brand', JSON.stringify({ name, colour })); }, [name, colour, ready]);
  useEffect(() => { // Tells the next page that it was opened from here, so the logo opening stays with loading the site.
    const note = (e: MouseEvent) => { const a = (e.target as Element).closest?.('a[href]') as HTMLAnchorElement | null; if (a && !a.target && a.origin === location.origin && !e.metaKey && !e.ctrlKey && !e.shiftKey) try { sessionStorage.setItem('tl-link', String(Date.now())); } catch { /* private window */ } };
    addEventListener('click', note, true); return () => removeEventListener('click', note, true);
  }, []);
  const l = look(edition, turn);
  return <Ctx.Provider value={{ name, colour, setName: s => { did('brand'); nameSet(clean(s)); }, setColour: colourSet, edition, turn, shuffle: () => setTurn(t => t + 1), ready }}>
    <div className="site" style={{ '--field': l.field, '--field-ink': l.ink, '--brand': colour, '--brand-ink': inkOn(colour) } as CSSProperties}>{children}</div>
  </Ctx.Provider>;
}
