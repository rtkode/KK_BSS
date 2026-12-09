import { useQuery } from "@tanstack/react-query";
import { CalendarClock, Check, Globe2, Search, Table2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Card, Check as CheckBox, Select, Spinner, cx } from "@/ui";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { RateMap } from "./RateMap";
import { RATE_FIELDS, Segmented, fmtPct, fmtRate, rateKeys, today, type RateField } from "./rates";

/** Every supplier's rates in force on a day, side by side per country, with the cheapest marked. */
export function RateComparisonPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const on = params.get("on") || today();
  const view = (params.get("view") as "table" | "map") || "table";
  const metric = (params.get("rate") as RateField) || "data_per_mb";
  const set = (k: string, v: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const countries = useCountries();
  const names = useGeoNames();
  const [q, setQ] = useState("");
  const [onlyShared, setOnlyShared] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const data = useQuery({ queryKey: rateKeys.compare(on), queryFn: () => call(api.GET("/api/v1/suppliers/rates/compare", { params: { query: { on } } })) });

  const currencies = useMemo(() => {
    const count: Record<string, number> = {};
    for (const c of data.data?.countries ?? []) for (const o of c.offers) count[o.currency] = (count[o.currency] ?? 0) + 1;
    return Object.entries(count).sort((a, b) => b[1] - a[1]).map(([c]) => c);
  }, [data.data]);
  const currency = params.get("ccy") && currencies.includes(params.get("ccy")!) ? params.get("ccy")! : currencies[0] ?? "USD";
  const sups = (data.data?.suppliers ?? []).filter((s) => s.currencies.includes(currency));
  const supName = (id: string) => sups.find((s) => s.id === id)?.name ?? "";
  const nameOf = (iso2: string) => { const c = countries.data?.find((x) => x.iso2 === iso2); return c ? names.country(c) : iso2; };

  const rows = useMemo(() => (data.data?.countries ?? []).map((c) => {
    const offers = c.offers.filter((o) => o.currency === currency && o[metric] != null).sort((a, b) => a[metric]! - b[metric]!);
    const best = offers[0];
    const worst = offers[offers.length - 1];
    return { iso2: c.iso2, name: nameOf(c.iso2), offers, best, spread: best && worst && best[metric]! > 0 ? (worst[metric]! - best[metric]!) / best[metric]! : null };
  }).filter((r) => r.offers.length > 0), [data.data, currency, metric, countries.data, names]);
  const n = q.trim().toLowerCase();
  const shown = rows.filter((r) => (!onlyShared || r.offers.length > 1) && (!n || `${r.name} ${r.iso2}`.toLowerCase().includes(n))).sort((a, b) => a.name.localeCompare(b.name));
  const values = Object.fromEntries(rows.map((r) => [r.iso2, r.best?.[metric] ?? null]));
  const wins: Record<string, number> = {};
  for (const r of rows) if (r.offers.length > 1 && r.best) wins[r.best.supplier_id] = (wins[r.best.supplier_id] ?? 0) + 1;

  const tiles = [
    { label: t("suppliers.compare.tiles.suppliers"), value: sups.length },
    { label: t("suppliers.compare.tiles.countries"), value: rows.length },
    { label: t("suppliers.compare.tiles.choice"), value: rows.filter((r) => r.offers.length > 1).length },
    { label: t("suppliers.compare.tiles.single"), value: rows.filter((r) => r.offers.length === 1).length },
  ];

  return (
    <>
      <Link to="/suppliers/rates" className="mb-2 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900">← {t("suppliers.rateCards.back")}</Link>
      <PageHeader refresh title={t("suppliers.compare.title")} subtitle={t("suppliers.compare.subtitle")} />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((x) => (
          <div key={x.label} className="rounded-2xl border border-slate-200 bg-white px-4 py-3">
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{x.label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{x.value}</div>
          </div>
        ))}
      </div>
      <Card>
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <Segmented label={t("suppliers.rates.view")} value={view} onChange={(v) => set("view", v === "table" ? null : v)} options={[
            { value: "table", label: t("suppliers.rates.table"), icon: <Table2 className="h-4 w-4" /> },
            { value: "map", label: t("suppliers.rates.map.title"), icon: <Globe2 className="h-4 w-4" /> },
          ]} />
          <Select label={t("suppliers.compare.rate")} value={metric} onChange={(e) => set("rate", e.target.value === "data_per_mb" ? null : e.target.value)} className="w-44"
            options={RATE_FIELDS.map((f) => ({ value: f, label: t(`suppliers.rates.field.${f}`) }))} />
          {currencies.length > 1 && (
            <Select label={t("suppliers.rates.currency")} value={currency} onChange={(e) => set("ccy", e.target.value)} className="w-28"
              options={currencies.map((c) => ({ value: c, label: c }))} />
          )}
          <label className="text-sm">
            <span className="mb-1 flex items-center gap-1 font-medium text-slate-700"><CalendarClock className="h-3.5 w-3.5" />{t("suppliers.rates.on")}</span>
            <input type="date" value={on} onChange={(e) => set("on", e.target.value && e.target.value !== today() ? e.target.value : null)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
          </label>
          {view === "table" && (
            <>
              <label className="relative min-w-[12rem] flex-1">
                <span className="sr-only">{t("suppliers.rates.search")}</span>
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("suppliers.rates.search")}
                  className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
              </label>
              <div className="pb-2"><CheckBox label={t("suppliers.compare.onlyShared")} checked={onlyShared} onChange={setOnlyShared} /></div>
            </>
          )}
        </div>
        {currencies.length > 1 && <p className="mb-3 text-xs text-slate-500">{t("suppliers.compare.currencyNote", { currency })}</p>}

        {data.isPending && <Spinner />}
        {data.error && <Alert>{data.error.message}</Alert>}
        {data.data && rows.length === 0 && <p className="py-10 text-center text-sm text-slate-500">{t("suppliers.compare.empty")}</p>}
        {data.data && rows.length > 0 && view === "map" && (
          <RateMap values={values} selected={picked} onSelect={(iso2) => setPicked(iso2 === picked ? null : iso2)} format={(v) => fmtRate(v, currency)}
            tooltip={(iso2) => {
              const r = rows.find((x) => x.iso2 === iso2);
              return (
                <div>
                  <div className="mb-1 flex items-center gap-2 font-medium text-slate-900"><Flag iso2={iso2} className="h-3 w-4" />{nameOf(iso2)}</div>
                  {!r ? <div className="text-xs text-slate-500">{t("suppliers.rates.map.noRate")}</div> : (
                    <ol className="space-y-0.5 text-xs">
                      {r.offers.map((o, i) => (
                        <li key={o.supplier_id} className="flex justify-between gap-3">
                          <span className={cx(i === 0 ? "font-semibold text-slate-900" : "text-slate-600")}>{i === 0 && <Check className="mr-0.5 inline h-3 w-3 text-emerald-600" />}{supName(o.supplier_id)}</span>
                          <span className="tabular-nums text-slate-900">{fmtRate(o[metric], currency)}</span>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              );
            }} />
        )}
        {data.data && rows.length > 0 && view === "table" && (
          <div className="-mx-2 max-h-[36rem] overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 z-20 bg-white align-bottom text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(226,232,240)]">
                <tr>
                  <th className="sticky left-0 z-10 bg-white px-2 py-2">{t("suppliers.rates.country")}</th>
                  <th className="px-2 py-2">{t("suppliers.compare.best")}</th>
                  {sups.map((s) => (
                    <th key={s.id} className="px-2 py-2 text-right">
                      <Link to={`/suppliers/${s.id}/rates`} className="block whitespace-nowrap normal-case text-slate-700 hover:text-slate-900 hover:underline" title={s.code}>{s.name}</Link>
                      {wins[s.id] ? <span className="block whitespace-nowrap font-normal normal-case text-emerald-700">{t("suppliers.compare.wins", { count: wins[s.id]! })}</span> : null}
                    </th>
                  ))}
                  <th className="px-2 py-2 text-right">{t("suppliers.compare.spread")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shown.map((r) => (
                  <tr key={r.iso2} className="hover:bg-slate-50">
                    <td className="sticky left-0 bg-white px-2 py-2"><span className="inline-flex items-center gap-2 whitespace-nowrap"><Flag iso2={r.iso2} className="h-3 w-4" /><span className="font-medium text-slate-900">{r.name}</span></span></td>
                    <td className="px-2 py-2"><span className="block font-medium text-slate-900">{r.best && supName(r.best.supplier_id)}</span><span className="block text-xs tabular-nums text-slate-500">{fmtRate(r.best?.[metric], currency)}</span></td>
                    {sups.map((s) => {
                      const o = r.offers.find((x) => x.supplier_id === s.id);
                      const isBest = !!o && r.offers.length > 1 && o[metric] === r.best?.[metric];
                      return (
                        <td key={s.id} className={cx("whitespace-nowrap px-2 py-2 text-right tabular-nums", !o ? "text-slate-300" : isBest ? "font-semibold text-emerald-700" : "text-slate-700")}>
                          {o ? <>{isBest && <Check className="mr-0.5 inline h-3.5 w-3.5" />}{fmtRate(o[metric], currency)}{o.networks > 0 && <sup className="ml-0.5 text-[0.6rem] text-slate-400" title={t("suppliers.compare.networkNote")}>N</sup>}</> : "—"}
                        </td>
                      );
                    })}
                    <td className="whitespace-nowrap px-2 py-2 text-right text-xs tabular-nums text-slate-500">{r.spread != null && r.offers.length > 1 ? fmtPct(r.spread) : "—"}</td>
                  </tr>
                ))}
                {shown.length === 0 && <tr><td colSpan={sups.length + 3} className="py-8 text-center text-slate-500">{t("suppliers.rates.noMatch")}</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
