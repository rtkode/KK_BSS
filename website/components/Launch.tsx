'use client';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { Onward } from './Bits';
import { sky } from './scenes';
import { LAUNCH, WORDS, clock } from '@/content/launch';
import { file } from '@/lib/links';

/** Time left in ms, new with every second. `late` is how far this device's clock is behind the server's. */
function useLeft(at: number, late = 0) {
  const [left, set] = useState<number | null>(null);
  useEffect(() => {
    let id = 0;
    const tick = () => { const l = at - Date.now() - late; set(l); if (l > 0) id = window.setTimeout(tick, (l % 1000 || 1000) + 4); };
    const back = () => { clearTimeout(id); tick(); };
    tick(); document.addEventListener('visibilitychange', back);
    return () => { clearTimeout(id); document.removeEventListener('visibilitychange', back); };
  }, [at, late]);
  return left;
}

/** The countdown under the logo, the last ten seconds, and the launch. The logo, its lines and the dark screen belong to Intro.tsx; this is what stands below the level line, and the sky behind it. */
export function Launch({ at, begun, paper, leaving, onLive, onEnter }: { at: number; begun: boolean; paper: RefObject<HTMLCanvasElement | null>; leaving: boolean; onLive: () => void; onEnter: () => void }) {
  const [late, setLate] = useState(0), [open, setOpen] = useState(false), left = useLeft(at, late), zero = left !== null && left <= 0, live = begun || (zero && (open || at !== LAUNCH)), now = useRef({ live, late, enter: onEnter }); now.current = { live, late, enter: onEnter };
  const c = clock(left ?? 0), last = !live && left !== null && c.all <= 10;
  useEffect(() => { // A wrong clock on the device must not launch too early or too late. Only for the real launch, not for a rehearsal.
    if (begun || at !== LAUNCH) return;
    const from = Date.now();
    fetch(file('launch.ics'), { method: 'HEAD', cache: 'no-store' }).then(r => { const t = Date.parse(r.headers.get('date') || ''), off = t + 500 - (from + Date.now()) / 2; if (Math.abs(off) > 1500) setLate(off); }).catch(() => {});
  }, [at, begun]);
  useEffect(() => { // At zero the site itself has to be open, or "Step inside" would lead back to the countdown. The server says so (proxy.server.ts).
    if (begun || at !== LAUNCH || !zero || open) return;
    let id = 0, off = false;
    const ask = () => fetch('/', { method: 'HEAD', cache: 'no-store' }).then(r => r.ok && !r.headers.has('x-soon'), () => false).then(yes => { if (off) return; if (yes) setOpen(true); else id = window.setTimeout(ask, 600 + Math.random() * 600); });
    ask(); return () => { off = true; clearTimeout(id); };
  }, [at, begun, zero, open]);
  useEffect(() => { if (live) onLive(); }, [live, onLive]);
  useEffect(() => {
    if (!paper.current || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let first = 0, gone = false; // the launch starts with the first picture somebody sees, not in a tab in the background
    return sky(paper.current, t => {
      if (!now.current.live) return { left: Math.max(1, at - Date.now() - now.current.late), since: -1 };
      first ||= t; const since = (t - first) / 1000 - (begun ? 1.3 : 0); // the logo comes first
      if (since < 0) return { left: 1, since: -1 };
      if (since > 12 && !gone) { gone = true; now.current.enter(); }
      return { left: 0, since };
    });
  }, [at, begun, paper]);
  const [local, setLocal] = useState('');
  useEffect(() => {
    const d = new Date(at); if (d.getTimezoneOffset() === -330 || at !== LAUNCH) return;
    setLocal(new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(d));
  }, [at]);
  const [soft, strong] = live ? WORDS.live : WORDS.before;
  return <div className={`launch${live ? ' is-live' : last ? ' is-last' : ''}${left === null && !begun ? '' : ' is-in'}${leaving ? ' is-out' : ''}`} data-part="launch">
    <h2 key={String(live)}><em>{soft}</em> <strong>{strong}<i /></strong></h2>
    {live ? <div className="wish">{WORDS.wish}</div>
      : last ? <div className="ten" role="timer"><b key={c.all}>{c.all}</b></div>
        : <div className="clock4" role="timer" aria-label={`Launch in ${c.parts.map(([n, v]) => `${Number(v)} ${n}`).join(', ')}`}>{c.parts.map(([n, v]) => <div key={n} aria-hidden="true"><span>{[...v].map((x, i) => <b key={`${i}${x}`}>{x}</b>)}</span><em>{n}</em></div>)}</div>}
    {!last && <div className="launch-go">
      {live ? <Onward soft="Step" strong="inside" onClick={onEnter} /> : <a className="remind" href={file('launch.ics')} download="telkolab-launch.ics">Remind me</a>}
    </div>}
    {!live && !last && <div className="when">1 January 2027, 00:00 India time{local && <span>{local} where you are</span>}</div>}
  </div>;
}
