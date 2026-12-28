import type { CSSProperties, ReactNode } from 'react';
import { Bars, Clip } from './Bits';
import { file } from '@/lib/links';

const n = (count: number) => Array.from({ length: count }, (_, i) => i);
// How high the festival film shows in each column, in percent: low under the words, then rising like signal bars.
const LEVELS = [2, 5, 3, 6, 4, 5, 8, 28, 44, 38, 58, 70, 62, 84, 76, 94];

/** One scene per market: a thing from that world with the visitor's brand on it. Sizes and colours are in app/heroes.css. */
export function Scene({ slug, brand }: { slug: string; brand: string }) {
  const film = <Clip name={slug} eager />, first = (Array.from(brand)[0] || 'Y').toUpperCase();
  const scenes: Record<string, ReactNode> = {
    // The scarf fans hold up before the match.
    clubs: <>{film}<i className="w-veil" /><div className="w-scarf"><p>{n(8).map(i => <span key={i}><b>{brand}</b><svg viewBox="0 0 40 44"><path d="M3 2h34v22c0 9-8 14-17 18C11 38 3 33 3 24Z" fill="currentColor" /></svg></span>)}</p></div></>,
    // The front page of the day.
    media: <><div className="w-masthead"><b>{brand}</b><p><span>On air</span><span>In print</span><span>In their pocket</span></p></div><div className="w-photo">{film}<span className="w-live"><i />Live</span></div></>,
    // A story, the shape creators live in.
    creators: <><i className="w-card w-k1" /><i className="w-card w-k2" /><div className="w-story">{film}<div className="w-marks"><i /><i /><i /></div><p><i>{first}</i><b>{brand}</b></p>{n(5).map(i => <svg key={i} className={`w-heart w-h${i}`} viewBox="0 0 24 22"><path d="M12 21C5 15.5 1 11.7 1 7a6 6 0 0 1 11-3.3A6 6 0 0 1 23 7c0 4.7-4 8.5-11 14Z" /></svg>)}</div></>,
    // The crowd inside the sound, and the sound is a signal.
    music: <>{film}<div className="w-levels">{LEVELS.map((v, i) => <i key={i} style={{ '--v': `${100 - v}%`, '--d': `${-(i * 7 % 11) * .23}s` } as CSSProperties} />)}</div><p className="w-tonight"><Bars /><b>{brand}</b></p></>,
    // The player's own corner of the screen.
    gaming: <><div className="w-arena">{film}</div><i className="w-edge" /><div className="w-hud"><i>{first}</i><p><b>{brand}</b><span>{n(12).map(i => <i key={i} style={{ animationDelay: `${.9 + i * .07}s` }} />)}</span></p></div></>,
    // The building, and the badge that opens it.
    corporates: <><div className="w-panes">{film}</div><div className="w-badge"><i /><header>{brand}</header><b>Maya</b><p>Lisbon today.<br />Tokyo on Friday.</p><footer><Bars />Connected</footer></div></>,
    // The window seat, with the blind going up.
    travel: <><div className="w-cabin"><div className="w-pane">{film}<i className="w-blind" /></div>{[1, 2].map(i => <div key={i} className={`w-pane w-side w-s${i}`}><u style={{ backgroundImage: `url(${file('media/travel.webp')})` }} /></div>)}</div><div className="w-boarding"><p><span>{brand}</span><b>Landed.</b></p><p><Bars /><b>Connected.</b></p></div></>,
    // One view through a row of arches.
    hotels: <><div className="w-arches">{film}</div><i className="w-floor" /></>,
    // The pennant on the wall of a student room.
    campus: <><div className="w-print">{film}</div><div className="w-pennant"><b>{brand}</b></div></>,
    // The bag they carry through town.
    retail: <><i className="w-bag w-small" /><div className="w-bag"><svg viewBox="0 0 100 40" preserveAspectRatio="none"><path d="M26 40V20C26-4 74-4 74 20V40" fill="none" stroke="currentColor" strokeWidth="2.4" /></svg><div>{film}</div><b>{brand}</b></div></>,
    // The card in their wallet.
    fintech: <><i className="w-plate" /><div className="w-plastic">{film}<i className="w-sheen" /><b>{brand}</b><svg className="w-chip" viewBox="0 0 60 46"><rect x="1" y="1" width="58" height="44" rx="8" fill="#E9C77B" /><path d="M1 16h18M1 30h18M41 16h18M41 30h18M19 1v44M41 1v44" stroke="#8D6A21" strokeWidth="1.5" /></svg><svg className="w-tap" viewBox="0 0 24 24"><path d="M7 5a10 10 0 0 1 0 14M12 2.5a14 14 0 0 1 0 19M2.5 8a5.5 5.5 0 0 1 0 8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg></div></>,
    // A postcard from far away.
    communities: <div className="w-postcard"><div>{film}<p>Call home tonight.</p></div><div className="w-stamp"><i>{first}</i><b>{brand}</b></div><svg className="w-mark" viewBox="0 0 120 60"><g fill="none" stroke="currentColor" strokeWidth="2"><circle cx="30" cy="30" r="27" /><circle cx="30" cy="30" r="18" /><path d="M56 16q8-6 16 0t16 0 16 0 16 0M58 27q8-6 16 0t16 0 16 0 14 0M57 38q8-6 16 0t16 0 16 0 15 0" /></g></svg></div>,
    // The full stop of "Be one." is a person who starts.
    founders: <><i className="w-across" /><i className="w-up" /><div className="w-dot">{film}</div><p>{brand}<i /></p></>,
  };
  return scenes[slug] ?? film;
}
