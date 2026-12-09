import { useQuery } from "@tanstack/react-query";
import { CircleOff, Globe2, Search, Truck, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Select, Spinner, cx } from "@/ui";
import { RATE_FIELDS, fmtDay, fmtRate, today } from "@/modules/suppliers/rates";
import { CONTINENTS, Flag, useGeoNames } from "./geo";

type Data = Schemas["DestinationRates"];
type Line = Schemas["DestinationSupplier"];
type Show = "all" | "served" | "choice" | "none";
const SHOWS: Show[] = ["served", "choice", "none"];

/** One colour per supplier, the same on every row (and on the dashboard card). */
const HUES = [
  "bg-sky-50 text-sky-800 ring-sky-200", "bg-violet-50 text-violet-800 ring-violet-200",
  "bg-emerald-50 text-emerald-800 ring-emerald-200", "bg-amber-50 text-amber-800 ring-amber-200",
  "bg-rose-50 text-rose-800 ring-rose-200", "bg-teal-50 text-teal-800 ring-teal-200",
  "bg-indigo-50 text-indigo-800 ring-indigo-200", "bg-orange-50 text-orange-800 ring-orange-200",
];
const DOTS = ["bg-sky-500", "bg-violet-500", "bg-emerald-500", "bg-amber-500", "bg-rose-500", "bg-teal-500", "bg-indigo-500", "bg-orange-500"];

export const destinationKeys = { all: (on: string) => ["supplier-rates", "destinations", on] as const };

export function useDestinationRates() {
  const on = today();
  return useQuery({
    queryKey: destinationKeys.all(on),
    queryFn: () => call(api.GET("/api/v1/suppliers/rates/destinations", { params: { query: { on } } })),
  });
}

/** Counts shown on the page's tiles and on the dashboard card. */
export function destinationCounts(d: Data | undefined) {
  const cs = d?.countries ?? [];
  return {
    countries: cs.length,
    served: cs.filter((c) => c.suppliers.length > 0).length,
    choice: cs.filter((c) => c.suppliers.length > 1).length,
    none: cs.filter((c) => c.suppliers.length === 0).length,
    suppliers: d?.suppliers.length ?? 0,
  };
}

/**
 * Master data > Destination rates: every country in the country master as a destination, each
 * with a tag per supplier that serves it (supplier master coverage) carrying that supplier's
 * rates in force today. A data-only supplier's SMS and voice are always empty, never 0.
 * Countries no supplier serves are listed too.
 */
