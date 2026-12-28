'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Phone } from './Bits';
import { NAME_MAX, useSite } from './Site';

const STAYS = 9000; // how long the phone stays after the last letter
const small = () => matchMedia('(max-width: 900px)').matches;

/** The field "Try your brand name" and the phone it calls up. The phone stays away until a name is typed, then leaves by itself.
 *  `hint` stands under the empty field. With `down` there is no phone: the button goes to the brand's SIM, shop and email. */
export function useTry(placeholder: string, hint = 'Type it, and see it on a phone.', down = false) {
  const { name, setName } = useSite(), [up, setUp] = useState(false), [run, setRun] = useState(0), t = useRef(0), input = useRef<HTMLInputElement>(null);
  useEffect(() => () => clearTimeout(t.current), []);
  const leave = () => { clearTimeout(t.current); setRun(r => r + 1); t.current = window.setTimeout(() => setUp(false), STAYS); };
  // On a phone the keyboard hides half the screen, so the time only starts once it is closed.
  const come = () => { setUp(true); if (small() && document.activeElement === input.current) clearTimeout(t.current); else leave(); };
  const type = (v: string) => { setName(v); clearTimeout(t.current); if (!v.trim()) setUp(false); else if (up) come(); else if (!down) t.current = window.setTimeout(come, 350); };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return input.current?.focus();
    if (down) { input.current?.blur(); return document.getElementById('studio')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }
    if (small()) { input.current?.blur(); scrollTo({ top: 0, behavior: 'smooth' }); }
    come();
  };
  const form = <form className="try" onSubmit={submit}>
    <p className="ask-name"><label htmlFor="brand-hero">Try your brand name</label><span>{name ? `${name.length} of ${NAME_MAX}` : `Up to ${NAME_MAX} characters`}</span></p>
    <div><input ref={input} id="brand-hero" value={name} maxLength={NAME_MAX} autoComplete="organization" placeholder={placeholder} onBlur={() => up && leave()} onChange={e => type(e.target.value)} /><button className="btn">Show me</button></div>
    <p className="see">{name.trim() ? <a href="#studio">See {name} on a SIM, a shop and an email</a> : hint}</p>
  </form>;
  const phone = <div className={`rising${up ? ' up' : ''}`} aria-hidden={!up} inert={!up}><div>
    <Phone name={name || placeholder} caret />
    <button type="button" className="shut" onClick={() => { clearTimeout(t.current); setUp(false); }} aria-label="Put the phone away"><svg viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="19" /><circle key={run} className={run ? 'time' : ''} cx="22" cy="22" r="19" pathLength="100" style={{ animationDuration: `${STAYS}ms` }} /><path d="m17 17 10 10M27 17 17 27" /></svg></button>
  </div></div>;
  return { form, phone, up };
}
