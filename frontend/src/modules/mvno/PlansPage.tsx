import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowRight, ArrowUp, Bell, CircleAlert, Plus, Receipt, Star, Trash2 } from "lucide-react";
import { Fragment, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { NeedBar, StatePill, byState, stateCard, type CardState } from "@/app/CardState";
import { useCan } from "@/app/access";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { partnerArea } from "@/modules/network/scope";
import { Alert, Badge, Button, Card, Check, Field, Modal, Spinner, cx } from "@/ui";
import { Allowance, DriftNote, FirmConfirm, MarginInput, PanelHead, ROAMING, decimals, money, mvnoKeys, priceWith, termLabel, useMvnoChanged, useMvnoLinks, useOverview, usePlans, useRateCard, type Margin, type OfferPackage, type PlansOut, type RateCard } from "./mvno";
import { PackagePlaces } from "./PackagesPage";

/**
 * /mvno/plans. Customers buy from a partner, so plans always belong to one: the platform picks the
 * partner here and works in that partner's own page. A partner sees its own plans, and the
 * partners below it.
 */
export function MvnoPlansPage() {
  const t = useT();
  const [params] = useSearchParams();
  const me = useMe().data;
  const links = useMvnoLinks();
  const over = useOverview();
  const tenant = params.get("tenant") || (me?.tenant_id ?? "");
  if (tenant && links.inside(tenant)) return <Navigate replace to={links.plans(tenant)} />;
  if (over.isPending || !me) return <Spinner />;
  if (over.error) return <Alert>{over.error.message}</Alert>;
  const own = tenant === me.tenant_id;
  const below = over.data.accounts.filter((a) => !a.own);
  if (own && over.data.platform) {
    return (
      <div>
        <PageHeader refresh title={t("mvno.plans.partnersTitle")} subtitle={t("mvno.plans.partnersSubtitle")} />
        {over.data.plans && <OwnPlans tenant={tenant} name={over.data.name} />}
        {below.length ? <PartnerPlans rows={below} />
          : <Card><p className="text-center text-sm text-slate-600">{t("mvno.cards.none")} <Link to="/network" className="font-medium text-brand">{t("mvno.cards.openPartners")}</Link></p></Card>}
      </div>
    );
  }
  const name = below.find((a) => a.id === tenant)?.name ?? over.data.name;
  return (
    <div>
      <PageHeader title={t("mvno.plans.title")} subtitle={t("mvno.plans.subtitle", { name })} />
      <Plans tenant={tenant} />
      {own && below.length > 0 && <section className="mt-8"><h2 className="mb-2 text-sm font-semibold text-slate-800">{t("mvno.plans.below")}</h2><PartnerPlans rows={below} /></section>}
    </div>
  );
}

/** A partner's MVNO plans, inside the partner's own page. */
export function MvnoPlansPanel({ tenant }: { tenant: string }) {
  const t = useT();
  const q = usePlans(tenant);
  return (
    <>
      {q.data && <PanelHead title={t("mvno.plans.titleOf", { name: q.data.name })} hint={t("mvno.plans.subtitle", { name: q.data.name })} />}
      <Plans tenant={tenant} />
    </>
  );
}

function Plans({ tenant }: { tenant: string }) {
  const q = usePlans(tenant);
  const card = useRateCard(tenant);
  if (q.isPending || card.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  return <Editor key={`${tenant}:${q.dataUpdatedAt}`} tenant={tenant} d={q.data} card={card.data} />;
}

type Account = Schemas["MvnoAccount"];
const planState = (a: Account): CardState => (a.rate_card === "active" && a.plans === "live" ? "live" : a.rate_card ? "part" : "off");

/** One card per partner: whose shop sells mobile plans, and what the others still need. */
function PartnerPlans({ rows }: { rows: Account[] }) {
  const t = useT();
  const links = useMvnoLinks();
  return (
    <div data-tour="mvno-plan-partners" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {byState(rows, planState).map((a) => {
        const st = planState(a);
        const card = a.rate_card === "active";
        return (
          <Link key={a.id} to={card ? links.plans(a.id) : links.card(a.id)} data-state={st} className={cx("flex flex-col rounded-2xl bg-white ring-1 ring-slate-200/80 transition hover:shadow-md", stateCard(st))}>
            <div className="flex items-start justify-between gap-2 p-4">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-semibold text-slate-900">{a.name}</h3>
                <p className="mt-1 text-3xl font-semibold tabular-nums">{a.plans_on_sale}</p>
                <p className="text-xs text-slate-500">{t("mvno.plans.onSale", { count: a.plans_on_sale })}</p>
              </div>
              <StatePill state={st}>{t(`mvno.account.${st}`)}</StatePill>
            </div>
            {st === "live" ? <p className="mt-auto border-t border-slate-100 px-4 py-2 text-xs text-slate-500">{t("mvno.activeNumbers", { count: a.active })}</p>
              : <NeedBar className="mt-auto" action={<>{t("mvno.setUp")}<ArrowRight className="size-3.5" /></>}>{t(card ? "mvno.need.plans" : "mvno.need.rateCard")}</NeedBar>}
          </Link>
        );
      })}
    </div>
  );
}

/** Plans made under the platform itself before plans had to belong to a partner: take them away. */
function OwnPlans({ tenant, name }: { tenant: string; name: string }) {
  const t = useT();
  const changed = useMvnoChanged();
  const d = usePlans(tenant).data;
  const [ask, setAsk] = useState(false);
  const remove = useMutation({
    // A plan someone is subscribed to stays, off sale, so their subscription keeps renewing.
    mutationFn: () => call(api.PUT("/api/v1/mvno/plans", {
      body: { status: "off", confirm_live: true, currency: d!.currency, title: d!.title, intro: d!.intro, roaming_margin: d!.roaming_margin, show_roaming: d!.show_roaming, allow_esim: d!.allow_esim, allow_psim: d!.allow_psim, allow_port_in: d!.allow_port_in,
        plans: d!.plans.filter((p) => p.subscribers > 0).map((p) => ({ id: p.id, package_id: p.package_id, name: p.name, tagline: p.tagline, popular: false, active: false, prices: Object.fromEntries(Object.entries(p.prices).map(([k, x]) => [k, { type: x.type as Margin, value: x.value }])) })) },
    })),
    onSuccess: () => { setAsk(false); changed(); },
  });
  const gone = (d?.plans ?? []).filter((p) => p.active || !p.subscribers);
  const can = useCan("mvno.plans");
  if (!gone.length) return null;
  return (
    <div className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
      <CircleAlert className="size-5 shrink-0 text-amber-600" />
      <span className="min-w-0 flex-1">{t("mvno.plans.ownNote", { name, plans: gone.map((p) => p.name).join(", ") })}</span>
      {can && <Button variant="secondary" onClick={() => setAsk(true)}>{t("mvno.plans.ownRemove")}</Button>}
      {ask && <FirmConfirm danger title={t("mvno.plans.ownRemove")} intro={t("mvno.plans.ownRemoveIntro", { name })} lines={gone.map((p) => p.name)} name={name} go={t("mvno.plans.ownRemove")} busy={remove.isPending} error={remove.error?.message} onConfirm={() => remove.mutate()} onClose={() => setAsk(false)} />}
    </div>
  );
}

type Price = { on: boolean; type: Margin; value: string };
type Plan = { key: string; id: string | null; package_id: string; name: string; tagline: string; popular: boolean; active: boolean; prices: Record<string, Price>; subscribers: number; on_sale: boolean };

function Editor({ tenant, d, card }: { tenant: string; d: PlansOut; card: RateCard | undefined }) {
  const t = useT();
  const links = useMvnoLinks();
  const mine = !links.inside(tenant);
  const changed = useMvnoChanged();
  const can = useCan("mvno.plans");
  const [f, setF] = useState({ title: d.title ?? "", intro: d.intro ?? "", roaming_margin: String(d.roaming_margin), show_roaming: d.show_roaming, allow_esim: d.allow_esim, allow_psim: d.allow_psim, allow_port_in: d.allow_port_in, currency: d.currency ?? "USD" });
  const [plans, setPlans] = useState<Plan[]>(() => d.plans.map((p) => ({
    key: p.id, id: p.id, package_id: p.package_id, name: p.name, tagline: p.tagline ?? "", popular: p.popular, active: p.active, subscribers: p.subscribers, on_sale: p.on_sale,
    prices: Object.fromEntries(Object.entries(p.prices).map(([k, x]) => [k, { on: true, type: x.type as Margin, value: String(Number(x.value)) }])),
  })));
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
  const link: Record<string, string> = {
    rate_card: links.card(tenant), sims: "/mvno/sims",
    ...(mine ? { storefront: "/storefronts", payments: "/payments", accounts: "/customers" }
      : { storefront: partnerArea(tenant, "storefront"), payments: partnerArea(tenant, "payments"), accounts: partnerArea(tenant, "access") }),
  };
  const missing = Object.entries(d.needs).filter(([, ok]) => !ok).map(([k]) => k);
  const add = (p: OfferPackage) => setPlans((o) => [...o, { key: `new-${p.id}-${o.length}`, id: null, package_id: p.id, name: p.name, tagline: "", popular: false, active: true, subscribers: 0, on_sale: false,
    prices: Object.fromEntries(p.terms.map((x) => [String(x.term), { on: true, type: "percent" as Margin, value: "30" }])) }]);
  if (!d.packages.length && !d.plans.length) {
    return (
      <Card>
        <div className="flex flex-col items-center gap-3 py-6 text-center">
          <Receipt className="size-8 text-slate-400" />
          <p className="max-w-md text-sm text-slate-600">{t(mine ? "mvno.plans.noCard" : card?.status === "draft" ? "mvno.plans.cardDraft" : "mvno.plans.cardMissing", { name: d.name })}</p>
          {!mine && <Link to={links.card(tenant)} className="inline-flex items-center gap-1 text-sm font-medium text-brand">{t("mvno.plans.openCard")}<ArrowRight className="size-4" /></Link>}
        </div>
      </Card>
    );
  }
  return (
    <div className="space-y-5">
      <div data-tour="mvno-plan-state" className={cx("flex flex-wrap items-center gap-3 rounded-2xl bg-white px-4 py-3 ring-1", live ? "ring-emerald-300" : "ring-slate-200/80")}>
        <StatePill state={live ? "live" : d.saved ? "part" : "off"}>{t(`mvno.plans.state.${d.saved ? d.status : "new"}`)}</StatePill>
        <span className="min-w-0 flex-1 basis-40 text-sm text-slate-600">{t("mvno.plans.onSaleCount", { count: d.plans.filter((p) => p.on_sale).length })}</span>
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

      {d.packages.length > 0 && (
        <section data-tour="mvno-plan-card" className="rounded-2xl bg-white ring-1 ring-slate-200/80">
          <header className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3">
            <Receipt className="size-5 text-slate-500" />
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold text-slate-900">{card ? t("mvno.plans.cardFrom", { parent: card.parent_name }) : t("mvno.plans.card")}</h3>
              <p className="text-xs text-slate-500">{t("mvno.plans.cardHint", { name: d.name })}</p>
            </div>
            <Link to={links.card(tenant)} className="text-sm font-medium text-brand">{t("mvno.plans.openCard")}</Link>
          </header>
          <ul className="divide-y divide-slate-100">
            {d.packages.map((p) => {
              const placed = plans.some((x) => x.package_id === p.id);
              return (
                <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                  <div className="min-w-0 flex-1 basis-52">
                    <p className="truncate text-sm font-semibold text-slate-900">{p.name}</p>
                    <p className="text-xs text-slate-500"><PackagePlaces codes={p.countries} region={p.region_name} /> · {p.allowance}</p>
                  </div>
                  <dl className="flex flex-wrap gap-x-5 gap-y-1">
                    {p.terms.map((x) => <div key={x.term}><dt className="text-xs text-slate-500">{termLabel(t, x.term)}</dt><dd className="text-sm font-semibold tabular-nums text-slate-900">{money(x.cost, p.currency)}</dd></div>)}
                  </dl>
                  <div className="flex w-36 justify-end">
                    {placed ? <Badge tone="green">{t("mvno.plans.added")}</Badge> : can && <Button variant="secondary" onClick={() => add(p)}><Plus className="size-4" />{t("mvno.plans.add")}</Button>}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {plans.length > 0 && <h3 className="text-sm font-semibold text-slate-900">{t("mvno.plans.inShop", { name: d.name })}</h3>}
      <div data-tour="mvno-plan-list" className="grid gap-3 *:min-w-0 xl:grid-cols-2">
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
                <Prices pack={pack} name={d.name} card={mine ? undefined : card} currency={f.currency} prices={p.prices} disabled={!can} onChange={(prices) => patch(p.key, { prices })} />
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
      </div>

      <div className="grid gap-4 *:min-w-0 lg:grid-cols-2">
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
      {rules && <RulesDialog tenant={tenant} can={can} onClose={() => setRules(false)} />}
      {firm && <FirmConfirm danger={firm === "off"} title={t(`mvno.plans.confirm.${firm}`)} intro={t(`mvno.plans.confirm.${firm}Intro`, { name: d.name })} name={d.name} go={t(`mvno.plans.confirm.${firm}`)} busy={save.isPending || refresh.isPending} error={err?.message}
        lines={firm === "live" ? plans.filter((p) => p.active).flatMap((p) => (packs.get(p.package_id)?.terms ?? []).filter((x) => p.prices[x.term]?.on).map((x) => `${p.name}, ${termLabel(t, x.term)}: ${money(priceWith(x.cost, p.prices[x.term]!.type, p.prices[x.term]!.value), f.currency)}`)) : undefined}
        onConfirm={() => (firm === "refresh" ? refresh.mutate() : save.mutate(firm))} onClose={() => setFirm(null)} />}
    </div>
  );
}

/** What each term costs the partner, its margin and what the customer pays. The account above also
 *  sees its own side of the sale (`card`): what it pays and what it earns. */
function Prices({ pack, name, card, currency, prices, disabled, onChange }: { pack: OfferPackage; name: string; card?: RateCard; currency: string; prices: Record<string, Price>; disabled: boolean; onChange: (p: Record<string, Price>) => void }) {
  const t = useT();
  return (
    <div className="mt-3 overflow-x-auto"><table className="w-full text-sm">
      <thead className="text-left text-xs text-slate-500"><tr><th className="py-1 font-medium">{t("mvno.termHead")}</th><th className="py-1 font-medium">{t("mvno.plans.pays", { name })}</th><th className="py-1 font-medium">{t("mvno.marginHead")}</th><th className="py-1 text-right font-medium">{t("mvno.customerPays")}</th><th className="py-1 text-right font-medium">{t("mvno.plans.earns", { name })}</th></tr></thead>
      <tbody>
        {pack.terms.map((x) => {
          const l = prices[x.term] ?? { on: false, type: "percent" as Margin, value: "30" };
          const price = priceWith(x.cost, l.type, l.value);
          const put = (v: Partial<Price>) => onChange({ ...prices, [x.term]: { ...l, ...v } });
          const profit = price == null ? null : price - Number(x.cost);
          const above = card?.lines.find((y) => y.package_id === pack.id && y.term === x.term);
          return (
            <Fragment key={x.term}>
            <tr className="border-t border-slate-100">
              <td className="whitespace-nowrap py-2 pr-3"><Check label={termLabel(t, x.term)} checked={l.on} disabled={disabled} onChange={(v) => put({ on: v })} /></td>
              <td className="py-2 pr-2 tabular-nums text-slate-700">{money(x.cost, currency)}</td>
              <td className="py-2 pr-2"><MarginInput label={`${pack.name} ${termLabel(t, x.term)}`} disabled={disabled || !l.on} type={l.type} value={l.value} currency={currency} onType={(v) => put({ type: v })} onValue={(v) => put({ value: v })} /></td>
              <td className={cx("py-2 text-right font-semibold tabular-nums", l.on ? "text-slate-900" : "text-slate-300")}>{l.on ? money(price, currency) : "—"}</td>
              <td className={cx("py-2 pl-2 text-right tabular-nums", !l.on ? "text-slate-300" : profit != null && profit < 0 ? "text-red-600" : "text-emerald-700")}>{l.on ? money(profit, currency) : "—"}</td>
            </tr>
            {above && card && <tr><td colSpan={5} className="pb-2 text-xs text-slate-500">{t("mvno.plans.aboveLine", { parent: card.parent_name, cost: money(above.cost, currency), profit: money(Number(above.price) - Number(above.cost), currency) })}</td></tr>}
            </Fragment>
          );
        })}
      </tbody>
    </table></div>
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
    <div className="overflow-x-auto">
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
