import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CircleAlert, Pencil, RotateCcw, Save, Search, Star } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { ApiError, api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Spinner, cx } from "@/ui";
import { Flag, useGeoNames } from "@/modules/geo/geo";
import { Segmented } from "./CataloguesPage";
import { CatalogueStatus, KINDS, MarginChip, catKeys, marginOf, money, useCatalogueAccounts, type Kind } from "./catalogues";
import { LiveConfirm } from "./LiveConfirm";

type PlansOut = Schemas["PlansOut"];
type Plan = Schemas["PlanItem"];
type Change = { price?: number; off?: boolean };

const planKey = (p: Pick<Plan, "catalogue_id" | "bundle_id" | "area">) => `${p.catalogue_id}|${p.bundle_id}|${p.area}`;
/** The shop's order for a country: its own plans, then regions, global and custom groups. */
const KIND_ORDER: Record<string, number> = { single: 0, regional: 1, global: 2, custom: 3 };

function usePlans(tenantId: string | undefined) {
  return useQuery({
    queryKey: [...catKeys.all, "plans", tenantId ?? ""],
    enabled: !!tenantId,
    queryFn: () => call(api.GET("/api/v1/catalogues/plans", { params: { query: { tenant_id: tenantId! } } })),
  });
}

/** Partners > All plans: every plan of every catalogue of an account on one page, to change a
 *  price, switch a plan off or on, and pick the default supplier where two sell a country. */
