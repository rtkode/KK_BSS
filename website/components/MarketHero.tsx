'use client';
import { Clip, Dotted } from './Bits';
import { useTry } from './Try';
import { market } from '@/content/markets';
export function MarketHero({ slug }: { slug: string }) {
  const m = market(slug)!, { form, phone } = useTry(m.sample);
  return <section className="hero inner"><Clip name={slug} eager /><div className="shade" /><div className="hero-in">
    <div className="hero-words"><p className="where">{m.name}</p><h1><em>{m.soft}</em> <strong><Dotted>{m.strong}</Dotted></strong></h1><p className="lead">{m.pitch}</p>{form}</div>
    {phone}
  </div></section>;
}
