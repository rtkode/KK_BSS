import { Check } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useT } from "@/i18n";
import { Flag } from "@/modules/geo/geo";
import { cx } from "@/ui";
import type { FlowNode, FlowStep } from "./types";

/** Seconds between two things appearing. */
const BEAT = 0.55;

/** Where each node stands (its column) and when each node and link appears, from the links alone. */
function plan(step: FlowStep) {
  const depth = new Map<string, number>(), at = new Map<string, number>(), out = new Map<string, number>();
  const ahead = step.links.filter((l) => !l.back);
  for (const n of step.nodes) if (!ahead.some((l) => l.to === n.id)) { depth.set(n.id, 0); at.set(n.id, 0); }
  const linkAt = new Map<number, number>();
  step.links.forEach((l, i) => {
    if (l.back) return;
    const k = out.get(l.from) ?? 0;
    out.set(l.from, k + 1);
    const start = (at.get(l.from) ?? 0) + 1 + k * 0.7;
    linkAt.set(i, start);
    depth.set(l.to, Math.max(depth.get(l.to) ?? 0, (depth.get(l.from) ?? 0) + 1));
    at.set(l.to, Math.max(at.get(l.to) ?? 0, start + 1));
  });
  let last = Math.max(...at.values());
  step.links.forEach((l, i) => { if (l.back) linkAt.set(i, (last += 1)); });
  const cols = Math.max(...depth.values()) + 1;
  const column = (d: number) => step.nodes.filter((n) => depth.get(n.id) === d);
  const place = new Map<string, Place>();
  for (let d = 0; d < cols; d++) {
    const list = column(d);
    list.forEach((n, i) => {
      // Several in a column: at either end the words go outwards, where no line passes; in the
      // middle they stay below.
      const many = list.length > 1;
      const side = !many ? null : d === cols - 1 ? "right" : d === 0 ? "left" : null;
      place.set(n.id, {
        x: ((d + 0.5) / cols) * 100 + (side === "right" ? -7 : side === "left" ? 9 : 0),
        y: many ? (list.length === 2 ? 28 + i * 44 : 17 + i * 33) : 40,
        side,
      });
    });
  }
  const hasBack = step.links.some((l) => l.back);
  return { place, at, linkAt, hasBack, last };
}

/** How long a step plays: its drawing, then time to read it. */
export function stepSeconds(step: FlowStep, words: string) {
  const { last } = plan(step);
  const lines = Math.max(0, ...step.nodes.map((n) => n.items?.length ?? 0));
  return Math.max(last * BEAT + lines * 0.35 + 3.2, words.split(/\s+/).length * 0.33 + 1.5);
}

type Place = { x: number; y: number; side: "left" | "right" | null };
type Box = { x: number; y: number; r: number };

/** One step, drawn and animated. Give it a new `key` to play it again. */
export function Scene({ step }: { step: FlowStep }) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const tiles = useRef(new Map<string, HTMLElement>());
  const [at, setAt] = useState<{ w: number; h: number; box: Map<string, Box> } | null>(null);
  const { place, at: nodeAt, linkAt, hasBack, last } = useMemo(() => plan(step), [step]);

  // The lines join the icons wherever the layout (or a phone's single column) has put them.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => {
      const box = new Map<string, Box>();
      for (const [id, tile] of tiles.current) {
        // offset* ignores the pop-in's scaling, which getBoundingClientRect would include.
        let x = tile.offsetWidth / 2, y = tile.offsetHeight / 2;
        for (let n: HTMLElement | null = tile; n && n !== el; n = n.offsetParent as HTMLElement | null) { x += n.offsetLeft; y += n.offsetTop; }
        box.set(id, { x, y, r: tile.offsetWidth / 2 });
      }
      setAt({ w: el.clientWidth, h: el.clientHeight, box });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [step]);

  return (
    <div ref={root} className="wf-scene" data-flow-scene={step.id}>
      {at && (
        <svg aria-hidden className="pointer-events-none absolute inset-0 size-full overflow-visible">
          {step.links.map((l, i) => {
            const d = route(at.box.get(l.from), at.box.get(l.to), !!l.back, hasBack);
            return d && (
              <g key={i} style={delay(linkAt.get(i)!)}>
                <path d={d.path} pathLength={1} className="wf-line" />
                <path d={d.path} className="wf-line-run" />
              </g>
            );
          })}
        </svg>
      )}
      {step.nodes.map((n) => (
        <Node key={n.id} n={n} place={place.get(n.id)!} at={nodeAt.get(n.id)!} doneAt={hasBack ? last + 1 : nodeAt.get(n.id)! + 1.4}
          tile={(el) => { if (el) tiles.current.set(n.id, el); else tiles.current.delete(n.id); }} />
      ))}
      {at && step.links.map((l, i) => {
        const d = route(at.box.get(l.from), at.box.get(l.to), !!l.back, hasBack);
        if (!d) return null;
        const Carry = l.carry;
        return (
          <span key={i} style={delay(linkAt.get(i)!)}>
            <span aria-hidden className={cx("wf-packet", !Carry && "wf-packet-dot")} style={{ offsetPath: `path("${d.path}")` }}>
              {Carry && <Carry className="size-3.5" />}
            </span>
            {l.label && (
              <span className="wf-link-label" style={{ left: d.mid.x, top: d.mid.y + (l.back ? 24 : -24) }}>{t(`flows.n.${l.label}`)}</span>
            )}
          </span>
        );
      })}
    </div>
  );
}

