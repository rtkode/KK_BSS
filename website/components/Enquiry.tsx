'use client';
import { useEffect, useRef, useState } from 'react';
import { Dotted, Shell } from './Bits';
import { COLOURS, NAME_MAX, useSite } from './Site';
import { MARKETS } from '@/content/markets';
import { rememberVisit } from '@/lib/campaign';
import { looksLikeEmail } from '@/lib/enquiry';
import { did, trail } from '@/lib/watch';
import { MAIL, PREVIEW, to } from '@/lib/links';

type Step = 'brand' | 'market' | 'size' | 'person' | 'email';
type State = 'idle' | 'sending' | 'sent' | 'preview' | { error: string };
// What a visitor taps, and the market it is filed under. The last three have no followers to count.
const WHO: [string, string][] = [...MARKETS.filter(m => m.slug !== 'founders').map((m): [string, string] => [m.who, m.name]), ['Nobody yet', 'Something else'], ['I supply networks', 'Network supplier'], ['I invest', 'Investor']];
const COUNTED = (market: string) => !['Something else', 'Network supplier', 'Investor'].includes(market);
// The size people tap, and the number the example is worked out with: 2 in 100 join and each leaves $5.40, as in the calculator.
const SIZES: [string, number][] = [['Under 10,000', 5_000], ['10,000 to 100,000', 50_000], ['100,000 to 1 million', 500_000], ['Over 1 million', 1_000_000]];
const count = (n: number) => n.toLocaleString('en-US');
const Arrow = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20V5M5 11.5 12 5l7 6.5" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;

/** "Talk to us" as a short conversation on a device that already carries the visitor's name: an iPad on wide screens, a phone on phones. One question at a time, mostly answered with a tap; a tap on an answer changes it.
    It says that a person answers by email, because nobody is typing on the other side. */
