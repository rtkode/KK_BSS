import { useQuery } from "@tanstack/react-query";
import { Scale, TrendingDown, TrendingUp } from "lucide-react";
import { useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { cx } from "@/ui";
import { money } from "./ResellerStock";

type Figs = Schemas["PnlFigures"];
type By = "by_plan" | "by_month" | "by_reseller";

/** Net per reseller (its whole tree) for the account whose catalogue they sell. */
export function useResellersPnl() {
  return useQuery({ queryKey: ["resellers", "pnl"], queryFn: () => call(api.GET("/api/v1/resellers-pnl")) });
}

export function Net({ v, currency, className }: { v: string | number; currency?: string | null; className?: string }) {
  const n = Number(v);
  return <span className={cx("tabular-nums font-medium", n < 0 ? "text-rose-700" : n > 0 ? "text-emerald-700" : "text-slate-500", className)}>{n > 0 ? "+" : ""}{money(v, currency)}</span>;
}

/** Revenue and costs of one reseller's installed SIMs, for the account above whose catalogue it is. */
export function ResellerPnl({ tenantId }: { tenantId: string }) {
  const t = useT();
  const [by, setBy] = useState<By>("by_plan");
  const q = useQuery({
    queryKey: ["resellers", tenantId, "pnl"], retry: false,
    queryFn: () => call(api.GET("/api/v1/resellers/{tenant_id}/pnl", { params: { path: { tenant_id: tenantId } } })),
  });
  if (!q.data) return null; // not the caller's catalogue: nothing to show
  const { total, currency } = q.data;
  const loss = Number(total.net) < 0;
  const lines = q.data[by];
  return (
    <section className="rounded-2xl border border-slate-200 bg-white" data-tour="reseller-pnl">
      <header className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3">
        <Scale className="size-4 text-slate-400" />
        <h3 className="font-medium text-slate-900">{t("resellerPnl.title")}</h3>
        <span className="text-xs text-slate-500">{t("resellerPnl.installed", { n: total.installed })}</span>
      </header>
      <div className="grid gap-3 p-4 lg:grid-cols-[1fr_1.2fr]">
        <div className={cx("rounded-xl px-4 py-3", loss ? "bg-rose-50" : "bg-emerald-50")}>
          <div className="flex items-center gap-2 text-sm font-medium text-slate-700">
            {loss ? <TrendingDown className="size-4 text-rose-600" /> : <TrendingUp className="size-4 text-emerald-600" />}
            {t(loss ? "resellerPnl.loss" : "resellerPnl.profit")}
          </div>
          <Net v={total.net} currency={currency} className="mt-1 block text-2xl" />
          {loss && <p className="mt-1 text-xs text-rose-800">{t("resellerPnl.lossHint")}</p>}
          {total.estimated > 0 && <p className="mt-1 text-xs text-slate-500">{t("resellerPnl.estimated", { n: total.estimated })}</p>}
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
          <Row label={t("resellerPnl.revenue")} v={total.revenue} currency={currency} strong />
          {(["supplier_cost", "bonus_cost", "sim_cost", "commission"] as const).map((k) => (
            <Row key={k} label={t(`resellerPnl.${k}`)} v={-Number(total[k])} currency={currency} />
          ))}
          <Row label={t("resellerPnl.net")} v={total.net} currency={currency} strong />
        </dl>
      </div>
      {total.installed > 0 && (
        <>
          <div className="flex gap-1 border-t border-slate-100 px-4 pt-3" role="tablist">
            {(["by_plan", "by_month", "by_reseller"] as const).map((k) => (
              <button key={k} type="button" role="tab" aria-selected={by === k} onClick={() => setBy(k)}
                className={cx("rounded-lg px-3 py-1.5 text-sm", by === k ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100")}>{t(`resellerPnl.${k}`)}</button>
            ))}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                <tr><th className="px-4 py-2" />{(["installed", "revenue", "costs", "net"] as const).map((k) => <th key={k} className="px-4 py-2 text-right">{t(`resellerPnl.col.${k}`)}</th>)}</tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.key} className="border-t border-slate-50">
                    <td className="px-4 py-2">{l.label}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{l.installed}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{money(l.revenue, currency)}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{money(l.costs, currency)}</td>
                    <td className="px-4 py-2 text-right"><Net v={l.net} currency={currency} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function Row({ label, v, currency, strong }: { label: string; v: Figs["net"] | number; currency?: string | null; strong?: boolean }) {
  return (
    <>
      <dt className={cx("text-slate-600", strong && "font-medium text-slate-900")}>{label}</dt>
      <dd className={cx("text-right tabular-nums", strong ? "font-semibold text-slate-900" : "text-slate-700")}>{money(v, currency)}</dd>
    </>
  );
}
