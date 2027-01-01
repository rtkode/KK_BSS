'use client';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { LETTERS } from './logoPaths';
import { useSite } from './Site';
import { MAIL, PREVIEW, to } from '@/lib/links';
import { MARKETS } from '@/content/markets';
import type { Page } from '@/lib/social';

const LINKS = [['/platform', 'Platform'], ['/platform#app', 'Your own app'], ['/why', 'Why now'], ['/investors', 'Investors'], ...(PREVIEW ? [] : [['/APIs/Documentation', 'Developers']]), ['/privacy', 'Privacy'], ['/terms', 'Terms']];
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Everybody a brand can have, as one slow line of words. It can be swiped, and it waits while somebody points at it, touches it or tabs through it. */
function People() {
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = line.current!;
    if (calm()) return;
    let frame = 0, last = 0, held = false, rest = 0, x = 0, seen = false;
    const step = (t: number) => {
      const half = el.scrollWidth / 2, dt = Math.min(50, t - last); last = t;
      if (Math.abs(el.scrollLeft - x) > 2) x = el.scrollLeft; // moved by hand
      if (!held && t > rest) x += dt * .045;
      if (x >= half) x -= half;
      el.scrollLeft = x; frame = requestAnimationFrame(step);
    };
    const io = new IntersectionObserver(([e]) => { cancelAnimationFrame(frame); seen = e.isIntersecting; if (seen) { last = performance.now(); frame = requestAnimationFrame(step); } });
    const hold = (e: Event) => { held = e.type !== 'pointerenter' || (e as PointerEvent).pointerType === 'mouse'; }, free = () => { held = false; }, touch = () => { rest = performance.now() + 3500; };
    el.addEventListener('pointerenter', hold); el.addEventListener('pointerleave', free); el.addEventListener('focusin', hold); el.addEventListener('focusout', free);
    el.addEventListener('touchstart', touch, { passive: true }); el.addEventListener('touchmove', touch, { passive: true }); el.addEventListener('wheel', touch, { passive: true });
    io.observe(el);
    return () => { io.disconnect(); cancelAnimationFrame(frame); el.removeEventListener('pointerenter', hold); el.removeEventListener('pointerleave', free); el.removeEventListener('focusin', hold); el.removeEventListener('focusout', free); el.removeEventListener('touchstart', touch); el.removeEventListener('touchmove', touch); el.removeEventListener('wheel', touch); };
  }, []);
  return <div className="people" ref={line} role="group" aria-label="Markets">
    {[0, 1].map(copy => <ul key={copy} aria-hidden={copy ? true : undefined}>{MARKETS.map((m, i) => <li key={m.slug}><a href={to(`/${m.slug}`)} tabIndex={copy ? -1 : undefined}>{i % 2 ? <strong>{m.who}</strong> : <em>{m.who}</em>}<span>{m.name}</span></a></li>)}</ul>)}
  </div>;
}

/** The last sign on every page, as wide as the page: the telko.lab logo, or the visitor's own brand once they have typed one.
    Its red dot and two lines follow the pointer and go home when it leaves. A tap sends the dot, and the page, back to the top. */
