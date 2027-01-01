import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointer } from "react";
import { cx } from "@/ui";
import { round, type El, type Layout } from "./model";
import { backdrop, drawEl, rectPath, svgPath, visible, type Ctx, type Group, type Item } from "./scene";
import type { Sheet } from "./sheet";

const drawn = new WeakMap<El, { ctx: Ctx; group: Group }>();
function groupOf(e: El, ctx: Ctx) {
  const had = drawn.get(e);
  if (had?.ctx === ctx) return had.group;
  const group = drawEl(e, ctx);
  drawn.set(e, { ctx, group });
  return group;
}

function Shape({ i, id }: { i: Item; id: string }) {
  if (i.kind === "image") {
    return <>{i.clip && <clipPath id={id}><path d={svgPath(i.clip)} /></clipPath>}<g clipPath={i.clip ? `url(#${id})` : undefined}>
      <image href={i.pic.href} x={i.x} y={i.y} width={i.w} height={i.h} preserveAspectRatio="none" /></g></>;
  }
  const f = i.fill;
  return <>
    {f && typeof f !== "string" && <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={f.x1} y1={f.y1} x2={f.x2} y2={f.y2}><stop offset="0" stopColor={f.from} /><stop offset="1" stopColor={f.to} /></linearGradient>}
    <path d={svgPath(i.path)} fill={f ? (typeof f === "string" ? f : `url(#${id})`) : "none"} fillRule={i.even ? "evenodd" : undefined} stroke={i.stroke} strokeWidth={i.width} strokeDasharray={i.dash} />
  </>;
}

function Drawing({ g }: { g: Group }) {
  const id = useId().replace(/:/g, "");
  return <g opacity={g.opacity} transform={g.rotate ? `rotate(${g.rotate.deg} ${g.rotate.x} ${g.rotate.y})` : undefined}>{g.items.map((i, n) => <Shape key={n} i={i} id={`${id}-${n}`} />)}</g>;
}

/** The voucher as it prints, without the editor's lines. Used for thumbnails too. */
export function VoucherArt({ layout: l, ctx, className, bleed = false }: { layout: Layout; ctx: Ctx; className?: string; bleed?: boolean }) {
  const back = useMemo(() => backdrop(l, ctx), [l, ctx]);
  const id = useId().replace(/:/g, "");
  const s = bleed ? l.bleed : 0;
  return (
    <svg viewBox={`${-s} ${-s} ${l.width + 2 * s} ${l.height + 2 * s}`} className={className} aria-hidden>
      <clipPath id={id}><path d={svgPath(rectPath(-s, -s, l.width + 2 * s, l.height + 2 * s, bleed ? 0 : l.corner))} /></clipPath>
      <g clipPath={`url(#${id})`}><Drawing g={back} />{visible(l).map((e) => <Drawing key={e.id} g={groupOf(e, ctx)} />)}</g>
    </svg>
  );
}

type Guide = { axis: "x" | "y"; at: number };
type Grip = "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w" | "turn";
const GRIPS: [Exclude<Grip, "move" | "turn">, number, number, string][] = [
  ["nw", 0, 0, "nwse-resize"], ["n", 0.5, 0, "ns-resize"], ["ne", 1, 0, "nesw-resize"], ["e", 1, 0.5, "ew-resize"],
  ["se", 1, 1, "nwse-resize"], ["s", 0.5, 1, "ns-resize"], ["sw", 0, 1, "nesw-resize"], ["w", 0, 0.5, "ew-resize"],
];

/** The voucher to work on: drag things, pull their corners, and see the cut line, the bleed and
 *  the safe area. Distances are in millimetres on the rulers. */
