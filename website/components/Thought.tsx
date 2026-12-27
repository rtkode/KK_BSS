'use client';
import { useState, type CSSProperties } from 'react';
import { Dotted } from './Bits';
import { useSite } from './Site';
import { useSteps } from './steps';
import { MODULES } from '@/content/modules';

// Where the loose dots lie on the first screen: percent from the left and the top, and size. They leave the middle free for the words.
const LOOSE = [[7, 24, .9], [16, 15, .4], [27, 21, .6], [41, 14, .35], [55, 18, .7], [68, 13, .45], [80, 22, 1.1], [93, 17, .5], [90, 40, .7], [95, 52, .95], [84, 74, .5], [73, 86, .8], [60, 80, .4], [47, 90, 1.2], [33, 82, .55], [19, 88, .75], [9, 70, 1], [5, 47, .45]];
// The same dots as signal bars: four columns of 3, 4, 5 and 6.
const BARS = [3, 4, 5, 6].flatMap((n, c) => Array.from({ length: n }, (_, r) => [c, r]));

/** The opening of the platform page. Loose dots, one for each module, first join into a ring around a question and then stand up as the signal bars beside the visitor's name. */
export function Thought() {
  const { name } = useSite(), brand = name.trim() || 'Your Brand', { at, go, box, stage, height } = useSteps(2);
  const [pick, setPick] = useState(-1), m = MODULES[pick];
  const place = (i: number) => {
    if (at === 0) return [`${LOOSE[i][0]}vw, ${LOOSE[i][1]}svh`, `${LOOSE[i][2]}`];
    if (at === 1) { const a = (i + .5) / MODULES.length * 2 * Math.PI; return [`calc(50vw + var(--r)*${Math.sin(a).toFixed(4)}), calc(var(--mid-y) - var(--r)*${Math.cos(a).toFixed(4)})`, 'var(--ring-dot)']; }
    return [`calc(var(--left) + var(--col)*${BARS[i][0] + .5}), calc(var(--base) - var(--p)*${BARS[i][1] + .5})`, '1'];
  };
  return <section className="tale" ref={box} style={{ height }}>
    <div className={`tale-stage thought in at-${at}${at === 2 ? ' night' : ''}`} ref={stage} style={{ '--len': Math.max(6, brand.length) } as CSSProperties}>
      <div className={`idea${at === 0 ? ' on' : ''}`} inert={at !== 0}>
        <h1><em>Nobody buys a network.</em> <strong><Dotted>They buy a name.</Dotted></strong></h1>
        <p>The rest is our part.</p>
        <button className="more" onClick={() => go(1)}>Look behind it</button>
      </div>
      <svg className="ring" aria-hidden="true"><circle pathLength="100" /></svg>
      <div className={`idea core${at === 1 ? ' on' : ''}`} inert={at !== 1} aria-live="polite">
        {m ? <div key={m.id}><p><em>{m.gap}</em></p><h2><strong>{m.tag}</strong></h2><a className="more" href={`#${m.id}`}>{m.name}</a></div>
          : <div><h2><em>Eighteen things</em> <strong>have to go right.</strong></h2><p>Each dot is a place where mobile businesses lose money or people. Pick one.</p></div>}
      </div>
      <ul className="dots">{MODULES.map((x, i) => { const [spot, size] = place(i); return <li key={x.id} style={{ transform: `translate(${spot})`, '--s': size, '--i': i } as CSSProperties}>
        <button className={`${i === pick ? 'on ' : ''}${i < MODULES.length / 2 ? 'east' : 'west'}`} aria-label={x.name} aria-pressed={i === pick} disabled={at !== 1} onClick={() => setPick(i)} onMouseMove={() => setPick(i)} onFocus={() => setPick(i)}><i /><span>{x.name}</span></button></li>; })}</ul>
      <div className="mark" aria-hidden="true"><i className="h" /><i className="v" /><i className="d" /></div>
      <b className="signal" aria-hidden={at !== 2}>{brand}</b>
      <div className={`idea last${at === 2 ? ' on' : ''}`} inert={at !== 2}>
        <h2><em>Connected, they are</em> <strong>one signal. Yours.</strong></h2>
        <a className="more" href="#g-sell">See all eighteen</a>
      </div>
    </div>
  </section>;
}
