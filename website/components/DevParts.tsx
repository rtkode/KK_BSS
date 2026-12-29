'use client';
// The moving parts of the pages under Developers: the finder of calls and the choice between ready-made and built.
import { useState } from 'react';
import type { Part } from '@/content/developers';

type Row = { api: string; href: string; group: string; name: string; method: string; path: string; line: string };
/** Every call of both APIs. What you type is looked for in the name, the address and the sentence. */
export function Calls({ rows }: { rows: Row[] }) {
  const [q, setQ] = useState(''), words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = rows.filter(r => { const t = `${r.api} ${r.group} ${r.name} ${r.method} ${r.path} ${r.line}`.toLowerCase(); return words.every(w => t.includes(w)); });
  return <div className="calls">
    <div className="finder"><label htmlFor="find-call">What do you want to do?</label><input id="find-call" value={q} placeholder="usage" autoComplete="off" spellCheck={false} onChange={e => setQ(e.target.value)} />
      <p className="fine" role="status">{words.length ? `${hits.length} of ${rows.length} calls` : `${rows.length} calls`}</p></div>
    <div className="calls-two">{['B2B', 'B2C'].map(api => { const mine = hits.filter(r => r.api === api); return <section key={api} aria-label={`${api} calls`}><h2>{api}</h2>
      {[...new Set(mine.map(r => r.group))].map(g => <div key={g}><h3>{g}</h3><ul>{mine.filter(r => r.group === g).map(r => <li key={r.href}><a href={r.href}><b>{r.name}</b><code><i>{r.method}</i> {r.path}</code></a></li>)}</ul></div>)}
      {!mine.length && <p>No {api} call with these words.</p>}</section>; })}</div>
  </div>;
}

/** One line for each thing a mobile brand needs. Choose ready or built, and the calls you need come together below. */
export function Mix({ parts }: { parts: Part[] }) {
  const [built, setBuilt] = useState<string[]>(['shop', 'account']), mine = parts.filter(p => built.includes(p.id));
  const calls = [...new Map(mine.flatMap(p => p.calls).map(c => [c[1], c])).values()];
  return <div className="mix">
    <ul>{parts.map(p => { const b = built.includes(p.id); return <li key={p.id}>
      <h2>{p.name}</h2>
      <div className="mix-pick" role="group" aria-label={p.name}><button aria-pressed={!b} onClick={() => setBuilt(x => x.filter(i => i !== p.id))}>{p.how}</button><button aria-pressed={b} onClick={() => setBuilt(x => [...x.filter(i => i !== p.id), p.id])}>Build it</button></div>
      <p>{b ? p.build : p.ready}</p></li>; })}</ul>
    <div className="mix-sum" aria-live="polite">
      <h2>{!mine.length ? <><em>Nothing to build.</em> <strong>We have it all.</strong></> : <><em>{parts.length - mine.length ? `${parts.length - mine.length} from us,` : 'All yours,'}</em> <strong>{mine.length} to build.</strong></>}</h2>
      {calls.length ? <><p>Your developers begin with these calls.</p><div>{calls.map(([n, h]) => <a key={h} href={h}>{n}<span>{h.includes('B2B') ? 'B2B' : 'B2C'}</span></a>)}</div></> : <p>Your developers can rest. You can still switch any part to your own later.</p>}
    </div>
  </div>;
}
