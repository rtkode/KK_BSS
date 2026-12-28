'use client';
// The moving parts of /APIs/Documentation: the chain, the list beside the calls, the code panel and the error finder.
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { Chain, Problem } from '@/content/api';

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The order of the calls, drawn as the logo's level line. The red dot goes from call to call; every stop leads to its definition. */
export function Chains({ chains }: { chains: Chain[] }) {
  const [at, setAt] = useState(0), [n, setN] = useState(0), box = useRef<HTMLDivElement>(null), held = useRef(false);
  const { steps } = chains[at];
  useEffect(() => {
    if (still()) return;
    let seen = false;
    const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; }); io.observe(box.current!);
    const t = setInterval(() => { if (seen && !held.current) setN(x => (x + 1) % steps.length); }, 1900);
    return () => { io.disconnect(); clearInterval(t); };
  }, [steps.length]);
  const hold = (on: boolean) => () => { held.current = on; };
  return <div className="chainbox" ref={box} onPointerEnter={hold(true)} onPointerLeave={hold(false)} onFocus={hold(true)} onBlur={hold(false)}>
    <div className="chain-names" role="group" aria-label="Which chain">{chains.map((c, i) => <button key={c.name} aria-pressed={i === at} onClick={() => { setAt(i); setN(0); }}>{c.name}</button>)}</div>
    <ol className="line-of-calls" key={at} style={{ '--of': steps.length, '--at': n } as CSSProperties}>
      <i className="ball" aria-hidden="true" />
      {steps.map(([label, id], i) => <li key={i} className={i === n ? 'on' : ''} onPointerEnter={() => setN(i)} onFocus={() => setN(i)}><a href={`#${id}`}><span>{i + 1}</span>{label}</a></li>)}
    </ol>
  </div>;
}

/** The calls beside the page. The dot stands at the one being read. On small screens it is one line that opens. */
export function Rail({ groups }: { groups: { name: string; calls: { id: string; name: string }[] }[] }) {
  const all = groups.flatMap(g => g.calls), [now, setNow] = useState(all[0].id), [y, setY] = useState(0), nav = useRef<HTMLElement>(null), fold = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    let frame = 0;
    const read = () => { frame = 0; let id = all[0].id; for (const c of all) { const e = document.getElementById(c.id); if (e && e.getBoundingClientRect().top < innerHeight * .38) id = c.id; } setNow(id); };
    const ask = () => { frame ||= requestAnimationFrame(read); };
    read(); addEventListener('scroll', ask, { passive: true }); return () => { cancelAnimationFrame(frame); removeEventListener('scroll', ask); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { const a = nav.current?.querySelector<HTMLElement>('[aria-current]'); if (a) { setY(a.offsetTop + a.offsetHeight / 2); const n = nav.current!; if (n.scrollHeight > n.clientHeight) n.scrollTo({ top: a.offsetTop - n.clientHeight / 2 }); } }, [now]);
  const list = groups.map(g => <div key={g.name}><b>{g.name}</b>{g.calls.map(c => <a key={c.id} href={`#${c.id}`} aria-current={c.id === now ? 'location' : undefined} onClick={() => { if (fold.current) fold.current.open = false; }}>{c.name}</a>)}</div>);
  return <>
    <nav className="rail" ref={nav} aria-label="Calls" style={{ '--y': `${y}px` } as CSSProperties}><i className="ball" aria-hidden="true" />{list}</nav>
    <details className="rail-small" ref={fold}><summary><i aria-hidden="true" />{all.find(c => c.id === now)?.name}</summary><nav aria-label="Calls, small screens">{list}</nav></details>
  </>;
}

/** Colours for JSON and code: names, words, and the rest. */
const paint = (code: string) => code.split(/("(?:[^"\\\n]|\\.)*"(?=\s*:)|"(?:[^"\\\n]|\\.)*"|'[^'\n]*'|\b(?:true|false|null|True|False|None)\b|\b\d+(?:\.\d+)?\b)/).map((t, i) => i % 2 ? <span key={i} className={/^["']/.test(t) ? 's' : 'n'}>{t}</span> : t);

export function Code({ tabs, label, status }: { tabs: [name: string, text: string][]; label: string; status?: string }) {
  const [at, setAt] = useState(0), [done, setDone] = useState(false), text = tabs[at][1];
  // One choice of language for the whole page.
  useEffect(() => { if (tabs.length < 2) return; const f = (e: Event) => { const i = tabs.findIndex(t => t[0] === (e as CustomEvent).detail); if (i >= 0) setAt(i); }; addEventListener('api-lang', f); return () => removeEventListener('api-lang', f); }, [tabs]);
  // The page stays where it is when samples above change their height.
  const pick = (name: string, el: HTMLElement) => { const top = el.getBoundingClientRect().top; dispatchEvent(new CustomEvent('api-lang', { detail: name })); requestAnimationFrame(() => scrollBy({ top: el.getBoundingClientRect().top - top, behavior: 'instant' })); };
  const copy = async () => { try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1600); } catch { /* the text can still be selected */ } };
  return <figure className="code">
    <figcaption>{tabs.length > 1 ? <span className="langs" role="group" aria-label="Language">{tabs.map(([t], i) => <button key={t} aria-pressed={i === at} onClick={e => pick(t, e.currentTarget)}>{t}</button>)}</span> : <span>{label}{status && <b className={/^[23]/.test(status) ? '' : 'bad'}>{status}</b>}</span>}
      <button className="copy" onClick={copy} aria-label={`Copy: ${label}`}>{done ? 'Copied' : 'Copy'}</button></figcaption>
    <pre tabIndex={0} aria-label={label}><code>{paint(text)}</code></pre>
  </figure>;
}

/** Type a code or a number and read what to do. Codes in the definitions lead here too. */
export function Finder({ problems, first }: { problems: Problem[]; first: string[] }) {
  const [q, setQ] = useState(''), [all, setAll] = useState(true), field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setAll(false);
    const f = () => { const c = /^#error-(\w+)$/.exec(location.hash)?.[1]; if (c) { setQ(c); requestAnimationFrame(() => document.getElementById('errors')?.scrollIntoView()); } };
    f(); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f);
  }, []);
  const w = q.trim().toLowerCase(), hits = w ? problems.filter(p => p.join(' ').toLowerCase().includes(w.replace(/\s+/g, /\s/.test(w) && problems.some(x => x[1].includes(w.replace(/\s+/g, '_'))) ? '_' : ' '))) : all ? problems : problems.filter(p => first.includes(p[1]));
  return <div className="finder">
    <label htmlFor="find-error">Type the code or the number you got</label>
    <input id="find-error" ref={field} value={q} placeholder="429" autoComplete="off" spellCheck={false} onChange={e => setQ(e.target.value)} />
    <ul aria-live="polite">{hits.map(([s, c, m, f]) => <li key={s + c}><span>{s}</span><div><h3>{c}</h3><p>{m} <strong>{f}</strong></p></div></li>)}</ul>
    {!hits.length && <p>Nothing with that name. Send us the X-Request-Id of the answer and we will look.</p>}
    {!w && !all && <button className="more" onClick={() => setAll(true)}>All {problems.length} errors</button>}
  </div>;
}
