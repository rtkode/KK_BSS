'use client';
import { useEffect, useRef, useState, type RefObject } from 'react';

const FIRST = 5000, STAY = 5500, REST = 9000, TRIP = 1500; // ms: before the first step, on each step, after the visitor did something, and to travel one step
type Mode = 'off' | 'play' | 'rest' | 'pause' | 'end';

/** Lets a story from useSteps tell itself: it scrolls to the next moment after a fixed time, up to the last one.
    Whatever the visitor does comes first: the story waits, and goes on when nothing has happened for a while. It never runs for people who asked for less motion, and never outside its own section. On the homepage it starts once the logo opening is over.
    With `calm`, a moving mouse counts as doing something too: the time of the step starts again, so nothing moves away from under a hand on its way to a button. */
export function useAuto({ box, stage, at, count, pace, calm }: { box: RefObject<HTMLElement | null>; stage: RefObject<HTMLDivElement | null>; at: number; count: number; pace: number; calm?: boolean }) {
  const [mode, show] = useState<Mode>('off'), [lap, setLap] = useState({ n: 0, ms: FIRST });
  const s = useRef({ mode: 'off' as Mode, due: 0, frame: 0, moving: false, y: 0, at: 0, still: false, intro: false, mx: 0, my: 0, moved: 0 }).current; s.at = at;
  const set = (m: Mode) => { s.mode = m; show(m); };
  const wait = (ms: number) => { s.due = performance.now() + ms; setLap(l => ({ n: l.n + 1, ms })); };
  const halt = () => { cancelAnimationFrame(s.frame); s.moving = false; };
  const glide = (i: number) => {
    halt(); const from = scrollY, way = box.current!.getBoundingClientRect().top + i * stage.current!.clientHeight * pace, t0 = performance.now(); s.moving = true;
    const step = (t: number) => {
      const p = Math.min(1, Math.max(0, (t - t0) / TRIP)), e = p < .5 ? 4 * p ** 3 : 1 - (2 - 2 * p) ** 3 / 2;
      scrollTo({ top: from + way * e, behavior: 'instant' }); s.y = scrollY;
      if (p < 1) s.frame = requestAnimationFrame(step); else { wait(STAY); s.moving = false; }
    };
    s.due = Infinity; s.frame = requestAnimationFrame(step);
  };
  /** Starts at a step, from a button. */
  const play = (i: number) => {
    if (s.still) return scrollTo({ top: scrollY + box.current!.getBoundingClientRect().top + i * stage.current!.clientHeight * pace });
    set('play'); glide(i);
  };
  const toggle = () => { if (s.mode === 'play') { halt(); set('pause'); } else play(s.at >= count ? 0 : s.at + 1); };
  /** For someone who came for one certain part. */
  const hold = () => { if (s.mode !== 'off') { halt(); set('pause'); } };
  useEffect(() => {
    s.still = matchMedia('(prefers-reduced-motion: reduce)').matches; if (s.still) return;
    s.y = scrollY; set('play'); wait(FIRST);
    const opening = () => !!document.querySelector('.intro');
    const did = (e: Event) => {
      if (opening()) return; // a tap there only skips the opening
      if (e.target instanceof Element && e.target.closest('[data-auto]')) return;
      if (e.type === 'scroll' && (s.moving || e.target !== document || Math.abs(scrollY - s.y) < 2)) return; // our own scrolling can be reported late
      if (s.moving) halt();
      if (s.mode === 'play') set('rest'); if (s.mode === 'rest') s.due = performance.now() + REST;
    };
    const on = ['wheel', 'touchstart', 'touchmove', 'pointerdown', 'keydown', 'input', 'scroll'] as const;
    on.forEach(e => addEventListener(e, did, { passive: true, capture: true }));
    const mouse = (e: PointerEvent) => {
      const now = performance.now(), same = e.screenX === s.mx && e.screenY === s.my; s.mx = e.screenX; s.my = e.screenY; // a page that scrolls under a still mouse reports a move as well
      if (same || e.pointerType !== 'mouse' || s.moving || now - s.moved < 300) return;
      s.moved = now; if (s.mode === 'play') wait(FIRST); else if (s.mode === 'rest') s.due = Math.max(s.due, now + FIRST);
    };
    if (calm) addEventListener('pointermove', mouse, { passive: true });
    const id = setInterval(() => {
      if (opening()) { s.intro = true; return; }
      if (s.intro) { s.intro = false; s.y = scrollY; set('play'); wait(FIRST); }
      if (s.mode !== 'play' && s.mode !== 'rest' || s.moving) return;
      if (s.at >= count) return set('end');
      const r = box.current!.getBoundingClientRect(), busy = document.hidden || !!document.documentElement.dataset.wait || r.top > 4 || r.bottom < stage.current!.clientHeight - 4 || !!document.querySelector('dialog[open],.nav .open') || !!document.activeElement?.matches('textarea,input:not([type=range])');
      if (busy) { s.due = performance.now() + STAY; if (s.mode === 'play') set('rest'); return; }
      if (performance.now() >= s.due) { set('play'); glide(s.at + 1); }
    }, 200);
    return () => { clearInterval(id); halt(); removeEventListener('pointermove', mouse); on.forEach(e => removeEventListener(e, did, { capture: true })); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const label = mode === 'play' ? 'Pause' : mode === 'end' ? 'Play again' : 'Play';
  const control = mode === 'off' ? null : <button type="button" className="auto" data-auto onClick={toggle} aria-label={label} title={label}><svg viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="19" />{mode === 'play' && <circle key={lap.n} className="time" cx="22" cy="22" r="19" pathLength="100" style={{ animationDuration: `${lap.ms}ms` }} />}
    {mode === 'play' ? <path d="M18.5 16v12M25.5 16v12" /> : mode === 'end' ? <path d="M29 22a7 7 0 1 1-2.2-5.1M27.4 13v4.2h-4.2" /> : <path d="M18.5 15.5v13l10-6.5Z" />}</svg></button>;
  return { play, hold, control };
}
