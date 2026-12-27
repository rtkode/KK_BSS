'use client';
import { useEffect, useRef, useState } from 'react';
import { Bars, Clip, Dotted } from './Bits';
import { useSite } from './Site';

type Data = { n: number; fps: number; step: number; last: number; p: [number, number][]; x: [number, number][]; s: number[][]; d: number[][] };
const NAMES = ['Your Club', 'Your Festival', 'Your Airline', 'Your Channel', 'Your Brand'];
const HUB = [.5244, .5513];                       // where the spotlight stands in the film
const START = 1300, FALL = 850, GROW = 3000;      // ms
const clamp = (v: number) => Math.max(0, Math.min(1, v));

/** "Why brands become networks" as one picture: hundreds of people hold up their phones in the dark, the full stop of the headline drops into the crowd, and its lines find every phone.
    The film is real; content/crowd.json holds the place of every light in every fourth frame, and which light is linked to which. */
export function Crowd() {
  const { name } = useSite(), hero = useRef<HTMLElement>(null), art = useRef<HTMLCanvasElement>(null), [on, setOn] = useState(false), [turn, setTurn] = useState(0);
  useEffect(() => {
    const el = hero.current!, cv = art.current!, g = cv.getContext('2d')!, box = el.querySelector<HTMLElement>('.crowd-film')!, v = box.querySelector('video')!;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let D: Data | null = null, P: Float32Array[] = [], X: Float32Array, frame = 0, seen = false, from = 0, gone = false, W = 0, H = 0, B = { x: 0, y: 0, w: 0 }, told = false;
    const glow = document.createElement('canvas'); glow.width = glow.height = 64;
    { const c = glow.getContext('2d')!, r = c.createRadialGradient(32, 32, 0, 32, 32, 32); r.addColorStop(0, 'rgba(220,255,250,1)'); r.addColorStop(.25, 'rgba(140,233,220,.5)'); r.addColorStop(1, 'rgba(0,150,143,0)'); c.fillStyle = r; c.fillRect(0, 0, 64, 64); }
    const size = () => {
      W = el.clientWidth; H = el.clientHeight; const k = Math.min(devicePixelRatio || 1, W > 1000 ? 1.5 : 2);
      cv.width = W * k; cv.height = H * k; g.setTransform(k, 0, 0, k, 0, 0); B = { x: box.offsetLeft, y: box.offsetTop, w: box.offsetWidth }; // not the rectangle on the screen, which is still growing while the film fades in
      if (still) draw(performance.now());
    };
    const draw = (now: number) => {
      if (!D) return;
      from ||= now;
      const t = still ? 1e6 : now - from - START, n = D.n, m = Math.round(v.currentTime * D.fps) % (2 * n - 2), f = m < n ? m : 2 * n - 2 - m;
      const last = P.length - 1, a = Math.min(last - 1, Math.floor(f / D.step)), k = clamp((f - a * D.step) / ((a === last - 1 ? D.last : (a + 1) * D.step) - a * D.step)), p = P[a], q = P[a + 1];
      for (let i = 0; i < X.length; i += 2) { X[i] = B.x + (p[i] + (q[i] - p[i]) * k) * B.w; X[i + 1] = B.y + (p[i + 1] + (q[i + 1] - p[i + 1]) * k) * B.w; }
      g.clearRect(0, 0, W, H);
      const hx = X[0], hy = X[1], r = Math.max(8, Math.min(W, H) * .0135), t2 = t - FALL, reach = 1.02 * (1 - (1 - clamp(t2 / GROW)) ** 1.7), wave = t2 > GROW ? ((t2 - GROW) % 4200) / 2600 : -1;
      if (t2 > 0) {
        g.globalCompositeOperation = 'lighter'; g.lineCap = 'round';
        const lines: Path2D[] = Array.from({ length: 8 }, () => new Path2D());
        D.p.forEach(([from, far], i) => {
          const c = i + 1, near = from ? D!.p[from - 1][1] : 0, s = clamp((reach - near) / Math.max(.004, far - near)); if (!s) return;
          const x0 = X[from * 2], y0 = X[from * 2 + 1], lit = Math.max(clamp(1 - (reach - far) * 7) * (reach < 1 ? 1 : 0), wave < 0 ? 0 : Math.exp(-(((far - wave) / .05) ** 2))), l = lines[Math.min(7, Math.round((.3 + .7 * lit) * 7))];
          l.moveTo(x0, y0); l.lineTo(x0 + (X[c * 2] - x0) * s, y0 + (X[c * 2 + 1] - y0) * s);
          if (s === 1) { const e = 7 + 15 * lit; g.globalAlpha = .3 + .7 * lit; g.drawImage(glow, X[c * 2] - e, X[c * 2 + 1] - e, e * 2, e * 2); }
        });
        g.strokeStyle = '#6FE6D8'; g.lineWidth = W > 900 ? 1.3 : 1;
        lines.forEach((l, i) => { g.globalAlpha = i / 7; g.stroke(l); });
        const more = clamp((t2 - GROW * .5) / 1500);
        if (more) { const l = new Path2D(); for (const [i, j] of D.x) { l.moveTo(X[i * 2], X[i * 2 + 1]); l.lineTo(X[j * 2], X[j * 2 + 1]); } g.globalAlpha = .17 * more; g.stroke(l); }
        const ring = clamp(t2 / 900); if (ring < 1) { g.globalAlpha = (1 - ring) * .8; g.strokeStyle = '#EF3938'; g.beginPath(); g.arc(hx, hy, r + ring * 130, 0, 7); g.stroke(); }
        g.globalCompositeOperation = 'source-over';
      }
      if (t > 0) { // the dot leaves the headline and falls into the crowd
        const s = clamp(t / FALL), stop = el.querySelector('h1 .d')!.getBoundingClientRect(), h = el.getBoundingClientRect(), x0 = stop.left - h.left + stop.width / 2, y0 = stop.top - h.top + stop.width / 2;
        const x = x0 + (hx - x0) * s * s * (3 - 2 * s), y = y0 + (hy - y0) * s ** 2.2, rr = stop.width / 2 + (r - stop.width / 2) * s;
        g.globalAlpha = 1;
        if (s === 1) { g.globalAlpha = .55; const e = r * (4.4 + .5 * Math.sin(now / 700)); g.drawImage(glow, hx - e, hy - e, e * 2, e * 2); g.globalAlpha = 1; }
        g.fillStyle = '#EF3938'; g.beginPath(); g.arc(x, y, rr, 0, 7); g.fill();
      }
      if (!told && t2 > 500) { told = true; setOn(true); }
    };
    const loop = (now: number) => { draw(now); frame = requestAnimationFrame(loop); };
    const run = () => { cancelAnimationFrame(frame); if (D && seen && !still) frame = requestAnimationFrame(loop); };
    const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; run(); }), ro = new ResizeObserver(size);
    ro.observe(el); ro.observe(box); io.observe(el);
    Promise.all([import('@/content/crowd.json'), document.fonts?.ready]).then(([m]) => {
      if (gone) return;
      const d = (m.default ?? m) as unknown as Data, k = d.d[0].length / 2, at = d.s.map(s => [...s]);
      P = Array.from({ length: k + 1 }, (_, j) => { if (j) at.forEach((s, i) => { s[0] += d.d[i][j * 2 - 2]; s[1] += d.d[i][j * 2 - 1]; }); return new Float32Array(at.flat().map(n => n / 8000)); });
      X = new Float32Array(P[0].length); D = d; size(); run();
    }).catch(() => { /* the film stands on its own */ });
    return () => { gone = true; cancelAnimationFrame(frame); io.disconnect(); ro.disconnect(); };
  }, []);
  useEffect(() => { if (!on || name.trim()) return; const t = setInterval(() => setTurn(n => n + 1), 2600); return () => clearInterval(t); }, [on, name]);
  const who = name.trim() || NAMES[turn % NAMES.length];
  return <section className="hero crowd" ref={hero} style={{ '--hx': HUB[0], '--hy': HUB[1] } as React.CSSProperties}>
    <div className="crowd-film"><Clip name="crowd" eager /></div><canvas ref={art} aria-hidden="true" />
    <div className="crowd-words"><h1><em>Why brands</em> <strong><Dotted>become networks.</Dotted></strong></h1><p className="lead">Your people already hold the phone. Give them one name to belong to.</p></div>
    <p className={`crowd-name${on ? ' on' : ''}`} aria-hidden="true"><Bars /><b key={who}>{who}</b></p>
  </section>;
}
