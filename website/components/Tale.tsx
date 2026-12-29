'use client';
import { Dotted, Onward, StoryPhone } from './Bits';
import { Overview } from './Overview';
import { Sign } from './Sign';
import { NAME_MAX, useSite } from './Site';
import { useAuto } from './auto';
import { PACE, useSteps } from './steps';
import { OPENINGS, STEPS } from '@/content/tale';

/** The first screen and the story behind it. One phone stays in place while the page scrolls: close up at first, then at the name, then whole, with one thought beside it at a time.
    The dot of the logo travels with it as the full stop of each thought, and its line runs into the phone.
    While the visitor does nothing it tells itself, thought by thought (auto.tsx). */
export function Tale() {
  const { name, setName, edition, turn } = useSite(), brand = name.trim() || 'Your Brand';
  const { at, box, stage, height } = useSteps(STEPS.length), [soft, strong] = OPENINGS[(edition - 1 + turn) % OPENINGS.length];
  const auto = useAuto({ box, stage, at, count: STEPS.length, pace: PACE, calm: true });
  return <section className="tale" ref={box} style={{ height }} data-part={`tale-${at ? STEPS[at - 1].id : 'open'}`}>
    <div className={`tale-stage in${at && STEPS[at - 1].id === 'network' ? ' night' : ''}`} data-at={at ? STEPS[at - 1].id : 'open'} ref={stage}>
      <div className={`tale-open${at ? '' : ' on'}`} inert={at > 0}>
        <h1><em>{soft}</em> <strong><Dotted>{strong}</Dotted></strong></h1>
        <p>telko.lab turns your brand into a mobile service.</p>
        <div className="tale-go"><Onward soft="See" strong="how" onClick={() => auto.play(1)} auto /><Overview /></div>
      </div>
      {STEPS.map((s, i) => <article key={s.id} id={`step-${s.id}`} className={at === i + 1 ? 'on' : ''} inert={at !== i + 1}>
        <h2><em>{s.soft}</em> <strong><Dotted>{s.strong}</Dotted></strong></h2>
        <p>{s.line}</p>
        {s.id === 'name' && <div className="tale-name"><label htmlFor="brand-hero">Try your brand name</label><input id="brand-hero" value={name} maxLength={NAME_MAX} placeholder="Your brand name" autoComplete="organization" onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && e.currentTarget.blur()} /></div>}
        {s.note && <small>{s.note}</small>}
      </article>)}
      <Sign stage={stage} at={at} name={brand} line={strong} />
      <div className="tale-phone"><StoryPhone name={brand} screen={at ? STEPS[at - 1].screen : 'lock'} typing={at === 1} /></div>
      {auto.control}
    </div>
  </section>;
}
