'use client';
import { useEffect, useRef, useState } from 'react';

const ABC = ' ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789:';
const TO = ['TOKYO', 'ROME', 'SYDNEY', 'NEW YORK', 'DUBAI', 'LISBON', 'BANGKOK', 'CAPE TOWN', 'PARIS'];

/** One line of a split-flap board. Every letter turns through others until it is the right one. */
function Flaps({ text, cells, className = '' }: { text: string; cells: number; className?: string }) {
  const goal = Array.from(text.toUpperCase()).slice(0, cells), key = goal.join(''), [show, setShow] = useState<string[]>(goal), left = useRef<number[]>([]);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return setShow(goal);
    left.current = Array.from({ length: cells }, (_, i) => 3 + Math.floor(i * .7) + i % 3);
    const id = setInterval(() => {
      left.current = left.current.map(v => v - 1);
      setShow(old => Array.from({ length: cells }, (_, i) => { const g = goal[i] ?? ' ', o = old[i] ?? ' '; return o === g || left.current[i] <= 0 ? g : ABC[(Math.max(0, ABC.indexOf(o)) + 5) % ABC.length]; }));
      if (left.current.every(v => v <= 0)) clearInterval(id);
    }, 62);
    return () => clearInterval(id);
  }, [key, cells]); // eslint-disable-line react-hooks/exhaustive-deps
  return <span className={`flaps ${className}`} style={{ gridTemplateColumns: `repeat(${cells},1fr)` }}>{Array.from({ length: cells }, (_, i) => { const x = show[i] ?? ' '; return <i key={i}><b key={x}>{x}</b></i>; })}</span>;
}

/** The board in the arrivals hall. Each flight lands, and its passengers are connected. */
export function Board({ brand }: { brand: string }) {
  const [n, setN] = useState(0);
  useEffect(() => { if (matchMedia('(prefers-reduced-motion: reduce)').matches) return; const id = setInterval(() => setN(v => v + 1), 3400); return () => clearInterval(id); }, []);
  return <div className="board"><Flaps text={brand} cells={16} className="own" />
    {[0, 1, 2].map(r => { const s = n + r * 2 + 1, turn = Math.floor(s / 4), state = s % 4; return <p key={r}><Flaps text={TO[(turn * 3 + r) % TO.length]} cells={9} /><Flaps text={['IN THE AIR', 'LANDED', 'CONNECTED', 'CONNECTED'][state]} cells={10} className={state > 1 ? 'yes' : ''} /></p>; })}
  </div>;
}
