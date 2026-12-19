import { ArrowRight, CircleAlert, Heart, Layers, Package, Plus, Search, Skull, Star, TrendingDown, Users } from "lucide-react";
import { useAccountLinks } from "@/modules/network/scope";
import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { NeedBar, StatePill, byState, legendOf, stateCard, StateLegend, type CardState } from "@/app/CardState";
import { PartnerLogo, PartnerStatus, tierOf } from "@/modules/network/partners";
import { useT } from "@/i18n";
import { Alert, Button, Spinner, cx } from "@/ui";
import { Flag } from "@/modules/geo/geo";
import {
  KINDS, catIcon, money, useCatalogueAccounts, useCatalogues, type AccountRow, type CatalogueSummary, type CataloguesOut, type Kind,
} from "./catalogues";
import { killedOn } from "./KillConfirm";
import { KindViews } from "./KindViews";

/** Partners > Catalogues: a dashboard of the accounts that sell catalogues; picking one
 *  (?tenant=) shows its catalogues, with the button to add one. */
export function CataloguesPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const accounts = useCatalogueAccounts();
  const list = accounts.data ?? [];
  const tenantId = params.get("tenant");
  const picked = tenantId ? list.find((a) => a.id === tenantId) : undefined;

  if (accounts.isPending) return <Spinner />;
  if (accounts.error) return <Alert>{accounts.error.message}</Alert>;
  if (tenantId) {
    return (
      <div>
        <PageHeader refresh back={{ to: "/catalogues" }} title={picked?.name ?? t("catalogues.title")}
          icon={picked ? <PartnerLogo name={picked.name} url={picked.logo_url} className="size-12 rounded-2xl text-base" /> : undefined}
          subtitle={picked ? [t(`catalogues.dash.tier.${tierOf(picked.type, picked.parent_type)}`), picked.parent_name && t("catalogues.dash.under", { name: picked.parent_name })].filter(Boolean).join(" · ") : undefined} />
        <AccountCatalogues tenantId={tenantId} embedded />
      </div>
    );
  }
  return (
    <div>
      <PageHeader refresh title={t("catalogues.title")} subtitle={t("catalogues.subtitle")} />
      {list.length === 0 ? (
        <div className="rounded-2xl bg-white px-6 py-12 text-center text-sm text-slate-500 ring-1 ring-slate-200">{t("catalogues.noAccounts")}</div>
      ) : (
        <Dashboard list={list} open={(id) => setParams({ tenant: id })} />
      )}
    </div>
  );
}

function Dashboard({ list, open }: { list: AccountRow[]; open: (id: string) => void }) {
  const t = useT();
  const nav = useNavigate();
  const me = useMe().data;
  const canManage = !!me?.permissions.includes("catalogue.manage");
  const [search, setSearch] = useState("");
  const [pick, setPick] = useState<CardState | null>(null);
  // Active partners first; when none is active yet (all still onboarding), show them all.
  const [which, setWhich] = useState<"active" | "selling" | "all">(() => (list.some((a) => a.status === "active") ? "active" : "all"));
  const shown = list.filter((a) =>
    (which === "all" || (which === "active" ? a.status === "active" : a.on_sale > 0))
    && (!search || `${a.name} ${a.parent_name ?? ""}`.toLowerCase().includes(search.toLowerCase())),
  );
  const active = list.filter((a) => a.status === "active");
  const sum = (k: "on_sale" | "bundles" | "below_cost") => list.reduce((n, a) => n + a[k], 0);
  const tiles = [
    { label: t("catalogues.dash.partners"), value: active.filter((a) => a.type !== "platform").length, hint: t("catalogues.dash.selling", { count: list.filter((a) => a.on_sale > 0).length }), icon: Users },
    { label: t("catalogues.kpi.onSale"), value: sum("on_sale"), hint: t("catalogues.dash.drafts", { count: list.reduce((n, a) => n + a.drafts, 0) }), icon: Layers },
    { label: t("catalogues.kpi.bundles"), value: sum("bundles"), icon: Package },
    { label: t("catalogues.dash.attention"), value: sum("below_cost") + active.filter((a) => !a.rate_card).length, hint: t("catalogues.dash.attentionHint"), icon: CircleAlert, bad: true },
  ];
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((x) => (
          <div key={x.label} className="rounded-2xl bg-white px-4 py-3 ring-1 ring-slate-200/80">
            <div className="flex items-center gap-2 text-xs text-slate-500"><x.icon className="size-3.5" />{x.label}</div>
            <div className={cx("mt-1 text-2xl font-semibold tabular-nums", x.bad && x.value ? "text-red-700" : "text-slate-900")}>{x.value}</div>
            {x.hint && <div className="mt-0.5 truncate text-xs text-slate-500">{x.hint}</div>}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("catalogues.dash.search")} aria-label={t("catalogues.dash.search")}
            className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
        </div>
        <Segmented value={which} onChange={setWhich} options={[["active", t("catalogues.dash.active")], ["selling", t("catalogues.dash.withSales")], ["all", t("catalogues.filter.all")]]} />
      </div>
      <StateLegend value={pick} onPick={setPick} items={legendOf(shown, accState, { live: t("catalogues.st.live"), part: t("catalogues.st.part"), off: t("catalogues.st.off") })} />
      {shown.length === 0 ? (
        <p className="py-8 text-center text-sm text-slate-500">{t("catalogues.noMatch")}</p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {byState(shown.filter((a) => !pick || accState(a) === pick), accState, (a) => a.own).map((a) => <PartnerWidget key={a.id} a={a} open={() => open(a.id)}
            add={canManage && a.rate_card ? () => nav(`/catalogues/new?tenant=${a.id}`) : undefined} />)}
        </div>
      )}
    </div>
  );
}