export function Enquiry({ market: preset = '' }: { market?: string }) {
  const { name: brand, setName, colour, setColour } = useSite();
  const [a, setA] = useState({ market: preset, size: '', person: '', email: '' }), [note, setNote] = useState(''), [open, setOpen] = useState(false);
  const [at, setAt] = useState<Step>('brand'), [typing, setTyping] = useState(false), [st, setSt] = useState<State>('idle'), [ref, setRef] = useState('');
  const start = useRef(0), touched = useRef(false), trap = useRef<HTMLInputElement>(null), thread = useRef<HTMLDivElement>(null), field = useRef<HTMLInputElement>(null), done = useRef<HTMLDivElement>(null);
  const steps: Step[] = ['brand', ...(preset ? [] : ['market' as const]), ...(COUNTED(a.market) ? ['size' as const] : []), 'person', 'email'], now = steps.indexOf(at);
  const shown = brand.trim() || 'Your Brand', first = a.person.trim().split(/\s+/)[0], who = WHO.find(w => w[1] === a.market)?.[0].toLowerCase() || 'people', size = SIZES.find(s => s[0] === a.size)?.[1];

  useEffect(() => { start.current = Date.now(); const f = (e: Event) => { setNote((e as CustomEvent<string>).detail); setSt('idle'); }; addEventListener('tl-idea', f); return () => removeEventListener('tl-idea', f); }, []);
  // A short pause before each question, as in any chat. The page never takes the focus by itself: only after the visitor has answered once.
  useEffect(() => {
    if (!touched.current) return;
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches; setTyping(true);
    const t = setTimeout(() => setTyping(false), calm ? 0 : 750); return () => clearTimeout(t);
  }, [at]);
  useEffect(() => { const b = thread.current; if (b) b.scrollTop = b.scrollHeight; if (touched.current && !typing) (field.current ?? thread.current)?.focus({ preventScroll: true }); }, [at, typing, open]);
  useEffect(() => { const b = thread.current; if (b && typeof st === 'object') b.scrollTop = b.scrollHeight; }, [st]);
  useEffect(() => { if (st === 'sent' || st === 'preview') done.current?.focus({ preventScroll: true }); }, [st]);

  const next = (from: Step, market = a.market) => { did('chat'); touched.current = true; setSt('idle'); setAt(from === 'brand' && !preset ? 'market' : (from === 'brand' || from === 'market') && COUNTED(market) ? 'size' : from === 'person' ? 'email' : 'person'); };
  const back = (s: Step) => { touched.current = true; setSt('idle'); setAt(s); };
  const send = async () => {
    if (!looksLikeEmail(a.email.trim())) return setSt({ error: 'That email address does not look right. Please check it.' });
    if (PREVIEW) return setSt('preview');
    setSt('sending');
    const body = { name: a.person, email: a.email, market: a.market, size: COUNTED(a.market) ? a.size : '', message: note, brand, website: trap.current?.value, page: location.pathname, ...rememberVisit(), seen: trail(), took: Date.now() - start.current };
    try {
      const r = await fetch('/api/enquiry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), d = await r.json();
      if (d.ok) { setRef(d.ref); setSt('sent'); }
      else if (d.field === 'name') { back('person'); }
      else setSt({ error: d.error === 'field' ? (d.field === 'email' ? 'That email address does not look right. Please check it.' : 'One of the answers is too long. Please shorten it.') : d.error === 'busy' ? `Too many messages from here just now. Please try again in ten minutes, or write to ${MAIL}.` : `We could not save your message. Please try again, or write to ${MAIL}.` });
    } catch { setSt({ error: `We could not reach the server. Please try again, or write to ${MAIL}.` }); }
  };
  const submit = (e: React.FormEvent) => { e.preventDefault(); if (typing || st === 'sending') return; if (at === 'email') return void send(); if (at === 'brand' || (at === 'person' && a.person.trim())) next(at); };

  const asks: Record<Step, React.ReactNode[]> = {
    brand: ['Imagine it already exists.', 'What is it called?'],
    market: [brand.trim() ? <><strong>{shown}.</strong> It is in the corner of this screen now.</> : 'No name yet. That is fine, it can wait.', 'Who follows you?'],
    size: [preset ? <><strong>{shown}.</strong> It is in the corner of this screen now.</> : `${who[0].toUpperCase()}${who.slice(1)}. They already look for you.`, `How many ${who}, roughly?`],
    person: [COUNTED(a.market) && size ? <>Take {count(size)}. If 2 in 100 join and each leaves you $5.40, that is <strong>${count(size * .02 * 5.4)} a month.</strong> An example, not a forecast.</> : a.market === 'Investor' ? 'Then you will want the numbers.' : a.market === 'Network supplier' ? 'Then we should meet. Brands need your network.' : 'Good. Everybody starts somewhere.', 'What should we call you?'],
    email: [<>Nice to meet you, {first}.</>, 'Where should our answer go?'],
  };
  const said: Record<Step, string> = { brand: brand.trim() || 'No name yet', market: WHO.find(w => w[1] === a.market)?.[0] || '', size: a.size || 'Not sure yet', person: a.person, email: a.email };
  const line = (label: string, props: React.InputHTMLAttributes<HTMLInputElement>, ready: boolean) => <div className="say"><input ref={field} aria-label={label} enterKeyHint={at === 'email' ? 'send' : 'next'} {...props} /><button aria-label={at === 'email' ? 'Send' : 'Next'} disabled={!ready || st === 'sending'}><Arrow /></button></div>;
  const over = st === 'sent' || st === 'preview';

  return <section data-part="start" id="start" className="start">
    <div className="start-words"><h2><em>What would you</em> <strong><Dotted>call yours?</Dotted></strong></h2><p className="lead">Answer like you text. It takes half a minute, and a person writes back by email.</p><p>Or write to <a href={`mailto:${MAIL}`}>{MAIL}</a>. Pricing on request.</p></div>
    <Shell name={shown} caret={at === 'brand' && !over} className="chat">
      {over ? <div className="lit" ref={done} tabIndex={-1} role="status">
        <div className="clock"><span>{st === 'sent' ? 'Message received' : 'This is the preview'}</span><strong>9:41</strong></div>
        <div className="push"><span className="app">{shown[0].toUpperCase()}</span><p><b>{shown}</b>{st === 'sent' ? `Hello ${first}. This could be the first message your ${COUNTED(a.market) ? who : 'people'} get from you.` : `Hello ${first}. On the real site your message would be on its way. Nothing was sent from here.`}</p></div>
        {st === 'sent' && <div className="push"><span className="app">t</span><p><b>telko.lab</b>Thank you. A person will answer by email. Your reference is {ref}.</p></div>}
        <button className="plainly" onClick={() => { setNote(''); setOpen(false); start.current = Date.now(); back('brand'); }}>Start again</button>
      </div> : <form onSubmit={submit} noValidate>
        <div className="thread" ref={thread} tabIndex={-1} role="log" aria-label="Conversation with telko.lab">
          {steps.slice(0, now + 1).map((s, i) => [
            ...(i < now || !typing ? asks[s].map((t, n) => <p key={`${s}${n}`} className={n ? 'big' : ''} style={{ animationDelay: `${n * .22}s` }}>{t}</p>) : [<p key="typing" className="dots3" aria-hidden="true"><i /><i /><i /></p>]),
            i < now && <button key={`${s}-said`} type="button" onClick={() => back(s)} title="Change this answer">{said[s]}</button>])}
        </div>
        {!typing && <div className="reply" key={at}>
          {at === 'brand' && <><div className="tints" role="group" aria-label="Your colour">{COLOURS.map((c, i) => <button key={c} type="button" aria-label={`Colour ${i + 1}`} aria-pressed={c === colour} onClick={() => setColour(c)}><i style={{ background: c }} /></button>)}</div>
            {line('Your brand name', { value: brand, maxLength: NAME_MAX, placeholder: 'Your brand name', autoComplete: 'organization', onChange: e => setName(e.target.value) }, !!brand.trim())}
            {!brand.trim() && <button type="button" className="plainly" onClick={() => next('brand')}>I have no name yet</button>}</>}
          {at === 'market' && <div className="picks">{WHO.map(([w, m]) => <button key={w} type="button" onClick={() => { setA({ ...a, market: m }); next('market', m); }}>{w}</button>)}</div>}
          {at === 'size' && <div className="picks">{[...SIZES.map(s => s[0]), 'Not sure yet'].map(s => <button key={s} type="button" onClick={() => { setA({ ...a, size: s === 'Not sure yet' ? '' : s }); next('size'); }}>{s}</button>)}</div>}
          {at === 'person' && line('Your name', { value: a.person, maxLength: 100, placeholder: 'Your name', autoComplete: 'name', onChange: e => setA({ ...a, person: e.target.value }) }, !!a.person.trim())}
          {at === 'email' && <>
            {typeof st === 'object' && <p className="oops" role="alert">{st.error}</p>}
            {(open || note) && <textarea aria-label="Your note" rows={2} maxLength={3000} placeholder="Anything we should know?" value={note} onChange={e => { setOpen(true); setNote(e.target.value); }} />}
            {line('Your email', { type: 'email', inputMode: 'email', value: a.email, maxLength: 200, placeholder: 'you@yourbrand', autoComplete: 'email', onChange: e => { setA({ ...a, email: e.target.value }); if (typeof st === 'object') setSt('idle'); } }, !!a.email.trim())}
            {!open && !note && <button type="button" className="plainly" onClick={() => setOpen(true)}>Add a note</button>}
            <small>{st === 'sending' ? 'Sending' : <>Used only to answer you. <a href={to('/privacy')}>Privacy</a></>}</small></>}
        </div>}
        <p className="trap" aria-hidden="true"><label>Website<input ref={trap} name="website" tabIndex={-1} autoComplete="off" /></label></p>
      </form>}
    </Shell>
  </section>;
}