export function Canvas({ layout: l, ctx, selected, onSelect, onEdit, zoom, guides: show, edit }: {
  layout: Layout; ctx: Ctx; selected: string | null; onSelect: (id: string | null) => void; onEdit: (e: El, gesture: string) => void; zoom: number; guides: boolean; edit: boolean;
}) {
  const box = useRef<HTMLDivElement>(null), svg = useRef<SVGSVGElement>(null);
  const [fit, setFit] = useState(4);
  const [lines, setLines] = useState<Guide[]>([]);
  const drag = useRef<{ grip: Grip; el: El; x: number; y: number; tag: string } | null>(null);
  const pad = l.bleed + 7, W = l.width + 2 * pad, H = l.height + 2 * pad;
  useLayoutEffect(() => {
    const at = box.current!;
    const size = () => setFit(Math.max(0.5, Math.min((at.clientWidth - 16) / W, (at.clientHeight - 16) / H, 14)));
    size();
    const ro = new ResizeObserver(size);
    ro.observe(at);
    return () => ro.disconnect();
  }, [W, H]);
  const k = fit * zoom, px = 1 / k;
  const back = useMemo(() => backdrop(l, ctx), [l, ctx]);
  const els = visible(l);
  const sel = els.find((e) => e.id === selected);

  const mm = (e: { clientX: number; clientY: number }) => { const r = svg.current!.getBoundingClientRect(); return { x: (e.clientX - r.left) / k - pad, y: (e.clientY - r.top) / k - pad }; };
  const start = (e: RPointer, el: El, grip: Grip) => {
    if (e.button) return;
    e.stopPropagation();
    onSelect(el.id);
    if (!edit || el.locked) return;
    svg.current!.setPointerCapture(e.pointerId);
    drag.current = { grip, el, ...mm(e), tag: `drag-${Date.now()}` };
  };
  const move = (e: RPointer) => {
    const d = drag.current;
    if (!d) return;
    const p = mm(e), dx = p.x - d.x, dy = p.y - d.y, o = d.el;
    if (Math.hypot(dx, dy) < 2 * px) return;
    if (d.grip === "turn") {
      const a = (Math.atan2(p.y - (o.y + o.h / 2), p.x - (o.x + o.w / 2)) * 180) / Math.PI + 90, near = Math.round(a / 45) * 45;
      const deg = e.shiftKey ? Math.round(a / 15) * 15 : Math.abs(a - near) < 4 ? near : Math.round(a);
      onEdit({ ...o, rotate: ((deg + 540) % 360) - 180 }, d.tag);
      return;
    }
    if (d.grip === "move") {
      const at = e.altKey ? { x: o.x + dx, y: o.y + dy, lines: [] } : snap(l, els.filter((x) => x.id !== o.id), o, o.x + dx, o.y + dy, 6 * px);
      setLines(at.lines);
      onEdit({ ...o, x: round(at.x), y: round(at.y) }, d.tag);
      return;
    }
    onEdit(stretch(o, d.grip, dx, dy, e.shiftKey), d.tag);
  };
  const end = () => { drag.current = null; setLines([]); };

  const ruler = (len: number) => Array.from({ length: Math.floor(len) + 1 }, (_, i) => i).filter((i) => k > 5 || i % 5 === 0);
  const step = k > 3.2 ? 10 : k > 1.4 ? 20 : 50;
  return (
    <div ref={box} className="relative h-full min-h-0 w-full overflow-auto" onPointerDown={() => onSelect(null)}>
      <div className="flex min-h-full min-w-full items-center justify-center p-2" style={{ width: "max-content" }}>
        <svg ref={svg} width={W * k} height={H * k} viewBox={`${-pad} ${-pad} ${W} ${H}`} className="block touch-none select-none overflow-visible" onPointerMove={move} onPointerUp={end} onPointerCancel={end} data-testid="voucher-canvas">
          <defs><clipPath id="voucher-trim"><path d={svgPath(rectPath(0, 0, l.width, l.height, l.corner))} /></clipPath><clipPath id="voucher-bleed"><rect x={-l.bleed} y={-l.bleed} width={l.width + 2 * l.bleed} height={l.height + 2 * l.bleed} /></clipPath></defs>
          <g style={{ filter: "drop-shadow(0 .6px 1.6px rgba(15,23,42,.28))" }}>
            <g clipPath={show ? "url(#voucher-bleed)" : "url(#voucher-trim)"}>
              <Drawing g={back} />
              {els.map((e) => <g key={e.id} onPointerDown={(ev) => start(ev, e, "move")} style={{ cursor: edit && !e.locked ? "move" : "default" }}>
                <rect x={e.x} y={e.y} width={e.w} height={e.h} fill="transparent" transform={turn(e)} pointerEvents={e.type === "shape" && !e.fill && e.kind !== "line" ? "none" : undefined} />
                <Drawing g={groupOf(e, ctx)} /></g>)}
            </g>
          </g>
          <g pointerEvents="none">
            {show && <>
              {l.bleed > 0 && <path d={`${svgPath(rectPath(-l.bleed, -l.bleed, l.width + 2 * l.bleed, l.height + 2 * l.bleed))}${svgPath(rectPath(0, 0, l.width, l.height, l.corner))}`} fillRule="evenodd" fill="#fff" fillOpacity={0.38} stroke="#ef4444" strokeOpacity={0.55} strokeWidth={px} />}
              <path d={svgPath(rectPath(0, 0, l.width, l.height, l.corner))} fill="none" stroke="#0f172a" strokeWidth={1.2 * px} />
              {l.safe > 0 && l.safe * 2 < Math.min(l.width, l.height) && <rect x={l.safe} y={l.safe} width={l.width - 2 * l.safe} height={l.height - 2 * l.safe} fill="none" stroke="#06b6d4" strokeWidth={px} strokeDasharray={`${4 * px} ${3 * px}`} />}
              <g stroke="#94a3b8" strokeWidth={px} fontSize={9 * px} fill="#64748b" style={{ fontFamily: "inherit" }}>
                {ruler(l.width).map((i) => <Fragment key={`x${i}`}><line x1={i} x2={i} y1={-l.bleed - 1.2} y2={-l.bleed - (i % 10 === 0 ? 3 : i % 5 === 0 ? 2.3 : 1.8)} />{i % step === 0 && <text x={i} y={-l.bleed - 3.6} textAnchor="middle" stroke="none">{i}</text>}</Fragment>)}
                {ruler(l.height).map((i) => <Fragment key={`y${i}`}><line y1={i} y2={i} x1={-l.bleed - 1.2} x2={-l.bleed - (i % 10 === 0 ? 3 : i % 5 === 0 ? 2.3 : 1.8)} />{i % step === 0 && <text x={-l.bleed - 3.5} y={i + 3 * px} textAnchor="end" stroke="none">{i}</text>}</Fragment>)}
              </g>
            </>}
            {lines.map((g, i) => g.axis === "x" ? <line key={i} x1={g.at} x2={g.at} y1={-l.bleed} y2={l.height + l.bleed} stroke="#ec4899" strokeWidth={px} /> : <line key={i} y1={g.at} y2={g.at} x1={-l.bleed} x2={l.width + l.bleed} stroke="#ec4899" strokeWidth={px} />)}
          </g>
          {sel && edit && <g transform={turn(sel)}>
            <rect x={sel.x} y={sel.y} width={sel.w} height={sel.h} fill="none" stroke="#2563eb" strokeWidth={1.5 * px} strokeDasharray={sel.locked ? `${4 * px} ${3 * px}` : undefined} pointerEvents="none" />
            {!sel.locked && <>
              <line x1={sel.x + sel.w / 2} x2={sel.x + sel.w / 2} y1={sel.y} y2={sel.y - 16 * px} stroke="#2563eb" strokeWidth={px} />
              <circle cx={sel.x + sel.w / 2} cy={sel.y - 18 * px} r={5 * px} fill="#fff" stroke="#2563eb" strokeWidth={1.5 * px} style={{ cursor: "grab" }} onPointerDown={(e) => start(e, sel, "turn")} />
              {GRIPS.filter(([g]) => !(sel.type === "qr" && g.length === 1) && !(sel.w * k < 28 && "ns".includes(g)) && !(sel.h * k < 28 && "ew".includes(g))).map(([g, fx, fy, cursor]) => (
                <rect key={g} x={sel.x + sel.w * fx - 4 * px} y={sel.y + sel.h * fy - 4 * px} width={8 * px} height={8 * px} rx={2 * px} fill="#fff" stroke="#2563eb" strokeWidth={1.5 * px} style={{ cursor }} onPointerDown={(e) => start(e, sel, g)} />))}
            </>}
          </g>}
        </svg>
      </div>
    </div>
  );
}