const delay = (beat: number) => ({ "--at": `${beat * BEAT}s` }) as CSSProperties;

/** A gentle curve from the edge of one icon to the edge of the next. */
function route(a: Box | undefined, b: Box | undefined, back: boolean, pair: boolean) {
  if (!a || !b) return null;
  const gap = 8;
  if (Math.abs(b.x - a.x) > a.r * 2) {
    const s = Math.sign(b.x - a.x);
    const lift = pair && Math.abs(a.y - b.y) < 4 ? (back ? 14 : -14) : 0;
    const x1 = a.x + s * (a.r + gap), x2 = b.x - s * (b.r + gap), y1 = a.y + lift, y2 = b.y + lift, m = (x1 + x2) / 2;
    return { path: `M${x1} ${y1} C${m} ${y1} ${m} ${y2} ${x2} ${y2}`, mid: { x: m, y: (y1 + y2) / 2 } };
  }
  // One above the other (a phone): straight down, or round the side past an icon in between.
  const s = Math.sign(b.y - a.y), far = Math.abs(b.y - a.y) > a.r * 5;
  const shift = pair ? (back ? 12 : -12) : 0;
  const y1 = a.y + s * (a.r + gap), y2 = b.y - s * (b.r + gap);
  if (!far) return { path: `M${a.x + shift} ${y1} L${b.x + shift} ${y2}`, mid: { x: a.x + 110, y: (y1 + y2) / 2 + (!pair ? 24 : back ? -11 : 11) } };
  const x = a.x - a.r - 14;
  return { path: `M${a.x - a.r - 4} ${a.y} C${x} ${a.y} ${x} ${a.y} ${x} ${a.y + s * 14} L${x} ${b.y - s * 14} C${x} ${b.y} ${x} ${b.y} ${b.x - b.r - 4} ${b.y}`, mid: { x: a.x + 110, y: (a.y + b.y) / 2 } };
}

function Node({ n, place, at, doneAt, tile }: {
  n: FlowNode; place: Place; at: number; doneAt: number; tile: (el: HTMLElement | null) => void;
}) {
  const t = useT();
  const Icon = n.icon;
  return (
    <div className={cx("wf-node", place.side && `wf-node-side wf-node-${place.side}`, `kpi-${n.hue}`)} style={{ ...delay(at), "--x": `${place.x}%`, "--y": `${place.y}%` } as CSSProperties}>
      <span ref={tile} className="wf-tile">
        <Icon className="size-7" strokeWidth={1.8} />
        {n.tick && <span className="wf-tick" style={delay(doneAt)}><Check className="size-3.5" strokeWidth={3} /></span>}
      </span>
      <div className="wf-words">
        <p className="text-sm font-semibold leading-tight text-slate-900">{t(`flows.n.${n.label ?? n.id}`)}</p>
        {n.words && <p className="mt-0.5 text-xs leading-snug text-slate-500">{t(`flows.n.${n.words}`)}</p>}
        {n.value && <p className="wf-value">{n.value}</p>}
        {n.flags && (
          <p className="wf-flags">
            {n.flags.map((f, i) => <span key={f} className="wf-pop" style={delay(at + 0.8 + i * 0.35)}><Flag iso2={f} className="h-4 w-[1.4rem]" /></span>)}
          </p>
        )}
        {n.meter != null && <span className="wf-meter" style={delay(at + 0.6)}><span style={{ width: `${n.meter}%` }} /></span>}
        {n.toggle && <span className="wf-toggle" style={delay(at + 1.2)}><span /></span>}
        {n.items && (
          <ul className="wf-items">
            {n.items.map((k, i) => (
              <li key={k} className="wf-pop" style={delay(at + 0.8 + i * 0.6)}><Check className="mt-px size-3.5 shrink-0" strokeWidth={3} />{t(`flows.n.${k}`)}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** True when the person asked their device for less movement: nothing plays by itself then. */
export function useCalm() {
  const [calm, setCalm] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const m = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setCalm(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return calm;
}
