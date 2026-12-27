'use client';
import { useEffect, useState } from 'react';
import { Logo } from './Bits';

const WORDS = ['Plans.', 'eSIMs.', 'Your shop.', 'Billing.', 'Usage.', 'Support.', 'Campaigns.', 'Your app.', 'One platform.'];
// Runs before the first paint. The opening plays whenever someone arrives; moving here from another page of the site goes straight in.
// In a tab that is still in the background it waits, so nobody misses it.
const START = "(function(d){try{var r=document.referrer&&new URL(document.referrer);if(r&&r.origin===location.origin&&r.pathname!==location.pathname)d.seen='1'}catch(e){}if(document.hidden){d.wait='1';document.addEventListener('visibilitychange',function f(){if(!document.hidden){delete d.wait;document.removeEventListener('visibilitychange',f)}})}})(document.documentElement.dataset)";

/** The opening: the dot falls, the logo draws itself, the parts of the platform pass by, and the page opens along the line. Any key or tap skips it. */
export function Intro() {
  const [state, setState] = useState<'on' | 'go' | 'gone'>('on');
  useEffect(() => {
    if (document.documentElement.dataset.seen) return setState('gone');
    const skip = () => setState(s => (s === 'on' ? 'go' : s)), on = ['pointerdown', 'keydown'] as const;
    on.forEach(e => addEventListener(e, skip, { passive: true }));
    return () => on.forEach(e => removeEventListener(e, skip));
  }, []);
  return <>
    <script dangerouslySetInnerHTML={{ __html: START }} />
    {state !== 'gone' && <div className={`intro${state === 'go' ? ' go' : ''}`} aria-hidden="true" onAnimationEnd={e => { if ((e.target as Element).className === 'half low') setState('gone'); }}>
      <i className="half" /><i className="half low" />
      <div className="intro-in"><Logo /><p>{WORDS.map((w, i) => <span key={w} style={{ '--i': i } as React.CSSProperties}>{w}</span>)}</p></div>
    </div>}
  </>;
}
