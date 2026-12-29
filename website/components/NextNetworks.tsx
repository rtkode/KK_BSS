'use client';
import type { CSSProperties } from 'react';
import { Dotted } from './Bits';
import { Art, Mark } from './Looks';
import { inkOn } from './Site';
import { market } from '@/content/markets';
import { DESIGNS, deepOf, litOf } from '@/lib/design';

const Chip = () => <svg className="chip" viewBox="0 0 60 46" aria-hidden="true"><rect x="1" y="1" width="58" height="44" rx="8" fill="#E9C77B" /><path d="M1 16h18M1 30h18M41 16h18M41 30h18M19 1v44M41 1v44" stroke="#8D6A21" strokeWidth="1.5" /></svg>;
const ROW = [...DESIGNS, ...DESIGNS]; // twice, so the row can go on without an end

/** The first screen of /investors: SIM cards that carry nobody's name. The logo's line passes, and each one belongs to a brand. */
export function NextNetworks() {
  return <section data-part="top" className="next-open paper-top">
    <div><h1><em>The next mobile networks</em> <strong><Dotted>will be brands.</Dotted></strong></h1></div>
    <div className="cards" role="img" aria-label="A row of plain SIM cards turns into the SIM cards of a sports club, a hotel, a community, a game, a channel, a company, an airline and a festival.">
      <ul className="blank" aria-hidden="true">{ROW.map((d, i) => <li key={i} className="lk"><div className="sim"><p><b>Phone company</b></p><Chip /></div></li>)}</ul>
      <div className="named" aria-hidden="true"><ul>{ROW.map((d, i) => { const n = market(d.partner)!.sample; return <li key={i} className="lk" data-look={d.id} style={{ '--c': d.colour, '--on': inkOn(d.colour), '--dark': deepOf(d.colour), '--lit': litOf(d.colour), '--len': Math.max(8, n.length) } as CSSProperties}><div className="sim"><Art id={d.id} /><Mark id={d.id} letter="Y" /><p><b className="lk-type">{n}</b><span>mobile</span></p><Chip /></div></li>; })}</ul></div>
      <i />
    </div>
    <p className="lead">The same SIM card, with a name people already love. telko.lab is the system they will run on.</p>
  </section>;
}