const turn = (e: El) => (e.rotate ? `rotate(${e.rotate} ${e.x + e.w / 2} ${e.y + e.h / 2})` : undefined);

/** Lines up with the card's edges, middle and safe area, and with the other things on it. */
function snap(l: Layout, others: El[], e: El, x: number, y: number, near: number) {
  const along = (at: number, size: number, axis: "x" | "y") => {
    const full = axis === "x" ? l.width : l.height;
    const stops = [0, full / 2, full, l.safe, full - l.safe, ...others.flatMap((o) => (axis === "x" ? [o.x, o.x + o.w / 2, o.x + o.w] : [o.y, o.y + o.h / 2, o.y + o.h]))];
    let best = { off: near, to: at, line: null as number | null };
    for (const s of stops) for (const edge of [0, size / 2, size]) { const off = Math.abs(at + edge - s); if (off < best.off) best = { off, to: s - edge, line: s }; }
    return best;
  };
  const a = along(x, e.w, "x"), b = along(y, e.h, "y");
  return { x: a.to, y: b.to, lines: [...(a.line === null ? [] : [{ axis: "x" as const, at: a.line }]), ...(b.line === null ? [] : [{ axis: "y" as const, at: b.line }])] };
}

/** Pulls a side or corner; the opposite one stays where it is, also when the thing is turned. */
function stretch(o: El, grip: string, dx: number, dy: number, keep: boolean): El {
  const a = (-o.rotate * Math.PI) / 180, lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
  const sx = grip.includes("e") ? 1 : grip.includes("w") ? -1 : 0, sy = grip.includes("s") ? 1 : grip.includes("n") ? -1 : 0;
  let w = Math.max(1, o.w + sx * lx), h = Math.max(1, o.h + sy * ly);
  const even = o.type === "qr" || (sx && sy && (o.type === "image" || keep));
  if (even) { const f = Math.max(w / o.w, h / o.h); w = o.w * f; h = o.h * f; }
  const mx = (sx * (w - o.w)) / 2, my = (sy * (h - o.h)) / 2, c = Math.cos(-a), s = Math.sin(-a);
  const cx = o.x + o.w / 2 + mx * c - my * s, cy = o.y + o.h / 2 + mx * s + my * c;
  return { ...o, x: round(cx - w / 2), y: round(cy - h / 2), w: round(w), h: round(h) };
}

