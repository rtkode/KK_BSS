import { CircleAlert, CircleDashed, CircleDot } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "@/ui";

/**
 * How "ready" a card's subject is, shown by the card itself so the list can be read at a glance:
 *   live = working (green edge, faint green wash),
 *   part = half way: test mode, draft, closed, needs attention (amber edge),
 *   off  = not set up / switched off (no fill, dashed hatched outline, greyed logo).
 * Styles: `.sc` / `.sc-<state>` in index.css. Put `sc-dim` on a logo or icon that should go grey when off.
 */
export type CardState = "live" | "part" | "off";

export const STATE_RANK: Record<CardState, number> = { live: 0, part: 1, off: 2 };

/** Class for the card's outer element. */
export function stateCard(state: CardState | null | undefined) {
  return state ? `sc sc-${state}` : "";
}

/** Sort helper: live cards first, then half-way, then off (stable for equal states). */
export function byState<T>(rows: T[], stateOf: (row: T) => CardState, keepFirst?: (row: T) => boolean) {
  return rows
    .map((row, i) => ({ row, i, r: keepFirst?.(row) ? -1 : STATE_RANK[stateOf(row)] }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.row);
}

const PILL: Record<CardState, string> = {
  live: "bg-emerald-600 text-white shadow-sm shadow-emerald-600/25",
  part: "bg-amber-100 text-amber-900 ring-1 ring-inset ring-amber-300",
  off: "border border-dashed border-slate-400 text-slate-500",
};

/** The status label on a card, shaped by its state: solid green, amber, or a dashed empty outline. */
export function StatePill({ state, children, title }: { state: CardState; children: ReactNode; title?: string }) {
  const Icon = state === "off" ? CircleDashed : CircleDot;
  return (
    <span title={title} className={cx("inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold", PILL[state])}>
      {state === "live" ? <span className="sc-pulse size-1.5 rounded-full bg-white" /> : <Icon className="size-3" />}
      {children}
    </span>
  );
}

/** Footer line of an "off" card saying what is missing, in amber, with the action on the right. */
export function NeedBar({ children, action, className }: { children: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cx("sc-need flex items-center justify-between gap-2 px-3.5 py-2 text-xs", className)}>
      <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-amber-800"><CircleAlert className="size-3.5 shrink-0" /><span className="truncate">{children}</span></span>
      {action && <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-brand">{action}</span>}
    </div>
  );
}

export type LegendItem = { state: CardState; label: string; count: number };

/**
 * One line above a card grid: a swatch per state with its count, styled like the cards.
 * With onPick each one filters the grid (click again to show all).
 */
export function StateLegend({ items, value, onPick }: { items: LegendItem[]; value?: CardState | null; onPick?: (s: CardState | null) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2" role={onPick ? "group" : undefined}>
      {items.map((it) => {
        const on = value === it.state;
        const body = (
          <>
            <span className={cx("sc-swatch", `sc-swatch-${it.state}`)} aria-hidden="true" />
            <span className="font-semibold tabular-nums text-slate-900">{it.count}</span>
            <span className="text-slate-600">{it.label}</span>
          </>
        );
        const cls = cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-sm transition", on ? "bg-white shadow-sm ring-2 ring-brand/40" : "ring-1 ring-slate-200/80", onPick && !on && "hover:bg-white hover:ring-slate-300", !it.count && "opacity-50");
        return onPick
          ? <button key={it.state} type="button" aria-pressed={on} onClick={() => onPick(on ? null : it.state)} className={cls}>{body}</button>
          : <span key={it.state} className={cls}>{body}</span>;
      })}
    </div>
  );
}

/** Legend items from rows, keeping only states that occur (always at least live and off). */
export function legendOf<T>(rows: T[], stateOf: (row: T) => CardState, labels: Partial<Record<CardState, string>>): LegendItem[] {
  const n: Record<CardState, number> = { live: 0, part: 0, off: 0 };
  for (const r of rows) n[stateOf(r)] += 1;
  return (["live", "part", "off"] as CardState[])
    .filter((s) => labels[s] && (s !== "part" || n.part > 0))
    .map((s) => ({ state: s, label: labels[s]!, count: n[s] }));
}
