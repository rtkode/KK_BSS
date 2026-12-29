'use client';
import { useEffect, useState, type CSSProperties } from 'react';
import { Dotted, Onward } from './Bits';
import { Sign } from './Sign';
import { useSite } from './Site';
import { useAuto } from './auto';
import { PACE, useSteps } from './steps';
import { GROUPS, MODULES } from '@/content/modules';
import { WHOLE } from '@/content/platform';

// Where the loose dots lie on the first screen: percent from the left and the top, and size. They leave the middle free for the words.
const LOOSE = [[7, 24, .9], [16, 15, .4], [27, 21, .6], [41, 14, .35], [55, 18, .7], [68, 13, .45], [80, 22, 1.1], [93, 17, .5], [90, 40, .7], [95, 52, .95], [84, 74, .5], [73, 86, .8], [60, 80, .4], [47, 90, 1.2], [33, 82, .55], [19, 88, .75], [9, 70, 1], [5, 47, .45]];
// The same dots as signal bars: four columns of 3, 4, 5 and 6. One dot stands for one part of the platform.
const BARS = [3, 4, 5, 6].flatMap((n, c) => Array.from({ length: n }, (_, r) => [c, r]));
const COST = 9.6, usd = (n: number) => `$${n.toFixed(2)}`;

/** The platform page, told like the homepage: five moments, one card that changes shape, and a signal that gets stronger with each. The price the visitor sets stays on the card.
    It tells itself, moment by moment, while the visitor does nothing (auto.tsx). */
export function Whole() {
  const { name } = useSite(), brand = name.trim() || 'Your Brand', last = WHOLE.length + 1, { at, go, box, stage, height } = useSteps(last);
  const [price, setPrice] = useState(15), auto = useAuto({ box, stage, at, count: last, pace: PACE }), first = brand.charAt(0).toUpperCase();
  const lit = at === last ? MODULES.length : GROUPS.slice(0, at).reduce((n, g) => n + g.modules.length, 0);
  // Links such as /platform#mvno open the moment that part belongs to.
  useEffect(() => {
    const open = () => { const h = location.hash.slice(1), i = GROUPS.findIndex(g => h === `g-${g.id}` || g.modules.some(m => m.id === h)); if (i >= 0) { auto.hold(); go(i + 1); } };
    const t = setTimeout(open, 60); addEventListener('hashchange', open);
    return () => { clearTimeout(t); removeEventListener('hashchange', open); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const scene = (i: number) => ({ className: `sc sc-${i}${at === i ? ' on' : ''}`, inert: at !== i });
  return <section className="tale" ref={box} style={{ height }} data-part={`whole-${at === 0 ? 'open' : at === last ? 'last' : WHOLE[at - 1].id}`}>
    <div className={`tale-stage whole in at-${at}${at >= last - 1 ? ' night' : ''}`} data-at={at === 0 ? 'open' : at === last ? 'last' : WHOLE[at - 1].id} ref={stage} style={{ '--len': Math.max(6, brand.length) } as CSSProperties}>
      <div className={`idea${at === 0 ? ' on' : ''}`} inert={at !== 0}>
        <h1><em>Nobody buys a network.</em> <strong><Dotted>They buy a name.</Dotted></strong></h1>
        <p>The rest is our part.</p>
        <Onward soft="See" strong="the rest" onClick={() => auto.play(1)} auto />
      </div>
      {WHOLE.map((s, i) => <article key={s.id} className={at === i + 1 ? 'on' : ''} inert={at !== i + 1}><h2><em>{s.soft}</em> <strong><Dotted>{s.strong}</Dotted></strong></h2><p>{s.line}</p></article>)}
      <Sign stage={stage} at={at} name={brand} />
      <ul className="dots" aria-hidden="true">{MODULES.map((m, i) => <li key={m.id} className={at === 0 || i < lit ? 'lit' : ''} style={{ transform: at ? `translate(calc(var(--left) + var(--p)*${(1.3 * (BARS[i][0] + .5)).toFixed(2)}), calc(var(--base) - var(--p)*${BARS[i][1] + .5}))` : `translate(${LOOSE[i][0]}vw, ${LOOSE[i][1]}svh)`, '--s': at ? 1 : LOOSE[i][2], '--i': i } as CSSProperties}><i /></li>)}</ul>
      <b className="signal" aria-hidden="true">{brand}</b>
      <div className="slab">
        <div {...scene(1)}><header><b>{brand}</b><span>30 GB</span></header><strong>{usd(price)}</strong>
          <label>Your price each month<input type="range" min="10" max="30" step=".5" value={price} aria-valuetext={usd(price)} onChange={e => setPrice(+e.target.value)} /></label>
          <footer><span>Costs you {usd(COST)}</span><b>You keep {usd(price - COST)}</b></footer></div>
        <div {...scene(2)}><nav><i /><i /><i /><span>Your own web address</span></nav><header><b>{brand}</b></header><p>Stay with {brand}, everywhere.</p>
          <ul><li><em>Every month</em>30 GB<b>{usd(price)}</b></li><li><em>Australia 7 Days</em>5 GB<b>$12.00</b></li></ul></div>
        <div {...scene(3)}><header><b>One sale</b><span>Paid</span></header><ul><li>Customer paid<b>{usd(price)}</b></li><li>Plan cost<b>−{usd(COST)}</b></li></ul><footer>You kept<strong>{usd(price - COST)}</strong></footer></div>
        <div {...scene(4)}><header><i>M</i><p><b>Maya</b>With {brand} since March</p></header><ul><li>Plan<b>Every month, 30 GB</b></li><li>eSIM<b>Active</b></li><li>Last payment<b>{usd(price)}</b></li></ul><q>It works. Thank you!</q></div>
        <div {...scene(5)}><header><b>03:12</b><span>All quiet</span></header><svg viewBox="0 0 400 90" aria-hidden="true"><path pathLength="100" d="M0 50h110l12-14 12 14h26l10 8 14-52 16 72 12-28h28l14-16 14 16h132" /><circle cx="394" cy="50" r="6" /></svg><footer><span>Stock</span><span>Payments</span><span>Support</span></footer></div>
      </div>
      <div className={`idea last${at === last ? ' on' : ''}`} inert={at !== last}><h2><em>Connected, they are</em> <strong><Dotted>one signal. Yours.</Dotted></strong></h2><Onward soft="Talk" strong="to us" href="#start" /></div>
      {auto.control}
    </div>
  </section>;
}
