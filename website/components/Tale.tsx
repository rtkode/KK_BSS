'use client';
import { Dotted, StoryPhone } from './Bits';
import { NAME_MAX, useSite } from './Site';
import { useSteps } from './steps';
import { OPENINGS, STEPS } from '@/content/tale';

/** The first screen and the story behind it. One phone stays in place while the page scrolls: close up at first, then at the name, then whole, with one thought beside it at a time.
    The logo's two lines and its dot move with it: the dot marks the place on the phone that the thought is about, and the words fall from the level line. */
export function Tale() {
  const { name, setName, edition, turn } = useSite(), brand = name.trim() || 'Your Brand';
  const { at, go, box, stage, height } = useSteps(STEPS.length), [soft, strong] = OPENINGS[(edition - 1 + turn) % OPENINGS.length];
  return <section className="tale" ref={box} style={{ height }}>
    <div className={`tale-stage in${at && STEPS[at - 1].id === 'network' ? ' night' : ''}`} data-at={at ? STEPS[at - 1].id : 'open'} ref={stage}>
      <div className="tale-open" inert={at > 0}>
        <h1><em>{soft}</em> <strong><Dotted>{strong}</Dotted></strong></h1>
        <p>telko.lab turns your brand into a mobile service.</p>
        <button className="more" onClick={() => go(1)}>See how</button>
      </div>
      {STEPS.map((s, i) => <article key={s.id} id={`step-${s.id}`} className={at === i + 1 ? 'on' : ''} style={{ '--fy': s.y } as React.CSSProperties} inert={at !== i + 1}>
        <h2><em>{s.soft}</em> <strong>{s.strong}</strong></h2>
        <p>{s.line}</p>
        {s.id === 'name' && <div className="tale-name"><label htmlFor="brand-hero">Try your brand name</label><input id="brand-hero" value={name} maxLength={NAME_MAX} placeholder="Your brand name" autoComplete="organization" onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()} /></div>}
        {s.note && <small>{s.note}</small>}
      </article>)}
      <div className="cross" aria-hidden="true" style={{ '--fy': at ? STEPS[at - 1].y : STEPS[0].y } as React.CSSProperties}><i className="h" /><i className="v" /></div>
      <div className="tale-phone"><StoryPhone name={brand} screen={at ? STEPS[at - 1].screen : 'lock'} typing={at === 1} /></div>
      <div className="cross" aria-hidden="true" style={{ '--fy': at ? STEPS[at - 1].y : STEPS[0].y } as React.CSSProperties}><i className="d" /></div>
    </div>
  </section>;
}
