import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAccountLinks } from "@/modules/network/scope";
import { ChevronRight, CircleAlert, Pencil, RotateCcw, Save, Search, Star, Trash2, Undo2 } from "lucide-react";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useSearchParams } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { ApiError, api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Modal, Spinner, cx } from "@/ui";
import { Flag, useGeoNames } from "@/modules/geo/geo";
import { Segmented } from "./CataloguesPage";
import { CatalogueStatus, KINDS, MarginChip, catKeys, marginOf, money, useCatalogueAccounts, type Kind } from "./catalogues";
import { LiveConfirm } from "./LiveConfirm";

type PlansOut = Schemas["PlansOut"];
type Plan = Schemas["PlanItem"];
export type Change = { price?: number; off?: boolean; delete?: boolean };

export const planKey = (p: Pick<Plan, "catalogue_id" | "bundle_id" | "area">) => `${p.catalogue_id}|${p.bundle_id}|${p.area}`;
/** The shop's order for a country: its own plans, then regions, global and custom groups. */
const KIND_ORDER: Record<string, number> = { single: 0, regional: 1, global: 2, custom: 3 };

export function usePlans(tenantId: string | undefined) {
  return useQuery({
    queryKey: [...catKeys.all, "plans", tenantId ?? ""],
    enabled: !!tenantId,
    queryFn: () => call(api.GET("/api/v1/catalogues/plans", { params: { query: { tenant_id: tenantId! } } })),
  });
}

/** Partners > All plans: one row per country with every plan sold there. Mouse over a country
 *  to see its plans; click it to change a price, switch a plan off or on, or delete it. Also picks
 *  the default supplier where two sell a country. */
export function AllPlansPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const links = useAccountLinks();
  const scope = links.scope;
  const accounts = useCatalogueAccounts();
  const list = accounts.data ?? [];
  const tenantId = scope?.tenantId ?? params.get("tenant") ?? list.find((a) => a.own)?.id ?? list[0]?.id;
  const account = list.find((a) => a.id === tenantId);
  const plans = usePlans(tenantId);

  if (accounts.isPending) return <Spinner />;
  if (accounts.error) return <Alert>{accounts.error.message}</Alert>;
  return (
    <div>
      <PageHeader refresh back={scope ? { to: links.catalogues(scope.tenantId), label: t("partners.tabs.catalogues"), fixed: true } : { to: `/catalogues${tenantId ? `?tenant=${tenantId}` : ""}` }} title={t("catalogues.plans.title")} subtitle={t("catalogues.plans.subtitle")}
        actions={list.length > 1 && !scope ? (
          <select className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm shadow-sm" aria-label={t("catalogues.account")}
            value={tenantId ?? ""} onChange={(e) => setParams({ tenant: e.target.value })}>
            {list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        ) : undefined} />
      {!tenantId ? <Alert>{t("catalogues.noAccounts")}</Alert>
        : plans.isPending ? <Spinner />
        : plans.error ? <Alert>{plans.error.message}</Alert>
        : <Plans key={tenantId} tenantId={tenantId} accountName={account?.name ?? ""} data={plans.data} />}
    </div>
  );
}

