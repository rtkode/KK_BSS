'use client';
import type { CSSProperties } from 'react';
import { Dotted } from './Bits';
import { Scene } from './Scenes';
import { COLOURS, inkOn, useSite } from './Site';
import { useTry } from './Try';
import { market } from '@/content/markets';
import { deepOf } from '@/lib/design';

/** Pages whose first screen is light, so the header is dark there. */
const LIGHT = ['media', 'creators', 'corporates', 'travel', 'hotels', 'retail', 'founders'];
/** The colour of the thing with the brand's name on it, until the visitor chooses one. */
const OWN: Record<string, string> = { clubs: '#C8102E', campus: '#9E1B32', retail: '#1F4A3C', fintech: '#5B3DF5', corporates: '#1F3FD6', gaming: '#19E0B5', creators: '#F0387A' };

/** How much room a name needs, counted in ordinary letters: capitals take more, W and M most. */
const room = (s: string) => Math.max(8, Array.from(s).reduce((n, x) => n + (/[WMwm@%]/.test(x) ? 1.7 : /[^\u0000-\u024f]/.test(x) ? 1.8 : /[A-Z]/.test(x) ? 1.2 : 1), 0));

/** The first screen of a market page. Each market has its own scene, colours, type and layout (Scenes.tsx, app/heroes.css); the words, the field and the phone are shared. */
export function MarketHero({ slug }: { slug: string }) {
  const m = market(slug)!, { name, colour } = useSite(), { form, phone } = useTry(m.sample);
  const brand = name.trim() || m.sample, c = colour !== COLOURS[0] ? colour : OWN[slug] || COLOURS[0];
  return <section className={`hero inner mh${LIGHT.includes(slug) ? ' paper-top' : ''}`} data-m={slug} style={{ '--c': c, '--on': inkOn(c), '--dark': deepOf(c), '--len': room(brand) } as CSSProperties}>
    <div className="scene" aria-hidden="true"><Scene slug={slug} brand={brand} /></div>
    <div className="hero-in">
      <div className="hero-words"><p className="where">{m.name}</p><h1><em>{m.soft}</em> <strong><Dotted>{m.strong}</Dotted></strong></h1><p className="lead">{m.pitch}</p>{form}</div>
      {phone}
    </div>
  </section>;
}
