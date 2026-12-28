'use client';
import { useEffect, useRef } from 'react';
import { loop, raster } from './raster';

const hex = (s: string) => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16));

/** A stand full of fans who hold up cards. Together the cards spell the name; a new name runs through the stand as a wave. */
export function Tifo({ text, colour, letters }: { text: string; colour: string; letters: string }) {
  const ref = useRef<HTMLCanvasElement>(null), want = useRef<() => void>(() => {}), now = useRef({ text, colour, letters });
  useEffect(() => {
    const cv = ref.current!, ctx = cv.getContext('2d')!; let W = 0, H = 0, cols = 0, rows = 0, cell = 0, alive = true;
    let goal = new Float32Array(0), have = new Float32Array(0), wait = new Float32Array(0), seed = new Float32Array(0);
    const aim = () => {
      if (!cols) return; const small = W < 700;
      goal = new Float32Array(raster(now.current.text.toUpperCase(), 'lk-stadium, Impact, sans-serif', cols, rows, small ? 3 : 10, small ? 4 : 2, Math.round((small ? 60 : 64) / cell / 2)));
      wait = wait.map((_, i) => Math.abs(i % cols - cols / 2) * 9 + (rows - (i / cols | 0)) * 7);
    };
    const size = () => {
      const r = cv.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio); W = r.width; H = r.height; cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cell = W < 700 ? 4.4 : Math.max(7, W / 176); cols = Math.ceil(W / cell); rows = Math.ceil(H / cell / 1.12);
      have = new Float32Array(cols * rows); wait = new Float32Array(cols * rows); seed = have.map((_, i) => { const x = Math.sin(i * 127.1 + 11.7) * 43758.5; return x - Math.floor(x); }); aim();
    };
    const draw = (t: number, dt: number) => {
      const a = hex(now.current.colour), b = hex(now.current.letters); ctx.clearRect(0, 0, W, H);
      for (let i = 0; i < goal.length; i++) {
        const x = i % cols, y = i / cols | 0, s = seed[i]; let turn = 1;
        if (wait[i] > 0) wait[i] -= dt; else if (Math.abs(goal[i] - have[i]) > .01) { const d = goal[i] - have[i]; have[i] += Math.sign(d) * Math.min(Math.abs(d), dt / 260); turn = .25 + .75 * Math.abs(Math.cos((goal[i] - have[i]) * Math.PI / 2)); }
        const u = x / cols - .5, bow = u * u * H * .16, sway = Math.sin(t / 700 + x * .16 + s) * .7, light = (.62 + .38 * Math.min(1, y / rows * 1.5)) * (.86 + s * .2) * (1 - Math.abs(u) * .4), h = have[i];
        ctx.fillStyle = `rgb(${a.map((v, k) => (v + (b[k] - v) * h) * Math.min(1, light + h * .3) | 0).join()})`;
        const ch = cell * .98 * turn; ctx.fillRect(x * cell, y * cell * 1.12 + bow + sway + (cell - ch) / 2 - H * .02, cell - 1, ch);
      }
      // Phones in the crowd.
      for (let k = 0; k < 16; k++) { const f = t / 900 + k * 1.7, i = Math.floor(f), p = f - i, q = Math.sin(i * 91.7 + k * 37.1) * 9999, r = q - Math.floor(q), z = Math.sin(i * 13.3 + k * 7.9) * 9999, v = z - Math.floor(z); ctx.globalAlpha = Math.sin(p * Math.PI) ** 4 * .9; ctx.fillStyle = '#fff'; ctx.shadowColor = '#fff'; ctx.shadowBlur = 14; ctx.fillRect(r * W, v * H * .92, 3, 5); }
      ctx.globalAlpha = 1; ctx.shadowBlur = 0;
    };
    size(); const l = loop(cv, draw), still = () => { if (l.still) { wait.fill(0); draw(0, 1e4); } };
    want.current = () => { aim(); still(); }; still();
    document.fonts.load('40px lk-stadium', 'Aé').then(() => alive && want.current());
    let w0 = W, h0 = H; const ro = new ResizeObserver(() => { const r = cv.getBoundingClientRect(); if (Math.abs(r.width - w0) + Math.abs(r.height - h0) > 2) { w0 = r.width; h0 = r.height; size(); still(); } }); ro.observe(cv);
    return () => { alive = false; l.stop(); ro.disconnect(); };
  }, []);
  useEffect(() => { now.current = { text, colour, letters }; want.current(); }, [text, colour, letters]);
  return <canvas ref={ref} className="tifo" />;
}
