'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';

const THINGS: [string, ReactNode][] = [
  ['Milk', <svg key="m" viewBox="0 0 100 180"><path d="M14 62 34 22h40l16 40v112H14Z" fill="#fff" /><path d="M34 6h40v18H34Z" fill="#DDE7F0" /><path d="M66 62 74 22l16 40v112H66Z" fill="#DCE6EF" /><path d="M14 104q20-14 40 0t36 0v70H14Z" fill="#2F6FD0" /><path d="M66 100q12-6 24 4v70H66Z" fill="#245AAC" /></svg>],
  ['Bread', <svg key="b" viewBox="0 0 200 120"><path d="M12 116V54C-6 26 22 6 48 10h112c30-4 48 24 30 44v62Z" fill="#C98241" /><path d="M24 108V52C10 32 28 18 50 20h30c28 0 42 18 28 34v54Z" fill="#F4D9A6" /><path d="M128 30q10 8 6 20M150 28q12 8 8 22M172 30q8 8 4 18" stroke="#A9652C" strokeWidth="5" fill="none" strokeLinecap="round" /></svg>],
  ['Oranges', <svg key="o" viewBox="0 0 170 120"><g fill="#F28C28"><circle cx="46" cy="78" r="40" /><circle cx="126" cy="78" r="40" /></g><circle cx="86" cy="46" r="42" fill="#FF9F3C" /><path d="M86 6q14-10 28 0-12 12-28 4Z" fill="#3E8E41" /><circle cx="70" cy="32" r="7" fill="#fff" opacity=".45" /></svg>],
  ['Coffee', <svg key="c" viewBox="0 0 110 170"><path d="M10 22h90v144H10Z" fill="#3B2A22" /><path d="M10 22 18 6h74l8 16Z" fill="#241812" /><path d="M10 66h90v58H10Z" fill="#E8B04B" /><path d="M55 78c16 4 16 30 0 36-16-6-16-32 0-36Zm0 4q-8 14 0 28" fill="#3B2A22" stroke="#E8B04B" strokeWidth="3" /></svg>],
];
const N = THINGS.length + 1;

/** The belt at the till. Groceries go by every week; the brand's own plan is the one that says every day. */
export function Belt({ brand }: { brand: string }) {
  const track = useRef<HTMLDivElement>(null), [at, setAt] = useState(N - 1);
  useEffect(() => {
    const el = track.current!, still = matchMedia('(prefers-reduced-motion: reduce)').matches; let id = 0, on = false, last = 0, x = (N - 1) * 1 + .35, was = -1;
    const place = () => { const kids = el.children as HTMLCollectionOf<HTMLElement>, gap = Math.max(210, innerWidth / 4.6), mid = innerWidth / 2; const step = Math.floor(x + .5);
      for (let i = 0; i < kids.length; i++) { const k = i - (x % N) + (i - (x % N) < -N / 2 ? N : i - (x % N) > N / 2 ? -N : 0); kids[i].style.transform = `translateX(${mid + k * gap}px) translateX(-50%)`; }
      if (step !== was) { was = step; setAt(((step % N) + N) % N); } };
    const tick = (t: number) => { if (!on) return; id = requestAnimationFrame(tick); const dt = Math.min(60, t - last); last = t; const f = x - Math.floor(x + .5); x += dt / 1000 * (Math.abs(f) < .1 ? .16 : .8); place(); }; // slower where the scanner reads
    const io = new IntersectionObserver(([e]) => { cancelAnimationFrame(id); on = e.isIntersecting && !still; if (on) { last = performance.now(); id = requestAnimationFrame(tick); } }); io.observe(el);
    if (still) x = N - 1; place(); addEventListener('resize', place); return () => { on = false; cancelAnimationFrame(id); io.disconnect(); removeEventListener('resize', place); };
  }, []);
  const own = at === N - 1;
  return <div className="belt"><p className={`till${own ? ' own' : ''}`} key={at}><b>{own ? `${brand}, 10 GB` : THINGS[at][0]}</b><span>{own ? 'Every day' : 'Every week'}</span></p><i className={`beam${own ? ' own' : ''}`} key={`b${at}`} />
    <div ref={track} className="goods">{THINGS.map(([k, d]) => <div key={k} className={`good g-${k.toLowerCase()}`}>{d}</div>)}<div className="good pack"><u /><b>{brand}</b><span>10 GB</span><svg viewBox="0 0 60 46"><rect x="1" y="1" width="58" height="44" rx="8" fill="#E9C77B" /><path d="M1 16h18M1 30h18M41 16h18M41 30h18M19 1v44M41 1v44" stroke="#8D6A21" strokeWidth="1.5" /></svg></div></div><i className="rubber" /></div>;
}
