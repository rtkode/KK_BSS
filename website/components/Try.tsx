'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Phone } from './Bits';
import { NAME_MAX, useSite } from './Site';

const STAYS = 9000; // how long the phone stays after the last letter
const small = () => matchMedia('(max-width: 900px)').matches;

/** The field "Try your brand name" and the phone it calls up. The phone stays away until a name is typed, then leaves by itself. */
export function useTry(placeholder: string, onType?: (typing: boolean) => void) {
  const { name, setName } = useSite(), [up, setUp] = useState(false), t = useRef(0), input = useRef<HTMLInputElement>(null);
  useEffect(() => () => clearTimeout(t.current), []);
  const leave = () => { clearTimeout(t.current); t.current = window.setTimeout(() => setUp(false), STAYS); };
  // On a phone the keyboard hides half the screen, so the time only starts once it is closed.
  const come = () => { setUp(true); if (small() && document.activeElement === input.current) clearTimeout(t.current); else leave(); };
  const type = (v: string) => { onType?.(true); setName(v); clearTimeout(t.current); if (!v.trim()) setUp(false); else if (up) come(); else t.current = window.setTimeout(come, 350); };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return input.current?.focus();
    if (small()) { input.current?.blur(); scrollTo({ top: 0, behavior: 'smooth' }); }
    come();
  };
  const form = <form className="try" onSubmit={submit}>
    <p className="ask-name"><label htmlFor="brand-hero">Try your brand name</label><span>{name ? `${name.length} of ${NAME_MAX}` : `Up to ${NAME_MAX} characters`}</span></p>
    <div><input ref={input} id="brand-hero" value={name} maxLength={NAME_MAX} autoComplete="organization" placeholder={placeholder} onFocus={() => onType?.(false)} onBlur={() => up && leave()} onChange={e => type(e.target.value)} /><button className="btn">Show me</button></div>
    <p className="see">{name.trim() ? <a href="#studio">See {name} on a SIM, a shop and an email</a> : 'Type it, and see it on a phone.'}</p>
  </form>;
  const phone = <div className={`rising${up ? ' up' : ''}`} aria-hidden={!up} inert={!up}><div>
    <Phone name={name || placeholder} caret />
    <button type="button" className="shut" onClick={() => { clearTimeout(t.current); setUp(false); }} aria-label="Put the phone away">×</button>
  </div></div>;
  return { form, phone };
}
