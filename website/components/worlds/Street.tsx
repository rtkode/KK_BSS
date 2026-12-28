import type { CSSProperties } from 'react';

const rnd = (i: number) => { const x = Math.sin(i * 78.233 + 4.1) * 43758.5453; return x - Math.floor(x); };
const HELLO: [string, number, number][] = [['Hello?', 9, 0], ['Kumusta!', 71, 1.6], ['Olá, mãe', 22, 3.2], ['Habari!', 84, 4.8], ['Namaste', 14, 6.4], ['Salaam', 77, 8]];
const towers = Array.from({ length: 15 }, (_, i) => ({ x: i * 46 - 10, w: 40 + rnd(i) * 22, h: 120 + rnd(i + 40) * 190 }));
const homes = Array.from({ length: 9 }, (_, i) => ({ x: 800 + i * 74, w: 66 + rnd(i + 9) * 16, h: 54 + rnd(i + 70) * 34, c: ['#B4512F', '#D27A3E', '#8E3B2B', '#E09A52'][i % 4] }));

/** Night in the city they moved to, morning in the place they come from, and one line between the two. The flags on it spell the community's name. */
export function Street({ brand }: { brand: string }) {
  const flags = Array.from(brand), mid = (flags.length - 1) / 2;
  return <div className="street">
    <i className="moon" /><i className="sun" />
    <svg className="houses" viewBox="0 0 1440 400" preserveAspectRatio="xMidYMax slice">
      <path d="M760 400V300q120-70 260-34t420-60v194Z" fill="#7E4A55" />
      {towers.map((t, i) => <g key={i}><rect x={t.x} y={400 - t.h} width={t.w} height={t.h} fill={i % 2 ? '#0A1230' : '#111B42'} />{Array.from({ length: Math.floor(t.h / 26) * 2 }, (_, k) => rnd(i * 31 + k) > .5 && <rect key={k} className={rnd(i + k * 3) > .8 ? 'blink' : ''} style={{ animationDelay: `${-rnd(k) * 8}s` }} x={t.x + 8 + (k % 2) * (t.w / 2 - 2)} y={410 - t.h + Math.floor(k / 2) * 26} width="9" height="12" fill="#FFD27A" />)}</g>)}
      {homes.map((t, i) => <g key={i}><rect x={t.x} y={400 - t.h} width={t.w} height={t.h} fill={i % 2 ? '#FBE3BE' : '#F6D3A2'} /><path d={`M${t.x - 9} ${400 - t.h}L${t.x + t.w / 2} ${400 - t.h - 34}L${t.x + t.w + 9} ${400 - t.h}Z`} fill={t.c} /><rect x={t.x + t.w / 2 - 8} y={400 - t.h + 14} width="16" height="18" fill="#7A4A38" /></g>)}
    </svg>
    <div className="flags"><svg viewBox="0 0 100 20" preserveAspectRatio="none"><path d="M0 0Q50 40 100 0" fill="none" stroke="#fff" strokeWidth="2" vectorEffect="non-scaling-stroke" /></svg><p>{flags.map((x, i) => { const u = (i - mid) / 8; return <b key={i} className={x === ' ' ? 'gap' : `f${i % 4}`} style={{ '--drop': 1 - u * u, '--i': i } as CSSProperties}>{x}</b>; })}</p><i className="pulse" /></div>
    {HELLO.map(([t, x, d], i) => <span key={t} className={`hello h${i}`} style={{ left: `${x}%`, animationDelay: `${d}s` }}>{t}</span>)}
  </div>;
}
