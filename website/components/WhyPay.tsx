'use client';
import { useEffect, useRef, useState } from 'react';
import { Bars, Clip, Dotted } from './Bits';
import { useSite } from './Site';

/** The scenes of media/whypay.mp4, in its order. Each lasts SCENE seconds and turns at TURN: first somebody else is paid, then the brand. */
const SCENES = [['fans', 'Your Club'], ['followers', 'Your Channel'], ['travellers', 'Your Airline']];
const SCENE = 5.6, TURN = 2.7, SWEEP = .75;

/** The first screen of /why: the answer in one film. People we all know pay for mobile every month; the upright line passes, the colour comes in, and now they pay the brand. */
export function WhyPay() {
  const { name } = useSite(), film = useRef<HTMLDivElement>(null), [at, setAt] = useState(0); // two steps a scene: 0 they pay somebody else, 1 they pay you
  useEffect(() => {
    const el = film.current!, v = el.querySelector('video')!;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { el.style.setProperty('--turn', '1'); setAt(1); return; }
    let frame = 0;
    const read = () => {
      const t = v.currentTime, s = Math.min(SCENES.length - 1, Math.floor(t / SCENE)), k = Math.max(0, Math.min(1, (t - s * SCENE - TURN) / SWEEP));
      el.style.setProperty('--turn', (k * k * (3 - 2 * k)).toFixed(4)); setAt(s * 2 + (k > .45 ? 1 : 0)); frame = requestAnimationFrame(read);
    };
    const io = new IntersectionObserver(([e]) => { cancelAnimationFrame(frame); if (e.isIntersecting) frame = requestAnimationFrame(read); });
    io.observe(el); return () => { io.disconnect(); cancelAnimationFrame(frame); };
  }, []);
  const [who, brand] = SCENES[at >> 1], you = at % 2 === 1;
  return <section data-part="top" className="why-open paper-top">
    <h1><em>Why brands</em> <strong><Dotted>become networks.</Dotted></strong></h1>
    <p className="lead">Because their people already pay for mobile every month. Just not to them.</p>
    <div className="why-film" ref={film} role="img" aria-label="A film: fans, followers and travellers with their phones. Every month they pay a phone company. With a network of its own, they pay the brand they love.">
      <Clip name="whypay" eager /><i className="grey" /><i className="why-shade" /><i className="turn"><b /></i>
      <p className={`carrier-now${you ? ' you' : ''}`} key={you ? `y${at}` : 'n'}><Bars />{you ? name.trim() || brand : 'Some phone company'}</p>
      <p className="say-why" key={at}>{you ? <><em>Now they</em> <strong>pay you.</strong></> : <><em>Your {who} pay for mobile</em> <strong>every month.</strong></>}</p>
    </div>
  </section>;
}
