'use client';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { TRAVEL, Dotted } from './Bits';
import { COLOURS, NAME_MAX, inkOn, useSite } from './Site';
import { Art, Mark } from './Looks';
import { market } from '@/content/markets';
import { DESIGNS, another, deepOf, designAt, isRed, litOf } from '@/lib/design';

const LAST = 'tl-look';
/** On the homepage every design belongs to another kind of partner, until the visitor types a name. */
const PARTNERS: Record<string, string> = { stadium: 'clubs', maison: 'hotels', pop: 'communities', arcade: 'gaming', press: 'media', studio: 'corporates', wander: 'travel', record: 'music' };
/**
 * The visitor's own brand on a SIM, a shop and a message, in one of eight designs.
 * Every visit opens on another one, a new name gets another one, and they change by themselves until the visitor takes over.
 */
export function Studio({ plans, sample = 'Your Brand', start = 0, home }: { plans?: [string, string][]; sample?: string; start?: number; home?: boolean }) {
  const { name, colour, setName, setColour, ready } = useSite(), [copied, setCopied] = useState('');
  const [at, setAt] = useState(designAt(start)), [mine, setMine] = useState(false), [held, setHeld] = useState(false);
  const box = useRef<HTMLDivElement>(null), over = useRef(false), known = useRef<string | null>(null);
  const d = DESIGNS[at], partner = home ? market(PARTNERS[d.id]) : undefined, n = name || partner?.sample || sample, own = mine || colour !== COLOURS[0], c = own ? colour : d.colour;
  const list = plans || partner?.plans || [['Everyday', '5 GB with calls and texts'], ['Plus', '30 GB with calls and texts'], TRAVEL];
  const letter = (Array.from(n.trim())[0] || 'Y').toUpperCase();

  useEffect(() => { // Picked after loading, so the page itself stays the same for everybody.
    const q = Number(new URLSearchParams(location.search).get('design'));
    if (q >= 1 && q <= DESIGNS.length) { setAt(q - 1); setHeld(true); return; }
    let last = designAt(start); try { last = Number(localStorage.getItem(LAST) ?? last) || 0; } catch { /* private window */ }
    setAt(another(last));
  }, [start]);
  useEffect(() => { try { localStorage.setItem(LAST, String(at)); } catch { /* private window */ } }, [at]);
  useEffect(() => { // Another brand, another design.
    if (!ready) return;
    if (known.current === null || known.current === name) { known.current = name; return; }
    const t = setTimeout(() => { known.current = name; if (name) setAt(a => another(a)); }, 900);
    return () => clearTimeout(t);
  }, [name, ready]);
  useEffect(() => {
    if (held || matchMedia('(prefers-reduced-motion:reduce)').matches) return;
    let seen = false, turns = 0;
    const eye = new IntersectionObserver(e => { seen = e[0].isIntersecting; }, { threshold: .35 }); if (box.current) eye.observe(box.current);
    const t = setInterval(() => { if (!seen || over.current || document.hidden) return; setAt(a => designAt(a + 1)); if (++turns >= DESIGNS.length) clearInterval(t); }, 4500);
    return () => { clearInterval(t); eye.disconnect(); };
  }, [held]);

  const share = async () => {
    const url = `${location.origin}${location.pathname}?brand=${encodeURIComponent(name)}&colour=${c.slice(1)}&design=${at + 1}&utm_source=visitor&utm_medium=share#studio`;
    try { await navigator.clipboard.writeText(url); setCopied('Link copied. It opens this site with your name in it.'); } catch { setCopied(url); }
  };
  const paint = (v: string) => { setMine(true); setHeld(true); setColour(v); };
  return <section id="studio" className="studio" data-look={d.id} data-red={isRed(c) || undefined} style={{ '--brand': c, '--brand-ink': inkOn(c), '--c': c, '--on': inkOn(c), '--dark': deepOf(c), '--lit': litOf(c), '--len': Math.max(8, n.length) } as CSSProperties}>
    <div className="studio-top">
      {home ? <div><h2><em>We white label</em> <strong><Dotted>our partners.</Dotted></strong></h2><p className="lead">Your name, your colours and your design on the SIM, the shop and every email.</p></div>
        : <h2><em>This is</em> <strong key={d.id} className="lk-type lk-name"><Dotted>{n}.</Dotted></strong></h2>}
      <div className="studio-form">
        <label htmlFor="brand-studio">Your brand name</label>
        <input id="brand-studio" value={name} maxLength={NAME_MAX} placeholder={home ? 'Your brand name' : sample} onChange={e => { setHeld(true); setName(e.target.value); }} />
        <fieldset><legend>Your colour</legend>{COLOURS.map((v, i) => <button type="button" key={v} style={{ background: v }} aria-label={['Teal', 'Red', 'Blue', 'Orange', 'Purple', 'Black'][i]} aria-pressed={own && v === colour} onClick={() => paint(v)} />)}
          <label className="any">Any<input type="color" id="brand-colour" value={c.toLowerCase()} onChange={e => paint(e.target.value)} /></label></fieldset>
        {name && <button type="button" className="btn line" onClick={share}>Copy a link with your brand</button>}
        <p role="status">{copied}</p>
      </div>
    </div>
    <div ref={box} onPointerEnter={e => { over.current = e.pointerType === 'mouse'; }} onPointerLeave={() => { over.current = false; }}><div className="desk" key={d.id}>
      <figure className="simbox"><div className="sim"><Art id={d.id} /><Mark id={d.id} letter={letter} /><p><b className="lk-type">{n}</b><span>mobile</span></p><svg className="chip" viewBox="0 0 60 46" aria-hidden="true"><rect x="1" y="1" width="58" height="44" rx="8" fill="#E9C77B" /><path d="M1 16h18M1 30h18M41 16h18M41 30h18M19 1v44M41 1v44" stroke="#8D6A21" strokeWidth="1.5" /></svg></div><figcaption>A real SIM card with your name on it.</figcaption></figure>
      <figure><div className="shop"><header><Mark id={d.id} letter={letter} /><b className="lk-type">{n}</b><span>Plans</span><span>Help</span></header><div className="shop-hero"><Art id={d.id} /><p className="lk-type">{d.line(n)}</p></div><div className="plans">{list.map((p, i) => <div className="plan" key={p[0]}><p><b className="lk-type">{p[0]}</b>{p[1]}</p><button type="button" tabIndex={-1} aria-hidden="true">{i === 2 ? d.buy : d.pick}</button></div>)}</div></div><figcaption>Your shop, on your own web address.</figcaption></figure>
      <figure><div className="mail"><div className="from"><Mark id={d.id} letter={letter} /><p><b className="lk-type">{n}</b>to you</p></div><h3 className="lk-type">{d.ready}</h3><div className="qr" aria-hidden="true">{QR.map((v, i) => <i key={i} className={v ? 'x' : ''} />)}</div><p>Scan this code to switch on your eSIM.</p></div><figcaption>Or an eSIM, sent by email with a code to scan.</figcaption></figure>
    </div></div>
    <div className="lk-next">
      {home ? <p key={d.id} className="lk-who lk-type">{n}</p> : <p><em>We white label</em> <strong>our partners.</strong></p>}
      <button type="button" onClick={() => { setHeld(true); setAt(a => designAt(a + 1)); }}><span>Show another design</span><i aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12h13M12.5 6l6 6-6 6" /></svg></i></button>
    </div>
  </section>;
}
// A drawing of a code, not one that can be scanned.
const QR = Array.from({ length: 169 }, (_, i) => { const x = i % 13, y = (i / 13) | 0, f = (a: number, b: number) => x >= a && x < a + 4 && y >= b && y < b + 4; const e = (a: number, b: number) => x === a || x === a + 3 || y === b || y === b + 3; if (f(0, 0)) return e(0, 0); if (f(9, 0)) return e(9, 0); if (f(0, 9)) return e(0, 9); return (x * 7 + y * 5 + x * y * 3) % 5 < 2; });
