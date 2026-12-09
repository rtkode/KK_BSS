import { useQuery } from "@tanstack/react-query";
import { Check, Globe2, Pencil, Search, Split, Users, Eye, UserRound } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Select, Spinner, cx } from "@/ui";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { RATE_FIELDS, fmtDay, fmtRate, rateKeys, today, useRateRights } from "./rates";

type Offer = Schemas["CompareOffer"];
type Show = "all" | "choice" | "single";

/**
 * The rate card master: every country with the rates in force today from every supplier that
 * has a rate card for it, one line per supplier (data, SMS, voice out and in), the cheapest of
 * each rate marked. A new supplier's card shows up here as soon as it is published. Modify on
 * a line opens that supplier's rate change for the country.
 */
export function RateMaster() {
  const t = useT();
  const nav = useNavigate();
  const rights = useRateRights();
  const [params, setParams] = useSearchParams();
  const show = (["choice", "single"].includes(params.get("show") ?? "") ? params.get("show") : "all") as Show;
  const supplier = params.get("supplier") ?? "";
  const set = (k: string, v: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const [q, setQ] = useState("");
  const on = today();
  const data = useQuery({ queryKey: rateKeys.compare(on), queryFn: () => call(api.GET("/api/v1/suppliers/rates/compare", { params: { query: { on } } })) });
  const countries = useCountries();
  const names = useGeoNames();

  const sups = useMemo(() => new Map((data.data?.suppliers ?? []).map((s) => [s.id, s])), [data.data]);
  // The currency most rates are in: the cheapest is only marked among rates in it.
  const main = useMemo(() => {
    const count: Record<string, number> = {};
    for (const c of data.data?.countries ?? []) for (const o of c.offers) count[o.currency] = (count[o.currency] ?? 0) + 1;
    return Object.entries(count).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "USD";
  }, [data.data]);
  const rows = useMemo(() => (data.data?.countries ?? []).map((c) => {
    const country = countries.data?.find((x) => x.iso2 === c.iso2);
    const offers = [...c.offers].sort((a, b) => (sups.get(a.supplier_id)?.name ?? "").localeCompare(sups.get(b.supplier_id)?.name ?? ""));
    const best = Object.fromEntries(RATE_FIELDS.map((f) => {
      const vals = offers.filter((o) => o.currency === main && o[f] != null).map((o) => o[f]!);
      return [f, vals.length ? Math.min(...vals) : null];
    }));
    return { iso2: c.iso2, name: country ? names.country(country) : c.iso2, offers, best };
  }).sort((a, b) => a.name.localeCompare(b.name)), [data.data, countries.data, names, sups, main]);

  const n = q.trim().toLowerCase();
  const shown = rows
    .filter((r) => show === "all" || (show === "choice" ? r.offers.length > 1 : r.offers.length === 1))
    .filter((r) => !supplier || r.offers.some((o) => o.supplier_id === supplier))
    .filter((r) => !n || `${r.name} ${r.iso2}`.toLowerCase().includes(n) || r.offers.some((o) => (sups.get(o.supplier_id)?.name ?? "").toLowerCase().includes(n)));
  const lines = shown.reduce((a, r) => a + r.offers.length, 0);

  const tiles: { key: Show; label: string; value: number; sub: string; icon: typeof Globe2; tone: string }[] = [
    { key: "all", label: t("suppliers.rateCards.master.tiles.countries"), value: rows.length, sub: t("suppliers.rateCards.master.tiles.suppliers", { count: sups.size }), icon: Globe2, tone: "bg-sky-50 text-sky-700" },
    { key: "choice", label: t("suppliers.rateCards.master.tiles.choice"), value: rows.filter((r) => r.offers.length > 1).length, sub: t("suppliers.rateCards.master.tiles.choiceSub"), icon: Users, tone: "bg-emerald-50 text-emerald-700" },
    { key: "single", label: t("suppliers.rateCards.master.tiles.single"), value: rows.filter((r) => r.offers.length === 1).length, sub: t("suppliers.rateCards.master.tiles.singleSub"), icon: UserRound, tone: "bg-amber-50 text-amber-700" },
  ];
  const open = (o: Offer, iso2: string) => nav(`/suppliers/${o.supplier_id}/rates?edit=${iso2}&from=master`);

  if (data.isPending) return <Spinner />;
  if (data.error) return <Alert>{data.error.message}</Alert>;
  return (
    <>
      <div data-tour="master-tiles" className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
        {tiles.map((k) => {
          const active = show === k.key && k.key !== "all";
          return (
            <button key={k.key} type="button" aria-pressed={k.key === "all" ? undefined : active} onClick={() => set("show", k.key === "all" || active ? null : k.key)}
              title={k.key !== "all" && !active ? t("suppliers.rateCards.kpiFilter") : undefined}
              className={cx("flex items-center gap-3 rounded-2xl border bg-white px-4 py-3 text-left transition hover:border-slate-300 hover:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
                active ? "border-brand/40 bg-brand/5 ring-2 ring-brand/30" : "border-slate-200")}>
              <span className={cx("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl", k.tone)}><k.icon className="h-5 w-5" /></span>
              <span className="min-w-0">
                <span className="block text-2xl font-semibold tabular-nums text-slate-900">{k.value}</span>
                <span className="block truncate text-xs font-medium uppercase tracking-wide text-slate-500">{k.label}</span>
                <span className="block truncate text-xs text-slate-500">{k.sub}</span>
              </span>
            </button>
          );
        })}
      </div>

      <div data-tour="master-list" className="rounded-2xl border border-slate-200 bg-white p-4">
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <label className="relative min-w-[14rem] flex-1">
            <span className="sr-only">{t("suppliers.rateCards.master.search")}</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("suppliers.rateCards.master.search")}
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
          </label>
          <Select label={t("suppliers.rateCards.master.supplier")} value={supplier} onChange={(e) => set("supplier", e.target.value || null)} className="w-56"
            options={[{ value: "", label: t("suppliers.rateCards.master.allSuppliers") }, ...[...sups.values()].map((s) => ({ value: s.id, label: s.name }))]} />
          <p className="pb-2 text-xs text-slate-500">{t("suppliers.rateCards.master.count", { countries: shown.length, lines })} · {t("suppliers.rateCards.master.today", { date: fmtDay(on) })}</p>
        </div>
        {show !== "all" && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-brand/20 bg-brand/5 px-3 py-2 text-sm text-slate-800">
            <span>{t(`suppliers.rateCards.master.only.${show}`)}</span>
            <button type="button" onClick={() => set("show", null)} className="ml-auto font-medium text-brand-ink hover:underline">{t("suppliers.rateCards.showAll")}</button>
          </div>
        )}

        {rows.length === 0 ? (
          <p className="py-12 text-center text-sm text-slate-500">{t("suppliers.rateCards.master.empty")}</p>
        ) : (
          <div className="-mx-4 max-h-[calc(100vh-22rem)] min-h-[20rem] overflow-auto">
            <table className="w-full text-left text-sm" data-testid="rate-master">
              <thead className="sticky top-0 z-20 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(226,232,240)]">
                <tr>
                  <th className="px-4 py-2">{t("suppliers.rates.country")}</th>
                  <th className="px-2 py-2">{t("suppliers.rateCards.master.supplier")}</th>
                  {RATE_FIELDS.map((f) => <th key={f} className="px-2 py-2 text-right">{t(`suppliers.rates.field.${f}`)}</th>)}
                  <th className="hidden px-2 py-2 lg:table-cell">{t("suppliers.rates.effective")}</th>
                  <th className="px-4 py-2"><span className="sr-only">{t("suppliers.rateCards.master.modify")}</span></th>
                </tr>
              </thead>
              {shown.map((r) => (
                <tbody key={r.iso2} className="border-b border-slate-200 last:border-0">
                  {r.offers.map((o, i) => {
                    const s = sups.get(o.supplier_id);
                    const dim = !!supplier && o.supplier_id !== supplier;
                    return (
                      <tr key={o.supplier_id} className={cx("group hover:bg-slate-50", i > 0 && "border-t border-dashed border-slate-100", dim && "opacity-50")}>
                        {i === 0 && (
                          <th scope="rowgroup" rowSpan={r.offers.length} className="w-56 bg-white px-4 py-2 align-top font-normal">
                            <span className="flex items-center gap-2"><Flag iso2={r.iso2} className="h-3 w-4" /><span className="font-semibold text-slate-900">{r.name}</span></span>
                            <span className={cx("mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.7rem] font-medium",
                              r.offers.length > 1 ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600")}>
                              {t("suppliers.rateCards.master.suppliersN", { count: r.offers.length })}
                            </span>
                          </th>
                        )}
                        <td className="whitespace-nowrap px-2 py-2">
                          <span className="font-medium text-slate-900">{s?.name ?? o.supplier_id}</span>
                          {o.networks > 0 && (
                            <span className="ml-1.5 inline-flex items-center gap-0.5 text-[0.7rem] text-slate-500" title={t("suppliers.rateCards.master.networksHint")}>
                              <Split className="h-3 w-3" />{t("suppliers.rateCards.networks", { count: o.networks })}
                            </span>
                          )}
                          {o.currency !== main && <span className="ml-1.5 font-mono text-[0.7rem] text-slate-500">{o.currency}</span>}
                        </td>
                        {RATE_FIELDS.map((f) => {
                          const v = o[f];
                          const best = r.offers.length > 1 && v != null && o.currency === main && v === r.best[f];
                          return (
                            <td key={f} className={cx("whitespace-nowrap px-2 py-2 text-right tabular-nums", v == null ? "text-slate-300" : best ? "font-semibold text-emerald-700" : "text-slate-800")}>
                              {best && <Check className="mr-0.5 inline h-3.5 w-3.5" aria-label={t("suppliers.compare.best")} />}{fmtRate(v, o.currency)}
                            </td>
                          );
                        })}
                        <td className="hidden whitespace-nowrap px-2 py-2 text-xs text-slate-500 lg:table-cell">{fmtDay(o.effective_from)}</td>
                        <td className="whitespace-nowrap px-4 py-1.5 text-right">
                          <Button variant="secondary" onClick={() => open(o, r.iso2)} aria-label={t(rights.manage ? "suppliers.rateCards.master.modifyFor" : "suppliers.rateCards.master.viewFor", { supplier: s?.name ?? "", country: r.name })}>
                            {rights.manage ? <Pencil className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />} {t(rights.manage ? "suppliers.rateCards.master.modify" : "suppliers.rateCards.master.view")}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              ))}
              {shown.length === 0 && <tbody><tr><td colSpan={RATE_FIELDS.length + 4} className="py-10 text-center text-slate-500">{t("suppliers.rateCards.noMatch")}</td></tr></tbody>}
            </table>
          </div>
        )}
        <p className="mt-3 text-xs text-slate-500">{t("suppliers.rateCards.master.note")}</p>
      </div>
    </>
  );
}
