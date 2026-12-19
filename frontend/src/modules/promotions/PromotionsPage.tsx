import { ArrowRight, CalendarClock, CircleAlert, Plus, Radio, Search, Ticket, TicketPercent } from "lucide-react";
import { useAccountLinks } from "@/modules/network/scope";
import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Button, Spinner, cx } from "@/ui";
import { NeedBar, StatePill, byState, legendOf, stateCard, StateLegend, type CardState } from "@/app/CardState";
import { PartnerLogo, tierOf } from "@/modules/network/partners";
import { Segmented } from "@/modules/catalogues/CataloguesPage";
import { PromoTicket, usePromoAccounts, usePromotions, type PromoAccount, type PromoState } from "./promotions";

/** Partners > Promotions: the accounts that run promotions; picking one (?tenant=) shows its
 *  promotions as tickets, with the button to add one. */
export function PromotionsPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const accounts = usePromoAccounts();
  const list = accounts.data ?? [];
  const tenantId = params.get("tenant");
  const picked = tenantId ? list.find((a) => a.id === tenantId) : undefined;

  if (accounts.isPending) return <Spinner />;
  if (accounts.error) return <Alert>{accounts.error.message}</Alert>;
  if (tenantId) {
    return (
      <div>
        <PageHeader refresh back={{ to: "/promotions" }} title={picked?.name ?? t("promos.title")}
          icon={picked ? <PartnerLogo name={picked.name} url={picked.logo_url} className="size-12 rounded-2xl text-base" /> : undefined}
          subtitle={picked ? t(`catalogues.dash.tier.${tierOf(picked.type, picked.parent_type)}`) + (picked.parent_name ? ` · ${t("catalogues.dash.under", { name: picked.parent_name })}` : "") : undefined} />
        <AccountPromotions tenantId={tenantId} />
      </div>
    );
  }
  return (
    <div>
      <PageHeader refresh title={t("promos.title")} subtitle={t("promos.subtitle")} />
      {list.length === 0
        ? <div className="rounded-2xl bg-white px-6 py-12 text-center text-sm text-slate-500 ring-1 ring-slate-200">{t("promos.noAccounts")}</div>
        : <Dashboard list={list} open={(id) => setParams({ tenant: id })} />}
    </div>
  );
}

function Dashboard({ list, open }: { list: PromoAccount[]; open: (id: string) => void }) {
  const t = useT();
  const nav = useNavigate();
  const canManage = !!useMe().data?.permissions.includes("promo.manage");
  const [search, setSearch] = useState("");
  const [pick, setPick] = useState<CardState | null>(null);
  const [which, setWhich] = useState<"selling" | "running" | "all">(() => (list.some((a) => a.catalogues_on_sale > 0) ? "selling" : "all"));
  const shown = list.filter((a) =>
    (which === "all" || (which === "selling" ? a.catalogues_on_sale > 0 : a.live + a.scheduled > 0))
    && (!search || `${a.name} ${a.parent_name ?? ""}`.toLowerCase().includes(search.toLowerCase())));
  const sum = (k: "live" | "scheduled" | "drafts" | "redemptions") => list.reduce((n, a) => n + a[k], 0);
  const tiles = [
    { label: t("promos.kpi.live"), value: sum("live"), icon: Radio },
    { label: t("promos.kpi.scheduled"), value: sum("scheduled"), icon: CalendarClock },
    { label: t("promos.kpi.drafts"), value: sum("drafts"), icon: Ticket },
    { label: t("promos.kpi.redemptions"), value: sum("redemptions"), icon: TicketPercent },
  ];
  return (
    <div className="space-y-5">
      <Tiles tiles={tiles} />
      <div className="flex flex-wrap items-center gap-3">
        <SearchBox value={search} onChange={setSearch} placeholder={t("catalogues.dash.search")} />
        <Segmented value={which} onChange={setWhich} options={[["selling", t("promos.dash.selling")], ["running", t("promos.dash.running")], ["all", t("catalogues.filter.all")]]} />
      </div>
      <StateLegend value={pick} onPick={setPick} items={legendOf(shown, promoState, { live: t("promos.st.live"), part: t("promos.st.part"), off: t("promos.st.off") })} />
      {shown.length === 0 ? <p className="py-8 text-center text-sm text-slate-500">{t("catalogues.noMatch")}</p> : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {byState(shown.filter((a) => !pick || promoState(a) === pick), promoState, (a) => a.own).map((a) => (
            <AccountCard key={a.id} a={a} open={() => open(a.id)}
              add={canManage && a.catalogues_on_sale > 0 ? () => nav(`/promotions/new?tenant=${a.id}`) : undefined} />
          ))}
        </div>
      )}
    </div>
  );
}

/** A promotion running = live; selling but no promotion running = half way; nothing on sale = off. */
function promoState(a: PromoAccount): CardState {
  return !a.catalogues_on_sale ? "off" : a.live > 0 ? "live" : "part";
}

