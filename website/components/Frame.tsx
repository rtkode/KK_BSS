'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { Logo } from './Bits';
import { Arrive } from './Arrive';
import { useSite } from './Site';
import { MAIL, to } from '@/lib/links';
import { MARKETS } from '@/content/markets';

const LINKS = [['/platform', 'Platform'], ['/#markets', 'Markets'], ['/why', 'Why now']];
export function Nav() {
  const [open, setOpen] = useState(false), [solid, setSolid] = useState(false);
  useEffect(() => { const f = () => setSolid(scrollY > 40); f(); addEventListener('scroll', f, { passive: true }); return () => removeEventListener('scroll', f); }, []);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false); addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, []);
  return <header className={`nav${solid || open ? ' solid' : ''}`}>
    <a href={to('/')} className="home" aria-label="telko.lab, home"><Logo /></a>
    <button className="burger" aria-expanded={open} aria-controls="menu" onClick={() => setOpen(!open)}>{open ? 'Close' : 'Menu'}</button>
    <nav id="menu" className={open ? 'open' : ''} onClick={() => setOpen(false)}>
      {LINKS.map(([h, t]) => <a key={h} href={to(h)}>{t}</a>)}
      <a className="btn small" href="#start">Talk to us</a>
    </nav>
  </header>;
}

export function Footer() {
  const { edition } = useSite();
  return <footer className="foot">
    <Logo />
    <div><h2>Markets</h2>{MARKETS.map(m => <a key={m.slug} href={to(`/${m.slug}`)}>{m.name}</a>)}</div>
    <div><h2>telko.lab</h2><a href={to('/#how')}>How it works</a><a href={to('/platform')}>Everything it does</a><a href={to('/platform#app')}>Mobile app in your brand</a><a href={to('/why')}>Why now</a><a href={to('/investors')}>For investors</a><a href={to('/privacy')}>Privacy</a><a href={`mailto:${MAIL}`}>{MAIL}</a></div>
    <p>Edition {edition}. This site changes its first line, colours and ideas every Monday.</p>
    <p className="fine">Prices, plans and brand names shown are examples. The network name a phone displays (SPN) is agreed with the network supplier in B2B brand partnerships. Films: Pexels filmmakers, listed on the <a href={to('/privacy#credits')}>credits page</a>.</p>
  </footer>;
}

export const Page = ({ children }: { children: ReactNode }) => <><a className="skip" href="#main">Skip to content</a><Nav /><Arrive /><main id="main">{children}</main><Footer /></>;
