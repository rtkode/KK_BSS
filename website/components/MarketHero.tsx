'use client';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import { Bars, Clip, Dotted } from './Bits';
import { COLOURS, inkOn, useSite } from './Site';
import { useTry } from './Try';
import { Belt } from './worlds/Belt';
import { Board } from './worlds/Board';
import { Bricks } from './worlds/Bricks';
import { Pin } from './worlds/Pins';
import { Street } from './worlds/Street';
import { Tifo } from './worlds/Tifo';
import { Zones } from './worlds/Zones';
import { market, type Market } from '@/content/markets';
import { deepOf, litOf } from '@/lib/design';

/** Pages whose first screen is light at the top, so the header is dark there. */
const LIGHT = ['media', 'creators', 'corporates', 'retail', 'founders'];
/** The brand's colour in this world, until the visitor chooses one. */
const OWN: Record<string, string> = { clubs: '#C8102E', campus: '#9E1B32', retail: '#1F4A3C', fintech: '#17206B', corporates: '#1F3FD6', gaming: '#19E0B5', creators: '#F0387A', media: '#1D3A8F' };
/** What happens when a name is typed, in the words of that world. */
const HINT: Record<string, string> = {
  clubs: 'Type it, and the whole stand holds it up.', media: 'Type it, and it goes to print.', creators: 'Type it, and your followers say it.', music: 'Type it, and you are the headliner.', gaming: 'Type it, then move the paddle to light it up.',
  corporates: 'Type it, and it runs through every office.', travel: 'Type it, and watch the board.', hotels: 'Type it, and it is above the door.', campus: 'Type it, and pin it up.', retail: 'Type it, and it goes on the shelf.', fintech: 'Type it, and it is on the card.', communities: 'Type it, and it hangs between the two homes.',
};

const wide = (x: string) => /[WMwm@%]/.test(x) ? 1.7 : /[^\u0000-\u024f]/.test(x) ? 1.8 : /[A-Z]/.test(x) ? 1.2 : 1;
/** How much room a name needs, counted in ordinary letters: capitals take more, W and M most. */
const room = (s: string) => Array.from(s).reduce((n, x) => n + wide(x), 0);
const HEART = 'M12 21C5 15.5 1 11.7 1 7a6 6 0 0 1 11-3.3A6 6 0 0 1 23 7c0 4.7-4 8.5-11 14Z';

