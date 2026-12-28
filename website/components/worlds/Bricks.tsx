'use client';
import { useEffect, useRef } from 'react';
import { loop, raster } from './raster';

/** A small game. The name is built of bricks, and every hit switches some of them on. The paddle plays by itself until the visitor takes it. */
export function Bricks({ text, colour }: { text: string; colour: string }) {
  const ref = useRef<HTMLCanvasElement>(null), score = useRef<HTMLElement>(null), again = useRef<() => void>(() => {}), now = useRef({ text, colour });
  useEffect(() => {
    const cv = ref.current!, ctx = cv.getContext('2d')!; let W = 0, H = 0, b = 0, cols = 0, rows = 0, alive = true, hand = 0, px = 0, won = 0;
    let on: number[] = [], lit = new Float32Array(0), wall = new Uint8Array(0); let balls: { x: number; y: number; vx: number; vy: number; tail: [number, number][] }[] = [];
    const fresh = () => {
      const g = raster(now.current.text.toUpperCase(), 'lk-arcade, monospace', cols, rows, 1, W < 700 ? 1 : 2);
      wall = new Uint8Array(cols * rows); lit = new Float32Array(cols * rows); on = []; won = 0;
      g.forEach((v, i) => { if (v > .42) { wall[i] = 1; on.push(i); if (Math.sin(i * 12.9898) * 43758.5 % 1 > .38) lit[i] = 1; } });
      balls = [.3, .7].map((x, i) => ({ x: W * x, y: H * .86, vx: (i ? -1 : 1) * W * .00022, vy: -H * .0007, tail: [] }));
    };
    const size = () => { const r = cv.getBoundingClientRect(), d = Math.min(2, devicePixelRatio); W = r.width; H = r.height; cv.width = W * d; cv.height = H * d; ctx.setTransform(d, 0, 0, d, 0, 0); const longest = Math.max(...now.current.text.split(/\s+/).map(x => x.length)); b = W < 700 ? Math.max(3, Math.min(5, W / longest / 7)) : Math.max(6, W / Math.max(124, longest * 13)); cols = Math.floor(W / b); rows = Math.floor(H * .74 / b); px = W / 2; fresh(); };
    const hit = (i: number) => { const x = i % cols, y = i / cols | 0; for (const j of on) if (Math.hypot(j % cols - x, (j / cols | 0) - y) < 3.6) lit[j] = Math.max(lit[j], .01); };
    const draw = (t: number, dt: number) => {
      ctx.clearRect(0, 0, W, H); const off = (W - cols * b) / 2, pw = Math.max(90, W * .13), py = H - 16; let done = 0;
      for (const i of on) { const x = off + i % cols * b, y = (i / cols | 0) * b; if (lit[i] > 0) { done++; if (lit[i] < 1) lit[i] = Math.min(1, lit[i] + dt / 160); } const l = lit[i], pop = l > 0 && l < 1 ? (1 - l) * 3 : 0;
        ctx.globalAlpha = l ? 1 : .24; ctx.fillStyle = pop > 1 ? '#fff' : now.current.colour; ctx.fillRect(x - pop, y - pop, b - 2 + pop * 2, b - 2 + pop * 2); if (l) { ctx.globalAlpha = .28; ctx.fillStyle = '#fff'; ctx.fillRect(x, y, b - 2, 2); } }
      ctx.globalAlpha = 1; const full = done === on.length && on.length > 0;
      if (score.current) score.current.textContent = full ? 'Everyone connected' : `${Math.round(done / Math.max(1, on.length) * 100)}% connected`;
      if (full && !won) won = t; if (won && t - won > 6000) fresh();
      const lead = balls.reduce((a, c) => c.vy > 0 && c.y > a.y ? c : a, balls[0]); if (t - hand > 2500 || !hand) px += Math.max(-dt * W * .0011, Math.min(dt * W * .0011, lead.x - px)); px = Math.max(pw / 2, Math.min(W - pw / 2, px));
      for (const p of balls) {
        p.tail.unshift([p.x, p.y]); p.tail.length = Math.min(9, p.tail.length); p.x += p.vx * dt; p.y += p.vy * dt;
        if (p.x < 6 || p.x > W - 6) { p.vx = Math.abs(p.vx) * (p.x < 6 ? 1 : -1); } if (p.y < 6) p.vy = Math.abs(p.vy);
        const i = Math.floor(p.y / b) * cols + Math.floor((p.x - off) / b); if (p.y < rows * b && wall[i] && !lit[i]) { hit(i); p.vy *= -1; }
        if (p.vy > 0 && p.y > py - 8 && (Math.abs(p.x - px) < pw / 2 + 8 || p.y > H + 10)) { // from the paddle to a brick that is still dark
          const dark = on.filter(j => !lit[j]), j = dark[Math.floor(Math.abs(Math.sin(t)) * dark.length)] ?? on[0] ?? 0, tx = off + j % cols * b, ty = (j / cols | 0) * b, v = Math.max(.42, H * .00125); p.y = py - 9; const k = Math.hypot(tx - p.x, ty - p.y) || 1; p.vx = (tx - p.x) / k * v; p.vy = Math.min(-v * .45, (ty - p.y) / k * v);
        }
        p.tail.forEach(([x, y], n) => { ctx.globalAlpha = (1 - n / 9) * .4; ctx.fillStyle = '#EF3938'; ctx.beginPath(); ctx.arc(x, y, 8 - n * .7, 0, 7); ctx.fill(); });
        ctx.globalAlpha = 1; ctx.fillStyle = '#EF3938'; ctx.beginPath(); ctx.arc(p.x, p.y, 8, 0, 7); ctx.fill();
      }
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.roundRect(px - pw / 2, py, pw, 10, 5); ctx.fill();
    };
    size(); const l = loop(cv, draw), still = () => { if (l.still) { lit.fill(1); draw(0, 0); } };
    again.current = () => { size(); still(); }; still(); document.fonts.load('40px lk-arcade', 'Aé').then(() => alive && again.current());
    const move = (e: PointerEvent) => { const r = cv.getBoundingClientRect(); if (e.clientY < r.bottom + 40) { hand = performance.now(); px = e.clientX - r.left; } };
    const box = cv.closest('section')!; box.addEventListener('pointermove', move);
    let w0 = W, h0 = H; const ro = new ResizeObserver(() => { const r = cv.getBoundingClientRect(); if (Math.abs(r.width - w0) + Math.abs(r.height - h0) > 2) { w0 = r.width; h0 = r.height; size(); still(); } }); ro.observe(cv);
    return () => { alive = false; l.stop(); ro.disconnect(); box.removeEventListener('pointermove', move); };
  }, []);
  useEffect(() => { now.current = { text, colour }; again.current(); }, [text, colour]);
  return <><canvas ref={ref} className="bricks" /><p className="score"><span>Level 1</span><b ref={score}>62% connected</b></p></>;
}