/** Selling = live; rate card but nothing on sale = half way; no rate card or partner not active = off. */
function accState(a: AccountRow): CardState {
  return !a.rate_card || (a.status !== "active" && !a.own) ? "off" : a.on_sale > 0 ? "live" : "part";
}

function PartnerWidget({ a, open, add }: { a: AccountRow; open: () => void; add?: () => void }) {
  const t = useT();
  const st = accState(a);
  const tier = tierOf(a.type, a.parent_type);
  const stats = [
    [t("catalogues.dash.total"), a.catalogues],
    [t("catalogues.kpi.onSale"), a.on_sale],
    [t("catalogues.dash.bundles"), a.bundles],
    [t("catalogues.dash.countries"), a.countries],
  ] as const;
  return (
    <div data-state={st} className={cx("group flex flex-col rounded-2xl bg-white ring-1 ring-slate-200/80 transition hover:-translate-y-0.5 hover:shadow-lg hover:ring-slate-300", stateCard(st))}>
      <button type="button" onClick={open} className="flex flex-1 flex-col p-4 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 rounded-t-2xl">
        <div className="flex w-full items-start gap-3">
          <PartnerLogo name={a.name} url={a.logo_url} className="sc-dim size-11 rounded-xl text-sm" />
          <div className="min-w-0 flex-1">
            <h3 className="truncate font-semibold text-slate-900 group-hover:text-brand">{a.own ? t("catalogues.yours", { name: a.name }) : a.name}</h3>
            <p className="truncate text-xs text-slate-500">
              {t(`catalogues.dash.tier.${tier}`)}{a.parent_name ? ` · ${t("catalogues.dash.under", { name: a.parent_name })}` : ""}
            </p>
          </div>
          {a.status !== "active" ? <PartnerStatus status={a.status} /> : <StatePill state={st}>{t(`catalogues.st.pill.${st}`)}</StatePill>}
        </div>
        <div className="mt-4 grid w-full grid-cols-4 gap-2">
          {stats.map(([label, v]) => (
            <div key={label} className="rounded-xl bg-slate-50 px-2 py-2 text-center">
              <div className={cx("text-lg font-semibold tabular-nums", v ? "text-slate-900" : "text-slate-300")}>{v}</div>
              <div className="truncate text-[11px] text-slate-500">{label}</div>
            </div>
          ))}
        </div>
        <div className="mt-3 flex w-full flex-wrap gap-1.5 text-xs">
          {a.rate_card
            ? <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-600">{t("catalogues.dash.card", { card: a.rate_card })}</span>
            : null}
          {a.drafts > 0 && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-800">{t("catalogues.dash.drafts", { count: a.drafts })}</span>}
          {a.below_cost > 0 && <span className="rounded-full bg-red-50 px-2 py-0.5 font-medium text-red-700">{t("catalogues.belowCount", { count: a.below_cost })}</span>}
        </div>
      </button>
      {!a.rate_card && <button type="button" onClick={open} className="block w-full text-left"><NeedBar action={<>{t("catalogues.dash.open")}<ArrowRight className="size-3.5" /></>}>{t("catalogues.noCardShort")}</NeedBar></button>}
      <div className={cx("flex items-center justify-between gap-2 border-t border-slate-100 px-4 py-2.5", !a.rate_card && "hidden")}>
        <button type="button" onClick={open} className="inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline">
          {a.catalogues ? t("catalogues.dash.view") : t("catalogues.dash.open")}<ArrowRight className="size-4" />
        </button>
        {add && <Button variant="secondary" className="!px-3 !py-1.5" onClick={add}><Plus className="size-4" />{t("catalogues.new")}</Button>}
      </div>
    </div>
  );
}

export function AccountCatalogues({ tenantId, embedded }: { tenantId: string; embedded?: boolean }) {
  const t = useT();
  const links = useAccountLinks();
  const nav = useNavigate();
  const q = useCatalogues(tenantId);
  const [params, setParams] = useSearchParams();
  // Killed catalogues live in their own section (?view=killed), never in the main list.
  const view = params.get("view") === "killed" ? "killed" : "live";
  const setView = (v: "live" | "killed") => {
    const p = new URLSearchParams(params);
    if (v === "killed") p.set("view", "killed"); else p.delete("view");
    setParams(p, { replace: true });
  };
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"" | "active" | "draft" | "inactive">("");
  const [kind, setKind] = useState<"" | Kind>("");
  // The catalogues themselves (cards) load on demand; the page opens on what they sell.
  const [showCards, setShowCards] = useState(params.get("cards") === "1");
  const shown = useMemo(() => (q.data?.catalogues ?? []).filter((c) =>
    (!status || c.status === status) && (!kind || c.kind === kind) && (!search || c.name.toLowerCase().includes(search.toLowerCase())),
  ), [q.data, search, status, kind]);
  const killedShown = useMemo(() => (q.data?.killed ?? []).filter((c) => !search || c.name.toLowerCase().includes(search.toLowerCase())), [q.data, search]);

  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const d = q.data;
  const canCreate = d.can_manage && !!d.rate_card;
  const newUrl = links.newCatalogue(tenantId);
  const cats = d.catalogues;
  const tiles = [
    { label: t("catalogues.kpi.catalogues"), value: cats.length, icon: Layers },
    { label: t("catalogues.kpi.onSale"), value: cats.filter((c) => c.status === "active").length, icon: Star },
    { label: t("catalogues.kpi.bundles"), value: cats.reduce((a, c) => a + c.active_bundles, 0), icon: Layers },
    { label: t("catalogues.kpi.below"), value: cats.reduce((a, c) => a + c.below_cost, 0), icon: TrendingDown, bad: true },
  ];

  const killed = d.killed ?? [];
  const tabs = (killed.length > 0 || view === "killed") && (
    <div className="flex gap-1 border-b border-slate-200" role="tablist">
      {([["live", t("catalogues.kill.tabActive")], ["killed", t("catalogues.kill.tabKilled", { count: killed.length })]] as const).map(([k, label]) => (
        <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)}
          className={cx("-mb-px border-b-2 px-3 py-2 text-sm font-medium transition", view === k
            ? (k === "killed" ? "border-red-500 text-red-700" : "border-brand text-slate-900")
            : "border-transparent text-slate-500 hover:text-slate-800")}>
          {k === "killed" && <Skull className="mr-1.5 inline size-3.5 -translate-y-px" />}{label}
        </button>
      ))}
    </div>
  );

  if (view === "killed") {
    return (
      <div className="space-y-5">
        <RateCardStrip d={d} embedded={embedded} />
        {tabs}
        <div className="flex items-start gap-3 rounded-2xl bg-red-50/70 px-4 py-3 text-sm text-red-900 ring-1 ring-red-200">
          <Skull className="mt-0.5 size-4 shrink-0 text-red-600" />
          <span>{t("catalogues.kill.killedHint")}</span>
        </div>
        {killed.length > 0 && (
          <div className="relative max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("catalogues.search")} aria-label={t("catalogues.search")}
              className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
          </div>
        )}
        {killed.length === 0 ? <p className="py-8 text-center text-sm text-slate-500">{t("catalogues.kill.noneKilled")}</p>
          : killedShown.length === 0 ? <p className="py-8 text-center text-sm text-slate-500">{t("catalogues.noMatch")}</p>
          : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {killedShown.map((c) => <CatalogueTile key={c.id} c={c} />)}
            </div>
          )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <RateCardStrip d={d} embedded={embedded} />
      {tabs}
      {cats.length > 0 && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {tiles.map((x) => (
            <div key={x.label} className="rounded-2xl bg-white px-4 py-3 ring-1 ring-slate-200/80">
              <div className="flex items-center gap-2 text-xs text-slate-500"><x.icon className="size-3.5" />{x.label}</div>
              <div className={cx("mt-1 text-2xl font-semibold tabular-nums", x.bad && x.value ? "text-red-700" : "text-slate-900")}>{x.value}</div>
            </div>
          ))}
        </div>
      )}
      {cats.length > 0 && (
        <KindViews tenantId={tenantId} kinds={Object.fromEntries(KINDS.map((k) => [k, cats.filter((c) => c.kind === k).length])) as Record<Kind, number>} />
      )}
      <div className="flex flex-wrap items-center gap-3">
        {cats.length > 0 && (
          <Button variant={showCards ? "secondary" : "primary"} aria-expanded={showCards} onClick={() => setShowCards(!showCards)} data-testid="show-catalogues">
            <Layers className="size-4" />{t(showCards ? "catalogues.views.hideCards" : "catalogues.views.showCards", { count: cats.length })}
          </Button>
        )}
        {cats.length > 0 && <Button variant="secondary" onClick={() => nav(links.plans(tenantId))}><Layers className="size-4" />{t("catalogues.plans.title")}</Button>}
        {canCreate && <Button variant={cats.length ? "secondary" : "primary"} onClick={() => nav(newUrl)}><Plus className="size-4" />{t("catalogues.new")}</Button>}
      </div>
      {showCards && <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("catalogues.search")} aria-label={t("catalogues.search")}
            className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
        </div>
        <Segmented value={status} onChange={setStatus} options={[["", t("catalogues.filter.all")], ["active", t("catalogues.status.active")], ["draft", t("catalogues.status.draft")], ["inactive", t("catalogues.status.inactive")]]} />
        <Segmented value={kind} onChange={setKind} options={[["", t("catalogues.filter.anyType")], ...KINDS.map((k) => [k, t(`catalogues.kind.${k}`)] as [Kind, string])]} />
      </div>}
      {cats.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white/60 px-6 py-14 text-center">
          <Layers className="mx-auto size-8 text-slate-300" />
          <p className="mt-3 text-sm font-medium text-slate-700">{t("catalogues.empty.title")}</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">{d.rate_card ? t("catalogues.empty.body") : t("catalogues.empty.noCard")}</p>
          {canCreate && <Button className="mt-4" onClick={() => nav(newUrl)}><Plus className="size-4" />{t("catalogues.new")}</Button>}
        </div>
      ) : !showCards ? null : shown.length === 0 ? (
        <p className="py-8 text-center text-sm text-slate-500">{t("catalogues.noMatch")}</p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((c) => <CatalogueTile key={c.id} c={c} />)}
        </div>
      )}
    </div>
  );
}