function BigSign() {
  const { name } = useSite(), own = name.trim(), box = useRef<HTMLButtonElement>(null), up = useRef(() => {});
  useEffect(() => {
    const el = box.current!, foot = el.closest('footer')!, still = calm();
    let hx = 0, hy = 0, x = 0, y = 0, vx = 0, vy = 0, tx = 0, ty = 0, frame = 0, away = false;
    const put = () => { el.style.setProperty('--x', `${x.toFixed(1)}px`); el.style.setProperty('--y', `${y.toFixed(1)}px`); };
    const step = () => {
      vx = (vx + (tx - x) * .09) * .76; vy = (vy + (ty - y) * .09) * .76; x += vx; y += vy;
      if (Math.abs(tx - x) + Math.abs(ty - y) + Math.abs(vx) + Math.abs(vy) < .2) { x = tx; y = ty; vx = vy = 0; frame = 0; } else frame = requestAnimationFrame(step);
      put();
    };
    const go = (a: number, b: number) => { tx = a; ty = b; frame ||= requestAnimationFrame(step); };
    // Where the dot lives: the full stop of the logo, or the end of the visitor's own name, which is set as large as the page allows.
    const measure = () => {
      const w = el.clientWidth, h = el.clientHeight, word = el.querySelector<HTMLElement>('.word');
      if (word) {
        word.style.fontSize = '100px';
        const size = Math.min(w / (word.offsetWidth + 34) * 100, h * .92); word.style.fontSize = `${size}px`;
        const base = word.querySelector('i')!, r = base.getBoundingClientRect(), b = el.getBoundingClientRect(), d = size * .2;
        hx = r.left - b.left + size * .05 + d / 2; hy = r.bottom - b.top - d / 2;
        el.style.setProperty('--d', `${d}px`); el.style.setProperty('--under', `${d / 2 + size * .07}px`);
      } else {
        const k = Math.min(w / 634, h / 226), left = (w - 634 * k) / 2, top = (h - 226 * k) / 2;
        hx = left + 352.8 * k; hy = top + 157.7 * k;
        el.style.setProperty('--d', `${35.6 * k}px`); el.style.setProperty('--under', `${31 * k}px`);
      }
      x = tx = hx; y = ty = hy; put();
    };
    const move = (e: PointerEvent) => { if (e.pointerType !== 'mouse' || still || away) return; const b = el.getBoundingClientRect(); go(e.clientX - b.left, Math.min(b.height, Math.max(0, e.clientY - b.top))); };
    const home = () => { if (!away) go(hx, hy); };
    up.current = () => {
      if (still) return scrollTo({ top: 0 });
      away = true; go(hx, -innerHeight * 1.2); setTimeout(() => scrollTo({ top: 0, behavior: 'smooth' }), 180); setTimeout(() => { away = false; measure(); }, 1600);
    };
    measure(); document.fonts?.ready.then(measure);
    const ro = new ResizeObserver(measure); ro.observe(el);
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { foot.dataset.sign = 'on'; io.disconnect(); } }, { threshold: .35 });
    if (still) foot.dataset.sign = 'on'; else { foot.dataset.sign ||= 'wait'; io.observe(el); }
    el.addEventListener('pointermove', move); el.addEventListener('pointerleave', home);
    return () => { cancelAnimationFrame(frame); ro.disconnect(); io.disconnect(); el.removeEventListener('pointermove', move); el.removeEventListener('pointerleave', home); };
  }, [own]);
  return <button className="signoff" ref={box} onClick={() => up.current()} aria-label={`${own || 'telko.lab'}. Back to the top`}>
    <i className="h" /><i className="v" />
    {own ? <span className="word"><b>{own}</b><i /></span>
      : <svg viewBox="0 0 634 226" aria-hidden="true">{LETTERS.map((d, i) => <path key={i} d={d} style={{ '--n': i } as CSSProperties} fill="currentColor" fillRule="evenodd" />)}</svg>}
    <i className="d" />
  </button>;
}

export function Footer() {
  const { name, edition } = useSite(), foot = useRef<HTMLElement>(null);
  // The header steps aside for the sign.
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => { document.documentElement.toggleAttribute('data-end', e.isIntersecting); }, { rootMargin: '0px 0px -55% 0px' });
    io.observe(foot.current!); return () => { io.disconnect(); document.documentElement.removeAttribute('data-end'); };
  }, []);
  // Our own pages, as saved in the app. The line stays as it is while there are none.
  const [pages, setPages] = useState<Page[]>([]);
  useEffect(() => {
    if (PREVIEW) return;
    const io = new IntersectionObserver(([e]) => { if (!e.isIntersecting) return; io.disconnect(); fetch('/api/social').then(r => r.ok ? r.json() : []).then(setPages, () => {}); }, { rootMargin: '800px' });
    io.observe(foot.current!); return () => io.disconnect();
  }, []);
  return <footer data-part="end" className="foot" ref={foot}>
    <People />
    <BigSign />
    <div className="foot-row">
      <p>{name.trim() ? <><em>Your name.</em> <strong>Run by telko.lab.</strong></> : <><em>Now picture</em> <strong>your name here.</strong></>}</p>
      <nav aria-label="More pages">{LINKS.map(([h, t]) => <a key={h} href={to(h)}>{t}</a>)}{pages.map(p => <a key={p.url} href={p.url} rel="me noopener" target="_blank">{p.name}</a>)}<a href={`mailto:${MAIL}`}>{MAIL}</a></nav>
    </div>
    <p className="fine">Edition {edition}, new every Monday. Prices, plans and brand names are examples. The network name on a phone (SPN) is agreed with the network supplier in B2B brand partnerships. Films from Pexels, with <a href={to('/privacy#credits')}>credits</a>.</p>
  </footer>;
}
