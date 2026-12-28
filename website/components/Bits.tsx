'use client';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { preload } from 'react-dom';
import { LETTERS } from './logoPaths';
import { file } from '@/lib/links';
import { market } from '@/content/markets';
import type { Screen } from '@/content/tale';

/** Where the people are in the picture, for screens that cut off its sides. */
const focus = (name: string) => { const m = market(name); return { '--focus': `${m?.focus ?? 50}%` } as CSSProperties; };

/** The still picture is what people wait for, so films start loading only once the page itself is there. */
const afterLoad = (run: () => void) => {
  if (document.readyState === 'complete') { const t = setTimeout(run, 200); return () => clearTimeout(t); }
  addEventListener('load', run, { once: true }); return () => removeEventListener('load', run);
};

/** Words that end like the logo: the full stop, or the dot of the question mark, is the red dot, with the level line under the words and the upright line through the dot. */
export function Dotted({ children }: { children: ReactNode }) {
  const t = [children].flat().join(''), end = /[.?]$/.exec(t)?.[0];
  return <>{end ? t.slice(0, -1) : t}{end && <span className={`stop${end === '?' ? ' ask-mark' : ''}`}>{end}<i className="h" /><i className="v" /><i className="d" /></span>}</>;
}

export function Logo({ title = 'telko.lab' }: { title?: string }) {
  return <svg className="logo" viewBox="0 0 634 226" role="img" aria-label={title}>
    <path className="logo-line lh" d="M6.5 188.75H625" /><path className="logo-line lv" d="M353.7 6V221" />
    {LETTERS.map((d, i) => <path key={i} d={d} fill="currentColor" fillRule="evenodd" />)}
    <circle cx="352.8" cy="157.7" r="17.8" fill="#EF3938" />
  </svg>;
}

/** A silent background film. Loads only near the screen and stays a still picture for people who asked for less motion or data. */
export function Clip({ name, eager = false, alt = '' }: { name: string; eager?: boolean; alt?: string }) {
  const ref = useRef<HTMLVideoElement>(null), [play, setPlay] = useState(false), [near, setNear] = useState(eager);
  useEffect(() => {
    const v = ref.current!;
    const c = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    const pic = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setNear(true); pic.disconnect(); } }, { rootMargin: '600px' });
    pic.observe(v);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || c?.saveData) return () => pic.disconnect();
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setPlay(true); v.play().catch(() => {}); } else v.pause(); }, { rootMargin: '100px' });
    const cancel = afterLoad(() => io.observe(v)); return () => { cancel(); io.disconnect(); pic.disconnect(); };
  }, [name]);
  useEffect(() => { if (play) ref.current?.play().catch(() => {}); }, [play, name]);
  if (eager) preload(file(`media/${name}.webp`), { as: 'image', fetchPriority: 'high' });
  return <video key={name} ref={ref} className="clip" style={focus(name)} muted loop playsInline preload="none" poster={near ? file(`media/${name}.webp`) : undefined} src={play ? file(`media/${name}.mp4`) : undefined} aria-label={alt || undefined} aria-hidden={alt ? undefined : true} tabIndex={-1} />;
}

export const Bars = () => <svg className="bars" viewBox="0 0 41 31" aria-hidden="true">{[10, 17, 24, 31].map((h, i) => <rect key={h} x={i * 11} y={31 - h} width="7.5" height={h} rx="2" />)}</svg>;

/** The travel plan on every phone. The corner shows the brand as the network name (SPN, given in B2B brand partnerships), the card shows the plan. */
export const TRAVEL: [string, string] = ['Australia 7 Days', '5 GB travel eSIM'];

/** The phone itself: metal, glass and the status bar, with the brand in the corner. `label` describes a drawn phone; one that people really use has none. */
export function Shell({ name, caret, label, className = '', children }: { name: string; caret?: boolean; label?: string; className?: string; children: ReactNode }) {
  return <div className={`phone ${className}`} role={label && 'img'} aria-label={label}>
    <i className="key k1" /><i className="key k2" /><i className="key k3" />
    <div className="metal"><div className="glass">
      <div className="silk" style={{ backgroundImage: `url(${file('media/silk.webp')})` }} />
      <div className="status"><span className="carrier"><Bars /><b className={name.length > 12 ? 'long' : ''}>{name}</b>{caret && <i className="caret" />}</span><span className="pill"><i /></span><svg viewBox="0 0 60 26" className="sys"><path d="M4 11a13 13 0 0 1 18 0M8.5 16a7 7 0 0 1 9 0" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" /><circle cx="13" cy="21" r="2" fill="currentColor" /><rect x="29" y="5" width="25" height="15" rx="4.5" fill="none" stroke="currentColor" opacity=".6" strokeWidth="1.6" /><rect x="31.5" y="7.5" width="18" height="10" rx="2.5" fill="currentColor" /><rect x="55.5" y="10" width="2" height="5" rx="1" fill="currentColor" opacity=".6" /></svg></div>
      {children}
    </div></div>
    <i className="gleam" />
  </div>;
}