function RateCardStrip({ d, embedded }: { d: CataloguesOut; embedded?: boolean }) {
  const t = useT();
  if (!d.rate_card) {
    return (
      <div className="flex items-start gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
        <CircleAlert className="mt-0.5 size-4 shrink-0" />
        <span>{d.account.type === "platform" ? t("catalogues.noCardPlatform") : t("catalogues.noCard", { name: d.account.name })}</span>
      </div>
    );
  }
  const card = d.rate_card;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl bg-white px-4 py-3 text-sm ring-1 ring-slate-200/80">
      {!embedded && <span className="font-semibold text-slate-900">{d.account.name}</span>}
      <span className="text-slate-600">
        {card.platform
          ? t("catalogues.costedFromSuppliers", { currency: card.currency })
          : t("catalogues.costedFrom", { card: `v${card.version}${card.name ? ` · ${card.name}` : ""}`, currency: card.currency })}
      </span>
      <span className="text-slate-500">{t("catalogues.suppliersOn", { names: d.suppliers.map((s) => s.name || t("catalogues.untied")).join(", ") })}</span>
    </div>
  );
}

export function Segmented<T extends string>({ value, onChange, options, size = "md" }: { value: T; onChange: (v: T) => void; options: [T, string][]; size?: "sm" | "md" }) {
  return (
    <div className="inline-flex rounded-xl bg-slate-100 p-0.5" role="radiogroup">
      {options.map(([k, label]) => (
        <button key={k || "all"} type="button" role="radio" aria-checked={value === k} onClick={() => onChange(k)}
          className={cx("rounded-[10px] font-medium transition", size === "sm" ? "px-2.5 py-1 text-xs" : "px-3 py-1.5 text-sm",
            value === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
          {label}
        </button>
      ))}
    </div>
  );
}

function CatalogueTile({ c }: { c: CatalogueSummary }) {
  const t = useT();
  const links = useAccountLinks();
  const killed = c.status === "killed";
  const st: CardState = c.status === "active" ? "live" : c.status === "draft" ? "part" : "off";
  const Icon = catIcon(c.icon);
  const flags = c.countries.slice(0, 8);
  return (
    <Link to={links.catalogue(c.id)} data-state={st} className={cx("group flex flex-col overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200/80 transition hover:-translate-y-0.5 hover:shadow-lg hover:ring-slate-300", stateCard(st), killed && "opacity-90")}>
      <div className="sc-dim relative h-28 bg-gradient-to-br from-brand/15 via-slate-100 to-white">
        {c.image_url && <img src={c.image_url} alt="" className="absolute inset-0 size-full object-cover" onError={(e) => { e.currentTarget.style.display = "none"; }} />}
        <div className="absolute inset-0 bg-gradient-to-t from-black/35 to-transparent" />
        <span className="absolute bottom-3 left-4 flex size-11 items-center justify-center rounded-xl bg-white/95 text-brand shadow-sm"><Icon className="size-5" /></span>
        <div className="absolute right-3 top-3 flex gap-1.5">
          {c.is_popular && <span className="inline-flex items-center gap-1 rounded-full bg-white/95 px-2 py-0.5 text-[11px] font-semibold text-amber-700"><Star className="size-3 fill-amber-400 text-amber-500" />{t("catalogues.popular")}</span>}
          {c.is_favorite && <span className="inline-flex items-center gap-1 rounded-full bg-white/95 px-2 py-0.5 text-[11px] font-semibold text-rose-700"><Heart className="size-3 fill-rose-400 text-rose-500" />{t("catalogues.favorite")}</span>}
        </div>
      </div>
      <div className="flex flex-1 flex-col p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate font-semibold text-slate-900 group-hover:text-brand">{c.name}</h3>
            <p className="text-xs text-slate-500">{t(`catalogues.kind.${c.kind}`)} · {t("catalogues.countries", { count: c.countries.length })}{c.supplier_name ? ` · ${c.supplier_name}` : ""}{c.supply_type && c.supply_type !== "travel" ? ` · ${t(`supply.types.${c.supply_type}`)}` : ""}</p>
          </div>
          <StatePill state={st}>{t(`catalogues.status.${c.status}`)}</StatePill>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-1">
          {flags.map((iso) => <Flag key={iso} iso2={iso} className="h-3.5 w-5 rounded-[2px] ring-1 ring-slate-200" />)}
          {c.countries.length > flags.length && <span className="text-[11px] text-slate-500">+{c.countries.length - flags.length}</span>}
        </div>
        <div className="mt-auto flex items-end justify-between gap-2 pt-4">
          <div>
            <p className="text-[11px] uppercase tracking-wide text-slate-400">{t("catalogues.from")}</p>
            <p className="text-lg font-semibold tabular-nums text-slate-900">{money(c.price_from, c.currency)}</p>
          </div>
          <div className="text-right text-xs text-slate-500">
            {killed ? <p className="font-medium text-red-700">{t("catalogues.kill.killedOn", { when: killedOn(c.updated_at) })}</p>
              : c.areas.some((x) => x.key) ? (
                <p data-testid="tile-plans">{t("catalogues.perArea.onSaleShort", { plans: c.plans_on_sale, areas: t(`catalogues.perArea.areasN.${c.kind === "single" ? "single" : c.kind === "custom" ? "group" : "region"}`, { count: c.areas_on_sale }) })}</p>
              ) : <p>{t("catalogues.bundlesOnSale", { count: c.active_bundles })}</p>}
            {c.below_cost > 0 && <p className="font-medium text-red-700">{t("catalogues.belowCount", { count: c.below_cost })}</p>}
            {c.cost_changes > 0 && !killed && <p className="font-medium text-amber-700">{t("catalogues.costChanged", { count: c.cost_changes })}</p>}
            {c.extras_blocked > 0 && <p className="font-medium text-red-700">{t("catalogues.extrasBlocked", { count: c.extras_blocked })}</p>}
          </div>
        </div>
      </div>
    </Link>
  );
}