type W = { m: Market; brand: string; first: string; colour: string; on: string; title: ReactNode; lead: ReactNode; form: ReactNode; film: ReactNode; words: string[]; typed: number };
/** The first screen of each market: one moment from that world, with its own layout and its own way to show the typed name. Styles are in app/heroes.css. */
const WORLDS: Record<string, (w: W) => ReactNode> = {
  // Before kick-off, the stand spells the club's name with cards.
  clubs: w => <><div className="art" aria-hidden="true"><Tifo text={w.brand} colour={w.colour} letters={w.on} /></div><div className="pitch">{w.title}{w.lead}{w.form}</div></>,
  // The whole screen is tomorrow's paper.
  media: w => <div className="frontpage"><p className="mast" aria-hidden="true">{w.brand}</p><p className="folio" aria-hidden="true"><span>Morning edition</span><span>On air, in print, in their pocket</span><span>Free with every plan</span></p>
    {w.title}
    <div className="stories">{w.m.gives.map(g => <article key={g[0]}><h3>{g[0]}</h3><p>{g[1]}</p></article>)}</div>
    <figure aria-hidden="true">{w.film}<figcaption><i />On air now: {w.brand} starts its own mobile network</figcaption></figure>
    <div className="coupon">{w.lead}{w.form}</div></div>,
  // A live video in the middle, the thought on both sides of it, and the field where followers write.
  creators: w => <>{w.title}<div className="live"><div aria-hidden="true">{w.film}<p className="handle"><i>{w.first}</i><b>{w.brand}</b><span>Live</span></p>
    <ul>{[['maya.k', `my phone says ${w.brand}!!`], ['leo_on_tour', 'wait, you have a network?'], ['sam', 'switched today'], ['ines.r', 'better than a T-shirt'], ['juno', `team ${w.brand}`], ['omar', 'how do I join']].map(([a, b], i) => <li key={a} style={{ '--i': i } as CSSProperties}><b>{a}</b> {b}</li>)}</ul>
    {[0, 1, 2, 3, 4].map(i => <svg key={i} className={`heart e${i}`} viewBox="0 0 24 22"><path d={HEART} /></svg>)}</div>{w.form}</div>{w.lead}</>,
  // The poster. The crowd is inside the letters.
  music: w => <><div className="poster"><div className="letters" aria-hidden="true">{w.film}<p>{w.words.map((x, i) => <span key={i}>{x}</span>)}</p></div>{w.title}</div><div className="stub">{w.lead}{w.form}</div><div className="sound" aria-hidden="true">{Array.from({ length: 48 }, (_, i) => <i key={i} style={{ animationDelay: `${-(i * 7 % 13) * .17}s`, height: `${30 + (i * 37 % 70)}%` }} />)}</div></>,
  // A game with the brand's name as the level.
  gaming: w => <><div className="cabinet" aria-hidden="true"><Bricks text={w.brand} colour={litOf(w.colour)} /></div><div className="console"><div>{w.title}{w.lead}</div>{w.form}</div></>,
  // One company in six time zones, right now.
  corporates: w => <><div className="top">{w.title}<div>{w.lead}{w.form}</div></div><div aria-hidden="true"><Zones brand={w.brand} /><p className="note">An example team, at the real time.</p></div></>,
  // The arrivals board.
  travel: w => <><div className="hall" aria-hidden="true"><Board brand={w.brand} /></div><div className="floor">{w.title}<div>{w.lead}{w.form}</div></div></>,
  // The curtains open on the view.
  hotels: w => <><div className="vista" aria-hidden="true">{w.film}</div><i className="drape l" /><i className="drape r" /><div className="suite"><p className="plaque" aria-hidden="true">{w.brand}</p>{w.title}{w.lead}{w.form}</div></>,
  // The noticeboard in the corridor. Everything can be moved.
  campus: w => <div className="notice"><Pin className="photo" turn={-5}><div aria-hidden="true">{w.film}</div><p>First week</p></Pin><Pin className="flag" turn={4}><b>{w.brand}</b></Pin><Pin className="sticky" turn={3}><p>Still the same number. Call me!</p><span>Ana, finished in 2019</span></Pin><Pin className="gate" turn={-3}><span>Arrivals, gate 4</span><b>Online before the bus.</b><Bars /></Pin><Pin className="ruled" turn={6}><p>Exchange term</p><ul><li>Passport</li><li>Camera</li><li><s>New SIM</s></li></ul></Pin><div className="sheet">{w.title}{w.lead}{w.form}</div></div>,
  // The belt at the till.
  retail: w => <><div className="shelf">{w.title}{w.lead}{w.form}</div><div aria-hidden="true"><Belt brand={w.brand} /></div></>,
  // The screen is the card.
  fintech: w => <div className="bankcard"><i className="lines" aria-hidden="true" /><i className="holo" aria-hidden="true" /><header aria-hidden="true"><b>{w.brand}</b><svg viewBox="0 0 24 24"><path d="M7 5a10 10 0 0 1 0 14M12 2.5a14 14 0 0 1 0 19M2.5 8a5.5 5.5 0 0 1 0 8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg></header>
    <svg className="emv" viewBox="0 0 60 46" aria-hidden="true"><rect x="1" y="1" width="58" height="44" rx="8" fill="#E9C77B" /><path d="M1 16h18M1 30h18M41 16h18M41 30h18M19 1v44M41 1v44" stroke="#8D6A21" strokeWidth="1.2" /></svg>{w.title}<div className="strip">{w.lead}{w.form}</div></div>,
  // Two homes and one line.
  communities: w => <><div aria-hidden="true"><Street brand={w.brand} /></div><div className="between">{w.title}{w.lead}{w.form}</div></>,
  // An empty page and a name. The network grows with every letter.
  founders: w => <><div className="opening">{w.title}{w.lead}</div><div className="write">{w.form}</div><div className="grow" aria-hidden="true">{Array.from({ length: 16 }, (_, i) => <i key={i} className={i < w.typed ? 'on' : ''} style={{ height: `${8 + (i + 1) * 5.6}%` }} />)}</div></>,
};

export function MarketHero({ slug }: { slug: string }) {
  const m = market(slug)!, { name, colour } = useSite(), alone = slug === 'founders', { form, phone } = useTry(m.sample, HINT[slug], !alone);
  const brand = name.trim() || m.sample, c = colour !== COLOURS[0] ? colour : OWN[slug] || COLOURS[0], words = brand.split(/\s+/);
  const tilt = (e: PointerEvent<HTMLElement>) => { if (e.pointerType === 'touch') return; const r = e.currentTarget.getBoundingClientRect(); e.currentTarget.style.setProperty('--mx', String((e.clientX - r.left) / r.width - .5)); e.currentTarget.style.setProperty('--my', String((e.clientY - r.top) / r.height - .5)); };
  return <section data-part="top" className={`hero mh${LIGHT.includes(slug) ? ' paper-top' : ''}`} data-m={slug} onPointerMove={slug === 'fintech' ? tilt : undefined}
    style={{ '--c': c, '--on': inkOn(c), '--dark': deepOf(c), '--lit': litOf(c), '--len': Math.max(8, room(brand)), '--word': Math.max(4, ...words.map(room)), '--rows': words.length } as CSSProperties}>
    {WORLDS[slug]({ m, brand, words, form, typed: Array.from(name.trim()).length, first: (Array.from(brand)[0] || 'Y').toUpperCase(), colour: c, on: inkOn(c), film: <Clip name={slug} eager />,
      title: <h1><em>{m.soft}</em> <strong><Dotted>{m.strong}</Dotted></strong></h1>, lead: <p className="lead">{m.pitch}</p> })}
    {alone && phone}
  </section>;
}
