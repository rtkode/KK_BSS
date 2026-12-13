import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** A line between two nodes of the canvas, by their `data-node` names. */
export type Edge = {
  from: string;
  to: string;
  /** "h": right side to left side; "v": bottom to top. */
  dir?: "h" | "v";
  color: string;
  dashed?: boolean;
  /** Current running along the wire (an agent that is on). */
  flowing?: boolean;
  /** Faster current (a run in progress). */
  fast?: boolean;
  label?: string;
};

type Path = { d: string; color: string; dashed?: boolean; flowing?: boolean; fast?: boolean; label?: string; lx: number; ly: number };

/**
 * A canvas of nodes joined by curved lines, like a flow diagram. The nodes are laid out by
 * ordinary markup (children); each one carries data-node="name". The lines are measured from
 * where the nodes actually are, so the layout can wrap and resize freely.
 */
export function FlowCanvas({ edges, children, className }: { edges: Edge[]; children: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [paths, setPaths] = useState<Path[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const base = el.getBoundingClientRect();
      const rect = (name: string) => {
        const n = el.querySelector<HTMLElement>(`[data-node="${CSS.escape(name)}"]`);
        if (!n) return null;
        const r = n.getBoundingClientRect();
        return { x: r.left - base.left + el.scrollLeft, y: r.top - base.top + el.scrollTop, w: r.width, h: r.height };
      };
      const out: Path[] = [];
      for (const e of edges) {
        const a = rect(e.from);
        const b = rect(e.to);
        if (!a || !b) continue;
        let d: string;
        let lx: number;
        let ly: number;
        if (e.dir === "v") {
          const x1 = a.x + a.w / 2, y1 = a.y + a.h, x2 = b.x + b.w / 2, y2 = b.y;
          const k = Math.max(16, (y2 - y1) / 2);
          d = `M${x1},${y1} C${x1},${y1 + k} ${x2},${y2 - k} ${x2},${y2}`;
          lx = (x1 + x2) / 2; ly = (y1 + y2) / 2;
        } else {
          const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x, y2 = b.y + b.h / 2;
          const k = Math.max(24, Math.abs(x2 - x1) / 2);
          d = `M${x1},${y1} C${x1 + k},${y1} ${x2 - k},${y2} ${x2},${y2}`;
          lx = (x1 + x2) / 2; ly = (y1 + y2) / 2;
        }
        out.push({ d, color: e.color, dashed: e.dashed, flowing: e.flowing, fast: e.fast, label: e.label, lx, ly });
      }
      setPaths(out);
      setSize({ w: el.scrollWidth, h: el.scrollHeight });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.querySelectorAll("[data-node]").forEach((n) => ro.observe(n));
    return () => ro.disconnect();
  }, [edges]);

  return (
    <div ref={box} className={className} style={{ position: "relative" }}>
      <svg aria-hidden className="pointer-events-none absolute left-0 top-0" width={size.w} height={size.h} style={{ overflow: "visible" }}>
        {paths.map((p, i) => (
          <g key={i}>
            <path d={p.d} fill="none" stroke={p.color} strokeWidth={2} strokeOpacity={0.85} strokeLinecap="round"
              strokeDasharray={p.dashed ? "3 6" : undefined} />
            {p.flowing && (
              // Current through a wire: a soft glow around the line and bright pulses travelling along it.
              <>
                <path d={p.d} fill="none" stroke={p.color} strokeWidth={6} strokeOpacity={0.12} strokeLinecap="round" />
                <path d={p.d} fill="none" stroke={p.color} strokeWidth={3} strokeLinecap="round" strokeDasharray="10 38"
                  className={p.fast ? "flow-current flow-current-fast" : "flow-current"} style={{ filter: `drop-shadow(0 0 3px ${p.color})` }} />
                <path d={p.d} fill="none" stroke="#fff" strokeWidth={1.2} strokeOpacity={0.9} strokeLinecap="round" strokeDasharray="4 44"
                  className={p.fast ? "flow-current flow-current-fast" : "flow-current"} style={{ animationDelay: "-0.06s" }} />
              </>
            )}
            {p.label && (
              <text x={p.lx} y={p.ly - 6} textAnchor="middle" className="fill-slate-400 text-[11px]">{p.label}</text>
            )}
          </g>
        ))}
      </svg>
      {children}
    </div>
  );
}
