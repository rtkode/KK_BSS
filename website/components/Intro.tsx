'use client';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Logo } from './Bits';

const WORDS = ['Plans.', 'eSIMs.', 'Your shop.', 'Billing.', 'Usage.', 'Support.', 'Campaigns.', 'Your app.', 'One platform.'];
// Runs before the first paint. The opening plays whenever someone arrives; moving here from another page of the site goes straight in.
// In a tab that is still in the background it waits, so nobody misses it.
const START = "(function(d){try{var r=document.referrer&&new URL(document.referrer);if(r&&r.origin===location.origin&&r.pathname!==location.pathname)d.seen='1'}catch(e){}if(document.hidden){d.wait='1';document.addEventListener('visibilitychange',function f(){if(!document.hidden){delete d.wait;document.removeEventListener('visibilitychange',f)}})}})(document.documentElement.dataset)";

/** The opening, one movement from start to end: the dot falls, the logo draws itself, the parts of the platform pass by,
    then the logo travels to its place in the header while the dark screen around it shrinks into the screen of the phone, which lights up.
    There are two logos on the same path, white on the dark screen and black behind it, so the letters change colour exactly where the edge passes.
    Any key or tap goes straight to the last movement. */
export function Intro() {
  const [state, setState] = useState<'on' | 'go' | 'gone'>('on'), box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (document.documentElement.dataset.seen) return setState('gone');
    const measure = () => {
      const s = box.current?.style, logo = document.querySelector('.nav .logo')?.getBoundingClientRect(), glass = document.querySelector('.tale .glass')?.getBoundingClientRect();
      if (!s || !logo || !glass) return;
      const here = scrollY < 40, set = (k: string, v: number) => s.setProperty(k, `${v}px`);
      set('--hx', logo.left); set('--hy', logo.top); set('--hw', logo.width);
      // Someone who reloads further down the page has no phone at this place, so the dark screen leaves upwards instead.
      set('--gt', here ? glass.top : 0); set('--gx', here ? glass.left : 0); set('--gb', here ? 0 : innerHeight); set('--gr', here ? glass.width * .167 : 0);
    };
    const moved = ['resize', 'scroll', 'load'] as const;
    measure(); moved.forEach(e => addEventListener(e, measure, { passive: true }));
    const skip = () => setState(s => (s === 'on' ? 'go' : s)), on = ['pointerdown', 'keydown'] as const;
    on.forEach(e => addEventListener(e, skip, { passive: true }));
    return () => { moved.forEach(e => removeEventListener(e, measure)); on.forEach(e => removeEventListener(e, skip)); };
  }, []);
  return <>
    <script dangerouslySetInnerHTML={{ __html: START }} />
    {state !== 'gone' && <div className={`intro${state === 'go' ? ' go' : ''}`} ref={box} aria-hidden="true">
      <div key={state} onAnimationEnd={e => { if (['light-up', 'calm'].includes(e.animationName) && (e.target as Element).className === 'veil') setState('gone'); }}>
        <Logo />
        <div className="veil"><Logo /><p>{WORDS.map((w, i) => <span key={w} style={{ '--i': i } as CSSProperties}>{w}</span>)}</p></div>
      </div>
    </div>}
  </>;
}
