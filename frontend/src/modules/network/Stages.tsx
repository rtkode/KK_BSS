import { Check, Lock } from "lucide-react";
import { Link } from "react-router-dom";
import { useT } from "@/i18n";
import type { Schemas } from "@/api/client";
import { cx } from "@/ui";

export type Stage = Schemas["StageOut"];

/**
 * A partner's onboarding path (rajivt 2026-12-17), in order: details, active supplier, rate card
 * from the account above, activation, catalogue (all required), payment gateway (needed before
 * the shop), tokens and storefront (optional; the storefront stays locked until the rest is done).
 */

/** Where a step is done: a wizard step or a tab of the partner's page. */
export function stageHref(partnerId: string, s: Stage): string {
  const [kind, where] = s.target.split(":") as [string, string];
  return kind === "step" ? `/network/${partnerId}/setup?step=${where}` : `/network/${partnerId}?tab=${where}`;
}

/** Steps that must be done before the partner is fully set up (required + needed for the shop). */
export const needed = (stages: Stage[]) => stages.filter((s) => s.need !== "optional");

/** The step the partner has reached: the first required or shop step not done, else null. */
export function nextStage(stages: Stage[]): Stage | null {
  return needed(stages).find((s) => !s.ok) ?? null;
}

/** Steps still open, required first, then the shop's, then optional ones that aren't locked. */
export function openStages(stages: Stage[]): Stage[] {
  const rank = { required: 0, shop: 1, optional: 2 } as Record<string, number>;
  return stages.filter((s) => !s.ok && !s.locked).sort((a, b) => (rank[a.need] ?? 3) - (rank[b.need] ?? 3));
}

const TONE = {
  ok: "bg-emerald-500 text-white ring-emerald-500",
  required: "bg-white text-amber-600 ring-amber-400",
  shop: "bg-white text-sky-600 ring-sky-400",
  optional: "bg-white text-slate-400 ring-slate-300",
  locked: "bg-slate-100 text-slate-400 ring-slate-200",
} as const;

/**
 * The path as a row of numbered dots joined by a line; every dot opens its step. The current
 * stage (first required step left) is ringed and labelled under the track when `labels` is on.
 */
export function StageTrack({ partnerId, stages, labels = false, big = false, hrefOf, className }: {
  partnerId: string; stages: Stage[]; labels?: boolean; className?: string;
  /** larger dots and names, each name part of the link */ big?: boolean;
  /** where a step opens for this person; null = they can't open it */ hrefOf?: (s: Stage) => string | null;
}) {
  const t = useT();
  const at = nextStage(stages);
  if (!stages.length) return null;
  const top = big ? "top-3" : "top-[0.6875rem]";
  return (
    <ol className={cx("flex items-start", big && "max-sm:grid max-sm:grid-cols-4 max-sm:gap-y-2.5", className)} aria-label={t("partners.stages.title")}>
      {stages.map((s, i) => {
        const tone = s.ok ? TONE.ok : s.locked ? TONE.locked : TONE[s.need as keyof typeof TONE] ?? TONE.optional;
        const current = at?.key === s.key;
        const title = `${t(`partners.stages.${s.key}.title`)} · ${s.ok ? t("partners.stages.done") : s.locked ? t("partners.stages.locked") : t(`partners.stages.need.${s.need}`)}`;
        const href = hrefOf ? hrefOf(s) : stageHref(partnerId, s);
        const dot = (
          <span className={cx("relative z-[1] grid place-items-center rounded-full font-semibold ring-2 transition", big ? "size-6 text-xs" : "size-[1.375rem] text-[0.65rem]",
            href && "group-hover/stage:scale-110", tone, current && "ring-offset-2 ring-offset-[var(--color-surface,white)] shadow-[0_0_0_3px_rgba(245,158,11,0.25)]")}>
            {s.ok ? <Check className={big ? "size-3.5" : "size-3"} strokeWidth={3} /> : s.locked ? <Lock className={big ? "size-3" : "size-2.5"} /> : i + 1}
          </span>
        );
        const name = labels && (
          <span className={cx("whitespace-nowrap text-center leading-tight", big ? "mt-1.5 text-xs" : "mt-1 text-[0.6rem]",
            current ? "font-semibold text-amber-700" : big ? "font-medium text-slate-600 group-hover/stage:text-slate-900 group-hover/stage:underline" : s.ok ? "text-slate-500" : "text-slate-400")}>
            {t(`partners.stages.${s.key}.short`)}
          </span>
        );
        const inner = "group/stage flex flex-col items-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-brand/50";
        return (
          <li key={s.key} className={cx("relative flex min-w-0 flex-col items-center", labels ? "flex-auto px-1" : "flex-1")}>
            {/* The line runs edge to edge in two halves, so steps may be as wide as their names. */}
            {i > 0 && <span aria-hidden className={cx("absolute left-0 h-0.5 w-1/2 -translate-y-1/2", top, stages[i - 1]?.ok && s.ok ? "bg-emerald-400" : "bg-slate-200")} />}
            {i < stages.length - 1 && <span aria-hidden className={cx("absolute right-0 h-0.5 w-1/2 -translate-y-1/2", top, s.ok && stages[i + 1]?.ok ? "bg-emerald-400" : "bg-slate-200")} />}
            {href
              ? <Link to={href} title={title} aria-label={title} onClick={(e) => e.stopPropagation()} className={inner}>{dot}{name}</Link>
              : <span title={title} className={inner}>{dot}{name}</span>}
          </li>
        );
      })}
    </ol>
  );
}

/** One open step as a pill that goes straight to it. */
export function StageChip({ partnerId, s, big = false }: { partnerId: string; s: Stage; big?: boolean }) {
  const t = useT();
  return (
    <Link to={stageHref(partnerId, s)} onClick={(e) => e.stopPropagation()} title={t(`partners.stages.${s.key}.hint`)}
      className={cx("inline-flex items-center gap-1.5 rounded-full font-medium ring-1 transition hover:-translate-y-px",
        big ? "px-3 py-1.5 text-sm" : "px-2 py-0.5 text-xs",
        s.need === "required" ? "bg-amber-50 text-amber-800 ring-amber-200 hover:ring-amber-300"
          : s.need === "shop" ? "bg-sky-50 text-sky-800 ring-sky-200 hover:ring-sky-300"
            : "bg-slate-50 text-slate-600 ring-slate-200 hover:ring-slate-300")}>
      <span className={cx("size-1.5 rounded-full", s.need === "required" ? "bg-amber-500" : s.need === "shop" ? "bg-sky-500" : "bg-slate-400")} />
      {t(`partners.stages.${s.key}.title`)}
    </Link>
  );
}
