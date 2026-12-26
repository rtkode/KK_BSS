import { Check, type LucideIcon } from "lucide-react";
import { useEffect, useRef, type CSSProperties } from "react";
import { useT } from "@/i18n";
import { cx } from "@/ui";
import type { Flow } from "./types";

export type Stop = { key: string; icon: LucideIcon; label: string };

/**
 * The whole way as a line of stops, with a marker travelling along it. Where a workflow splits,
 * both branches are drawn, so people see what else there is. On a phone it is a row of dots.
 */
export function FlowTrack({ flow, stops, index, lane, onStop, onLane }: {
  flow: Flow; stops: Stop[]; index: number; lane: string | null; onStop: (i: number) => void; onLane: (key: string, at: number) => void;
}) {
  const t = useT();
  const lanes = flow.lanes ?? [];
  const trunk = flow.steps.length;
  const cols = lanes.length ? trunk + 1 + Math.max(...lanes.map((l) => l.steps.length)) : trunk;
  const x = (c: number) => ((c + 0.5) / cols) * 100;
  // Heights of the lines, in the box's own percentages.
  const mid = lanes.length ? 50 : 30;
  const laneY = (n: number) => (n === 0 ? 16 : 66);
  const on = useRef<HTMLButtonElement>(null);
  useEffect(() => { on.current?.scrollIntoView({ block: "nearest", inline: "center" }); }, [index]);

  const laneIndex = lanes.findIndex((l) => l.key === lane);
  const here = { x: x(index), y: index > trunk && laneIndex >= 0 ? laneY(laneIndex) : mid };

  const stop = (s: Stop, c: number, y: number, state: "done" | "on" | "ahead" | "other", click: () => void, hue: string) => (
    <button key={`${y}-${c}`} type="button" ref={state === "on" ? on : undefined} onClick={click} aria-current={state === "on" ? "step" : undefined}
      className={cx("wf-stop", `wf-stop-${state}`, `kpi-${hue}`)} style={{ left: `${x(c)}%`, top: `${y}%`, width: `${100 / cols}%` }}>
      <span className="wf-stop-dot">{state === "done" ? <Check className="size-4" strokeWidth={3} /> : <s.icon className="size-4" />}</span>
      <span className="wf-stop-name">{s.label}</span>
    </button>
  );
  const line = (d: string, done: boolean, key: string) => <path key={key} d={d} vectorEffect="non-scaling-stroke" className={done ? "wf-rail-done" : "wf-rail"} />;
  const bend = (y: number) => `M${x(trunk)} ${mid} C${x(trunk + 0.5)} ${mid} ${x(trunk + 0.4)} ${y} ${x(trunk + 1)} ${y}`;

  return (
    <nav aria-label={t("flows.ui.steps")} className="shrink-0 px-3 pb-2 sm:px-5">
      <div className="flex gap-1.5 md:hidden">
        {stops.map((s, i) => (
          <button key={s.key + i} type="button" aria-label={s.label} aria-current={i === index ? "step" : undefined} onClick={() => onStop(i)}
            className="flex-1 py-2"><span className={cx("block h-1.5 rounded-full transition-colors", i <= index ? "bg-brand" : "bg-slate-200")} /></button>
        ))}
      </div>
      <div className={cx("wf-track hidden md:block", lanes.length ? "h-44" : "h-20")}>
        <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full">
          {stops.slice(0, lanes.length ? trunk : stops.length - 1).map((s, i) => line(`M${x(i)} ${mid} L${x(i + 1)} ${mid}`, i < index, s.key))}
          {lanes.map((l, n) => [
            line(bend(laneY(n)), n === laneIndex && index > trunk, l.key),
            ...l.steps.slice(1).map((s, k) => line(`M${x(trunk + 1 + k)} ${laneY(n)} L${x(trunk + 2 + k)} ${laneY(n)}`, n === laneIndex && index > trunk + 1 + k, l.key + s.id)),
          ])}
        </svg>
        {lanes.map((l, n) => (
          <span key={l.key} className={cx("wf-lane-name", `kpi-${l.hue}`)} style={{ left: `${x(trunk + 0.1)}%`, top: n === 0 ? "12%" : "92%" }}>{t(`flows.${flow.key}.${l.key}.name`)}</span>
        ))}
        <span aria-hidden className="wf-marker" style={{ left: `${here.x}%`, top: `${here.y}%` } as CSSProperties} />
        {stops.slice(0, trunk + (lanes.length ? 1 : 0)).map((s, i) => stop(s, i, mid, i === index ? "on" : i < index ? "done" : "ahead", () => onStop(i), flow.hue))}
        {lanes.map((l, n) => l.steps.map((s, k) => {
          const mine = n === laneIndex, i = trunk + 1 + k;
          return stop({ key: s.id, icon: s.icon, label: t(`flows.${flow.key}.${l.key}.${s.id}.title`) }, i, laneY(n),
            !mine ? "other" : i === index ? "on" : i < index ? "done" : "ahead", () => onLane(l.key, k), l.hue);
        }))}
      </div>
    </nav>
  );
}
