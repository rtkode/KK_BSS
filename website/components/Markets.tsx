'use client';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Bars, Clip, Dotted } from './Bits';
import { useSite } from './Site';
import { MARKETS, guessMarket } from '@/content/markets';
import { rotated } from '@/lib/edition';
import { file, to } from '@/lib/links';

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** One large film per market, with the market's own line on it and an idea for its first week below. Visitors find themselves by who follows them. */
export function Markets() {
  const { name, edition } = useSite(), list = rotated(MARKETS, edition, 4), brand = name.trim(), mine = guessMarket(brand)?.slug;
  const [on, setOn] = useState(0), m = list[on], row = useRef<HTMLUListElement>(null), rail = useRef<HTMLDivElement>(null), touched = useRef(false);
  const go = (i: number, smooth = true) => {
    const r = row.current!, card = r.children[Math.max(0, Math.min(list.length - 1, i))] as HTMLElement;
    r.scrollTo({ left: card.offsetLeft - (r.firstElementChild as HTMLElement).offsetLeft, behavior: smooth && !calm() ? 'smooth' : 'instant' });
  };
  const pick = (i: number) => { touched.current = true; go(i); };
  const read = () => {
    const r = row.current!, [a, b] = r.children as unknown as HTMLElement[];
    setOn(Math.max(0, Math.min(list.length - 1, Math.round(r.scrollLeft / (b.offsetLeft - a.offsetLeft)))));
  };
  // A name such as "Kings FC" already says who follows it, so the row opens there until the visitor moves it.
  useEffect(() => { if (mine && !touched.current) go(list.findIndex(x => x.slug === mine), false); }, [mine, edition]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const r = rail.current!, b = r.children[on] as HTMLElement;
    r.scrollTo({ left: b.offsetLeft - (r.clientWidth - b.offsetWidth) / 2, behavior: calm() ? 'instant' : 'smooth' });
  }, [on]);
  const keys = (e: KeyboardEvent) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!d) return;
    e.preventDefault(); const i = (on + d + list.length) % list.length; pick(i); (rail.current!.children[i] as HTMLElement).focus({ preventScroll: true });
  };
  return <section data-part="markets" id="markets" className="markets">
    <div className="mood" aria-hidden="true">{list.map((x, i) => <i key={x.slug} className={i === on ? 'on' : ''} style={Math.abs(i - on) < 2 ? { backgroundImage: `url(${file(`media/${x.slug}-s.webp`)})` } : undefined} />)}</div>
    <h2 className="wide"><em>Who follows</em> <strong><Dotted>you?</Dotted></strong></h2>
    <div className="who" ref={rail} onKeyDown={keys}>{list.map((x, i) => <button key={x.slug} aria-pressed={i === on} aria-label={`${x.who}: ${x.name}`} onClick={() => pick(i)}>{x.who}</button>)}</div>
    <ul className="worlds" ref={row} onScroll={read} onPointerDown={() => { touched.current = true; }}>{list.map((x, i) => <li key={x.slug} className={i === on ? 'on' : ''}>
      <a href={to(`/${x.slug}`)} draggable={false} onClick={e => { if (i !== on) { e.preventDefault(); pick(i); } }} onFocus={e => { if (e.currentTarget.matches(':focus-visible')) pick(i); }}>
        <img src={file(`media/${x.slug}-s.webp`)} alt="" loading="lazy" width="640" height="360" style={{ objectPosition: `${x.focus}% 50%` }} />
        {i === on && <Clip name={x.slug} />}
        <span className="corner"><Bars />{brand || x.sample}</span>
        <h3><em>{x.soft}</em> <strong>{x.strong}</strong></h3>
        <span className="market-name">{x.name}</span>
      </a></li>)}</ul>
    <div className="week wide">
      <div key={m.slug}><h3>Try this in week one</h3><p>{m.first}</p></div>
      <div className="week-go"><a className="btn" href={to(`/${m.slug}`)}>Explore {m.name.toLowerCase()}</a><button aria-label="Previous market" disabled={!on} onClick={() => pick(on - 1)}><Arrow back /></button><button aria-label="Next market" disabled={on === list.length - 1} onClick={() => pick(on + 1)}><Arrow /></button></div>
    </div>
  </section>;
}
const Arrow = ({ back = false }: { back?: boolean }) => <svg viewBox="0 0 24 24" aria-hidden="true" style={back ? { transform: 'scaleX(-1)' } : undefined}><path d="M5 12h14M13 6l6 6-6 6" /></svg>;
