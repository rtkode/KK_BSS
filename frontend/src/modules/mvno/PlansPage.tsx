import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Bell, CircleAlert, Plus, Star, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { StatePill } from "@/app/CardState";
import { useCan } from "@/app/access";
import { useT } from "@/i18n";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { Alert, Badge, Button, Card, Check, Field, Modal, Spinner, cx } from "@/ui";
import { Allowance, DriftNote, FirmConfirm, MarginInput, ROAMING, decimals, money, mvnoKeys, priceWith, termLabel, useMvnoChanged, useOverview, usePlans, type Margin, type OfferPackage, type PlansOut } from "./mvno";
import { PackagePlaces } from "./PackagesPage";

/** /mvno/plans: an account's own MVNO plans, with its margin, as its shop sells them. */
export function MvnoPlansPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const tenant = params.get("tenant") ?? "";
  const q = usePlans(tenant);
  const over = useOverview();
  const accounts = over.data?.accounts ?? [];
  return (
    <div>
      <PageHeader title={t("mvno.plans.title")} subtitle={q.data ? t("mvno.plans.subtitle", { name: q.data.name }) : undefined}
        actions={accounts.length > 1 ? (
          <select aria-label={t("mvno.account.label")} value={tenant || over.data?.tenant_id} onChange={(e) => setParams(e.target.value === over.data?.tenant_id ? {} : { tenant: e.target.value })}
            className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium outline-none focus:border-brand">
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>) : undefined} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : <Editor key={`${tenant}:${q.dataUpdatedAt}`} tenant={tenant} d={q.data} />}
    </div>
  );
}

type Price = { on: boolean; type: Margin; value: string };
type Plan = { key: string; id: string | null; package_id: string; name: string; tagline: string; popular: boolean; active: boolean; prices: Record<string, Price>; subscribers: number; on_sale: boolean };

