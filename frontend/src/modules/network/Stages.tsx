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
export function StageTrack({ partnerId, stages, labels = false, className }: { partnerId: string; stages: Stage[]; labels?: boolean; className?: string }) {
  const t = useT();
  const at = nextStage(stages);
  if (!stages.length) return null;
  return (
    <ol className={cx("flex items-start", className)} aria-label={t("partners.stages.title")}>
      {stages.map((s, i) => {
        const tone = s.ok ? TONE.ok : s.locked ? TONE.locked : TONE[s.need as keyof typeof TONE] ?? TONE.optional;
        const current = at?.key === s.key;
        const title = `${t(`partners.stages.${s.key}.title`)} · ${s.ok ? t("partners.stages.done") : s.locked ? t("partners.stages.locked") : t(`partners.stages.need.${s.need}`)}`;
        return (
          <li key={s.key} className="relative flex min-w-0 flex-1 flex-col items-center">
            {i > 0 && <span aria-hidden className={cx("absolute right-1/2 top-[0.6875rem] h-0.5 w-full -translate-y-1/2", stages[i - 1]?.ok && s.ok ? "bg-emerald-400" : "bg-slate-200")} />}
            <Link to={stageHref(partnerId, s)} title={title} aria-label={title} onClick={(e) => e.stopPropagation()}
              className={cx("relative z-[1] grid size-[1.375rem] place-items-center rounded-full text-[0.65rem] font-semibold ring-2 transition hover:scale-110",
                tone, current && "ring-offset-2 ring-offset-white shadow-[0_0_0_3px_rgba(245,158,11,0.25)]")}>
              {s.ok ? <Check className="size-3" strokeWidth={3} /> : s.locked ? <Lock className="size-2.5" /> : i + 1}
            </Link>
            {labels && (
              <span className={cx("mt-1 whitespace-nowrap text-center text-[0.6rem] leading-tight",
                current ? "font-semibold text-amber-700" : s.ok ? "text-slate-500" : "text-slate-400")}>
                {t(`partners.stages.${s.key}.short`)}
              </span>
            )}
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
