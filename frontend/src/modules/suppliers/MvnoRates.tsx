import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Pencil, Search, Smartphone } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { TERMS, dataLabel, money, mvnoKeys, termLabel, useMvnoLinks, type Package } from "@/modules/mvno/mvno";
import { PackagePlaces } from "@/modules/mvno/PackagesPage";
import { Alert, Select, Spinner, cx } from "@/ui";

/** A supplier's MVNO rate card: its packages on sale and what they start at a month. */
export type SupplierMvno = { supplier: Schemas["MvnoSupplier"]; packages: Package[]; from: number | null; currency: string | null };

/** The MVNO side of a supplier's rates, on the supplier's own rate card page. */
export const supplierMvnoPath = (id: string) => `/suppliers/${id}/rates?type=local`;

/** Every MVNO supplier's rate card by supplier id; empty for people without access to MVNO costs. */
export function useSupplierMvno() {
  const may = !!useMe().data?.permissions.includes("mvno.packages");
  const q = useQuery({ enabled: may, queryKey: mvnoKeys.packages, queryFn: () => call(api.GET("/api/v1/mvno/packages")) });
  const by = useMemo(() => new Map((q.data?.suppliers ?? []).map((supplier): [string, SupplierMvno] => {
    const packages = (q.data?.packages ?? []).filter((p) => p.supplier_id === supplier.id && p.active);
    const currency = packages[0]?.currency ?? null;
    const monthly = packages.filter((p) => p.currency === currency).flatMap((p) => Object.entries(p.costs).map(([term, cost]) => Number(cost) / Number(term)));
    return [supplier.id, { supplier, packages, currency, from: monthly.length ? Math.min(...monthly) : null }];
  })), [q.data]);
  return { may, by, isPending: may && q.isPending, error: q.error };
}

const strip = "group/mvno flex items-center gap-3 border-t border-slate-200/80 bg-violet-50/60 px-4 py-3 text-left transition hover:bg-violet-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/40";

function Strip({ to, title, detail, figure, note, label, tone }: { to: string; title: React.ReactNode; detail: React.ReactNode; figure?: string; note?: string; label: string; tone?: string }) {
  return (
    <Link to={to} aria-label={label} className={strip} data-testid="mvno-strip">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-violet-100 text-violet-700"><Smartphone className="size-4" /></span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 truncate text-sm font-semibold text-slate-900">{title}</span>
        <span className={cx("line-clamp-2 text-xs", tone ?? "text-slate-500")}>{detail}</span>
      </span>
      {figure && (
        <span className="shrink-0 text-right">
          <span className="font-display block text-xl leading-none tabular-nums text-slate-900">{figure}</span>
          <span className="mt-1 block text-[0.68rem] text-slate-500">{note}</span>
        </span>
      )}
      <ArrowRight className="size-3.5 shrink-0 text-brand-ink opacity-70 transition group-hover/mvno:opacity-100" />
    </Link>
  );
}

/** The MVNO rate card on a supplier's tile: opens the supplier's packages. */
export function SupplierMvnoStrip({ id, name, m }: { id: string; name: string; m: SupplierMvno }) {
  const t = useT();
  const n = m.packages.length;
  return (
    <Strip to={supplierMvnoPath(id)} label={t("suppliers.rateCards.mvno.openFor", { name })}
      title={<>{t("suppliers.rateCards.mvno.title")}{m.supplier.country && <Flag iso2={m.supplier.country} className="h-3 w-4 rounded-[2px]" />}</>}
      detail={n ? <>{t("suppliers.rateCards.mvno.packages", { count: n })}{m.supplier.roaming > 0 && ` · ${t("suppliers.rateCards.mvno.roaming", { count: m.supplier.roaming })}`}</> : t("suppliers.rateCards.mvno.none")}
      tone={n ? undefined : "text-amber-700"} figure={m.from != null ? money(m.from, m.currency) : undefined} note={t("suppliers.rateCards.mvno.from")} />
  );
}

/** The MVNO rate card on a partner's card: opens it inside the partner. */
export function PartnerMvnoStrip({ id, name, m }: { id: string; name: string; m: Schemas["OverviewMvno"] }) {
  const t = useT();
  const links = useMvnoLinks();
  const moved = m.status === "active" && m.drift > 0;
  const state = t(m.status === "active" ? (moved ? "mvno.cards.costsMoved" : "mvno.cards.inUse") : m.status ? "mvno.cards.draft" : "mvno.cards.notSet");
  return (
    <Strip to={links.card(id)} label={t("suppliers.rateCards.mvno.openFor", { name })} title={t("suppliers.rateCards.mvno.title")}
      detail={m.status ? `${state} · ${t("suppliers.rateCards.mvno.packages", { count: m.packages })}` : t("suppliers.rateCards.mvno.notSet")}
      tone={m.status === "active" && !moved ? undefined : "text-amber-700"}
      figure={m.margin != null ? `${m.margin}%` : undefined} note={t("suppliers.rateCards.mvno.margin")} />
  );
}