/** One sheet of paper as it will be printed. */
export function SheetView({ layout: l, ctx, sheet, count }: { layout: Layout; ctx: Ctx; sheet: Sheet; count: number }) {
  const id = useId().replace(/:/g, "");
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 600, h: 400 });
  useEffect(() => {
    const ro = new ResizeObserver(() => box.current && setSize({ w: box.current.clientWidth, h: box.current.clientHeight }));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  const k = Math.min((size.w - 32) / sheet.w, (size.h - 32) / sheet.h), s = l.bleed;
  const n = Math.min(sheet.per, count);
  return (
    <div ref={box} className="flex h-full min-h-0 w-full items-center justify-center overflow-hidden">
      <svg width={sheet.w * k} height={sheet.h * k} viewBox={`0 0 ${sheet.w} ${sheet.h}`} className={cx("block bg-white shadow-lg ring-1 ring-slate-300")} data-testid="voucher-sheet">
        <defs><clipPath id={id}><rect x={-s} y={-s} width={l.width + 2 * s} height={l.height + 2 * s} /></clipPath>
          <g id={`${id}v`} clipPath={`url(#${id})`}><Drawing g={backdrop(l, ctx)} />{visible(l).map((e) => <Drawing key={e.id} g={groupOf(e, ctx)} />)}</g></defs>
        {sheet.at.slice(0, n).map((a, i) => <use key={i} href={`#${id}v`} x={a.x} y={a.y} />)}
        {sheet.at.slice(0, n).map((a, i) => <rect key={i} x={a.x} y={a.y} width={l.width} height={l.height} rx={l.corner} fill="none" stroke="#0f172a" strokeOpacity={0.35} strokeWidth={0.8 / k} strokeDasharray={`${3 / k} ${2 / k}`} />)}
        {sheet.marks.map(([a, b, c, d], i) => <line key={i} x1={a} y1={b} x2={c} y2={d} stroke="#000" strokeWidth={Math.max(0.09, 0.8 / k)} />)}
      </svg>
    </div>
  );
}
