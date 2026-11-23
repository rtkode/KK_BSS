import { useEffect, useMemo, useRef, useState } from "react";
import { cx } from "@/ui";

/**
 * One metric over time: a thin line with a soft area, the alert limit as a dashed line, the
 * normal level as a dotted one, and unusual stretches shaded red. Hover shows the value.
 */

export type ChartPoint = { t: string; v: number | null; flag: boolean };

const PAD = { l: 44, r: 10, t: 10, b: 22 };

export function Chart({ points, format, warning, baseline, height = 150, floorZero = true, timeFormat, flagLabel }: {
  points: ChartPoint[];
  format: (v: number) => string;
  warning?: number | null;
  baseline?: number | null;
  height?: number;
  floorZero?: boolean;
  timeFormat: (d: Date) => string;
  flagLabel: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setW(Math.max(200, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const geo = useMemo(() => {
    const vals = points.map((p) => p.v).filter((v): v is number => v != null);
    const times = points.map((p) => new Date(p.t).getTime());
    const t0 = times[0] ?? 0;
    const t1 = times[times.length - 1] ?? 1;
    let lo = floorZero ? 0 : Math.min(...vals, warning ?? Infinity);
    let hi = Math.max(...vals, warning ?? -Infinity, baseline ?? -Infinity, 0);
    if (!floorZero) lo = Math.max(0, lo - (hi - lo) * 0.15 - 0.5);
    if (hi <= lo) hi = lo + 1;
    hi += (hi - lo) * 0.12;
    const iw = w - PAD.l - PAD.r;
    const ih = height - PAD.t - PAD.b;
    const x = (t: number) => PAD.l + (t1 === t0 ? iw / 2 : ((t - t0) / (t1 - t0)) * iw);
    const y = (v: number) => PAD.t + ih - ((v - lo) / (hi - lo)) * ih;
    let line = "";
    let area = "";
    let started = false;
    let firstX = 0;
    let lastX = 0;
    points.forEach((p, i) => {
      if (p.v == null) {
        if (started) area += `L${lastX},${PAD.t + ih}L${firstX},${PAD.t + ih}Z`;
        started = false;
        return;
      }
      const px = x(times[i] ?? 0);
      const py = y(p.v);
      if (!started) {
        line += `M${px},${py}`;
        area += `M${px},${PAD.t + ih}L${px},${py}`;
        firstX = px;
        started = true;
      } else {
        line += `L${px},${py}`;
        area += `L${px},${py}`;
      }
      lastX = px;
    });
    if (started) area += `L${lastX},${PAD.t + ih}L${firstX},${PAD.t + ih}Z`;
    // Unusual stretches: one band per run of flagged points.
    const bands: { x0: number; x1: number }[] = [];
    const step = points.length > 1 ? iw / (points.length - 1) : iw;
    for (let i = 0; i < points.length; i++) {
      if (!points[i]?.flag) continue;
      let j = i;
      while (j + 1 < points.length && points[j + 1]?.flag) j++;
      bands.push({ x0: Math.max(PAD.l, x(times[i] ?? 0) - step / 2), x1: Math.min(w - PAD.r, x(times[j] ?? 0) + step / 2) });
      i = j;
    }
    const ticks = [lo, (lo + hi) / 2, hi].map((v) => ({ v, y: y(v) }));
    return { x, y, times, line, area, bands, ticks, ih, iw, t0, t1 };
  }, [points, w, height, warning, baseline, floorZero]);

  if (points.length === 0 || points.every((p) => p.v == null)) {
    return <div ref={ref} style={{ height }} className="grid place-items-center text-xs text-slate-400">—</div>;
  }

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - box.left;
    let best = 0;
    let dist = Infinity;
    geo.times.forEach((t, i) => {
      const d = Math.abs(geo.x(t) - mx);
      if (d < dist && points[i]?.v != null) { dist = d; best = i; }
    });
    setHover(best);
  };
  const hp = hover != null ? points[hover] : undefined;
  const hx = hover != null ? geo.x(geo.times[hover] ?? 0) : 0;
  const hy = hp?.v != null ? geo.y(hp.v) : 0;

  return (
    <div ref={ref} className="relative">
      <svg width={w} height={height} className="block" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {geo.bands.map((b, i) => (
          <rect key={i} x={b.x0} y={PAD.t} width={Math.max(3, b.x1 - b.x0)} height={geo.ih} className="fill-red-500/10" />
        ))}
        {geo.ticks.map((tk, i) => (
          <g key={i}>
            <line x1={PAD.l} x2={w - PAD.r} y1={tk.y} y2={tk.y} className="stroke-slate-200/70" strokeWidth={1} />
            <text x={PAD.l - 6} y={tk.y} dy="0.32em" textAnchor="end" className="fill-slate-400 text-[10px] tabular-nums">{format(tk.v)}</text>
          </g>
        ))}
        {baseline != null && (
          <line x1={PAD.l} x2={w - PAD.r} y1={geo.y(baseline)} y2={geo.y(baseline)} className="stroke-slate-400" strokeWidth={1} strokeDasharray="1 3" />
        )}
        {warning != null && (
          <g>
            <line x1={PAD.l} x2={w - PAD.r} y1={geo.y(warning)} y2={geo.y(warning)} className="stroke-amber-500" strokeWidth={1} strokeDasharray="5 4" />
          </g>
        )}
        <path d={geo.area} className="fill-brand/10" />
        <path d={geo.line} fill="none" className="stroke-brand" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {points.map((p, i) => p.flag && p.v != null && (
          <circle key={i} cx={geo.x(geo.times[i] ?? 0)} cy={geo.y(p.v)} r={3} className="fill-red-500 stroke-white" strokeWidth={1.5} />
        ))}
        <text x={PAD.l} y={height - 6} className="fill-slate-400 text-[10px]">{timeFormat(new Date(geo.t0))}</text>
        <text x={w - PAD.r} y={height - 6} textAnchor="end" className="fill-slate-400 text-[10px]">{timeFormat(new Date(geo.t1))}</text>
        {hp && hp.v != null && (
          <g>
            <line x1={hx} x2={hx} y1={PAD.t} y2={PAD.t + geo.ih} className="stroke-slate-400" strokeWidth={1} />
            <circle cx={hx} cy={hy} r={4.5} className={cx(hp.flag ? "fill-red-500" : "fill-brand", "stroke-white")} strokeWidth={2} />
          </g>
        )}
      </svg>
      {hp && hp.v != null && (
        <div className="pointer-events-none absolute top-1 z-10 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs text-white shadow-lg"
          style={{ left: Math.min(Math.max(hx - 70, 0), w - 150) }}>
          <div className="text-slate-300">{timeFormat(new Date(hp.t))}</div>
          <div className="font-semibold tabular-nums">{format(hp.v)}</div>
          {hp.flag && <div className="text-red-300">● {flagLabel}</div>}
        </div>
      )}
    </div>
  );
}

/** A tiny trend line for a tile, no axes. */
export function Sparkline({ values, flagged, className }: { values: (number | null)[]; flagged?: boolean[]; className?: string }) {
  const vals = values.filter((v): v is number => v != null);
  if (vals.length < 2) return <div className={className} />;
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const W = 120;
  const H = 28;
  const n = values.length;
  const pts = values.map((v, i) => (v == null ? null : [((i / (n - 1)) * W), H - 2 - ((v - lo) / (hi - lo || 1)) * (H - 4)] as const));
  const d = pts.reduce((acc, p, i) => (p ? acc + `${acc && pts[i - 1] ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}` : acc), "");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={className}>
      <path d={d} fill="none" className="stroke-brand/70" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      {flagged?.map((f, i) => f && pts[i] && <circle key={i} cx={pts[i]![0]} cy={pts[i]![1]} r={1.8} className="fill-red-500" />)}
    </svg>
  );
}
