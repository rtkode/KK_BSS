'use client';
import { useEffect, useRef, useState } from 'react';
import { AppPhone } from './Bits';
import { Glyph } from './Glyphs';
import { useSite } from './Site';
import { APP_POINTS, FEATURES, JOURNEY, ROLES, TRUST } from '@/content/platform';
import { to } from '@/lib/links';

/** The foot of the first screen: eight glass tiles. One steps forward at a time; pointing at a tile brings it to the front. */
export function Features({ still }: { still: boolean }) {
  const [on, setOn] = useState(0), [held, setHeld] = useState(false), r = useRef<HTMLUListElement>(null), n = FEATURES.length;
  useEffect(() => {
    if (still || held || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = setInterval(() => { if (!document.hidden && scrollY < innerHeight) setOn(i => (i + 1) % n); }, 3400);
    return () => clearInterval(t);
  }, [still, held, n]);
  // On small screens the tiles are a row to swipe; it follows the tile in front until someone touches it.
  useEffect(() => { const u = r.current, li = u?.children[on] as HTMLElement; if (u && u.scrollWidth > u.clientWidth + 2 && !held) u.scrollTo({ left: li.offsetLeft - u.offsetLeft - parseFloat(getComputedStyle(u).paddingLeft), behavior: 'smooth' }); }, [on, held]);
  return <ul className="glance" ref={r} aria-label="What telko.lab does" onPointerLeave={e => e.pointerType === 'mouse' && setHeld(false)} onTouchStart={() => setHeld(true)}>
    {FEATURES.map((f, i) => <li key={f.name} className={i === on ? 'on' : ''} onPointerEnter={e => { if (e.pointerType === 'mouse') { setHeld(true); setOn(i); } }}>
      <a href={f.to.startsWith('/#') ? f.to.slice(1) : to(f.to)} onFocus={() => { setHeld(true); setOn(i); }} onBlur={() => setHeld(false)}><Glyph of={f.name} /><b>{f.name}</b><span>{f.line}</span></a></li>)}
  </ul>;
}

/** Who does what, and one sale that travels between them. It plays once when it comes into view, then waits for a click. */
export function OnePlatform() {
  const [at, setAt] = useState(0), r = useRef<HTMLDivElement>(null), t = useRef(0);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const seen = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      seen.disconnect();
      t.current = window.setInterval(() => setAt(i => { if (i + 2 > JOURNEY.length - 1) clearInterval(t.current); return Math.min(i + 1, JOURNEY.length - 1); }), 3800);
    }, { threshold: .5 });
    if (r.current) seen.observe(r.current);
    return () => { seen.disconnect(); clearInterval(t.current); };
  }, []);
  const step = JOURNEY[at], col = ROLES.findIndex(x => x.id === step.at);
  return <section className="one" id="how">
    <div className="one-top"><h2><strong>One platform</strong> <em>between your brand and the network.</em></h2>
      <p className="lead">You bring the brand and the people who trust it. Suppliers bring the mobile network. telko.lab connects the two, and runs the service day after day.</p></div>
    <div className="roles" ref={r} style={{ '--at': col } as React.CSSProperties}>
      <i className="runner" aria-hidden="true" />
      {ROLES.map(x => <article key={x.id} className={`${x.id}${x.id === step.at ? ' on' : ''}`}><h3>{x.name} <em>{x.does}</em></h3><ul>{x.points.map(p => <li key={p}>{p}</li>)}</ul></article>)}
    </div>
    <div className="sale">
      <h3>Follow one sale</h3>
      <div className="sale-steps">{JOURNEY.map((j, i) => <button key={j.name} aria-pressed={i === at} onClick={() => { clearInterval(t.current); setAt(i); }}>{j.name}</button>)}</div>
      <p key={at}>{step.line}</p>
    </div>
  </section>;
}

export function MobileApp() {
  const { name } = useSite();
  return <section className="own-app" id="app">
    <div className="own-app-phone"><AppPhone name={name || 'Your Brand'} /></div>
    <div><h2><em>The app in their hand</em> <strong>has your name on it.</strong></h2>
      <p className="lead">telko.lab has its own branch for mobile apps. It develops the app your subscribers use, white label, in your brand. For most of them, that app is your company.</p>
      <dl>{APP_POINTS.map(p => <div key={p.name}><dt>{p.name}</dt><dd>{p.line}</dd></div>)}</dl>
      <button className="btn" onClick={() => { dispatchEvent(new CustomEvent('tl-idea', { detail: 'I would like to talk about a mobile app in our own brand.' })); document.getElementById('start')?.scrollIntoView({ behavior: 'smooth' }); }}>Talk about your app</button>
      <p className="fine">The screen is an example. What goes into your app is agreed with you.</p></div>
  </section>;
}

export const Trust = () => <section className="trust wide">
  <h2><em>It is your name on the line.</em> <strong>We treat it that way.</strong></h2>
  <ul>{TRUST.map(x => <li key={x.promise}><h3>{x.promise}</h3><p>{x.proof}</p></li>)}</ul>
</section>;
