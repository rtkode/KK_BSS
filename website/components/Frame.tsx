'use client';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Logo } from './Bits';
import { Footer } from './Footer';
import { Arrive } from './Arrive';
import { PREVIEW, to } from '@/lib/links';
import { ITEMS, MENU } from '@/content/developers';

const LINKS = [['/platform', 'Platform'], ['/#markets', 'Markets'], ['/why', 'Why now'], ['/investors', 'Investors']];
/** Documentation and Resources, side by side. On computers a sheet under the header, opened by pointing or pressing; on phones it unfolds inside the menu. The dot goes to the line you point at. */
function Developers({ open, set }: { open: boolean; set: (on: boolean) => void }) {
  const box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null), pressed = useRef(false), wait = useRef(0), [at, setAt] = useState(0);
  const point = (on: boolean) => (e: React.PointerEvent) => {
    clearTimeout(wait.current);
    if (e.pointerType !== 'mouse' || !matchMedia('(min-width:901px)').matches || (pressed.current && open)) return;
    if (on && !open) pressed.current = false;
    wait.current = window.setTimeout(() => set(on), on ? 60 : 220);
  };
  useEffect(() => {
    if (!open) { pressed.current = false; return; }
    const out = (e: Event) => { if (!box.current?.contains(e.target as Node)) set(false); };
    const key = (e: KeyboardEvent) => { if (e.key !== 'Escape') return; if (box.current?.contains(document.activeElement)) button.current?.focus(); set(false); };
    addEventListener('pointerdown', out); addEventListener('focusin', out); addEventListener('keydown', key);
    return () => { removeEventListener('pointerdown', out); removeEventListener('focusin', out); removeEventListener('keydown', key); };
  }, [open, set]);
  useEffect(() => () => clearTimeout(wait.current), []);
  const press = (e: React.MouseEvent) => { e.stopPropagation(); clearTimeout(wait.current); const shut = open && pressed.current; pressed.current = !shut; set(!shut); };
  return <div className={`dev${open ? ' on' : ''}`} ref={box} onPointerEnter={point(true)} onPointerLeave={point(false)}>
    <button ref={button} aria-expanded={open} aria-controls="developers" onClick={press}>Developers<i aria-hidden="true" /></button>
    <div className="dev-panel" id="developers"><div className="dev-sheet">
      {MENU.map(g => { const start = ITEMS.indexOf(g.items[0]), here = at >= start && at < start + g.items.length; return <section key={g.id} className={here ? 'here' : ''} style={{ '--at': at - start } as CSSProperties} aria-labelledby={`dev-${g.id}`}>
        <h2 id={`dev-${g.id}`}><em>{g.name}</em></h2>
        <ul><li className="ball" aria-hidden="true" />{g.items.map((x, i) => <li key={x.path} onPointerEnter={() => setAt(start + i)} onFocus={() => setAt(start + i)}><a href={x.path}><b>{x.name}</b><span>{x.line}</span></a></li>)}</ul>
      </section>; })}
    </div></div>
  </div>;
}

/** The red dot of the logo bounces once: when the page is there to see (after the opening, if there is one) and when somebody points at the logo. */
function Home() {
  const box = useRef<HTMLAnchorElement>(null);
  const hop = () => box.current?.querySelector('circle')?.classList.add('hop');
  useEffect(() => {
    let t = 0; const soon = () => { clearTimeout(t); t = window.setTimeout(hop, 500); };
    addEventListener('tl-open', soon);
    if (!document.querySelector('.intro')) soon();
    return () => { clearTimeout(t); removeEventListener('tl-open', soon); };
  }, []);
  return <a href={to('/')} className="home" aria-label="telko.lab, home" ref={box} onPointerEnter={hop} onFocus={hop} onAnimationEnd={e => (e.target as Element).classList.remove('hop')}><Logo /></a>;
}

export function Nav() {
  const [open, setOpen] = useState(false), [dev, setDev] = useState(false), [solid, setSolid] = useState(false);
  useEffect(() => { const f = () => setSolid(scrollY > 40); f(); addEventListener('scroll', f, { passive: true }); return () => removeEventListener('scroll', f); }, []);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && !dev && setOpen(false); addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [dev]);
  return <header className={`nav${solid || open ? ' solid' : ''}`}>
    <Home />
    <button className="burger" aria-expanded={open} aria-controls="menu" onClick={() => setOpen(!open)}>{open ? 'Close' : 'Menu'}</button>
    <nav id="menu" className={open ? 'open' : ''} onClick={() => { setOpen(false); setDev(false); }}>
      {LINKS.map(([h, t]) => <a key={h} href={to(h)}>{t}</a>)}
      {!PREVIEW && <Developers open={dev} set={setDev} />}
      <a className="btn small" href="#start">Talk to us</a>
    </nav>
  </header>;
}

export const Page = ({ children }: { children: ReactNode }) => <><a className="skip" href="#main">Skip to content</a><Nav /><Arrive /><main id="main">{children}</main><Footer /></>;