export function AllPlansPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const accounts = useCatalogueAccounts();
  const list = accounts.data ?? [];
  const tenantId = params.get("tenant") ?? list.find((a) => a.own)?.id ?? list[0]?.id;
  const account = list.find((a) => a.id === tenantId);
  const plans = usePlans(tenantId);

  if (accounts.isPending) return <Spinner />;
  if (accounts.error) return <Alert>{accounts.error.message}</Alert>;
  return (
    <div>
      <Link to={`/catalogues${tenantId ? `?tenant=${tenantId}` : ""}`} className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="size-4" />{t("catalogues.plans.back")}
      </Link>
      <PageHeader title={t("catalogues.plans.title")} subtitle={t("catalogues.plans.subtitle")}
        actions={list.length > 1 ? (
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
  const [where, setWhere] = useState("");
  const [edits, setEdits] = useState<Record<string, Change>>({});
  const [editing, setEditing] = useState<string | null>(null);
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
          return { catalogue_id: p.catalogue_id, bundle_id: p.bundle_id, area: p.area, price: c.price ?? null, off: c.off ?? null };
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
    const out = { ...all };
    if (Object.keys(next).length) out[k] = next; else delete out[k];
    return out;
  });
  const now = (p: Plan) => {
    const c = edits[planKey(p)];
    return { price: c?.price ?? p.price ?? null, off: c?.off ?? p.off, changed: !!c };
  };

  // Filters; picking a country shows its plans in the shop's order, default supplier first.
  const q = search.trim().toLowerCase();
  const rows = items.filter((p) => {
    if (kind && p.kind !== kind) return false;
    const off = now(p).off;
    if (show === "on" && (off || p.status !== "active")) return false;
    if (show === "off" && !off) return false;
    if (where && !p.countries.includes(where)) return false;
    if (!q) return true;
    return [p.catalogue_name, p.bundle_name ?? "", p.data, p.area_name ?? "", p.supplier_name ?? "", ...p.countries.map(country)]
      .some((s) => s.toLowerCase().includes(q));
  });
  if (where) {
    const pick = shared.get(where)?.default;
    rows.sort((a, b) => (pick ? Number(a.supplier_id !== pick) - Number(b.supplier_id !== pick) : 0)
      || (KIND_ORDER[a.kind] ?? 4) - (KIND_ORDER[b.kind] ?? 4) || (a.price ?? 0) - (b.price ?? 0));
  }
  const countries = Object.keys(data.countries).sort((a, b) => country(a).localeCompare(country(b)));
  const onSale = items.filter((p) => p.on_sale).length;
  const needDefault = data.shared.filter((s) => !s.default).length;

  const lines = changes.map(([k, c]) => {
    const p = byKey.get(k)!;
    const bundle = `${p.catalogue_name} · ${p.bundle_name || p.data} · ${t("catalogues.days", { count: p.validity_days })}`;
    const area = areaName(p, country, t);
    const out: string[] = [];
    if (c.price != null) out.push(t("catalogues.live.areaPriceChanged", { bundle, area, from: money(p.price, cur), to: money(c.price, cur) }));
    if (c.off != null) out.push(t(c.off ? "catalogues.plans.offIn" : "catalogues.plans.onIn", { bundle, area }));
    return out;
  }).flat();
  const below = changes.filter(([k, c]) => {
    const p = byKey.get(k)!;
    const price = c.price ?? p.price;
    return price != null && p.cost != null && price < p.cost - 1e-9 && !(c.off ?? p.off);
  }).length;

  return (
    <div className="space-y-5 pb-20">
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-3 sm:grid-cols-3">
        <Kpi label={t("catalogues.plans.kpi.plans")} value={items.length} />
        <Kpi label={t("catalogues.plans.kpi.onSale")} value={onSale} />
        <Kpi label={t("catalogues.plans.kpi.shared")} value={data.shared.length} warn={needDefault > 0 ? t("catalogues.plans.needDefault", { count: needDefault }) : undefined} />
      </div>

      {data.shared.length > 0 && (
        <section className="rounded-2xl bg-white p-5 ring-1 ring-slate-200">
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

      <section className="rounded-2xl bg-white ring-1 ring-slate-200">
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-4">
          <div className="relative min-w-[14rem] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("catalogues.plans.search")} aria-label={t("catalogues.plans.search")}
              className="w-full rounded-xl border border-slate-200 py-2 pl-9 pr-3 text-sm focus:border-brand focus:outline-none" />
          </div>
          <select value={where} onChange={(e) => setWhere(e.target.value)} aria-label={t("catalogues.plans.inCountry")}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm">
            <option value="">{t("catalogues.plans.anyCountry")}</option>
            {countries.map((i) => <option key={i} value={i}>{country(i)}</option>)}
          </select>
          <Segmented size="sm" value={kind} onChange={setKind} options={[["", t("catalogues.filter.anyType")], ...KINDS.map((k) => [k, t(`catalogues.kind.${k}`)] as [Kind, string])]} />
          <Segmented size="sm" value={show} onChange={setShow} options={[["all", t("catalogues.plans.show.all")], ["on", t("catalogues.plans.show.on")], ["off", t("catalogues.plans.show.off")]]} />
        </div>
        {where && <p className="border-b border-slate-100 bg-slate-50 px-4 py-2 text-xs text-slate-500">{t("catalogues.plans.shopOrder", { country: country(where) })}</p>}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[960px] text-sm">
            <thead>
              <tr className="border-b border-slate-100 text-left text-[11px] font-medium uppercase tracking-wide text-slate-400">
                <th className="px-4 py-2">{t("catalogues.plans.col.catalogue")}</th>
                <th className="px-3 py-2">{t("catalogues.plans.col.plan")}</th>
                <th className="px-3 py-2">{t("catalogues.plans.col.soldIn")}</th>
                <th className="px-3 py-2 text-right">{t("catalogues.plans.col.cost")}</th>
                <th className="px-3 py-2 text-right">{t("catalogues.plans.col.price")}</th>
                <th className="px-3 py-2 text-right">{t("catalogues.plans.col.margin")}</th>
                <th className="px-4 py-2 text-right">{t("catalogues.plans.col.onSale")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={7} className="px-4 py-10 text-center text-slate-500">{t("catalogues.noMatch")}</td></tr>}
              {rows.map((p) => {
                const k = planKey(p);
                const v = now(p);
                const hidden = where && shared.get(where)?.default && shared.get(where)!.default !== p.supplier_id;
                return (
                  <tr key={k} className={cx("border-b border-slate-50 last:border-0", v.changed && "bg-amber-50/60", (v.off || hidden) && !v.changed && "opacity-60")}>
                    <td className="px-4 py-2.5">
                      <Link to={`/catalogues/${p.catalogue_id}`} className="font-medium text-slate-900 hover:underline">{p.catalogue_name}</Link>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                        <CatalogueStatus status={p.status as "draft" | "active" | "inactive"} />
                        <span>{t(`catalogues.kind.${p.kind}`)}</span>
                        <span>· {p.supplier_name || t("catalogues.untied")}</span>
                        {where && shared.get(where)?.default === p.supplier_id && <span className="inline-flex items-center gap-0.5 text-amber-700"><Star className="size-3 fill-amber-400 text-amber-500" />{t("catalogues.plans.default")}</span>}
                        {hidden && <span className="text-slate-400">{t("catalogues.plans.notShown")}</span>}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="whitespace-nowrap font-medium text-slate-800">{p.bundle_name || `${p.data} · ${t("catalogues.days", { count: p.validity_days })}`}</span>
                      <div className="text-xs text-slate-500">
                        {p.bundle_name && `${p.data} · ${t("catalogues.days", { count: p.validity_days })}`}
                        {p.service === "full" && ` · ${t("catalogues.live.voiceSms", { minutes: p.voice_minutes ?? 0, sms: p.sms_count ?? 0 })}`}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="flex items-center gap-1.5">
                        {p.countries.length === 1 && <Flag iso2={p.countries[0]!} className="h-3 w-4 rounded-[2px]" />}
                        <span className="text-slate-800">{areaName(p, country, t)}</span>
                      </span>
                      {p.countries.length > 1 && <div className="text-xs text-slate-500" title={p.countries.map(country).join(", ")}>{t("catalogues.countries", { count: p.countries.length })}</div>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-slate-500">{money(p.cost, cur)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right">
                      {editing === k ? (
                        <PriceInput value={v.price} onDone={(n) => { if (n != null) edit(p, { price: n }); setEditing(null); }} />
                      ) : (
                        <button type="button" disabled={!manage} onClick={() => setEditing(k)} aria-label={t("catalogues.plans.editPrice")}
                          className="group inline-flex items-center gap-1.5 rounded-lg px-2 py-1 font-semibold tabular-nums text-slate-900 hover:bg-slate-100 disabled:hover:bg-transparent">
                          {money(v.price, cur)}
                          {manage && <Pencil className="size-3 text-slate-300 group-hover:text-slate-500" />}
                        </button>
                      )}
                      {!v.changed && p.fixed && p.area && <div className="text-[11px] text-slate-400">{t("catalogues.areas.typed")}</div>}
                    </td>
                    <td className="px-3 py-2.5 text-right"><MarginChip m={marginOf(p.cost, v.price)} /></td>
                    <td className="px-4 py-2.5 text-right">
                      <Switch on={!v.off} disabled={!manage} label={t("catalogues.plans.switch", { plan: `${p.catalogue_name} · ${p.bundle_name || p.data} · ${areaName(p, country, t)}` })}
                        onChange={(on) => edit(p, { off: !on })} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {changes.length > 0 && (
        <div className="fixed inset-x-0 bottom-4 z-30 mx-auto flex w-fit items-center gap-3 rounded-2xl bg-slate-900 px-4 py-3 text-sm text-white shadow-xl">
          <span>{t("catalogues.plans.pending", { count: changes.length })}{touchesLive && ` · ${t("catalogues.plans.someLive")}`}</span>
          <Button variant="secondary" onClick={() => setEdits({})}><RotateCcw className="size-4" />{t("catalogues.plans.discard")}</Button>
          <Button busy={save.isPending && !ask} onClick={() => (touchesLive ? setAsk(true) : save.mutate(false))}><Save className="size-4" />{t("catalogues.plans.save")}</Button>
        </div>
      )}
      {ask && (
        <LiveConfirm kind="plans" name={accountName} lines={lines} below={below} busy={save.isPending} error={save.error?.message}
          onConfirm={() => save.mutate(true)} onClose={() => setAsk(false)} />
      )}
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

function PriceInput({ value, onDone }: { value: number | null; onDone: (v: number | null) => void }) {
  const [text, setText] = useState(value != null ? String(value) : "");
  const finish = () => { const n = Number(text); onDone(text.trim() !== "" && Number.isFinite(n) && n >= 0 ? n : null); };
  return (
    <input autoFocus inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} onBlur={finish}
      onKeyDown={(e) => { if (e.key === "Enter") finish(); if (e.key === "Escape") onDone(null); }}
      className="w-24 rounded-lg border border-brand px-2 py-1 text-right text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-brand/20" />
  );
}

function Switch({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
      className={cx("relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:opacity-50", on ? "bg-emerald-500" : "bg-slate-300")}>
      <span className={cx("inline-block size-4 rounded-full bg-white shadow transition", on ? "translate-x-[18px]" : "translate-x-0.5")} />
    </button>
  );
}
