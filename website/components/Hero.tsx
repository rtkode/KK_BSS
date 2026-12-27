'use client';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { preload } from 'react-dom';
import { afterLoad, Bars, Clip, TRAVEL } from './Bits';
import { Glyph } from './Glyphs';
import { COLOURS, NAME_MAX, useSite } from './Site';
import { useTry } from './Try';
import { scenes } from '@/lib/edition';
import { TONES } from '@/content/platform';
import { guessMarket, market } from '@/content/markets';
import { file, to } from '@/lib/links';

const STEP = 15.5, R = 3.05; // degrees between two screens, and the radius of the curve in screen heights
/** Where a screen stands on the curved wall: 0 is in front, the others bend towards the viewer. */
const place = (d: number): CSSProperties => {
  const a = d * STEP * Math.PI / 180;
  return { transform: `translate3d(${(Math.sin(a) * R * 100).toFixed(2)}cqh,0,${((1 - Math.cos(a)) * R * 100).toFixed(2)}cqh) rotateY(${(-d * STEP).toFixed(2)}deg)` };
};

/** A curved wall of brand owners. Each screen is one owner's world with one feature in it; typing a brand puts it on all of them. */
export function Hero() {
  const { name, edition, turn } = useSite(), brand = name.trim();
  // The surprise: a name brings its own world. Type "Harbour FC" and the stadium turns to the front.
  const own = brand ? guessMarket(brand)?.slug : undefined;
  const list = useMemo(() => scenes(edition, turn).map(s => { const mine = s.feature.scenes.find(x => x.market === own); return mine ? { ...s, ...mine } : s; }), [edition, turn, own]), n = list.length;
  const [at, setAt] = useState(0), [hold, setHold] = useState(false), [near, setNear] = useState(false), drag = useRef<{ x: number; moved: boolean } | null>(null);
  const { form, phone, up } = useTry('Your brand name');
  const front = ((at % n) + n) % n, now = list[front];
  useEffect(() => { let t = 0; const off = afterLoad(() => { t = window.setTimeout(() => setNear(true), 1800); }); return () => { off(); clearTimeout(t); }; }, []);
  useEffect(() => {
    if (hold || up || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = setInterval(() => { if (!document.hidden && scrollY < innerHeight * .6) setAt(i => i + 1); }, 4600);
    return () => clearInterval(t);
  }, [hold, up, at]);
  const go = (i: number) => setAt(a => { let d = ((i - a) % n + n) % n; if (d > n / 2) d -= n; return a + d; });
  useEffect(() => { const i = list.findIndex(s => s.market === own); if (i >= 0) go(i); }, [own]); // eslint-disable-line react-hooks/exhaustive-deps
  const pull = {
    onPointerDown: (e: PointerEvent) => { drag.current = { x: e.clientX, moved: false }; },
    onPointerMove: (e: PointerEvent) => { const d = drag.current; if (d && e.buttons && Math.abs(e.clientX - d.x) > 70) { setAt(a => a + (e.clientX < d.x ? 1 : -1)); drag.current = { x: e.clientX, moved: true }; } },
    onClickCapture: (e: React.MouseEvent) => { if (drag.current?.moved) { e.preventDefault(); e.stopPropagation(); } drag.current = null; },
  };
  preload(file(`media/${list[0].market}-p.webp`), { as: 'image', fetchPriority: 'high' });
  return <section className="hero wall-hero" style={{ '--tone': TONES[now.market] } as CSSProperties}>
    <div className="wall-top">
      <h1><strong>People already love {brand || 'your brand'}.</strong> <em>Let them connect with it.</em></h1>
      <p className="lead">telko.lab is one platform to launch your own mobile service.<span className="rest"> You own the name, suppliers bring the network, we run everything in between.</span></p>
      {form}
    </div>
    <div className="wall" {...pull}>
      <ul aria-label="What telko.lab does, for whom">{list.map((s, i) => {
        let d = ((i - at) % n + n) % n; if (d > n / 2) d -= n;
        const m = market(s.market)!, on = d === 0;
        return <li key={s.feature.name} className={on ? 'on' : Math.abs(d) > 3 ? 'far' : ''} style={place(d)}>
          <a href={s.feature.to.startsWith('/#') ? s.feature.to.slice(1) : to(s.feature.to)} draggable={false} tabIndex={on ? 0 : -1} aria-hidden={!on} onClick={e => { if (!on) { e.preventDefault(); go(i); } }}>
            {(near || Math.abs(d) < 2) && <img src={file(`media/${s.market}-p.webp`)} alt="" draggable={false} width="592" height="720" />}
            {on && near && <Clip name={s.market} bare />}
            <span className="sign"><Bars /><b>{brand || m.sample}</b></span>
            <span className="feat"><Glyph of={s.feature.name} /><b>{s.feature.name}</b><span>{s.line}</span></span>
          </a></li>;
      })}</ul>
      {phone}
    </div>
    <div className="wall-names">
      <button className="stop" aria-label={hold ? 'Let the wall move' : 'Stop the wall'} aria-pressed={hold} onClick={() => setHold(!hold)}>{hold ? '▶' : '❚❚'}</button>
      {list.map((s, i) => <button key={s.feature.name} aria-pressed={i === front} onClick={() => { setHold(true); go(i); }}>{s.feature.name}</button>)}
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
