'use client';
import { useEffect, type RefObject } from 'react';

/** How far the last line of a heading reaches to the left of its full stop, in px. */
export function reach(stop: Element) {
  const r = document.createRange(), here = stop.getBoundingClientRect(); r.selectNodeContents(stop.closest('h1,h2')!);
  return here.left - Math.min(here.left, ...[...r.getClientRects()].filter(b => b.width > 1 && Math.abs(b.bottom - here.bottom) < here.height * .4).map(b => b.left));
}

/** The logo's level line, upright line and dot for a story that stays in place. There is only one, and it travels: from the full stop of one headline to the full stop of the next. */
export function Sign({ stage, at, name, line }: { stage: RefObject<HTMLDivElement | null>; at: number; name: string; line?: string }) {
  useEffect(() => {
    const place = () => {
      const s = stage.current, stop = s?.querySelector<HTMLElement>('.on .stop'), dot = stop?.querySelector<HTMLElement>('.d');
      if (!s || !stop || !dot) return;
      let x = dot.offsetWidth / 2, y = dot.offsetHeight / 2;
      for (let e: HTMLElement | null = dot; e && e !== s; e = e.offsetParent as HTMLElement | null) { x += e.offsetLeft; y += e.offsetTop; }
      for (const [k, v] of [['--cx', x], ['--cy', y], ['--em', parseFloat(getComputedStyle(stop).fontSize)], ['--l', reach(stop)]] as const) s.style.setProperty(k, `${v.toFixed(1)}px`);
    };
    place(); document.fonts?.ready.then(place); addEventListener('resize', place);
    return () => removeEventListener('resize', place);
  }, [stage, at, name, line]);
  return <div className="sign" aria-hidden="true"><i className="h">{at > 0 && <b key={at} />}</i><i className="v" /><i className="d" /></div>;
}
