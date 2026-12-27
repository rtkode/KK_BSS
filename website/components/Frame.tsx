'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { Logo } from './Bits';
import { Footer } from './Footer';
import { Arrive } from './Arrive';
import { to } from '@/lib/links';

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

export const Page = ({ children }: { children: ReactNode }) => <><a className="skip" href="#main">Skip to content</a><Nav /><Arrive /><main id="main">{children}</main><Footer /></>;