function AccountCard({ a, open, add }: { a: PromoAccount; open: () => void; add?: () => void }) {
  const t = useT();
  const st = promoState(a);
  const stats = [[t("promos.kpi.live"), a.live], [t("promos.kpi.scheduled"), a.scheduled], [t("promos.kpi.drafts"), a.drafts]] as const;
  return (
    <div data-state={st} className={cx("group flex flex-col rounded-2xl bg-white ring-1 ring-slate-200/80 transition hover:shadow-md hover:ring-slate-300", stateCard(st))}>
      <button type="button" onClick={open} className="flex flex-1 items-center gap-3 rounded-t-2xl p-3.5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/40">
        <PartnerLogo name={a.name} url={a.logo_url} className="sc-dim size-10 rounded-xl text-sm" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold text-slate-900 group-hover:text-brand">{a.own ? t("catalogues.yours", { name: a.name }) : a.name}</h3>
          <p className="truncate text-xs text-slate-500">
            {a.catalogues_on_sale ? t("promos.dash.onSale", { count: a.catalogues_on_sale }) : <span className="text-amber-700">{t("promos.dash.nothingOnSale")}</span>}
          </p>
        </div>
        <div className="flex gap-1">
          {stats.map(([label, v]) => (
            <span key={label} title={label} className={cx("min-w-8 rounded-lg px-1.5 py-1 text-center text-xs font-semibold tabular-nums", v ? "bg-slate-100 text-slate-800" : "bg-slate-50 text-slate-300")}>{v}</span>
          ))}
        </div>
      </button>
      {st === "off" ? <button type="button" onClick={open} className="block w-full text-left"><NeedBar action={<>{t("promos.dash.view", { count: a.promotions })}<ArrowRight className="size-3.5" /></>}>{t("promos.dash.nothingOnSale")}</NeedBar></button> : (
      <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-3.5 py-2">
        <StatePill state={st}>{t(`promos.st.pill.${st}`)}</StatePill>
        <button type="button" onClick={open} className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline">
          {t("promos.dash.view", { count: a.promotions })}<ArrowRight className="size-3.5" />
        </button>
        {add && <button type="button" onClick={add} className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-brand"><Plus className="size-3.5" />{t("promos.new")}</button>}
      </div>)}
    </div>
  );
}

const FILTERS: ("" | "live" | "scheduled" | "draft" | "ended")[] = ["", "live", "scheduled", "draft", "ended"];
const ORDER: PromoState[] = ["live", "scheduled", "draft", "paused", "used_up", "expired", "archived"];
const ENDED: PromoState[] = ["expired", "used_up", "archived", "paused"];

/** One account's promotions (also the Promotions tab on a partner). */
export function AccountPromotions({ tenantId }: { tenantId: string }) {
  const t = useT();
  const links = useAccountLinks();
  const nav = useNavigate();
  const q = usePromotions(tenantId);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("");
  const rows = q.data?.promotions ?? [];
  const shown = useMemo(() => rows.filter((p) =>
    (!filter || (filter === "ended" ? ENDED.includes(p.state) : p.state === filter))
    && (!search || `${p.name} ${p.code ?? ""} ${p.badge ?? ""}`.toLowerCase().includes(search.toLowerCase())))
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state)), [rows, filter, search]);

  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const d = q.data;
  const onSale = d.catalogues.filter((c) => c.status === "active");
  const canCreate = d.can_manage && onSale.length > 0;
  const newUrl = links.newPromotion(tenantId);
  const tiles = [
    { label: t("promos.kpi.live"), value: rows.filter((p) => p.state === "live").length, icon: Radio },
    { label: t("promos.kpi.scheduled"), value: rows.filter((p) => p.state === "scheduled").length, icon: CalendarClock },
    { label: t("promos.kpi.redemptions"), value: rows.reduce((n, p) => n + p.usage_count, 0), icon: TicketPercent },
    { label: t("promos.kpi.below"), value: rows.filter((p) => p.state === "live" && p.totals.below_cost > 0).length, icon: CircleAlert, bad: true },
  ];
  return (
    <div className="space-y-5">
      {onSale.length === 0 && (
        <div className="flex items-start gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <CircleAlert className="mt-0.5 size-4 shrink-0" /><span>{t("promos.nothingOnSale", { name: d.account.name })}</span>
        </div>
      )}
      {rows.length > 0 && <Tiles tiles={tiles} />}
      <div className="flex flex-wrap items-center gap-3">
        <SearchBox value={search} onChange={setSearch} placeholder={t("promos.search")} />
        <Segmented value={filter} onChange={setFilter} options={FILTERS.map((f) => [f, t(f ? `promos.filter.${f}` : "catalogues.filter.all")] as [typeof f, string])} />
        {canCreate && <Button onClick={() => nav(newUrl)}><Plus className="size-4" />{t("promos.new")}</Button>}
      </div>
      {rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white/60 px-6 py-14 text-center">
          <TicketPercent className="mx-auto size-8 text-slate-300" />
          <p className="mt-3 text-sm font-medium text-slate-700">{t("promos.empty.title")}</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">{t("promos.empty.body")}</p>
          {canCreate && <Button className="mt-4" onClick={() => nav(newUrl)}><Plus className="size-4" />{t("promos.new")}</Button>}
        </div>
      ) : shown.length === 0 ? <p className="py-8 text-center text-sm text-slate-500">{t("catalogues.noMatch")}</p> : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {shown.map((p) => <PromoTicket key={p.id} p={p} currency={p.currency} to={links.promotion(p.id)} />)}
        </div>
      )}
    </div>
  );
}

function Tiles({ tiles }: { tiles: { label: string; value: number; icon: typeof Radio; bad?: boolean }[] }) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {tiles.map((x) => (
        <div key={x.label} className="rounded-2xl bg-white px-4 py-3 ring-1 ring-slate-200/80">
          <div className="flex items-center gap-2 text-xs text-slate-500"><x.icon className="size-3.5" />{x.label}</div>
          <div className={cx("mt-1 text-2xl font-semibold tabular-nums", x.bad && x.value ? "text-red-700" : "text-slate-900")}>{x.value}</div>
        </div>
      ))}
    </div>
  );
}

function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative min-w-[220px] flex-1">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder}
        className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
    </div>
  );
}
