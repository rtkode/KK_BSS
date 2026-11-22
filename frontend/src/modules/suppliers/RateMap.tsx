import { geoEqualEarth, geoPath } from "d3-geo";
import { Maximize2, Minus, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import atlasUrl from "world-atlas/countries-50m.json?url";
import { useT } from "@/i18n";
import { Spinner, cx } from "@/ui";
import { useCountries } from "@/modules/geo/geo";

/** Light -> dark: cheaper -> dearer. One hue, so the order reads without a legend lookup. */
const RAMP = ["#cde2fb", "#9ec5f4", "#6da7ec", "#3987e5", "#256abf", "#184f95"];
const NO_RATE = "#e2e8f0";
const W = 960;
const H = 480;

let atlas: Promise<Topology> | null = null;
const loadAtlas = () => (atlas ??= fetch(atlasUrl).then((r) => r.json() as Promise<Topology>));

type Shape = { iso2: string | null; d: string; area: number };

/**
 * World map coloured by a value per country (a rate). Countries too small to see, or missing
 * from the outline data, get a dot. Hover shows `tooltip`, click calls `onSelect`.
 * `flagged` countries (served but not priced) get an amber dashed outline.
 */
export function RateMap({ values, tooltip, onSelect, selected, flagged, format }: {
  values: Record<string, number | null | undefined>;
  tooltip: (iso2: string) => ReactNode;
  onSelect?: (iso2: string) => void;
  selected?: string | null;
  flagged?: Set<string>;
  format: (v: number) => string;
}) {
  const t = useT();
  const countries = useCountries();
  const [topo, setTopo] = useState<Topology | null>(null);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState({ k: 1, x: 0, y: 0 });
  const [hover, setHover] = useState<{ iso2: string; x: number; y: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);

  useEffect(() => {
    let live = true;
    loadAtlas().then((x) => live && setTopo(x)).catch(() => live && setFailed(true));
    return () => { live = false; };
  }, []);

  const byNumeric = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of countries.data ?? []) if (c.numeric_code) m.set(c.numeric_code.padStart(3, "0"), c.iso2);
    return m;
  }, [countries.data]);

  const { shapes, project } = useMemo(() => {
    if (!topo) return { shapes: [] as Shape[], project: null };
    const obj = topo.objects.countries as GeometryCollection;
    const fc = feature(topo, obj) as unknown as GeoJSON.FeatureCollection;
    const land = { ...fc, features: fc.features.filter((f) => String(f.id) !== "010") }; // no Antarctica
    const projection = geoEqualEarth().fitExtent([[8, 8], [W - 8, H - 8]], land);
    const path = geoPath(projection);
    const list = land.features.map((f) => ({
      iso2: byNumeric.get(String(f.id ?? "").padStart(3, "0")) ?? null,
      d: path(f) ?? "",
      area: path.area(f),
    }));
    return { shapes: list, project: (lon: number, lat: number) => projection([lon, lat]) };
  }, [topo, byNumeric]);

  // Bins: up to six quantile steps over the values shown.
  const { thresholds, colorOf } = useMemo(() => {
    const vals = Object.values(values).filter((v): v is number => v != null).sort((a, b) => a - b);
    const distinct = [...new Set(vals)];
    const n = Math.min(RAMP.length, distinct.length);
    const th: number[] = [];
    for (let i = 1; i < n; i++) th.push(vals[Math.floor((i * vals.length) / n)]!);
    const steps = [...new Set(th)];
    const ramp = n <= 1 ? [RAMP[3]!] : RAMP.slice(RAMP.length - steps.length - 1);
    return {
      thresholds: { steps, ramp, min: vals[0], max: vals[vals.length - 1] },
      colorOf: (v: number | null | undefined) => {
        if (v == null) return NO_RATE;
        let i = 0;
        while (i < steps.length && v >= steps[i]!) i++;
        return ramp[i]!;
      },
    };
  }, [values]);

  const drawn = new Set(shapes.filter((s) => s.iso2 && s.area >= 3).map((s) => s.iso2));
  const dots = (countries.data ?? []).filter((c) => (values[c.iso2] != null || flagged?.has(c.iso2)) && !drawn.has(c.iso2) && c.latitude != null && c.longitude != null);

  const zoomBy = (f: number, cx0 = W / 2, cy0 = H / 2) => setView((v) => {
    const k = Math.min(12, Math.max(1, v.k * f));
    const r = k / v.k;
    const x = cx0 - (cx0 - v.x) * r;
    const y = cy0 - (cy0 - v.y) * r;
    return k === 1 ? { k: 1, x: 0, y: 0 } : { k, x, y };
  });
  // Ctrl / Cmd + scroll zooms (plain scrolling keeps scrolling the page).
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const p = toSvg(e);
      zoomBy(e.deltaY < 0 ? 1.25 : 0.8, p.x, p.y);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });
  const toSvg = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H, px: e.clientX - r.left, py: e.clientY - r.top };
  };
  const enter = (iso2: string | null) => (e: React.MouseEvent) => {
    if (!iso2 || drag.current?.moved) return;
    const p = toSvg(e);
    setHover({ iso2, x: p.px, y: p.py });
  };

  if (failed) return <p className="py-10 text-center text-sm text-slate-500">{t("suppliers.rates.map.failed")}</p>;
  if (!topo || countries.isPending) return <div className="flex h-72 items-center justify-center text-slate-400"><Spinner /></div>;

  const legend = thresholds.ramp.map((c, i) => {
    const lo = i === 0 ? thresholds.min : thresholds.steps[i - 1];
    const hi = i === thresholds.ramp.length - 1 ? thresholds.max : thresholds.steps[i];
    return { c, label: lo == null ? "" : lo === hi || hi == null ? format(lo) : `${format(lo)} – ${format(hi)}` };
  });

  return (
    <div>
      <div ref={box} className="relative select-none overflow-hidden rounded-xl bg-[#f8fafc] ring-1 ring-slate-200"
        onMouseDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false }; }}
        onMouseMove={(e) => {
          const d = drag.current;
          if (!d || view.k === 1) return;
          const r = box.current!.getBoundingClientRect();
          const dx = ((e.clientX - d.x) / r.width) * W;
          const dy = ((e.clientY - d.y) / r.height) * H;
          if (Math.abs(dx) + Math.abs(dy) > 3) { d.moved = true; setHover(null); }
          setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }));
        }}
        onMouseUp={() => { setTimeout(() => { drag.current = null; }, 0); }}
        onMouseLeave={() => { drag.current = null; setHover(null); }}>
        <svg viewBox={`0 0 ${W} ${H}`} className={cx("block h-auto w-full", view.k > 1 && "cursor-grab")} role="img" aria-label={t("suppliers.rates.map.label")}>
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            {shapes.map((s, i) => {
              const v = s.iso2 ? values[s.iso2] : undefined;
              const isFlag = !!s.iso2 && !!flagged?.has(s.iso2) && v == null;
              const sel = !!s.iso2 && s.iso2 === selected;
              return (
                <path key={i} d={s.d} fill={colorOf(v)} vectorEffect="non-scaling-stroke"
                  stroke={sel ? "#0f172a" : isFlag ? "#d97706" : "#ffffff"} strokeWidth={sel ? 2 : isFlag ? 1.5 : 0.6}
                  strokeDasharray={isFlag && !sel ? "3 2" : undefined}
                  className={cx(s.iso2 && "cursor-pointer transition-[filter] hover:brightness-90")}
                  onMouseMove={enter(s.iso2)} onMouseLeave={() => setHover(null)}
                  onClick={() => { if (s.iso2 && !drag.current?.moved) onSelect?.(s.iso2); }} />
              );
            })}
            {project && dots.map((c) => {
              const p = project(c.longitude!, c.latitude!);
              if (!p) return null;
              const v = values[c.iso2];
              const sel = c.iso2 === selected;
              return (
                <circle key={c.iso2} cx={p[0]} cy={p[1]} r={4.5 / Math.sqrt(view.k)} fill={colorOf(v)} vectorEffect="non-scaling-stroke"
                  stroke={sel ? "#0f172a" : v == null ? "#d97706" : "#ffffff"} strokeWidth={sel ? 2 : 1.5}
                  className="cursor-pointer" onMouseMove={enter(c.iso2)} onMouseLeave={() => setHover(null)}
                  onClick={() => onSelect?.(c.iso2)} />
              );
            })}
          </g>
        </svg>
        <div className="absolute right-2 top-2 flex flex-col overflow-hidden rounded-lg bg-white shadow ring-1 ring-slate-200">
          <button type="button" aria-label={t("suppliers.rates.map.zoomIn")} className="p-1.5 text-slate-600 hover:bg-slate-50" onClick={() => zoomBy(1.5)}><Plus className="h-4 w-4" /></button>
          <button type="button" aria-label={t("suppliers.rates.map.zoomOut")} className="border-t border-slate-100 p-1.5 text-slate-600 hover:bg-slate-50" onClick={() => zoomBy(1 / 1.5)}><Minus className="h-4 w-4" /></button>
          <button type="button" aria-label={t("suppliers.rates.map.reset")} className="border-t border-slate-100 p-1.5 text-slate-600 hover:bg-slate-50" onClick={() => setView({ k: 1, x: 0, y: 0 })}><Maximize2 className="h-4 w-4" /></button>
        </div>
        {hover && (
          <div className="pointer-events-none absolute z-10 min-w-[11rem] max-w-[18rem] rounded-xl bg-white px-3 py-2 text-sm shadow-lg ring-1 ring-slate-200"
            style={{ left: Math.min(hover.x + 14, (box.current?.clientWidth ?? 400) - 200), top: Math.max(hover.y - 10, 4) }}>
            {tooltip(hover.iso2)}
          </div>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-600">
        {legend.map((l) => (
          <span key={l.c} className="inline-flex items-center gap-1.5"><span className="h-3 w-5 rounded-[3px]" style={{ background: l.c }} />{l.label}</span>
        ))}
        <span className="inline-flex items-center gap-1.5"><span className="h-3 w-5 rounded-[3px]" style={{ background: NO_RATE }} />{t("suppliers.rates.map.noRate")}</span>
        {flagged && flagged.size > 0 && (
          <span className="inline-flex items-center gap-1.5"><span className="h-3 w-5 rounded-[3px] border-[1.5px] border-dashed border-amber-600 bg-[#e2e8f0]" />{t("suppliers.rates.map.servedNoRate")}</span>
        )}
        <span className="ml-auto hidden text-slate-400 sm:inline">{t("suppliers.rates.map.hint")}</span>
      </div>
    </div>
  );
}