function Editor({ tenant, d }: { tenant: string; d: PlansOut }) {
  const t = useT();
  const changed = useMvnoChanged();
  const can = useCan("mvno.plans");
  const [f, setF] = useState({ title: d.title ?? "", intro: d.intro ?? "", roaming_margin: String(d.roaming_margin), show_roaming: d.show_roaming, allow_esim: d.allow_esim, allow_psim: d.allow_psim, allow_port_in: d.allow_port_in, currency: d.currency ?? "USD" });
  const [plans, setPlans] = useState<Plan[]>(() => d.plans.map((p) => ({
    key: p.id, id: p.id, package_id: p.package_id, name: p.name, tagline: p.tagline ?? "", popular: p.popular, active: p.active, subscribers: p.subscribers, on_sale: p.on_sale,
    prices: Object.fromEntries(Object.entries(p.prices).map(([k, x]) => [k, { on: true, type: x.type as Margin, value: String(Number(x.value)) }])),
  })));
  const [adding, setAdding] = useState(false);
  const [rules, setRules] = useState(false);
  const [firm, setFirm] = useState<"live" | "off" | "refresh" | null>(null);
  const packs = new Map(d.packages.map((p) => [p.id, p]));
  const set = (x: Partial<typeof f>) => setF((o) => ({ ...o, ...x }));
  const patch = (key: string, x: Partial<Plan>) => setPlans((o) => o.map((p) => (p.key === key ? { ...p, ...x } : p)));
  const move = (i: number, by: number) => setPlans((o) => { const n = [...o]; const [p] = n.splice(i, 1); n.splice(i + by, 0, p!); return n; });
  const save = useMutation({
    mutationFn: (status: "draft" | "live" | "off") => call(api.PUT("/api/v1/mvno/plans", {
      params: { query: { tenant_id: tenant || undefined } },
      body: {
        ...f, status, confirm_live: status === "live" || d.status === "live", roaming_margin: Number(f.roaming_margin) || 0, title: f.title.trim() || null, intro: f.intro.trim() || null, currency: d.currency_fixed ? null : f.currency,
        plans: plans.map((p) => ({ id: p.id, package_id: p.package_id, name: p.name, tagline: p.tagline.trim() || null, popular: p.popular, active: p.active,
          prices: Object.fromEntries(Object.entries(p.prices).filter(([, x]) => x.on).map(([k, x]) => [k, { type: x.type, value: x.value }])) })),
      },
    })),
    onSuccess: () => { setFirm(null); changed(); },
  });
  const refresh = useMutation({
    mutationFn: () => call(api.POST("/api/v1/mvno/plans/refresh", { params: { query: { tenant_id: tenant || undefined } }, body: { confirm_live: true } })),
    onSuccess: () => { setFirm(null); changed(); },
  });
  const err = save.error ?? refresh.error;
  const live = d.status === "live";
  const link: Record<string, string> = tenant
    ? { rate_card: `/mvno/rate-cards/${tenant}`, storefront: `/network/${tenant}?tab=storefront`, payments: `/network/${tenant}?tab=payments`, accounts: `/network/${tenant}?tab=access`, sims: "/mvno/sims" }
    : { rate_card: "/mvno", storefront: "/storefronts", payments: "/payments", accounts: "/customers", sims: "/mvno/sims" };
  const missing = Object.entries(d.needs).filter(([, ok]) => !ok).map(([k]) => k);
  if (!d.packages.length && !d.plans.length) {
    return <Card><p className="text-center text-sm text-slate-600">{t(d.currency_fixed ? "mvno.plans.noCard" : "mvno.plans.noPackages")}{!d.currency_fixed && <> <Link className="font-medium text-brand" to="/mvno/packages">{t("mvno.packages.title")}</Link></>}</p></Card>;
  }
  return (
    <div className="space-y-5">
      <div data-tour="mvno-plan-state" className={cx("flex flex-wrap items-center gap-3 rounded-2xl bg-white px-4 py-3 ring-1", live ? "ring-emerald-300" : "ring-slate-200/80")}>
        <StatePill state={live ? "live" : d.saved ? "part" : "off"}>{t(`mvno.plans.state.${d.saved ? d.status : "new"}`)}</StatePill>
        <span className="min-w-0 flex-1 text-sm text-slate-600">{t("mvno.plans.onSaleCount", { count: d.plans.filter((p) => p.on_sale).length })}</span>
        <Button variant="secondary" onClick={() => setRules(true)}><Bell className="size-4" />{t("mvno.rules.title")}</Button>
      </div>
      {missing.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <CircleAlert className="size-5 text-amber-600" /><span className="font-medium">{t("mvno.plans.missing")}</span>
          {missing.map((k) => <Link key={k} to={link[k] ?? "/mvno"} className="rounded-full bg-white px-3 py-1 font-medium ring-1 ring-amber-300 hover:ring-amber-500">{t(`mvno.plans.need.${k}`)}</Link>)}
        </div>
      )}
      <DriftNote rows={d.drift} currency={d.currency} canEdit={can} busy={refresh.isPending} onRefresh={() => setFirm("refresh")} />
      {err && !firm && <Alert>{err.message}</Alert>}

      <div data-tour="mvno-plan-list" className="grid gap-3 xl:grid-cols-2">
        {plans.map((p, i) => {
          const pack = packs.get(p.package_id);
          return (
            <article key={p.key} className={cx("rounded-2xl bg-white p-4 ring-1", p.active ? "ring-slate-200/80" : "border border-dashed border-slate-300 ring-transparent")}>
              <div className="flex items-start gap-2">
                <div className="grid flex-1 gap-3 sm:grid-cols-2">
                  <Field label={t("mvno.plans.name")} name={`name_${i}`} maxLength={80} disabled={!can} value={p.name} onChange={(e) => patch(p.key, { name: e.target.value })} />
                  <Field label={t("mvno.plans.tagline")} name={`tagline_${i}`} maxLength={160} disabled={!can} value={p.tagline} placeholder={t("mvno.plans.taglineHint")} onChange={(e) => patch(p.key, { tagline: e.target.value })} />
                </div>
                {can && <div className="flex flex-col gap-1 text-slate-400">
                  <button type="button" aria-label={t("mvno.up")} disabled={!i} onClick={() => move(i, -1)} className="hover:text-slate-800 disabled:opacity-30"><ArrowUp className="size-4" /></button>
                  <button type="button" aria-label={t("mvno.down")} disabled={i === plans.length - 1} onClick={() => move(i, 1)} className="hover:text-slate-800 disabled:opacity-30"><ArrowDown className="size-4" /></button>
                </div>}
              </div>
              {pack ? <>
                <p className="mt-3 text-xs text-slate-500"><PackagePlaces codes={pack.countries} region={pack.region_name} /> · {pack.name}</p>
                <Allowance x={pack} className="mt-2" />
                <Prices pack={pack} currency={f.currency} prices={p.prices} disabled={!can} onChange={(prices) => patch(p.key, { prices })} />
              </> : <div className="mt-3"><Alert>{t("mvno.plans.packGone")}</Alert></div>}
              <div className="mt-3 flex flex-wrap items-center gap-4 border-t border-slate-100 pt-3 text-sm">
                <Check label={t("mvno.plans.sell")} checked={p.active} disabled={!can} onChange={(v) => patch(p.key, { active: v })} />
                <Check label={<span className="inline-flex items-center gap-1"><Star className="size-3.5 text-amber-500" />{t("mvno.plans.popular")}</span>} checked={p.popular} disabled={!can} onChange={(v) => setPlans((o) => o.map((x) => ({ ...x, popular: x.key === p.key ? v : v ? false : x.popular })))} />
                <span className="flex-1" />
                {p.subscribers > 0 ? <Badge tone="blue">{t("mvno.activeNumbers", { count: p.subscribers })}</Badge>
                  : can && <button type="button" aria-label={t("common.remove")} onClick={() => setPlans((o) => o.filter((x) => x.key !== p.key))} className="text-slate-400 hover:text-red-600"><Trash2 className="size-4" /></button>}
              </div>
            </article>
          );
        })}
        {can && d.packages.length > 0 && (
          <button type="button" onClick={() => setAdding(true)} className="flex min-h-40 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-slate-300 text-sm font-medium text-slate-600 hover:border-brand hover:text-brand"><Plus className="size-6" />{t("mvno.plans.add")}</button>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={t("mvno.plans.shop")}>
          <div className="space-y-4">
            <Field label={t("mvno.plans.shopTitle")} name="title" maxLength={120} disabled={!can} value={f.title} placeholder={t("mvno.plans.shopTitleHint")} onChange={(e) => set({ title: e.target.value })} />
            <Field label={t("mvno.plans.intro")} name="intro" maxLength={400} disabled={!can} value={f.intro} onChange={(e) => set({ intro: e.target.value })} />
            {!d.currency_fixed && <Field className="w-28" label={t("mvno.currency")} name="currency" maxLength={3} value={f.currency} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />}
            <Check label={t("mvno.plans.esim")} hint={t("mvno.plans.free", { count: d.free_sims.esim ?? 0 })} disabled={!can} checked={f.allow_esim} onChange={(v) => set({ allow_esim: v })} />
            <Check label={t("mvno.plans.psim")} hint={t("mvno.plans.psimHint", { count: d.free_sims.psim ?? 0 })} disabled={!can} checked={f.allow_psim} onChange={(v) => set({ allow_psim: v })} />
            <Check label={t("mvno.plans.portIn")} hint={t("mvno.plans.portInHint")} disabled={!can} checked={f.allow_port_in} onChange={(v) => set({ allow_port_in: v })} />
          </div>
        </Card>
        <Card title={t("mvno.plans.roaming")}>
          <div data-tour="mvno-plan-roaming" className="space-y-4">
            <Check label={t("mvno.plans.showRoaming")} hint={t("mvno.plans.showRoamingHint")} disabled={!can} checked={f.show_roaming} onChange={(v) => set({ show_roaming: v })} />
            <Field className="w-40" label={t("mvno.plans.roamingMargin")} name="roaming_margin" inputMode="decimal" disabled={!can} value={f.roaming_margin} onChange={(e) => set({ roaming_margin: decimals(e.target.value) })} trailing={<span className="pr-2 text-sm text-slate-400">%</span>} />
            <RoamingTable d={d} margin={Number(f.roaming_margin) || 0} currency={f.currency} />
          </div>
        </Card>
      </div>

      {can && (
        <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-end gap-2 rounded-2xl bg-white/95 p-3 shadow-lg ring-1 ring-slate-200 backdrop-blur">
          {live ? <Button variant="danger" onClick={() => { save.reset(); setFirm("off"); }}>{t("mvno.plans.takeOff")}</Button>
            : <Button variant="secondary" busy={save.isPending && !firm} onClick={() => save.mutate("draft")}>{t("mvno.saveDraft")}</Button>}
          <Button disabled={!plans.length} onClick={() => { save.reset(); setFirm("live"); }}>{t(live ? "mvno.plans.saveLive" : "mvno.plans.goLive")}</Button>
        </div>
      )}
      {adding && <AddDialog packages={d.packages} taken={new Set(plans.map((p) => p.package_id))} onClose={() => setAdding(false)} onPick={(p) => {
        setPlans((o) => [...o, { key: `new-${p.id}-${o.length}`, id: null, package_id: p.id, name: p.name, tagline: "", popular: false, active: true, subscribers: 0, on_sale: false,
          prices: Object.fromEntries(p.terms.map((x) => [String(x.term), { on: true, type: "percent" as Margin, value: "30" }])) }]);
        setAdding(false);
      }} />}
      {rules && <RulesDialog tenant={tenant} can={can} onClose={() => setRules(false)} />}
      {firm && <FirmConfirm danger={firm === "off"} title={t(`mvno.plans.confirm.${firm}`)} intro={t(`mvno.plans.confirm.${firm}Intro`, { name: d.name })} name={d.name} go={t(`mvno.plans.confirm.${firm}`)} busy={save.isPending || refresh.isPending} error={err?.message}
        lines={firm === "live" ? plans.filter((p) => p.active).flatMap((p) => (packs.get(p.package_id)?.terms ?? []).filter((x) => p.prices[x.term]?.on).map((x) => `${p.name}, ${termLabel(t, x.term)}: ${money(priceWith(x.cost, p.prices[x.term]!.type, p.prices[x.term]!.value), f.currency)}`)) : undefined}
        onConfirm={() => (firm === "refresh" ? refresh.mutate() : save.mutate(firm))} onClose={() => setFirm(null)} />}
    </div>
  );
}

function Prices({ pack, currency, prices, disabled, onChange }: { pack: OfferPackage; currency: string; prices: Record<string, Price>; disabled: boolean; onChange: (p: Record<string, Price>) => void }) {
  const t = useT();
  return (
    <table className="mt-3 w-full text-sm">
      <thead className="text-left text-xs text-slate-500"><tr><th className="py-1 font-medium">{t("mvno.termHead")}</th><th className="py-1 font-medium">{t("mvno.cost")}</th><th className="py-1 font-medium">{t("mvno.marginHead")}</th><th className="py-1 text-right font-medium">{t("mvno.customerPays")}</th><th className="py-1 text-right font-medium">{t("mvno.profitHead")}</th></tr></thead>
      <tbody>
        {pack.terms.map((x) => {
          const l = prices[x.term] ?? { on: false, type: "percent" as Margin, value: "30" };
          const price = priceWith(x.cost, l.type, l.value);
          const put = (v: Partial<Price>) => onChange({ ...prices, [x.term]: { ...l, ...v } });
          const profit = price == null ? null : price - Number(x.cost);
          return (
            <tr key={x.term} className="border-t border-slate-100">
              <td className="py-2 pr-2"><Check label={termLabel(t, x.term)} checked={l.on} disabled={disabled} onChange={(v) => put({ on: v })} /></td>
              <td className="py-2 pr-2 tabular-nums text-slate-500">{money(x.cost, currency)}</td>
              <td className="py-2 pr-2"><MarginInput label={`${pack.name} ${termLabel(t, x.term)}`} disabled={disabled || !l.on} type={l.type} value={l.value} currency={currency} onType={(v) => put({ type: v })} onValue={(v) => put({ value: v })} /></td>
              <td className={cx("py-2 text-right font-semibold tabular-nums", l.on ? "text-slate-900" : "text-slate-300")}>{l.on ? money(price, currency) : "—"}</td>
              <td className={cx("py-2 pl-2 text-right tabular-nums", !l.on ? "text-slate-300" : profit != null && profit < 0 ? "text-red-600" : "text-emerald-700")}>{l.on ? money(profit, currency) : "—"}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function RoamingTable({ d, margin, currency }: { d: PlansOut; margin: number; currency: string }) {
  const t = useT();
  const names = useGeoNames();
  const countries = useCountries();
  const [all, setAll] = useState(false);
  const byIso = new Map((countries.data ?? []).map((c) => [c.iso2, c]));
  if (!d.roaming.length) return <p className="text-sm text-slate-500">{t("mvno.plans.noRoaming")}</p>;
  const rows = all ? d.roaming : d.roaming.slice(0, 5);
  return (
    <div>
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-slate-500"><tr><th className="py-1 font-medium">{t("mvno.country")}</th>{ROAMING.map((k) => <th key={k} className="py-1 text-right font-medium">{t(`mvno.roaming.${k}`)}</th>)}</tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.country_iso2} className="border-t border-slate-100"><td className="py-1.5"><span className="flex items-center gap-2"><Flag iso2={r.country_iso2} className="h-3 w-4 rounded-[2px]" />{byIso.get(r.country_iso2) ? names.country(byIso.get(r.country_iso2)!) : r.country_iso2}</span></td>
            {ROAMING.map((k) => <td key={k} className="py-1.5 text-right tabular-nums">{r[k] == null ? "—" : money(r[k]! * (1 + margin / 100), currency, 4)}</td>)}</tr>
        ))}</tbody>
      </table>
      {d.roaming.length > 5 && <button type="button" onClick={() => setAll(!all)} className="mt-2 text-sm font-medium text-brand">{t(all ? "mvno.hideDetails" : "mvno.plans.allCountries", { count: d.roaming.length })}</button>}
    </div>
  );
}

function AddDialog({ packages, taken, onPick, onClose }: { packages: OfferPackage[]; taken: Set<string>; onPick: (p: OfferPackage) => void; onClose: () => void }) {
  const t = useT();
  return (
    <Modal title={t("mvno.plans.add")} wide="xl" onClose={onClose}>
      <div className="grid gap-3 sm:grid-cols-2">
        {packages.map((p) => (
          <button key={p.id} type="button" onClick={() => onPick(p)} className="rounded-2xl p-4 text-left ring-1 ring-slate-200 transition hover:ring-2 hover:ring-brand">
            <span className="flex justify-between gap-2"><span className="truncate text-sm font-semibold">{p.name}</span>{taken.has(p.id) && <Badge>{t("mvno.plans.added")}</Badge>}</span>
            <span className="text-xs text-slate-500"><PackagePlaces codes={p.countries} region={p.region_name} /></span>
            <Allowance x={p} className="mt-2" />
            <span className="mt-2 block text-xs text-slate-500">{p.terms.map((x) => `${termLabel(t, x.term)} ${money(x.cost, p.currency)}`).join(" · ")}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

function RulesDialog({ tenant, can, onClose }: { tenant: string; can: boolean; onClose: () => void }) {
  const t = useT();
  const q = useQuery({ queryKey: mvnoKeys.rules(tenant), queryFn: () => call(api.GET("/api/v1/mvno/rules", { params: { query: { tenant_id: tenant || undefined } } })) });
  return <Modal title={t("mvno.rules.title")} onClose={onClose} wide>{q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : <RulesForm tenant={tenant} can={can} d={q.data} onClose={onClose} />}</Modal>;
}

function RulesForm({ tenant, can, d, onClose }: { tenant: string; can: boolean; d: Schemas["MvnoRulesOut"]; onClose: () => void }) {
  const t = useT();
  const changed = useMvnoChanged();
  const [f, setF] = useState({ remind: d.remind_days.join(", "), alert: String(d.alert_days), retry: d.retry_days.join(", "), grace: String(d.grace_days) });
  const days = (s: string) => s.split(/[\s,]+/).filter(Boolean).map(Number).filter((n) => Number.isFinite(n));
  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/mvno/rules", { params: { query: { tenant_id: tenant || undefined } }, body: { remind_days: days(f.remind), alert_days: Number(f.alert), retry_days: days(f.retry), grace_days: Number(f.grace) } })),
    onSuccess: () => { changed(); onClose(); },
  });
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      {!d.own && <p className="text-sm text-slate-500">{d.from_account ? t("mvno.rules.from", { name: d.from_account }) : t("mvno.rules.standard")}</p>}
      <Field label={t("mvno.rules.remind")} hint={t("mvno.rules.remindHint")} name="remind" disabled={!can} value={f.remind} onChange={(e) => setF({ ...f, remind: e.target.value })} />
      <Field label={t("mvno.rules.alert")} hint={t("mvno.rules.alertHint")} name="alert" type="number" min={1} max={14} disabled={!can} value={f.alert} onChange={(e) => setF({ ...f, alert: e.target.value })} />
      <Field label={t("mvno.rules.retry")} hint={t("mvno.rules.retryHint")} name="retry" disabled={!can} value={f.retry} onChange={(e) => setF({ ...f, retry: e.target.value })} />
      <Field label={t("mvno.rules.grace")} hint={t("mvno.rules.graceHint")} name="grace" type="number" min={0} max={60} disabled={!can} value={f.grace} onChange={(e) => setF({ ...f, grace: e.target.value })} />
      {save.error && <Alert>{save.error.message}</Alert>}
      <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>{can && <Button type="submit" busy={save.isPending}>{t("common.save")}</Button>}</div>
    </form>
  );
}
