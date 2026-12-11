import { useQuery } from "@tanstack/react-query";
import { Eye, Globe2, Receipt, Search } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Spinner } from "@/ui";
import { Flag, useGeoNames } from "@/modules/geo/geo";
import { DownloadMenu, RATE_FIELDS, fmtRate } from "@/modules/suppliers/rates";

const exportUrl = (format: "csv" | "xlsx") => `/api/v1/partners/me/rate-card/export?format=${format}`;

/**
 * My rate card: the prices this account pays the account above, from the card that account
 * built for it (its supplier's rates plus the parent's margins). View only, and only the
 * prices: costs, margins and suppliers above stay with the account that built the card.
 */
export function MyRateCardPage() {
  const t = useT();
  const names = useGeoNames();
  const [q, setQ] = useState("");
  const data = useQuery({
    queryKey: ["partner-rates", "me"],
    queryFn: () => call(api.GET("/api/v1/partners/me/rate-card")),
  });
  const card = data.data?.card ?? null;

  const rows = useMemo(() => (card?.lines ?? [])
    .map((ln) => ({ ...ln, label: names.country({ iso2: ln.country_iso2, name: ln.country }) }))
    .sort((a, b) => a.label.localeCompare(b.label) || a.network.localeCompare(b.network)), [card, names]);
  const n = q.trim().toLowerCase();
  const shown = rows.filter((r) => !n || `${r.label} ${r.country} ${r.country_iso2} ${r.network} ${r.mccmnc}`.toLowerCase().includes(n));

  return (
    <>
      <PageHeader refresh title={t("myRateCard.title")} subtitle={t("myRateCard.subtitle")}
        actions={card ? <DownloadMenu href={exportUrl} /> : undefined} />
      {data.isPending && <Spinner />}
      {data.error && <Alert>{data.error.message}</Alert>}
      {data.data && !card && (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center" data-testid="my-rate-card-empty">
          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-500"><Receipt className="h-6 w-6" /></span>
          <p className="mt-4 font-medium text-slate-900">{t(data.data.has_parent ? "myRateCard.none" : "myRateCard.platform")}</p>
          {data.data.has_parent && <p className="mt-1 text-sm text-slate-500">{t("myRateCard.noneHint")}</p>}
        </div>
      )}
      {card && (
        <>
          <div data-tour="my-rates-facts" className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Fact label={t("myRateCard.card")} value={`v${card.version}${card.name ? ` · ${card.name}` : ""}`} />
            <Fact label={t("myRateCard.inUseSince")} value={card.activated_at ? new Date(card.activated_at).toLocaleDateString() : "—"} />
            <Fact label={t("myRateCard.currency")} value={card.currency} />
            <Fact label={t("myRateCard.countries")} value={String(card.countries)} icon={<Globe2 className="h-4 w-4 text-slate-400" />} />
          </div>
          <div className="mb-4 flex items-start gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
            <Eye className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{t("myRateCard.viewOnly")}</span>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="mb-3 flex flex-wrap items-end gap-3">
              <label className="relative min-w-[14rem] flex-1">
                <span className="sr-only">{t("myRateCard.search")}</span>
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("myRateCard.search")}
                  className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
              </label>
              <p className="pb-2 text-xs text-slate-500">{t("myRateCard.count", { count: shown.length })}</p>
            </div>
            <div data-tour="my-rates-list" className="-mx-4 max-h-[calc(100vh-24rem)] min-h-[16rem] overflow-auto">
              <table className="w-full text-sm" data-testid="my-rate-card">
                <thead className="sticky top-0 z-10 bg-white text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr className="border-b border-slate-200">
                    <th className="py-2 pl-4 pr-3">{t("myRateCard.col.where")}</th>
                    {RATE_FIELDS.map((f) => <th key={f} className="whitespace-nowrap px-3 py-2 text-right">{t(`myRateCard.rate.${f}`)}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shown.map((r) => (
                    <tr key={`${r.country_iso2}:${r.network}`} className="hover:bg-slate-50/60">
                      <td className="py-2 pl-4 pr-3">
                        <span className="flex items-center gap-2">
                          <Flag iso2={r.country_iso2} className="h-3 w-4" />
                          <span className="font-medium text-slate-900">{r.label}</span>
                          <span className="font-mono text-xs text-slate-400">{r.country_iso2}</span>
                        </span>
                        {r.network && <span className="ml-6 block text-xs text-slate-500">{r.network}{r.mccmnc && <span className="font-mono text-slate-400"> · {r.mccmnc}</span>}</span>}
                      </td>
                      {RATE_FIELDS.map((f) => {
                        const v = r.rates[f];
                        return <td key={f} className={v == null ? "px-3 py-2 text-right text-slate-300" : "px-3 py-2 text-right tabular-nums text-slate-900"}>
                          {v == null ? <span aria-label={t("myRateCard.notSold")} title={t("myRateCard.notSold")}>—</span> : fmtRate(v, card.currency)}
                        </td>;
                      })}
                    </tr>
                  ))}
                  {shown.length === 0 && <tr><td colSpan={5} className="py-10 text-center text-sm text-slate-500">{t("myRateCard.noMatch")}</td></tr>}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-slate-500">{t("myRateCard.units")}</p>
          </div>
        </>
      )}
    </>
  );
}

function Fact({ label, value, icon }: { label: string; value: string; icon?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3">
      <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-slate-500">{icon}{label}</p>
      <p className="mt-1 truncate text-lg font-semibold text-slate-900">{value}</p>
    </div>
  );
}