const Pass = ({ name }: { name: string }) => <div className="pass"><header><b>{name}</b><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5a10 10 0 0 1 0 14M12 2.5a14 14 0 0 1 0 19M2.5 8a5.5 5.5 0 0 1 0 8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg></header><footer><em>{TRAVEL[0]}</em><span>5 GB</span></footer></div>;

/** The way onward from a first screen: the logo's two styles of letter, and its red dot, which shows the way down. */
export function Onward({ soft, strong, href, onClick, auto }: { soft: string; strong: string; href?: string; onClick?: () => void; auto?: boolean }) {
  const inside = <><span><em>{soft}</em> <strong>{strong}</strong></span><i aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 4v15M5.5 12.8 12 19.3l6.5-6.5" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" /></svg></i></>;
  return href ? <a className="onward" href={href}>{inside}</a> : <button className="onward" onClick={onClick} data-auto={auto || undefined}>{inside}</button>;
}

/** A phone with the brand's travel eSIM on it. The silk behind it takes the brand's colour. */
export function Phone({ name, caret }: { name: string; caret?: boolean }) {
  const first = name.trim().charAt(0).toUpperCase() || 'Y';
  return <Shell name={name} caret={caret} label={`A phone with a travel eSIM from ${name}: ${TRAVEL[0]}, ${TRAVEL[1]}`}>
      <div className="clock"><span>Monday 9 June</span><strong>9:41</strong></div>
      <Pass name={name} />
      <div className="push"><span className="app">{first}</span><p><b>{name}</b>Your Australia plan is on.</p><time>now</time></div>
  </Shell>;
}

/** The phone of the homepage story. All its screens are there from the start; the one in front follows the story. */
export function StoryPhone({ name, screen, typing }: { name: string; screen: Screen; typing: boolean }) {
  const first = name.charAt(0).toUpperCase(), on = (...s: Screen[]) => `scr${s.includes(screen) ? ' on' : ''}`;
  return <Shell name={name} caret={typing} className="story" label={`A phone on the ${name} network`}>
    <div className={on('lock', 'plan')}><div className="clock"><span>Monday 9 June</span><strong>9:41</strong></div>
      <div className={`arrive${screen === 'plan' ? ' in' : ''}`}><Pass name={name} /><div className="pass month"><header><b>{name}</b></header><footer><em>Every month</em><span>30 GB</span></footer></div></div></div>
    <div className={on('paid')}><div className="paid"><svg viewBox="0 0 60 60" aria-hidden="true"><circle cx="30" cy="30" r="27" /><path d="m19 31 8 8 15-17" /></svg><strong>$15.00</strong><p>Paid to {name}</p></div><ul className="receipt"><li><span>Plan</span>Every month</li><li><span>Next payment</span>9 July</li></ul></div>
    <div className={on('usage')}><div className="left"><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="52" /><circle cx="60" cy="60" r="52" pathLength="100" strokeDasharray="64 100" /></svg><p><strong>19.2</strong>GB left of 30</p></div><ul className="receipt"><li><span>Network</span>Connected</li><li><span>Renews</span>in 12 days</li></ul></div>
    <div className={on('chat')}><div className="talk"><b>{name}</b><p>My eSIM will not connect.</p><p className="us">We can see it, Maya. Switch on data roaming and you are set.</p><p>It works. Thank you!</p></div></div>
    <div className={on('home')}><div className="icons">{Array.from({ length: 20 }, (_, i) => i === 9 ? <span key={i} className="mine"><i>{first}</i><b>{name}</b></span> : <span key={i}><i /></span>)}</div></div>
  </Shell>;
}

/** An example of a partner's own app: what is left, what to buy next, and help. A drawing, not a screen of the product. */
export function AppPhone({ name }: { name: string }) {
  return <Shell name={name} className="with-app" label={`An example of a mobile app in the name of ${name}, showing 3.2 GB left`}>
    <div className="in-app">
      <header><i>{name.trim().charAt(0).toUpperCase() || 'Y'}</i><b>{name}</b></header>
      <div className="left"><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="52" /><circle cx="60" cy="60" r="52" pathLength="100" strokeDasharray="64 100" /></svg><p><strong>3.2</strong>GB left of 5</p></div>
      <p className="until">Your plan renews in 12 days</p>
      <div className="taps"><span>Add data</span><span>Travel eSIM</span></div>
      <div className="ask-us"><b>Need a hand?</b>Talk to the {name} team</div>
    </div>
  </Shell>;
}

export function Film() {
  const [on, setOn] = useState(false), v = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (on) v.current?.play().catch(() => {}); }, [on]);
  return <div className="film">
    <video ref={v} src={on ? file('media/film.mp4') : undefined} poster={file('media/teaser.webp')} controls={on} playsInline preload="none" aria-label="telko.lab launch film, 21 seconds" onEnded={() => setOn(false)} />
    {!on && <button className="play" onClick={() => setOn(true)}><i aria-hidden="true" /><span>Watch the film, 21 seconds</span></button>}
  </div>;
}
