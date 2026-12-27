'use client';
import { useEffect, useState } from 'react';
import { Logo } from './Bits';

const WORDS = ['Plans.', 'eSIMs.', 'Your shop.', 'Billing.', 'Usage.', 'Support.', 'Campaigns.', 'Your app.', 'One platform.'];
// Runs before the first paint: people who already saw the opening in this window go straight to the page.
const SEEN = "try{if(sessionStorage.getItem('tl-open'))document.documentElement.dataset.seen='1';sessionStorage.setItem('tl-open','1')}catch(e){}";

/** The opening: the dot falls, the logo draws itself, the parts of the platform pass by, and the page opens along the line. Any key, tap or scroll skips it. */
export function Intro() {
  const [state, setState] = useState<'on' | 'go' | 'gone'>('on');
  useEffect(() => {
    if (document.documentElement.dataset.seen || matchMedia('(prefers-reduced-motion: reduce)').matches) return setState('gone');
    const skip = () => setState(s => (s === 'on' ? 'go' : s)), on = ['pointerdown', 'keydown', 'wheel', 'touchmove'] as const;
    on.forEach(e => addEventListener(e, skip, { passive: true }));
    return () => on.forEach(e => removeEventListener(e, skip));
  }, []);
  return <>
    <script dangerouslySetInnerHTML={{ __html: SEEN }} />
    {state !== 'gone' && <div className={`intro${state === 'go' ? ' go' : ''}`} aria-hidden="true" onAnimationEnd={e => { if ((e.target as Element).className === 'half low') setState('gone'); }}>
      <i className="half" /><i className="half low" />
      <div className="intro-in"><Logo /><p>{WORDS.map((w, i) => <span key={w} style={{ '--i': i } as React.CSSProperties}>{w}</span>)}</p></div>
    </div>}
  </>;
}
