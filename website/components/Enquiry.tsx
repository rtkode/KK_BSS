'use client';
import { Dotted } from './Bits';
import { useEffect, useRef, useState } from 'react';
import { useSite } from './Site';
import { MARKETS } from '@/content/markets';
import { rememberVisit } from '@/lib/campaign';
import { MAIL, PREVIEW, to } from '@/lib/links';

type State = 'idle' | 'sending' | 'sent' | 'preview' | { error: string };
const WORDS: Record<string, string> = { name: 'Please tell us your name.', email: 'That email address does not look right. Please check it.', message: 'Your message is a little too long. Please shorten it.' };
export function Enquiry({ market = '' }: { market?: string }) {
  const { name: brand } = useSite();
  const [st, setSt] = useState<State>('idle'), [ref, setRef] = useState(''), [mk, setMk] = useState(market), [msg, setMsg] = useState(''), start = useRef(0), done = useRef<HTMLDivElement>(null);
  useEffect(() => { start.current = Date.now(); const f = (e: Event) => setMsg((e as CustomEvent<string>).detail); addEventListener('tl-idea', f); return () => removeEventListener('tl-idea', f); }, []);
  useEffect(() => { if (st === 'sent' || st === 'preview') done.current?.focus(); }, [st]);
  const send = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (PREVIEW) return setSt('preview');
    const body = { ...Object.fromEntries(new FormData(e.currentTarget)), market: mk, message: msg, brand, page: location.pathname, ...rememberVisit(), took: Date.now() - start.current };
    setSt('sending');
    try {
      const r = await fetch('/api/enquiry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), d = await r.json();
      if (d.ok) { setRef(d.ref); setSt('sent'); }
      else { setSt({ error: d.error === 'field' ? WORDS[d.field] || 'One of the answers is too long. Please shorten it.' : d.error === 'busy' ? `Too many messages from here just now. Please try again in ten minutes, or write to ${MAIL}.` : `We could not save your message. Please try again, or write to ${MAIL}.` }); if (d.field) document.getElementById(`q-${d.field}`)?.focus(); }
    } catch { setSt({ error: `We could not reach the server. Please try again, or write to ${MAIL}.` }); }
  };
  return <section id="start" className="start">
    <div className="start-words"><h2><em>What would you</em> <strong><Dotted>call yours?</Dotted></strong></h2><p className="lead">Tell us who follows you. We will show you what your brand would look like as a mobile service, and what it takes to open.</p><p>Or write to <a href={`mailto:${MAIL}`}>{MAIL}</a>. Pricing on request.</p></div>
    {st === 'sent' || st === 'preview' ? <div className="thanks" ref={done} tabIndex={-1}><h3>{st === 'sent' ? 'Message received.' : 'This is the preview.'}</h3><p>{st === 'sent' ? `Thank you. Your reference is ${ref}. We will answer by email.` : 'The form works on the real site. Nothing was sent from here.'}</p><button className="btn line" onClick={() => { setMsg(''); start.current = Date.now(); setSt('idle'); }}>{st === 'sent' ? 'Send another' : 'Back to the form'}</button></div>
    : <form onSubmit={send} noValidate={false}>
      <fieldset className="chips"><legend>I am from</legend>{[...MARKETS.filter(m => m.slug !== 'founders').map(m => m.name), 'Network supplier', 'Investor', 'Something else'].map(n => <label key={n}><input type="radio" name="market-pick" checked={mk === n} onChange={() => setMk(n)} /><span>{n}</span></label>)}</fieldset>
      <div className="two"><p><label htmlFor="q-name">Name</label><input id="q-name" name="name" required maxLength={100} autoComplete="name" /></p><p><label htmlFor="q-email">Email</label><input id="q-email" name="email" type="email" required maxLength={200} autoComplete="email" /></p>
        <p><label htmlFor="q-company">Company or brand <span>optional</span></label><input id="q-company" name="company" maxLength={150} autoComplete="organization" /></p><p><label htmlFor="q-country">Country <span>optional</span></label><input id="q-country" name="country" maxLength={80} autoComplete="country-name" /></p></div>
      <p><label htmlFor="q-size">How many people could you reach?</label><select id="q-size" name="size" defaultValue=""><option value="">Not sure yet</option>{['Under 10,000', '10,000 to 100,000', '100,000 to 1 million', 'Over 1 million'].map(o => <option key={o}>{o}</option>)}</select></p>
      <p><label htmlFor="q-message">Your idea <span>optional</span></label><textarea id="q-message" rows={4} maxLength={3000} value={msg} onChange={e => setMsg(e.target.value)} /></p>
      <p className="trap" aria-hidden="true"><label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label></p>
      {typeof st === 'object' && <p className="error" role="alert">{st.error}</p>}
      <button className="btn big" disabled={st === 'sending'}>{st === 'sending' ? 'Sending' : 'Send'}</button>
      <small>We use your details only to answer you. <a href={to('/privacy')}>Privacy</a></small>
    </form>}
  </section>;
}