function Plans({ tenantId, accountName, data }: { tenantId: string; accountName: string; data: PlansOut }) {
  const t = useT();
  const qc = useQueryClient();
  const names = useGeoNames();
  const country = (iso: string) => names.country({ iso2: iso, name: data.countries[iso] ?? iso });
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<Kind | "">("");
  const [show, setShow] = useState<"all" | "on" | "off">("all");
  const [edits, setEdits] = useState<Record<string, Change>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [peek, setPeek] = useState<{ iso: string; rect: DOMRect } | null>(null);
  const [ask, setAsk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cur = data.currency ?? "";
  const manage = data.can_manage;

  const put = (fresh: PlansOut) => qc.setQueryData([...catKeys.all, "plans", tenantId], fresh);
  const done = (fresh: PlansOut) => {
    put(fresh);
    void qc.invalidateQueries({ queryKey: catKeys.all, predicate: (q) => q.queryKey[1] !== "plans" });
  };
  const items = data.items;
  const byKey = useMemo(() => new Map(items.map((p) => [planKey(p), p])), [items]);
  const changes = Object.entries(edits).filter(([k]) => byKey.has(k));
  const touchesLive = changes.some(([k]) => byKey.get(k)!.status === "active");
  const shared = new Map(data.shared.map((s) => [s.iso2, s]));

  const save = useMutation({
    mutationFn: (live: boolean) => call(api.PATCH("/api/v1/catalogues/plans", {
      params: { query: { tenant_id: tenantId } },
      body: {
        confirm_live: live, confirm_below_cost: live,
        changes: changes.map(([k, c]) => {
          const p = byKey.get(k)!;
          if (c.delete) return { catalogue_id: p.catalogue_id, bundle_id: p.bundle_id, area: p.area, delete: true };
          return { catalogue_id: p.catalogue_id, bundle_id: p.bundle_id, area: p.area, price: c.price ?? null, off: c.off ?? null, delete: false };
        }),
      },
    })),
    onSuccess: (fresh) => { setEdits({}); setAsk(false); setError(null); done(fresh); },
    onError: (e: Error) => {
      const d = e instanceof ApiError && e.status === 409 && Array.isArray(e.detail) ? (e.detail as unknown[]) : [];
      if (d[0] === "confirm_live" || d[0] === "below_cost") { setError(null); setAsk(true); }
      else { setAsk(false); setError(e.message); }
    },
  });
  const setDefault = useMutation({
    mutationFn: (v: { iso2: string; supplier: string | null }) => call(api.PUT("/api/v1/catalogues/defaults/{iso2}", {
      params: { path: { iso2: v.iso2 }, query: { tenant_id: tenantId } }, body: { supplier_id: v.supplier },
    })),
    onSuccess: (fresh) => { setError(null); done(fresh); }, onError: (e: Error) => setError(e.message),
  });

  const edit = (p: Plan, c: Change) => setEdits((all) => {
    const k = planKey(p);
    const next = { ...all[k], ...c };
    if (next.price != null && Math.abs(next.price - (p.price ?? NaN)) < 0.005) delete next.price;
    if (next.off != null && next.off === p.off) delete next.off;
    if (!next.delete) delete next.delete;
    const out = { ...all };
    if (Object.keys(next).length) out[k] = next; else delete out[k];
    return out;
  });
  const now = (p: Plan): Now => {
    const c = edits[planKey(p)];
    return { price: c?.price ?? p.price ?? null, off: c?.off ?? p.off, gone: !!c?.delete, changed: !!c };
  };

  // One row per country: every plan sold there, in the shop's order (default supplier first).
  const q = search.trim().toLowerCase();
  const keep = (p: Plan) => {
    if (kind && p.kind !== kind) return false;
    const v = now(p);
    if (show === "on" && (v.off || v.gone || p.status !== "active")) return false;
    if (show === "off" && !v.off && !v.gone) return false;
    return true;
  };
  const plansIn = (iso: string) => {
    const pick = shared.get(iso)?.default;
    return items.filter((p) => p.countries.includes(iso)).sort((a, b) =>
      (pick ? Number(a.supplier_id !== pick) - Number(b.supplier_id !== pick) : 0)
      || (KIND_ORDER[a.kind] ?? 4) - (KIND_ORDER[b.kind] ?? 4)
      || a.catalogue_name.localeCompare(b.catalogue_name) || (a.price ?? 0) - (b.price ?? 0));
  };
  const countries = Object.keys(data.countries).sort((a, b) => country(a).localeCompare(country(b)));
  const rows = countries.map((iso) => {
    const all = plansIn(iso);
    const plans = all.filter(keep);
    const cats = [...new Map(plans.map((p) => [p.catalogue_id, p.catalogue_name])).values()];
    return { iso, plans, cats };
  }).filter((r) => r.plans.length > 0
    && (!q || [country(r.iso), r.iso, ...r.cats].some((x) => x.toLowerCase().includes(q))));
  const onSale = items.filter((p) => p.on_sale).length;
  const needDefault = data.shared.filter((s) => !s.default).length;

  const label = (p: Plan) => `${p.catalogue_name} · ${p.bundle_name || p.data} · ${t("catalogues.days", { count: p.validity_days })}`;
  const lines = changes.map(([k, c]) => {
    const p = byKey.get(k)!;
    const bundle = label(p);
    const area = areaName(p, country, t);
    if (c.delete) return [t("catalogues.plans.deletedIn", { bundle, area })];
    const out: string[] = [];
    if (c.price != null) out.push(t("catalogues.live.areaPriceChanged", { bundle, area, from: money(p.price, cur), to: money(c.price, cur) }));
    if (c.off != null) out.push(t(c.off ? "catalogues.plans.offIn" : "catalogues.plans.onIn", { bundle, area }));
    return out;
  }).flat();
  const below = changes.filter(([k, c]) => {
    const p = byKey.get(k)!;
    const price = c.price ?? p.price;
    return !c.delete && price != null && p.cost != null && price < p.cost - 1e-9 && !(c.off ?? p.off);
  }).length;
  const saveNow = () => (touchesLive ? setAsk(true) : save.mutate(false));
  const bar = changes.length > 0 && (
    <div className="flex flex-wrap items-center gap-3">
      <span className="text-sm">{t("catalogues.plans.pending", { count: changes.length })}{touchesLive && ` · ${t("catalogues.plans.someLive")}`}</span>
      <Button variant="secondary" onClick={() => setEdits({})}><RotateCcw className="size-4" />{t("catalogues.plans.discard")}</Button>
      <Button busy={save.isPending && !ask} onClick={saveNow}><Save className="size-4" />{t("catalogues.plans.save")}</Button>
    </div>
  );

  return (
    <div className="space-y-5 pb-20">
      {error && !open && <Alert>{error}</Alert>}
      <div data-tour="plans-kpis" className="grid gap-3 sm:grid-cols-4">
        <Kpi label={t("catalogues.plans.kpi.countries")} value={countries.length} />
        <Kpi label={t("catalogues.plans.kpi.plans")} value={items.length} />
        <Kpi label={t("catalogues.plans.kpi.onSale")} value={onSale} />
        <Kpi label={t("catalogues.plans.kpi.shared")} value={data.shared.length} warn={needDefault > 0 ? t("catalogues.plans.needDefault", { count: needDefault }) : undefined} />
      </div>

      {data.shared.length > 0 && (
        <section data-tour="plans-defaults" className="rounded-2xl bg-white p-5 ring-1 ring-slate-200">
          <h2 className="flex items-center gap-2 font-semibold text-slate-900"><Star className="size-4 text-amber-500" />{t("catalogues.plans.defaults.title")}</h2>
          <p className="mt-1 text-sm text-slate-500">{t("catalogues.plans.defaults.hint")}</p>
          <div className="mt-4 divide-y divide-slate-100">
            {data.shared.map((s) => (
              <div key={s.iso2} className="flex flex-wrap items-center gap-3 py-2.5">
                <span className="flex w-48 items-center gap-2 text-sm font-medium text-slate-800"><Flag iso2={s.iso2} className="h-3.5 w-5 rounded-[2px]" />{country(s.iso2)}</span>
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t("catalogues.plans.defaults.for", { country: country(s.iso2) })}>
                  {s.suppliers.map((x) => {
                    const on = s.default === x.id;
                    return (
                      <button key={x.id} type="button" role="radio" aria-checked={on} disabled={!manage || setDefault.isPending}
                        onClick={() => setDefault.mutate({ iso2: s.iso2, supplier: on ? null : x.id })}
                        className={cx("inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm ring-1 transition", on ? "bg-amber-50 font-medium text-amber-900 ring-amber-300" : "bg-white text-slate-700 ring-slate-200 hover:ring-slate-300")}>
                        {on && <Star className="size-3.5 fill-amber-400 text-amber-500" />}
                        {x.name || t("catalogues.untied")}
                        <span className="text-xs text-slate-400">{t("catalogues.plans.plansN", { count: x.plans })}</span>
                      </button>
                    );
                  })}
                </div>
                {!s.default && <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700"><CircleAlert className="size-3.5" />{t("catalogues.plans.defaults.none")}</span>}
              </div>
            ))}
          </div>
        </section>
      )}

      <section data-tour="plans-list" className="rounded-2xl bg-white ring-1 ring-slate-200">
        <div data-tour="plans-filters" className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-4">
          <div className="relative min-w-[14rem] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("catalogues.plans.search")} aria-label={t("catalogues.plans.search")}
              className="w-full rounded-xl border border-slate-200 py-2 pl-9 pr-3 text-sm focus:border-brand focus:outline-none" />
          </div>
          <Segmented size="sm" value={kind} onChange={setKind} options={[["", t("catalogues.filter.anyType")], ...KINDS.map((k) => [k, t(`catalogues.kind.${k}`)] as [Kind, string])]} />
          <Segmented size="sm" value={show} onChange={setShow} options={[["all", t("catalogues.plans.show.all")], ["on", t("catalogues.plans.show.on")], ["off", t("catalogues.plans.show.off")]]} />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead>
              <tr className="border-b border-slate-100 text-left text-[11px] font-medium uppercase tracking-wide text-slate-400">
                <th className="px-4 py-2">{t("catalogues.plans.col.country")}</th>
                <th className="px-3 py-2 text-right">{t("catalogues.plans.col.plans")}</th>
                <th className="px-3 py-2 text-right">{t("catalogues.plans.col.onSale")}</th>
                <th className="px-3 py-2 text-right">{t("catalogues.plans.col.prices")}</th>
                <th className="px-3 py-2">{t("catalogues.plans.col.suppliers")}</th>
                <th className="w-10 px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={6} className="px-4 py-10 text-center text-slate-500">{t("catalogues.noMatch")}</td></tr>}
              {rows.map((r) => {
                const sold = r.plans.filter((p) => { const v = now(p); return p.status === "active" && !v.off && !v.gone && v.price != null && v.price > 0; }).length;
                const prices = r.plans.map((p) => now(p).price).filter((x): x is number => x != null);
                const sups = [...new Map(r.plans.map((p) => [p.supplier_id, p.supplier_name || t("catalogues.untied")])).entries()];
                const pick = shared.get(r.iso)?.default;
                const changed = r.plans.some((p) => edits[planKey(p)]);
                const openIt = () => { setPeek(null); setOpen(r.iso); };
                return (
                  <tr key={r.iso} tabIndex={0} role="button" aria-label={t("catalogues.plans.openCountry", { country: country(r.iso) })}
                    onClick={openIt} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openIt(); } }}
                    onMouseEnter={(e) => setPeek({ iso: r.iso, rect: e.currentTarget.getBoundingClientRect() })}
                    onMouseLeave={() => setPeek(null)}
                    onFocus={(e) => setPeek({ iso: r.iso, rect: e.currentTarget.getBoundingClientRect() })} onBlur={() => setPeek(null)}
                    className={cx("cursor-pointer border-b border-slate-50 last:border-0 hover:bg-slate-50 focus:bg-slate-50 focus:outline-none", changed && "bg-amber-50/60")}>
                    <td className="px-4 py-2.5">
                      <span className="flex items-center gap-2 font-medium text-slate-900"><Flag iso2={r.iso} className="h-3.5 w-5 rounded-[2px]" />{country(r.iso)}</span>
                      <div className="mt-0.5 max-w-[34rem] truncate pl-7 text-xs text-slate-500" title={r.cats.join(" · ")}>{r.cats.join(" · ")}</div>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <span className="inline-flex min-w-8 justify-center rounded-full bg-slate-100 px-2 py-0.5 font-semibold tabular-nums text-slate-800">{r.plans.length}</span>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-600">{sold}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-slate-700">
                      {prices.length ? (Math.min(...prices) === Math.max(...prices) ? money(prices[0]!, cur) : `${money(Math.min(...prices), cur)} – ${money(Math.max(...prices), cur)}`) : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-600">
                      <span className="flex flex-wrap gap-1">
                        {sups.map(([id, n]) => (
                          <span key={id} className={cx("inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 ring-1", pick === id ? "bg-amber-50 text-amber-900 ring-amber-200" : "ring-slate-200")}>
                            {pick === id && <Star className="size-3 fill-amber-400 text-amber-500" />}{n}
                          </span>
                        ))}
                        {sups.length > 1 && !pick && <span className="inline-flex items-center gap-0.5 font-medium text-amber-700"><CircleAlert className="size-3" />{t("catalogues.plans.defaults.none")}</span>}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right text-slate-300"><ChevronRight className="size-4" /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {peek && !open && (() => {
        const r = rows.find((x) => x.iso === peek.iso);
        return r ? <PlansPeek rect={peek.rect} title={country(r.iso)} plans={r.plans.map((p) => ({ p, v: now(p) }))} cur={cur} /> : null;
      })()}

      {open && (
        <Modal title={t("catalogues.plans.countryTitle", { country: country(open) })} onClose={() => setOpen(null)} wide="xl">
          <CountryPlans plans={plansIn(open)} iso={open} cur={cur} manage={manage} now={now} edit={edit}
            pick={shared.get(open)?.default ?? null} country={country} />
          {error && <div className="mt-4"><Alert>{error}</Alert></div>}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
            <p className="text-xs text-slate-500">{t("catalogues.plans.shopOrder", { country: country(open) })}</p>
            {bar || <Button variant="secondary" onClick={() => setOpen(null)}>{t("catalogues.plans.close")}</Button>}
          </div>
        </Modal>
      )}

      {changes.length > 0 && !open && (
        <div className="fixed inset-x-0 bottom-4 z-30 mx-auto w-fit rounded-2xl bg-slate-900 px-4 py-3 text-white shadow-xl">{bar}</div>
      )}
      {ask && (
        <LiveConfirm kind="plans" name={accountName} lines={lines} below={below} busy={save.isPending} error={save.error?.message}
          onConfirm={() => save.mutate(true)} onClose={() => setAsk(false)} />
      )}
    </div>
  );
}