/** The master's MVNO side: every supplier's packages on sale, by country, with the cost per term. */
export function MvnoMaster() {
  const t = useT();
  const { by, isPending, error } = useSupplierMvno();
  const countries = useCountries();
  const names = useGeoNames();
  const [q, setQ] = useState("");
  const [supplier, setSupplier] = useState("");
  const nameOf = (p: Package) => {
    if (p.region_name) return p.region_name;
    const c = countries.data?.find((x) => x.iso2 === p.countries[0]);
    return c ? names.country(c) : p.countries[0] ?? "";
  };
  const all = [...by.values()].flatMap((m) => m.packages);
  const n = q.trim().toLowerCase();
  const rows = all.map((p) => ({ p, place: nameOf(p) }))
    .filter(({ p, place }) => (!supplier || p.supplier_id === supplier) && (!n || `${place} ${p.countries.join(" ")} ${p.name} ${p.code} ${p.supplier_name}`.toLowerCase().includes(n)))
    .sort((a, b) => a.place.localeCompare(b.place) || a.p.supplier_name.localeCompare(b.p.supplier_name) || a.p.name.localeCompare(b.p.name));
  const terms = TERMS.filter((x) => all.some((p) => p.costs[String(x)] != null));
  if (isPending) return <Spinner />;
  if (error) return <Alert>{error.message}</Alert>;
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4">
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <label className="relative min-w-[14rem] flex-1">
          <span className="sr-only">{t("suppliers.rateCards.mvno.search")}</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("suppliers.rateCards.mvno.search")}
            className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
        </label>
        <Select label={t("suppliers.rateCards.master.supplier")} value={supplier} onChange={(e) => setSupplier(e.target.value)} className="w-56"
          options={[{ value: "", label: t("suppliers.rateCards.master.allSuppliers") }, ...[...by.values()].map((m) => ({ value: m.supplier.id, label: m.supplier.name }))]} />
        <p className="pb-2 text-xs text-slate-500">{t("suppliers.rateCards.mvno.packages", { count: rows.length })}</p>
      </div>
      {all.length === 0 ? <p className="py-12 text-center text-sm text-slate-500">{t("suppliers.rateCards.mvno.empty")}</p> : (
        <div className="-mx-4 max-h-[calc(100vh-22rem)] min-h-[16rem] overflow-auto">
          <table className="w-full text-left text-sm" data-testid="mvno-master">
            <thead className="sticky top-0 z-20 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(226,232,240)]">
              <tr>
                <th className="px-4 py-2">{t("mvno.country")}</th>
                <th className="px-2 py-2">{t("suppliers.rateCards.mvno.package")}</th>
                <th className="px-2 py-2">{t("mvno.supplier")}</th>
                <th className="px-2 py-2 text-right">{t("mvno.data")}</th>
                <th className="px-2 py-2 text-right">{t("mvno.voice")}</th>
                <th className="px-2 py-2 text-right">{t("mvno.sms")}</th>
                {terms.map((x) => <th key={x} className="whitespace-nowrap px-2 py-2 text-right">{termLabel(t, x)}</th>)}
                <th className="px-4 py-2"><span className="sr-only">{t("suppliers.rateCards.open")}</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ p }) => (
                <tr key={p.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50">
                  <td className="whitespace-nowrap px-4 py-2 font-semibold text-slate-900"><PackagePlaces codes={p.countries} region={p.region_name} /></td>
                  <td className="px-2 py-2"><span className="font-medium text-slate-900">{p.name}</span> <span className="font-mono text-[0.7rem] text-slate-500">{p.code}</span></td>
                  <td className="whitespace-nowrap px-2 py-2 text-slate-700">{p.supplier_name}</td>
                  <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{dataLabel(t, p.data_mb, p.data_unlimited)}</td>
                  <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{p.voice_unlimited ? t("mvno.unlimited") : p.voice_minutes ? t("mvno.min", { count: p.voice_minutes }) : "—"}</td>
                  <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{p.sms_unlimited ? t("mvno.unlimited") : p.sms_count || "—"}</td>
                  {terms.map((x) => <td key={x} className="whitespace-nowrap px-2 py-2 text-right font-medium tabular-nums text-slate-900">{money(p.costs[String(x)], p.currency)}</td>)}
                  <td className="whitespace-nowrap px-4 py-2 text-right">
                    <Link to={supplierMvnoPath(p.supplier_id)} aria-label={t("suppliers.rateCards.mvno.openFor", { name: p.supplier_name })}
                      className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 font-medium text-brand-ink hover:bg-slate-100"><Pencil className="size-3.5" />{t("suppliers.rateCards.master.modify")}</Link>
                  </td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={7 + terms.length} className="py-10 text-center text-slate-500">{t("suppliers.rateCards.noMatch")}</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-slate-500">{t("suppliers.rateCards.mvno.note")}</p>
    </div>
  );
}
