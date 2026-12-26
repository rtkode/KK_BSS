import { useMemo, type ReactNode } from "react";
import { useI18n } from "@/i18n";
import { Flag } from "@/modules/geo/geo";
import { Badge, cx } from "@/ui";
import { fmtData, fmtDay, statusTone, type Service } from "./customers";

/** What a card shows of a plan: a customer's service, or a plan on the SIM page. */
export type CardPlan = Pick<Service, "id" | "plan_name" | "service" | "data_mb" | "data_unlimited" | "voice_minutes" | "sms_count"
  | "validity_days" | "countries" | "status" | "data_used_mb" | "expires_at" | "days_left" | "order_number"> & { status_note?: string | null };

/** Services put together per eSIM, in the order given; on each eSIM, first bought first.
 *  One without an eSIM yet stands alone. */
export function byEsim<T extends { id: string; sim_id: string | null; created_at: string }>(rows: T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const s of rows) {
    const key = s.sim_id ?? s.id;
    const group = groups.get(key);
    if (group) group.push(s); else groups.set(key, [s]);
  }
  return [...groups.values()].map((g) => g.sort((a, b) => a.created_at.localeCompare(b.created_at)));
}

/** How many plans an eSIM carries: cancelled ones are shown but don't count. */
export const planCount = (plans: { status: string }[]) => plans.filter((p) => p.status !== "cancelled").length;

export function PlanCards({ children }: { children: ReactNode }) {
  return <ul className="flex flex-wrap gap-3">{children}</ul>;
}

/** One plan as a small card: where it works, how much data, how long, and how far along it is. */
export function PlanCard({ plan: p, children }: { plan: CardPlan; children?: ReactNode }) {
  const { t, lang } = useI18n();
  const names = useMemo(() => {
    try { return new Intl.DisplayNames([lang], { type: "region" }); } catch { return null; }
  }, [lang]);
  const name = (iso2: string) => { try { return names?.of(iso2) ?? iso2; } catch { return iso2; } };
  const only = p.countries.length === 1 ? p.countries[0] : undefined;
  const over = p.status === "cancelled" || p.status === "expired";
  const used = p.data_used_mb != null && p.data_mb ? Math.min(100, (p.data_used_mb / p.data_mb) * 100) : null;
  const total = p.data_unlimited ? t("catalogues.unlimited") : fmtData(p.data_mb);
  return (
    <li className={cx("flex w-60 flex-col gap-2 rounded-xl border p-3 text-sm", over ? "border-dashed border-slate-300 bg-slate-50" : "border-slate-200 bg-white")}>
      <div className="flex items-start justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2 font-medium text-slate-800" title={p.countries.map(name).join(", ")}>
          {only && <Flag iso2={only} className="h-3.5 w-5" />}
          <span className="truncate">{only ? name(only) : p.countries.length ? t("customers.countries", { count: p.countries.length }) : p.plan_name}</span>
        </span>
        <Badge tone={statusTone(p.status)}>{t(`customers.status.${p.status}`)}</Badge>
      </div>
      <div className="flex items-baseline gap-2">
        <span className={cx("text-xl font-semibold", over ? "text-slate-500" : "text-slate-900")}>{total}</span>
        {!!p.validity_days && <span className="text-xs text-slate-500">{t("customers.days", { count: p.validity_days })}</span>}
      </div>
      {used != null && <div className="h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-brand" style={{ width: `${used}%` }} /></div>}
      <div className="space-y-0.5 text-xs text-slate-500">
        {p.plan_name !== total && <div className="break-words text-slate-700">{p.plan_name}</div>}
        <div>{p.service === "full" ? t("customers.full", { min: p.voice_minutes ?? 0, sms: p.sms_count ?? 0 }) : t("customers.dataOnly")}</div>
        <div>{p.data_used_mb == null ? t("customers.noUsage") : t("customers.dataOf", { used: fmtData(p.data_used_mb), total })}</div>
        {p.expires_at ? <div>{t("customers.until", { date: fmtDay(p.expires_at), count: p.days_left ?? 0 })}</div>
          : p.status === "ready" ? <div>{t("customers.startsOnUse")}</div> : null}
        {p.order_number && <div>{t("customers.order", { number: p.order_number })}</div>}
        {p.status_note && <div className="break-words">{p.status_note}</div>}
      </div>
      {children && <div className="mt-auto pt-1">{children}</div>}
    </li>
  );
}
