'use client';
import { useEffect, useRef, useState } from 'react';
import { StoryPhone } from './Bits';
import { NAME_MAX, useSite } from './Site';
import { OPENINGS, STEPS } from '@/content/tale';

const PACE = .9; // screen heights of scrolling for each step
const ease = (v: number) => { const x = Math.min(1, Math.max(0, v)); return (x * x * (3 - 2 * x)).toFixed(4); };

/** The first screen and the story behind it. One phone stays in place while the page scrolls: close up at first, then at the name, then whole, with one thought beside it at a time. */
export function Tale() {
  const { name, setName, edition, turn } = useSite(), brand = name.trim() || 'Your Brand';
  const [at, setAt] = useState(0), box = useRef<HTMLElement>(null), stage = useRef<HTMLDivElement>(null);
  const [soft, strong] = OPENINGS[(edition - 1 + turn) % OPENINGS.length];
  useEffect(() => {
    let frame = 0;
    const read = () => {
      frame = 0;
      const { top, bottom } = box.current!.getBoundingClientRect(), s = stage.current!, tall = s.clientHeight, y = Math.max(0, -top) / (tall * PACE);
      s.style.setProperty('--z', ease(y)); s.style.setProperty('--k', ease(y - 1.05));
      s.classList.toggle('in', bottom > tall * .9);
      setAt(Math.min(STEPS.length, Math.round(y)));
    };
    const ask = () => { frame ||= requestAnimationFrame(read); };
    read(); addEventListener('scroll', ask, { passive: true }); addEventListener('resize', ask);
    return () => { cancelAnimationFrame(frame); removeEventListener('scroll', ask); removeEventListener('resize', ask); };
  }, []);
  const go = (i: number) => scrollTo({ top: box.current!.getBoundingClientRect().top + scrollY + i * stage.current!.clientHeight * PACE, behavior: 'smooth' });
  return <section className="tale" ref={box} style={{ height: `${(STEPS.length * PACE + 1) * 100}svh` }}>
    <div className="tale-stage in" data-at={at ? STEPS[at - 1].id : 'open'} ref={stage}>
      <div className="tale-open" inert={at > 0}>
        <h1><em>{soft}</em> <strong>{strong}</strong></h1>
        <p>telko.lab turns your brand into a mobile service.</p>
        <button className="more" onClick={() => go(1)}>See how</button>
      </div>
      {STEPS.map((s, i) => <article key={s.id} id={`step-${s.id}`} className={at === i + 1 ? 'on' : ''} inert={at !== i + 1}>
        <h2><em>{s.soft}</em> <strong>{s.strong}</strong></h2>
        <p>{s.line}</p>
        {s.id === 'name' && <div className="tale-name"><label htmlFor="brand-hero">Try your brand name</label><input id="brand-hero" value={name} maxLength={NAME_MAX} placeholder="Your brand name" autoComplete="organization" onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()} /></div>}
        {s.note && <small>{s.note}</small>}
      </article>)}
      <div className="tale-phone"><StoryPhone name={brand} screen={at ? STEPS[at - 1].screen : 'lock'} typing={at === 1} /></div>
      <i className="thread" aria-hidden="true" style={{ '--at': at / STEPS.length } as React.CSSProperties}><i /></i>
    </div>
  </section>;
}
