'use client';
import { Clip, Phone } from './Bits';
import { useSite } from './Site';
import { market } from '@/content/markets';
export function MarketHero({ slug }: { slug: string }) {
  const m = market(slug)!, { name } = useSite();
  return <section className="hero inner"><Clip name={slug} eager /><div className="shade" /><div className="hero-in">
    <div className="hero-words"><p className="where">{m.name}</p><h1><em>{m.soft}</em> <strong>{m.strong}</strong></h1><div className="hero-row"><p className="lead">{m.pitch}</p><p><a className="btn" href="#start">Talk about yours</a></p></div></div>
    <div className="hero-phone"><Phone name={name || m.sample} note={`Your ${m.plans[0][0]} plan is on.`} /></div>
  </div></section>;
}
