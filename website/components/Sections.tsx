'use client';
import { useEffect, useRef, useState } from 'react';
import { Clip, Dotted } from './Bits';
import { useSite } from './Site';
import { GROUPS } from '@/content/modules';
import { MINDS, PROOF, WHAT, WHO } from '@/content/story';
import { to } from '@/lib/links';

export function Proof() {
  return <section data-part="proof" className="proof wide">
    <h2><em>It has</em> <strong><Dotted>already begun.</Dotted></strong></h2>
    <ul>{PROOF.map(p => <li key={p.name}><h3>{p.name}</h3><p>{p.what}</p><a href={p.url} rel="noopener">{p.when}, {p.source}</a></li>)}</ul>
    <p className="fine">Public news about other companies. They are not telko.lab customers.</p>
  </section>;
}

const steps = (() => { const a: number[] = []; for (const k of [1e3, 1e4, 1e5, 1e6]) for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8]) a.push(k * m); return [...a, 1e7]; })();
const near = (n: number) => steps.reduce((b, s, i) => Math.abs(s - n) < Math.abs(steps[b] - n) ? i : b, 0);
const num = (n: number) => Math.round(n).toLocaleString('en-US');
export function Calculator({ people = 'fans', audience = 100000 }: { people?: string; audience?: number }) {
  const [a, setA] = useState(near(audience)), [j, setJ] = useState(2), [p, setP] = useState(15), [c, setC] = useState(9.6);
  const joined = steps[a] * j / 100, month = joined * (p - c);
  const row = (id: string, label: string, value: string, el: React.ReactNode) => <div className="slide"><label htmlFor={id}>{label}</label><output htmlFor={id}>{value}</output>{el}</div>;
  return <section data-part="calculator" className="calc">
    <div className="calc-in">
      <div><h2><em>What are your {people}</em> <strong><Dotted>worth each month?</Dotted></strong></h2>
        {row('c-a', `Your ${people}`, num(steps[a]), <input id="c-a" type="range" min={0} max={steps.length - 1} value={a} aria-valuetext={num(steps[a])} onChange={e => setA(+e.target.value)} />)}
        {row('c-j', 'How many join', `${j}%`, <input id="c-j" type="range" min={0.5} max={15} step={0.5} value={j} onChange={e => setJ(+e.target.value)} />)}
        {row('c-p', 'They pay a month', `$${p.toFixed(2)}`, <input id="c-p" type="range" min={5} max={60} step={0.5} value={p} onChange={e => setP(+e.target.value)} />)}
        {row('c-c', 'The plan costs you', `$${c.toFixed(2)}`, <input id="c-c" type="range" min={2} max={50} step={0.1} value={c} onChange={e => setC(+e.target.value)} />)}
      </div>
      <div className="sum" aria-live="polite"><p>{num(joined)} people on your network</p><strong>{month < 0 ? '−' : ''}${num(Math.abs(month))}</strong><p>{month < 0 ? 'lost every month. Your price is below your cost, and telko.lab would warn you.' : `left for you every month, or $${num(month * 12)} a year.`}</p><small>Your numbers, simple sums. Before card fees, tax, marketing and your own costs. Not a forecast.</small></div>
    </div>
  </section>;
}

export function Minds() {
  const { name } = useSite(), r = useRef<HTMLOListElement>(null), go = (d: number) => r.current?.scrollBy({ left: d * r.current.clientWidth * .7, behavior: 'smooth' });
  return <section data-part="minds" className="minds">
    <div className="wide minds-top"><h2><em>Every network started</em> <strong><Dotted>with one person.</Dotted></strong></h2><div><button aria-label="Earlier" onClick={() => go(-1)}>←</button><button aria-label="Later" onClick={() => go(1)}>→</button></div></div>
    <ol ref={r} tabIndex={0} aria-label="People who connected the world">{MINDS.map(m => <li key={m.year}><b>{m.year}</b>{m.quote ? <blockquote>“{m.quote}”</blockquote> : null}<h3>{m.who}</h3><p>{m.note} <a href={m.url} rel="noopener">Source</a></p></li>)}
      <li className="you"><b>2027</b><blockquote>{name || 'Your name'}</blockquote><p>What will your first message say?</p><a className="btn" href="#start">Write it</a></li></ol>
  </section>;
}

