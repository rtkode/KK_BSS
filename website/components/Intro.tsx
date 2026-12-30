'use client';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Logo } from './Bits';
import { PREVIEW } from '@/lib/links';
import { ACTS } from '@/content/opening';
import { play } from './scenes';
import { Launch } from './Launch';
import { LAUNCH, WEEK } from '@/content/launch';

// Runs before the first paint. The opening belongs to loading the site: it plays when someone arrives or refreshes, never after a link or the back button.
// A link says so in three ways, because browsers can hide any one of them: a note left by the click (components/Site.tsx), the page it came from, and in the preview copy the end of the address.
// In a tab that is still in the background it waits, so nobody misses it.
// It also picks one of the openings by chance, never the one this browser saw last. ?opening=1 to 5 shows a certain one.
// Until the launch the countdown takes the place of the opening, and in the week after it each browser sees the launch once. ?countdown leads back to it from a link; ?launch=20 rehearses it, 20 seconds before.
const START = `(function(d){var t='',l=false;try{t=(performance.getEntriesByType('navigation')[0]||{}).type}catch(e){}try{l=Date.now()-Number(sessionStorage.getItem('tl-link')||0)<30000;sessionStorage.removeItem('tl-link')}catch(e){}if(t!=='reload'){try{if(document.referrer&&new URL(document.referrer).origin===location.origin&&location.origin!=='null')l=true}catch(e){}if(t==='back_forward'${PREVIEW ? '||location.hash' : ''})l=true}else l=false;var L=(/[?&]launch=(\\d+)/.exec(location.search)||[])[1],w=Date.now(),a=L?w+L*1000:${LAUNCH},h='';if(w<a){if(!l||L||/[?&]countdown/.test(location.search))h='count'}else if(L)h='live';else if(!l&&w<a+${WEEK}){try{if(!localStorage.getItem('tl-live')){localStorage.setItem('tl-live','1');h='live'}}catch(e){}}if(h){d.hold=h;d.at=a;d.cover='1'}else if(l)d.seen='1';else{var n=0,q=Number((/[?&]opening=(\\d+)/.exec(location.search)||[])[1]);if(q)n=(q-1)%${ACTS.length};else{var s=null;try{s=localStorage.getItem('tl-opening')}catch(e){}n=Math.floor(Math.random()*(s===null?${ACTS.length}:${ACTS.length - 1}));if(s!==null&&n>=Number(s))n++;try{localStorage.setItem('tl-opening',String(n))}catch(e){}}if(n>0)d.act=n}if(document.hidden){d.wait='1';document.addEventListener('visibilitychange',function f(){if(!document.hidden){delete d.wait;document.removeEventListener('visibilitychange',f)}})}})(document.documentElement.dataset)`;

/** The opening, one movement from start to end: the dot falls and its line shoots out to both sides, the logo rises from it, and what the brand does falls from it line by line.
    The words and what is drawn behind them are another set each time (content/opening.ts); the movement around them stays the same.
    Then both lines cross the whole screen and carry the change: the logo travels to its place in the header while the dark screen around it shrinks into the screen of the phone, which lights up,
    and the lines draw back into the logo.
    There are two logos on the same path, white on the dark screen and black behind it, so the letters change colour exactly where the edge passes.
    Any key or tap goes straight to the last movement. */
export function Intro() {
  const [state, setState] = useState<'on' | 'hold' | 'out' | 'go' | 'gone'>('on'), box = useRef<HTMLDivElement>(null), paper = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (document.documentElement.dataset.seen) return setState('gone');
    if (document.documentElement.dataset.hold) setState('hold');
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
  useEffect(() => {
    const { seen, act } = document.documentElement.dataset, scene = ACTS[Number(act || 0)]?.scene;
    if (state === 'on' && !seen && !document.documentElement.dataset.hold && scene && paper.current && !matchMedia('(prefers-reduced-motion: reduce)').matches) return play(paper.current, scene);
  }, [state]);
  const held = state === 'hold' || state === 'out';
  useEffect(() => { // What is behind the countdown can't be reached by key or screen reader before it leaves.
    if (state !== 'hold') return;
    const behind = document.querySelectorAll<HTMLElement>('.site > :is(.skip,.nav,main,footer,.launch-pill)'); behind.forEach(e => { e.inert = true; });
    return () => { behind.forEach(e => { e.inert = false; }); delete document.documentElement.dataset.cover; };
  }, [state]);
  const enter = useCallback(() => setState(s => (s === 'hold' ? 'out' : s)), []);
  useEffect(() => { if (state !== 'out') return; const t = setTimeout(() => setState(matchMedia('(prefers-reduced-motion: reduce)').matches ? 'gone' : 'go'), 330); return () => clearTimeout(t); }, [state]);
  const live = useCallback(() => { if (Number(document.documentElement.dataset.at) === LAUNCH) try { localStorage.setItem('tl-live', '1'); } catch { /* private window */ } }, []);
  return <>
    <script dangerouslySetInnerHTML={{ __html: START }} />
    {state !== 'gone' && <div className={`intro${state === 'go' ? ' go' : state === 'out' ? ' out' : ''}`} ref={box} aria-hidden={held ? undefined : true}>
      <div key={state === 'go' ? 'go' : 'in'} onAnimationEnd={e => { if (['light-up', 'calm'].includes(e.animationName) && (e.target as Element).className === 'veil') setState('gone'); }}>
        <Logo />
        <div className="veil"><canvas ref={paper} /><Logo />{ACTS[0].lines.map((l, i) => <i key={i} className="glint" style={{ '--i': i } as CSSProperties} />)}{ACTS.map(({ lines }, a) => <p key={a} data-a={a}>{lines.map((l, i) => <span key={l} style={{ '--i': i } as CSSProperties}>{l.split(' ').map((w, n) => <b key={n} style={{ '--n': n } as CSSProperties}>{w} </b>)}</span>)}</p>)}<small>Tap to skip</small></div>
      </div>
      {held && <Launch at={Number(document.documentElement.dataset.at)} begun={document.documentElement.dataset.hold === 'live'} paper={paper} leaving={state === 'out'} onLive={live} onEnter={enter} />}
    </div>}
  </>;
}