export function DestinationRatesPage() {
  const t = useT();
  const names = useGeoNames();
  const data = useDestinationRates();
  const [params, setParams] = useSearchParams();
  const show = (SHOWS.includes(params.get("show") as Show) ? params.get("show") : "all") as Show;
  const supplier = params.get("supplier") ?? "";
  const continent = params.get("continent") ?? "";
  const set = (k: string, v: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const [q, setQ] = useState("");

  const sups = useMemo(() => new Map((data.data?.suppliers ?? []).map((s, i) => [s.id, { ...s, hue: i % HUES.length }])), [data.data]);
  // The currency most rates are in: the cheapest is only marked among rates in it.
  const main = useMemo(() => {
    const count: Record<string, number> = {};
    for (const c of data.data?.countries ?? []) for (const s of c.suppliers) if (s.currency) count[s.currency] = (count[s.currency] ?? 0) + 1;
    return Object.entries(count).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "USD";
  }, [data.data]);
  const rows = useMemo(() => (data.data?.countries ?? []).map((c) => {
    const best = Object.fromEntries(RATE_FIELDS.map((f) => {
      const vals = c.suppliers.filter((s) => s.currency === main && s[f] != null).map((s) => s[f]!);
      return [f, vals.length > 1 ? Math.min(...vals) : null];
    }));
    return { ...c, label: names.country(c), best };
  }).sort((a, b) => a.label.localeCompare(b.label)), [data.data, names, main]);
  const counts = destinationCounts(data.data);

  const n = q.trim().toLowerCase();
  const shown = rows
    .filter((r) => show === "all" || (show === "served" ? r.suppliers.length > 0 : show === "choice" ? r.suppliers.length > 1 : r.suppliers.length === 0))
    .filter((r) => !continent || r.continent === continent)
    .filter((r) => !supplier || r.suppliers.some((s) => s.supplier_id === supplier))
    .filter((r) => !n || `${r.label} ${r.name} ${r.iso2}`.toLowerCase().includes(n) || r.suppliers.some((s) => (sups.get(s.supplier_id)?.name ?? "").toLowerCase().includes(n)));

  const tiles: { key: Show; value: number; icon: typeof Globe2; tone: string }[] = [
    { key: "all", value: counts.countries, icon: Globe2, tone: "bg-sky-50 text-sky-700" },
    { key: "served", value: counts.served, icon: Truck, tone: "bg-indigo-50 text-indigo-700" },
    { key: "choice", value: counts.choice, icon: Users, tone: "bg-emerald-50 text-emerald-700" },
    { key: "none", value: counts.none, icon: CircleOff, tone: "bg-amber-50 text-amber-700" },
  ];

  return (
    <>
      <PageHeader refresh title={t("geo.destinations.title")} subtitle={t("geo.destinations.subtitle")} />
      {data.isPending && <Spinner />}
      {data.error && <Alert>{data.error.message}</Alert>}
      {data.data && (
        <>
          <div data-tour="dest-tiles" className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {tiles.map((k) => {
              const active = show === k.key && k.key !== "all";
              return (
                <button key={k.key} type="button" aria-pressed={k.key === "all" ? undefined : active} onClick={() => set("show", k.key === "all" || active ? null : k.key)}
                  title={k.key !== "all" && !active ? t("geo.destinations.filterHint") : undefined}
                  className={cx("flex items-center gap-3 rounded-2xl border bg-white px-4 py-3 text-left transition hover:border-slate-300 hover:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
                    active ? "border-brand/40 bg-brand/5 ring-2 ring-brand/30" : "border-slate-200")}>
                  <span className={cx("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl", k.tone)}><k.icon className="h-5 w-5" /></span>
                  <span className="min-w-0">
                    <span className="block text-2xl font-semibold tabular-nums text-slate-900">{k.value}</span>
                    <span className="block truncate text-xs font-medium uppercase tracking-wide text-slate-500">{t(`geo.destinations.tiles.${k.key}`)}</span>
                    <span className="block truncate text-xs text-slate-500">{t(`geo.destinations.tiles.${k.key}Sub`, { count: counts.suppliers })}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div data-tour="dest-filters" className="mb-3 flex flex-wrap items-end gap-3">
              <label className="relative min-w-[14rem] flex-1">
                <span className="sr-only">{t("geo.destinations.search")}</span>
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("geo.destinations.search")}
                  className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
              </label>
              <Select label={t("geo.destinations.continent")} value={continent} onChange={(e) => set("continent", e.target.value || null)} className="w-44"
                options={[{ value: "", label: t("geo.destinations.allContinents") }, ...CONTINENTS.map((c) => ({ value: c, label: names.continent(c) }))]} />
              <Select label={t("geo.destinations.supplier")} value={supplier} onChange={(e) => set("supplier", e.target.value || null)} className="w-52"
                options={[{ value: "", label: t("geo.destinations.allSuppliers") }, ...[...sups.values()].map((s) => ({ value: s.id, label: s.name }))]} />
              <p className="pb-2 text-xs text-slate-500">{t("geo.destinations.count", { count: shown.length })} · {t("geo.destinations.today", { date: fmtDay(data.data.on) })}</p>
            </div>
            {show !== "all" && (
              <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-brand/20 bg-brand/5 px-3 py-2 text-sm text-slate-800">
                <span>{t(`geo.destinations.only.${show}`)}</span>
                <button type="button" onClick={() => set("show", null)} className="ml-auto font-medium text-brand-ink hover:underline">{t("geo.destinations.showAll")}</button>
              </div>
            )}

            <ul data-tour="dest-list" className="-mx-4 max-h-[calc(100vh-22rem)] min-h-[20rem] divide-y divide-slate-100 overflow-auto" data-testid="destination-rates">
              {shown.map((r) => (
                <li key={r.iso2} className={cx("flex flex-col gap-2 px-4 py-2.5 md:flex-row md:items-start md:gap-3", !r.active && "bg-slate-50/60")}>
                  <div className="w-full shrink-0 md:w-60">
                    <p className="flex items-center gap-2"><Flag iso2={r.iso2} className="h-3 w-4" /><span className="font-semibold text-slate-900">{r.label}</span><span className="font-mono text-xs text-slate-400">{r.iso2}</span></p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                      <span>{names.continent(r.continent)}{!r.active && <> · <span className="text-slate-400">{t("geo.destinations.notForSale")}</span></>}</span>
                      <span className={cx("inline-flex rounded-full px-2 py-0.5 text-[0.7rem] font-medium",
                        r.suppliers.length > 1 ? "bg-emerald-50 text-emerald-700" : r.suppliers.length ? "bg-slate-100 text-slate-600" : "bg-amber-50 text-amber-700")}>
                        {r.suppliers.length ? t("geo.destinations.suppliersN", { count: r.suppliers.length }) : t("geo.destinations.noSupplier")}
                      </span>
                    </p>
                  </div>
                  <div className="flex min-w-0 flex-1 flex-wrap gap-2">
                    {r.suppliers.length === 0 && <p className="text-sm text-slate-400 md:self-center">{t("geo.destinations.noSupplierHint")}</p>}
                    {r.suppliers.map((s) => {
                      const info = sups.get(s.supplier_id);
                      return <SupplierTag key={s.supplier_id} line={s} name={info?.name ?? s.supplier_id} hue={info?.hue ?? 0} dataOnly={!!info?.data_only}
                        iso2={r.iso2} best={r.best} main={main} dim={!!supplier && s.supplier_id !== supplier} />;
                    })}
                  </div>
                </li>
              ))}
              {shown.length === 0 && <li className="py-10 text-center text-sm text-slate-500">{t("geo.destinations.noMatch")}</li>}
            </ul>
            <p className="mt-3 text-xs text-slate-500">{t("geo.destinations.note")}</p>
          </div>
        </>
      )}
    </>
  );
}

function SupplierTag({ line, name, hue, dataOnly, iso2, best, main, dim }: {
  line: Line; name: string; hue: number; dataOnly: boolean; iso2: string; best: Record<string, number | null>; main: string; dim: boolean;
}) {
  const t = useT();
  return (
    <Link to={`/suppliers/${line.supplier_id}/rates?edit=${iso2}&from=master`} data-testid="supplier-tag"
      className={cx("group w-full rounded-xl sm:w-auto sm:min-w-[15rem] border bg-white p-2 transition hover:border-slate-300 hover:shadow-sm",
        line.priced ? "border-slate-200" : "border-dashed border-slate-300", dim && "opacity-40")}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={cx("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold ring-1", HUES[hue])}>
          <span className={cx("h-1.5 w-1.5 rounded-full", DOTS[hue])} />{name}
        </span>
        {dataOnly && <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[0.65rem] font-medium text-slate-600">{t("geo.destinations.dataOnly")}</span>}
        {line.networks > 0 && <span className="text-[0.65rem] text-slate-500" title={t("geo.destinations.networksHint")}>{t("geo.destinations.networks", { count: line.networks })}</span>}
        {!line.served && <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[0.65rem] font-medium text-amber-700" title={t("geo.destinations.notServedHint")}>{t("geo.destinations.notServed")}</span>}
      </div>
      {line.priced ? (
        <dl className="mt-1.5 grid grid-cols-4 gap-x-3">
          {RATE_FIELDS.map((f) => {
            const v = line[f];
            const cheapest = v != null && line.currency === main && best[f] != null && v === best[f];
            return (
              <div key={f} className="min-w-0">
                <dt className="truncate text-[0.62rem] uppercase tracking-wide text-slate-400">{t(`geo.destinations.rate.${f}`)}</dt>
                <dd className={cx("whitespace-nowrap text-xs tabular-nums", v == null ? "text-slate-300" : cheapest ? "font-semibold text-emerald-700" : "text-slate-800")}
                  title={cheapest ? t("geo.destinations.cheapest") : undefined}>
                  {v == null ? <span aria-label={t("geo.destinations.empty")}>—</span> : fmtRate(v, line.currency ?? main)}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : (
        <p className="mt-1.5 text-xs text-slate-500">{t("geo.destinations.noRate")}</p>
      )}
    </Link>
  );
}
