'use client';
import { useEffect, useRef, useState } from 'react';

export const PACE = .9; // screen heights of scrolling for each step
const ease = (v: number) => { const x = Math.min(1, Math.max(0, v)); return (x * x * (3 - 2 * x)).toFixed(4); };
/** For a story that is told while the page scrolls: a tall section with a stage that stays in place.
    `at` is the step in front, 0 to count. The stage also gets --z (0 to 1 during the first step) and --k (the same for the second). */
export function useSteps(count: number) {
  const [at, setAt] = useState(0), box = useRef<HTMLElement>(null), stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    const read = () => {
      frame = 0;
      const { top, bottom } = box.current!.getBoundingClientRect(), s = stage.current!, tall = s.clientHeight, y = Math.max(0, -top) / (tall * PACE);
      s.style.setProperty('--z', ease(y)); s.style.setProperty('--k', ease(y - 1.05));
      s.classList.toggle('in', bottom > tall * .9);
      setAt(Math.min(count, Math.round(y)));
    };
    const ask = () => { frame ||= requestAnimationFrame(read); };
    read(); addEventListener('scroll', ask, { passive: true }); addEventListener('resize', ask);
    return () => { cancelAnimationFrame(frame); removeEventListener('scroll', ask); removeEventListener('resize', ask); };
  }, [count]);
  const go = (i: number) => scrollTo({ top: box.current!.getBoundingClientRect().top + scrollY + i * stage.current!.clientHeight * PACE, behavior: 'smooth' });
  return { at, go, box, stage, height: `${(count * PACE + 1) * 100}svh` };
}