type Now = { price: number | null; off: boolean; gone: boolean; changed: boolean };

const planTitle = (p: Plan) => p.bundle_name || p.data;

export function TypeChip({ p }: { p: Plan }) {
  const t = useT();
  return (
    <span className={cx("inline-flex rounded-full px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide", p.service === "full" ? "bg-violet-50 text-violet-700" : "bg-sky-50 text-sky-700")}>
      {t(p.service === "full" ? "catalogues.plans.type.full" : "catalogues.plans.type.data")}
    </span>
  );
}

/** The plans of a country on mouse over: plan, validity, type and price. */
function PlansPeek({ rect, title, plans, cur }: { rect: DOMRect; title: string; plans: { p: Plan; v: Now }[]; cur: string }) {
  const t = useT();
  const max = 16;
  const below = rect.bottom + 8 + Math.min(plans.length, max) * 34 + 70 < window.innerHeight;
  const style = below ? { top: rect.bottom + 6 } : { bottom: window.innerHeight - rect.top + 6 };
  return createPortal(
    <div role="tooltip" style={{ ...style, left: Math.max(16, Math.min(rect.left + 120, window.innerWidth - 496)) }}
      className="pointer-events-none fixed z-40 w-[480px] rounded-xl bg-white p-3 text-sm shadow-[0_20px_50px_-15px_rgba(15,20,35,0.35)] ring-1 ring-slate-200">
      <p className="mb-1.5 text-xs font-semibold text-slate-500">{title} · {t("catalogues.plans.plansN", { count: plans.length })}</p>
      <table className="w-full">
        <thead>
          <tr className="text-left text-[10px] uppercase tracking-wide text-slate-400">
            <th className="pb-1 font-medium">{t("catalogues.plans.col.plan")}</th>
            <th className="pb-1 font-medium">{t("catalogues.plans.col.validity")}</th>
            <th className="pb-1 font-medium">{t("catalogues.plans.col.type")}</th>
            <th className="pb-1 text-right font-medium">{t("catalogues.plans.col.price")}</th>
          </tr>
        </thead>
        <tbody>
          {plans.slice(0, max).map(({ p, v }) => (
            <tr key={planKey(p)} className={cx("border-t border-slate-50", (v.off || v.gone) && "text-slate-400", v.gone && "line-through")}>
              <td className="py-1 pr-2"><span className="font-medium">{planTitle(p)}</span><span className="ml-1.5 text-xs text-slate-400">{p.catalogue_name}</span></td>
              <td className="py-1 pr-2 whitespace-nowrap">{t("catalogues.days", { count: p.validity_days })}</td>
              <td className="py-1 pr-2"><TypeChip p={p} /></td>
              <td className="py-1 text-right font-semibold tabular-nums">{money(v.price, cur)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {plans.length > max && <p className="mt-1 text-xs text-slate-500">{t("catalogues.plans.peekMore", { count: plans.length - max })}</p>}
    </div>,
    document.body,
  );
}

/** Every plan for one country: change a price, switch a plan off or on, or delete it. */
function CountryPlans({ plans, iso, cur, manage, now, edit, pick, country }: {
  plans: Plan[]; iso: string; cur: string; manage: boolean; now: (p: Plan) => Now; edit: (p: Plan, c: Change) => void;
  pick: string | null; country: (iso: string) => string;
}) {
  const t = useT();
  const links = useAccountLinks();
  const [editing, setEditing] = useState<string | null>(null);
  if (!plans.length) return <p className="py-6 text-center text-sm text-slate-500">{t("catalogues.plans.noneHere")}</p>;
  return (
    <div className="-mx-6 -mt-2 max-h-[62vh] overflow-auto">
      <table className="w-full min-w-[880px] text-sm">
        <thead className="sticky top-0 z-10 bg-white">
          <tr className="border-b border-slate-100 text-left text-[11px] font-medium uppercase tracking-wide text-slate-400">
            <th className="px-6 py-2">{t("catalogues.plans.col.plan")}</th>
            <th className="px-3 py-2">{t("catalogues.plans.col.catalogue")}</th>
            <th className="px-3 py-2 text-right">{t("catalogues.plans.col.cost")}</th>
            <th className="px-3 py-2 text-right">{t("catalogues.plans.col.price")}</th>
            <th className="px-3 py-2 text-right">{t("catalogues.plans.col.margin")}</th>
            <th className="px-3 py-2 text-right">{t("catalogues.plans.col.active")}</th>
            <th className="px-6 py-2 text-right"><span className="sr-only">{t("catalogues.plans.delete")}</span></th>
          </tr>
        </thead>
        <tbody>
          {plans.map((p) => {
            const k = planKey(p);
            const v = now(p);
            const hidden = pick && pick !== p.supplier_id;
            const wide = !(p.countries.length === 1 && p.countries[0] === iso);
            const name = `${planTitle(p)} · ${t("catalogues.days", { count: p.validity_days })}`;
            return (
              <tr key={k} className={cx("border-b border-slate-50 last:border-0", v.changed && "bg-amber-50/60", v.gone && "bg-rose-50/60", (v.off || hidden) && !v.changed && "opacity-60")}>
                <td className={cx("px-6 py-2.5", v.gone && "line-through decoration-rose-400")}>
                  <span className="flex items-center gap-2 whitespace-nowrap font-medium text-slate-800">{planTitle(p)} <TypeChip p={p} /></span>
                  <div className="text-xs text-slate-500">
                    {t("catalogues.days", { count: p.validity_days })}
                    {p.bundle_name && ` · ${p.data}`}
                    {p.service === "full" && ` · ${t("catalogues.live.voiceSms", { minutes: p.voice_minutes ?? 0, sms: p.sms_count ?? 0 })}`}
                  </div>
                </td>
                <td className="px-3 py-2.5">
                  <Link to={links.catalogue(p.catalogue_id)} className="font-medium text-slate-900 hover:underline">{p.catalogue_name}</Link>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                    <CatalogueStatus status={p.status as "draft" | "active" | "inactive"} />
                    <span>{t(`catalogues.kind.${p.kind}`)}{wide && ` · ${areaName(p, country, t)}`}</span>
                    <span>· {p.supplier_name || t("catalogues.untied")}</span>
                    {pick === p.supplier_id && <span className="inline-flex items-center gap-0.5 text-amber-700"><Star className="size-3 fill-amber-400 text-amber-500" />{t("catalogues.plans.default")}</span>}
                    {hidden && <span className="text-slate-400">{t("catalogues.plans.notShown")}</span>}
                  </div>
                  {v.gone && wide && <div className="mt-1 text-xs font-medium text-rose-700">{t("catalogues.plans.deleteWide", { area: areaName(p, country, t), count: p.countries.length })}</div>}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-slate-500">{money(p.cost, cur)}</td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right">
                  {editing === k ? (
                    <PriceInput value={v.price} onDone={(n) => { if (n != null) edit(p, { price: n }); setEditing(null); }} />
                  ) : (
                    <button type="button" disabled={!manage || v.gone} onClick={() => setEditing(k)} aria-label={t("catalogues.plans.editPriceOf", { plan: name })}
                      className="group inline-flex items-center gap-1.5 rounded-lg px-2 py-1 font-semibold tabular-nums text-slate-900 hover:bg-slate-100 disabled:hover:bg-transparent">
                      {money(v.price, cur)}
                      {manage && !v.gone && <Pencil className="size-3 text-slate-300 group-hover:text-slate-500" />}
                    </button>
                  )}
                  {!v.changed && p.fixed && p.area && <div className="text-[11px] text-slate-400">{t("catalogues.areas.typed")}</div>}
                </td>
                <td className="px-3 py-2.5 text-right"><MarginChip m={marginOf(p.cost, v.price)} /></td>
                <td className="px-3 py-2.5 text-right">
                  <Switch on={!v.off} disabled={!manage || v.gone} label={t("catalogues.plans.switch", { plan: `${p.catalogue_name} · ${name}` })}
                    onChange={(on) => edit(p, { off: !on })} />
                </td>
                <td className="px-6 py-2.5 text-right">
                  {v.gone ? (
                    <button type="button" onClick={() => edit(p, { delete: false })} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100">
                      <Undo2 className="size-3.5" />{t("catalogues.plans.undoDelete")}
                    </button>
                  ) : (
                    <button type="button" disabled={!manage} onClick={() => edit(p, { delete: true })} aria-label={t("catalogues.plans.deleteOf", { plan: `${p.catalogue_name} · ${name}` })}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40">
                      <Trash2 className="size-4" />
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function areaName(p: Plan, country: (iso: string) => string, t: ReturnType<typeof useT>) {
  if (p.kind === "single" && p.countries.length === 1) return country(p.countries[0]!);
  return p.area_name || t("catalogues.plans.wholeCatalogue");
}

function Kpi({ label, value, warn }: { label: string; value: number; warn?: string }) {
  return (
    <div className="rounded-2xl bg-white px-4 py-3 ring-1 ring-slate-200">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{value}</p>
      {warn && <p className="mt-0.5 flex items-center gap-1 text-xs font-medium text-amber-700"><CircleAlert className="size-3.5" />{warn}</p>}
    </div>
  );
}

export function PriceInput({ value, onDone }: { value: number | null; onDone: (v: number | null) => void }) {
  const [text, setText] = useState(value != null ? String(value) : "");
  const finish = () => { const n = Number(text); onDone(text.trim() !== "" && Number.isFinite(n) && n >= 0 ? n : null); };
  return (
    <input autoFocus inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} onBlur={finish}
      onKeyDown={(e) => { if (e.key === "Enter") finish(); if (e.key === "Escape") onDone(null); }}
      className="w-24 rounded-lg border border-brand px-2 py-1 text-right text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-brand/20" />
  );
}

export function Switch({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
      className={cx("relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:opacity-50", on ? "bg-emerald-500" : "bg-slate-300")}>
      <span className={cx("inline-block size-4 rounded-full bg-white shadow transition", on ? "translate-x-[18px]" : "translate-x-0.5")} />
    </button>
  );
}
