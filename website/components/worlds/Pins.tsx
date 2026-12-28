'use client';
import { useRef, type CSSProperties, type PointerEvent, type ReactNode } from 'react';

/** Something pinned to the board that can be moved around with a finger or the mouse. */
export function Pin({ className, children, turn = 0 }: { className: string; children: ReactNode; turn?: number }) {
  const at = useRef({ x: 0, y: 0, sx: 0, sy: 0 });
  const down = (e: PointerEvent<HTMLDivElement>) => { if (e.pointerType === 'touch') return; e.preventDefault(); const a = at.current; a.sx = e.clientX - a.x; a.sy = e.clientY - a.y; e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.classList.add('held'); };
  const move = (e: PointerEvent<HTMLDivElement>) => { if (!e.currentTarget.hasPointerCapture(e.pointerId)) return; const a = at.current; a.x = e.clientX - a.sx; a.y = e.clientY - a.sy; e.currentTarget.style.translate = `${a.x}px ${a.y}px`; };
  return <div className={`pin ${className}`} style={{ '--turn': `${turn}deg` } as CSSProperties} onPointerDown={down} onPointerMove={move} onPointerUp={e => e.currentTarget.classList.remove('held')} onPointerCancel={e => e.currentTarget.classList.remove('held')}>{children}<i className="tack" /></div>;
}
