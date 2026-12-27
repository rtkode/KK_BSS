'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Phone, Reel, TRAVEL } from './Bits';
import { COLOURS, NAME_MAX, useSite } from './Site';
import { covers } from '@/lib/edition';
import { guessMarket } from '@/content/markets';
import { to } from '@/lib/links';

export function Hero() {
  const { name, setName, edition, turn, shuffle } = useSite();
  const set = useMemo(() => covers(edition, turn), [edition, turn]);
  const [at, setAt] = useState(0), [hold, setHold] = useState(false), typed = useRef(false);
  useEffect(() => setAt(0), [set]);
  useEffect(() => {
    if (hold || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = setInterval(() => { if (!document.hidden && scrollY < innerHeight) setAt(i => (i + 1) % 5); }, 8000);
    return () => clearInterval(t);
  }, [hold, set]);
  // The surprise: the cover follows the name. Type "Harbour FC" and the stadium appears.
  const guess = name && typed.current ? guessMarket(name) : undefined;
  const m = guess || set[at], shown = name || m.sample;
  return <section className="hero">
    <Reel name={m.slug} next={set[(at + 1) % 5].slug} />
    <div className="shade" />
    <div className="hero-in">
      <div className="hero-words">
        <h1 key={m.slug}><em>{m.soft}</em> <strong>{m.strong}</strong></h1>
        <div className="hero-row"><p className="lead">telko.lab gives any brand its own mobile service. Phone plans, travel data, a shop, payments and support, all under your name.</p>
        <form className="try" onSubmit={e => { e.preventDefault(); document.getElementById('studio')?.scrollIntoView({ behavior: 'smooth' }); }}>
          <p className="ask-name"><label htmlFor="brand-hero">Try your brand name</label><span>{name ? `${name.length} of ${NAME_MAX}` : `Up to ${NAME_MAX} characters`}</span></p>
          <div><input id="brand-hero" value={name} maxLength={NAME_MAX} autoComplete="organization" placeholder="Your brand name" onFocus={() => setHold(true)} onChange={e => { typed.current = true; setName(e.target.value); }} /><button className="btn">Show me</button></div>
        </form></div>
      </div>
      <div className="hero-phone"><Phone name={shown} caret={!!name} /></div>
      <div className="covers">
        <button className="arrow" aria-label={hold ? 'Let covers change' : 'Hold this cover'} aria-pressed={hold} onClick={() => setHold(!hold)}>{hold ? '▶' : '❚❚'}</button>
        {set.map((c, i) => <button key={c.slug} aria-pressed={c === m} onClick={() => { typed.current = false; setAt(i); setHold(true); }}>{c.name}</button>)}
        <button className="dot" onClick={() => { typed.current = false; setHold(false); shuffle(); }}>New covers</button>
        <a href={to(`/${m.slug}`)}>See {m.name.toLowerCase()} <span aria-hidden="true">→</span></a>
      </div>
    </div>
  </section>;
}

/** The visitor's own brand on a SIM, a shop and a message. Runs on the same name everywhere on the site. */
export function Studio({ plans, sample = 'Your Brand' }: { plans?: [string, string][]; sample?: string }) {
  const { name, colour, setName, setColour } = useSite(), [copied, setCopied] = useState('');
  const n = name || sample, list = plans || [['Everyday', '5 GB with calls and texts'], ['Plus', '30 GB with calls and texts'], TRAVEL];
  const share = async () => {
    const url = `${location.origin}${location.pathname}?brand=${encodeURIComponent(name)}&colour=${colour.slice(1)}&utm_source=visitor&utm_medium=share#studio`;
    try { await navigator.clipboard.writeText(url); setCopied('Link copied. It opens this site with your name in it.'); } catch { setCopied(url); }
  };
  return <section id="studio" className="studio">
    <div className="studio-top">
      <h2><em>This is</em> <strong>{n}.</strong></h2>
      <div className="studio-form">
        <label htmlFor="brand-studio">Your brand name</label>
        <input id="brand-studio" value={name} maxLength={NAME_MAX} placeholder={sample} onChange={e => setName(e.target.value)} />
        <fieldset><legend>Your colour</legend>{COLOURS.map((c, i) => <button type="button" key={c} style={{ background: c }} aria-label={['Teal', 'Red', 'Blue', 'Orange', 'Purple', 'Black'][i]} aria-pressed={c === colour} onClick={() => setColour(c)} />)}
          <label className="any">Any<input type="color" id="brand-colour" value={colour} onChange={e => setColour(e.target.value)} /></label></fieldset>
        {name && <button type="button" className="btn line" onClick={share}>Copy a link with your brand</button>}
        <p role="status">{copied}</p>
      </div>
    </div>
    <div className="desk">
      <figure className="simbox"><div className="sim"><b>{n}</b><span>mobile</span><svg viewBox="0 0 60 46" aria-hidden="true"><rect x="1" y="1" width="58" height="44" rx="8" fill="#E9C77B" /><path d="M1 16h18M1 30h18M41 16h18M41 30h18M19 1v44M41 1v44" stroke="#8D6A21" strokeWidth="1.5" /></svg></div><figcaption>A real SIM card with your name on it.</figcaption></figure>
      <figure><div className="shop"><header><b>{n}</b><span>Plans</span><span>Help</span></header><div className="shop-hero"><p>Stay with {n}, everywhere.</p></div>{list.map((p, i) => <div className="plan" key={p[0]}><p><b>{p[0]}</b>{p[1]}</p><button type="button" tabIndex={-1}>{['Choose', 'Choose', 'Buy'][i]}</button></div>)}</div><figcaption>Your shop, on your own web address.</figcaption></figure>
      <figure><div className="mail"><p className="from"><i>{n.charAt(0).toUpperCase()}</i><span><b>{n}</b>to you</span></p><h3>Your plan is ready.</h3><div className="qr" aria-hidden="true">{QR.map((v, i) => <i key={i} className={v ? 'x' : ''} />)}</div><p>Scan this code to switch on your eSIM.</p></div><figcaption>Or an eSIM, sent by email with a code to scan.</figcaption></figure>
    </div>
  </section>;
}
// A drawing of a code, not one that can be scanned.
const QR = Array.from({ length: 169 }, (_, i) => { const x = i % 13, y = (i / 13) | 0, f = (a: number, b: number) => x >= a && x < a + 4 && y >= b && y < b + 4; const e = (a: number, b: number) => x === a || x === a + 3 || y === b || y === b + 3; if (f(0, 0)) return e(0, 0); if (f(9, 0)) return e(9, 0); if (f(0, 9)) return e(0, 9); return (x * 7 + y * 5 + x * y * 3) % 5 < 2; });
