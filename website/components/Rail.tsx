'use client';
import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

/** The logo's lines and dot, on every page. The upright line and the red dot stay at the edge of the screen; each section starts with a level line.
    When a section's line reaches the dot, the line shoots across and the section's words fall from it. */
export function Rail() {
  const dot = useRef<HTMLElement>(null), path = usePathname();
  useEffect(() => {
    const all = [...document.querySelectorAll<HTMLElement>('main section:not(.tale,.hero)')];
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let wait = all, frame = 0;
    const read = (first = false) => {
      frame = 0;
      const y = innerHeight * .72, end = scrollY + innerHeight > document.documentElement.scrollHeight - 80;
      wait = wait.filter(s => {
        const met = still || end || s.getBoundingClientRect().top <= y;
        s.dataset.axis = met ? 'on' : 'wait';
        if (met && !first && !still) dot.current?.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.9)' }, { transform: 'scale(1)' }], { duration: 520, easing: 'cubic-bezier(.3,1.4,.5,1)' });
        return !met;
      });
    };
    const ask = () => { if (wait.length) frame ||= requestAnimationFrame(() => read()); };
    read(true); addEventListener('scroll', ask, { passive: true }); addEventListener('resize', ask);
    return () => { cancelAnimationFrame(frame); removeEventListener('scroll', ask); removeEventListener('resize', ask); };
  }, [path]);
  return <div className="rail" aria-hidden="true"><i ref={dot} /></div>;
}
