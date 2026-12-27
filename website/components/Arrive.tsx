'use client';
import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { reach } from './Sign';

/** Plays a section when its heading comes into view: the dot falls into place as the full stop, its line shoots out under the words, the words light up and the rest falls from the line.
    Everything is simply there without JavaScript and for people who asked for less motion. */
export function Arrive() {
  const path = usePathname();
  useEffect(() => {
    const all = [...document.querySelectorAll<HTMLElement>('main section:not(.tale,.hero)')], still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let wait = all, frame = 0;
    const measure = () => document.querySelectorAll<HTMLElement>('main section:not(.tale) .stop').forEach(s => s.style.setProperty('--l', `${reach(s).toFixed()}px`));
    const read = () => {
      frame = 0;
      const end = scrollY + innerHeight > document.documentElement.scrollHeight - 80;
      wait = wait.filter(s => {
        const met = still || end || (s.querySelector('h1,h2') ?? s).getBoundingClientRect().bottom <= innerHeight * .86;
        s.dataset.axis = met ? 'on' : 'wait';
        return !met;
      });
    };
    const ask = () => { if (wait.length) frame ||= requestAnimationFrame(read); }, size = () => { measure(); ask(); };
    measure(); document.fonts?.ready.then(measure); read(); addEventListener('scroll', ask, { passive: true }); addEventListener('resize', size);
    return () => { cancelAnimationFrame(frame); removeEventListener('scroll', ask); removeEventListener('resize', size); };
  }, [path]);
  return null;
}