export function Inside() {
  const [g, setG] = useState(0), grp = GROUPS[g];
  return <section className="inside" id="platform">
    <div className="wide"><h2><em>Every business has gaps.</em> <strong><Dotted>We closed them.</Dotted></strong></h2></div>
    <div className="tabs" role="tablist" aria-label="Parts of the platform" onKeyDown={e => { const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) { const n = (g + d + GROUPS.length) % GROUPS.length; setG(n); document.getElementById(`tab-${n}`)?.focus(); } }}>{GROUPS.map((x, i) => <button key={x.id} id={`tab-${i}`} role="tab" aria-selected={i === g} aria-controls="tabpanel" tabIndex={i === g ? 0 : -1} onClick={() => setG(i)}>{x.name}</button>)}</div>
    <div className="panel" id="tabpanel" role="tabpanel" aria-labelledby={`tab-${g}`}>
      <ul key={g}>{grp.modules.map(m => <li key={m.id}><a href={to(`/platform#${m.id}`)}><em>{m.gap}</em><strong>{m.tag}</strong><span>{m.name}</span></a></li>)}</ul>
    </div>
  </section>;
}

/** Asks for a private showing: fills in the form's message and goes there. */
export function AskToSee() {
  return <button className="btn" onClick={() => { dispatchEvent(new CustomEvent('tl-idea', { detail: 'I would like a private showing of telko.lab.' })); document.getElementById('start')?.scrollIntoView({ behavior: 'smooth' }); }}>Ask for a private showing</button>;
}

/** The brand owner's own screen: what came in, who joined, who needs help. A drawing with example numbers, not a screen of the product. A laptop, and a tablet on small screens. */
export function OwnScreen() {
  const { name } = useSite(), brand = name.trim() || 'Your Brand';
  return <div className="own-screen" role="img" aria-label={`An example of the screen ${brand} works on: $19,260 paid this month, 1,284 people on the network, and one question from a customer, solved`}>
    <div className="lid"><div className="view">
      <header><b>{brand}</b><span>Monday, 9:41</span></header>
      <div className="came"><span>Paid to you this month</span><strong>$19,260</strong>
        <svg viewBox="0 0 400 120" preserveAspectRatio="none"><path className="fill" d="M0 104C50 100 74 84 118 86s70-22 112-26 66 6 100-18 30-23 46-26l24-4V120H0Z" /><path className="rise" d="M0 104C50 100 74 84 118 86s70-22 112-26 66 6 100-18 30-23 46-26l24-4" /></svg><i /></div>
      <div className="joined"><span>People on your network</span><strong>1,284</strong><small>36 joined this week</small></div>
      <div className="care"><span>Maya needs a hand</span><q>My eSIM will not connect.</q><small><svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></svg>Solved</small></div>
    </div></div>
    <i className="deck" />
  </div>;
}
export function ControlRoom() {
  return <section data-part="room" className="room">
    <div><h2><em>Your whole network,</em> <strong><Dotted>on one screen.</Dotted></strong></h2>
      <p className="lead">See what came in, who joined and who needs help. In a private showing we open the real one for you, with your name already on it.</p>
      <AskToSee /><p className="fine">The picture is an example with example numbers.</p></div>
    <OwnScreen />
  </section>;
}

export function Ideas() {
  const { edition, turn } = useSite(), [i, setI] = useState<[number, number]>([0, 0]), [spin, setSpin] = useState(false), t = useRef(0);
  useEffect(() => { const s = edition * 7 + turn * 3; setI([s % WHO.length, (s * 5) % WHAT.length]); }, [edition, turn]);
  useEffect(() => () => clearInterval(t.current), []);
  const roll = () => {
    const pick = (): [number, number] => [Math.floor(Math.random() * WHO.length), Math.floor(Math.random() * WHAT.length)];
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return setI(pick());
    clearInterval(t.current); let k = 0; setSpin(true);
    t.current = window.setInterval(() => { setI(pick()); if (++k > 11) { clearInterval(t.current); setSpin(false); } }, 70);
  };
  const take = () => { dispatchEvent(new CustomEvent('tl-idea', { detail: `A mobile brand for ${WHO[i[0]]} that ${WHAT[i[1]]}.` })); document.getElementById('start')?.scrollIntoView({ behavior: 'smooth' }); };
  return <section data-part="ideas" className="ideas">
    <p>Has anyone launched this yet?</p>
    <h2 className={spin ? 'spin' : ''} aria-live={spin ? 'off' : 'polite'}><em>A mobile brand for</em> <strong>{WHO[i[0]]}</strong> <em>that</em> <strong><Dotted>{WHAT[i[1]]}.</Dotted></strong></h2>
    <div><button className="btn" onClick={roll}>Surprise me</button><button className="btn line" onClick={take}>I want to talk about this one</button></div>
    <small>{WHO.length * WHAT.length} combinations, one for almost every day of the year. They are ideas to start a conversation.</small>
  </section>;
}
