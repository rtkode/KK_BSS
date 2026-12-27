'use client';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { preload } from 'react-dom';
import { LETTERS } from './logoPaths';
import { file } from '@/lib/links';
import { market } from '@/content/markets';

/** Where the people are in the picture. The homepage on a wide screen shows a narrower part, beside the words. */
const focus = (name: string) => { const m = market(name), f = m?.focus ?? 50; return { '--focus': `${f}%`, '--focus-wide': `${m?.wide ?? f}%` } as CSSProperties; };

/** The still picture is what people wait for, so films start loading only once the page itself is there. */
const afterLoad = (run: () => void) => {
  if (document.readyState === 'complete') { const t = setTimeout(run, 200); return () => clearTimeout(t); }
  addEventListener('load', run, { once: true }); return () => removeEventListener('load', run);
};

export function Logo({ title = 'telko.lab' }: { title?: string }) {
  return <svg className="logo" viewBox="0 0 634 226" role="img" aria-label={title}>
    <path className="logo-line" d="M6.5 188.75H625M353.7 6V221" />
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

/** The cover film. Each clip melts into the next: the old one keeps playing underneath until the new one is really moving. */
export function Reel({ name, next }: { name: string; next?: string }) {
  const [layers, setLayers] = useState([name]), [on, setOn] = useState(name), [still, setStill] = useState(true), [ahead, setAhead] = useState(false), box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const c = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || c?.saveData) return;
    return afterLoad(() => setStill(false));
  }, []);
  useEffect(() => { if (still) return; const t = setTimeout(() => setAhead(true), 3500); return () => clearTimeout(t); }, [still]);
  useEffect(() => { setLayers(l => [...l.filter(x => x !== name).slice(-1), name]); if (still) setOn(name); else { const t = setTimeout(() => setOn(name), 1500); return () => clearTimeout(t); } }, [name, still]);
  useEffect(() => { const t = setTimeout(() => setLayers(l => (l.length > 1 && on === name ? [name] : l)), 1800); return () => clearTimeout(t); }, [on, name]);
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => box.current?.querySelectorAll('video').forEach(v => { if (e.isIntersecting) v.play().catch(() => {}); else v.pause(); }));
    io.observe(box.current!); return () => io.disconnect();
  }, []);
  preload(file(`media/${name}.webp`), { as: 'image', fetchPriority: 'high' });
  return <div className="reel" ref={box} aria-hidden="true">
    {layers.map(n => <video key={n} className={n === on ? 'on' : ''} style={focus(n)} muted loop playsInline autoPlay={!still} preload="auto" poster={file(`media/${n}.webp`)} src={still ? undefined : file(`media/${n}.mp4`)} onPlaying={() => n === name && setOn(n)} tabIndex={-1} />)}
    {next && ahead && <link rel="prefetch" as="video" href={file(`media/${next}.mp4`)} />}
  </div>;
}

export const Bars = () => <svg className="bars" viewBox="0 0 41 31" aria-hidden="true">{[10, 17, 24, 31].map((h, i) => <rect key={h} x={i * 11} y={31 - h} width="7.5" height={h} rx="2" />)}</svg>;

/** The travel plan on every phone. The corner shows the brand as the network name (SPN, given in B2B brand partnerships), the card shows the plan. */
export const TRAVEL: [string, string] = ['Australia 7 Days', '5 GB travel eSIM'];

/** The phone itself: metal, glass and the status bar, with the brand in the corner. */
function Shell({ name, caret, label, className = '', children }: { name: string; caret?: boolean; label: string; className?: string; children: ReactNode }) {
  return <div className={`phone ${className}`} role="img" aria-label={label}>
    <i className="key k1" /><i className="key k2" /><i className="key k3" />
    <div className="metal"><div className="glass">
      <div className="silk" style={{ backgroundImage: `url(${file('media/silk.webp')})` }} />
      <div className="status"><span className="carrier"><Bars /><b className={name.length > 12 ? 'long' : ''}>{name}</b>{caret && <i className="caret" />}</span><span className="pill"><i /></span><svg viewBox="0 0 60 26" className="sys"><path d="M4 11a13 13 0 0 1 18 0M8.5 16a7 7 0 0 1 9 0" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" /><circle cx="13" cy="21" r="2" fill="currentColor" /><rect x="29" y="5" width="25" height="15" rx="4.5" fill="none" stroke="currentColor" opacity=".6" strokeWidth="1.6" /><rect x="31.5" y="7.5" width="18" height="10" rx="2.5" fill="currentColor" /><rect x="55.5" y="10" width="2" height="5" rx="1" fill="currentColor" opacity=".6" /></svg></div>
      {children}
    </div></div>
    <i className="gleam" />
  </div>;
}

/** A phone with the brand's travel eSIM on it. The silk behind it takes the brand's colour. */
export function Phone({ name, caret }: { name: string; caret?: boolean }) {
  const first = name.trim().charAt(0).toUpperCase() || 'Y';
  return <Shell name={name} caret={caret} label={`A phone with a travel eSIM from ${name}: ${TRAVEL[0]}, ${TRAVEL[1]}`}>
      <div className="clock"><span>Monday 9 June</span><strong>9:41</strong></div>
      <div className="pass"><header><b>{name}</b><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5a10 10 0 0 1 0 14M12 2.5a14 14 0 0 1 0 19M2.5 8a5.5 5.5 0 0 1 0 8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg></header><footer><em>{TRAVEL[0]}</em><span>5 GB</span></footer></div>
      <div className="push"><span className="app">{first}</span><p><b>{name}</b>Your Australia plan is on.</p><time>now</time></div>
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
    <video ref={v} src={on ? file('media/teaser.mp4') : undefined} poster={file('media/teaser.webp')} controls={on} playsInline preload="none" aria-label="telko.lab launch film, 21 seconds" onEnded={() => setOn(false)} />
    {!on && <button className="play" onClick={() => setOn(true)}><i aria-hidden="true" /><span>Watch the film, 21 seconds</span></button>}
  </div>;
}
