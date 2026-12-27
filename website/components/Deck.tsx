'use client';
import { Children, useEffect, useRef, useState, type ReactNode } from 'react';
import { ESIM } from '@/content/story';

/** Full-screen slides that also work as a normal page. Arrow keys and the counter move one slide. */
export function Deck({ children }: { children: ReactNode }) {
  const r = useRef<HTMLDivElement>(null), n = Children.count(children), [at, setAt] = useState(0), [inside, setInside] = useState(true);
  const go = (i: number) => r.current?.children[Math.max(0, Math.min(n - 1, i))]?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  useEffect(() => {
    const f = () => { const k = [...r.current!.children].findIndex(e => e.getBoundingClientRect().bottom > innerHeight / 2); setInside(k >= 0); if (k >= 0) setAt(k); };
    f(); addEventListener('scroll', f, { passive: true }); return () => removeEventListener('scroll', f);
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (!inside || /input|textarea|select/i.test((e.target as HTMLElement).tagName)) return; const d = e.key === 'ArrowRight' || e.key === 'PageDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'PageUp' ? -1 : 0; if (d) { e.preventDefault(); go(at + d); } };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  });
  return <><div className="slides" ref={r}>{children}</div>{inside && <div className="pager"><button aria-label="Previous slide" disabled={!at} onClick={() => go(at - 1)}>←</button><span>{at + 1} of {n}</span><button aria-label="Next slide" disabled={at === n - 1} onClick={() => go(at + 1)}>→</button></div>}</>;
}

export function Share() {
  const [on, setOn] = useState(ESIM.points.length - 1), [y, v] = ESIM.points[on];
  return <figure className="chart"><figcaption><b>{v}%</b> of smartphone connections use an eSIM in {y}{y > 2025 ? ' (forecast)' : ''}</figcaption>
    <div className="cols-chart">{ESIM.points.map(([yr, p], i) => <button key={yr} className={i === on ? 'on' : ''} aria-label={`${yr}: ${p}%`} onMouseEnter={() => setOn(i)} onFocus={() => setOn(i)} onClick={() => setOn(i)}><span className="col"><i style={{ height: `${p / 55 * 100}%` }} /></span><small>{yr}</small></button>)}</div>
    <p className="src"><a href={ESIM.url}>{ESIM.source}</a>, worldwide</p></figure>;
}
