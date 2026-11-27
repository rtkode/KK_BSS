import { CircleAlert, Heart, Layers, Plus, Search, Star, TrendingDown } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Button, Spinner, cx } from "@/ui";
import { Flag } from "@/modules/geo/geo";
import {
  CatalogueStatus, KINDS, catIcon, money, useCatalogueAccounts, useCatalogues, type CatalogueSummary, type CataloguesOut, type Kind,
} from "./catalogues";

/** Partners > Catalogues: every catalogue of one account (picked at the top), as cards. */
export function CataloguesPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const accounts = useCatalogueAccounts();
  const list = accounts.data ?? [];
  const tenantId = params.get("tenant") ?? list[0]?.id;

  if (accounts.isPending) return <Spinner />;
  if (accounts.error) return <Alert>{accounts.error.message}</Alert>;
  return (
    <div>
      <PageHeader title={t("catalogues.title")} subtitle={t("catalogues.subtitle")} />
      {list.length === 0 ? (
        <div className="rounded-2xl bg-white px-6 py-12 text-center text-sm text-slate-500 ring-1 ring-slate-200">{t("catalogues.noAccounts")}</div>
      ) : (
        <>
          {list.length > 1 && (
            <div className="mb-5 flex flex-wrap items-center gap-3">
              <label htmlFor="cat-account" className="text-sm font-medium text-slate-600">{t("catalogues.account")}</label>
              <select id="cat-account" value={tenantId} onChange={(e) => setParams({ tenant: e.target.value })}
                className="min-w-[260px] rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20">
                {list.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.own ? t("catalogues.yours", { name: a.name }) : a.parent_name ? `${a.parent_name} › ${a.name}` : a.name}
                    {a.catalogues ? ` (${a.catalogues})` : ""}{a.rate_card ? "" : ` · ${t("catalogues.noCardShort")}`}
                  </option>
                ))}
              </select>
            </div>
          )}
          {tenantId && <AccountCatalogues tenantId={tenantId} />}
        </>
      )}
    </div>
  );
}

export function AccountCatalogues({ tenantId, embedded }: { tenantId: string; embedded?: boolean }) {
  const t = useT();
  const nav = useNavigate();
  const q = useCatalogues(tenantId);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"" | "active" | "draft" | "inactive">("");
  const [kind, setKind] = useState<"" | Kind>("");
  const shown = useMemo(() => (q.data?.catalogues ?? []).filter((c) =>
    (!status || c.status === status) && (!kind || c.kind === kind) && (!search || c.name.toLowerCase().includes(search.toLowerCase())),
  ), [q.data, search, status, kind]);

  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const d = q.data;
  const canCreate = d.can_manage && !!d.rate_card;
  const newUrl = `/catalogues/new?tenant=${tenantId}`;
  const cats = d.catalogues;
  const tiles = [
    { label: t("catalogues.kpi.catalogues"), value: cats.length, icon: Layers },
    { label: t("catalogues.kpi.onSale"), value: cats.filter((c) => c.status === "active").length, icon: Star },
    { label: t("catalogues.kpi.bundles"), value: cats.reduce((a, c) => a + c.active_bundles, 0), icon: Layers },
    { label: t("catalogues.kpi.below"), value: cats.reduce((a, c) => a + c.below_cost, 0), icon: TrendingDown, bad: true },
  ];

  return (
    <div className="space-y-5">
      <RateCardStrip d={d} embedded={embedded} />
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
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("catalogues.search")} aria-label={t("catalogues.search")}
            className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
        </div>
        <Segmented value={status} onChange={setStatus} options={[["", t("catalogues.filter.all")], ["active", t("catalogues.status.active")], ["draft", t("catalogues.status.draft")], ["inactive", t("catalogues.status.inactive")]]} />
        <Segmented value={kind} onChange={setKind} options={[["", t("catalogues.filter.anyType")], ...KINDS.map((k) => [k, t(`catalogues.kind.${k}`)] as [Kind, string])]} />
        {canCreate && <Button onClick={() => nav(newUrl)}><Plus className="size-4" />{t("catalogues.new")}</Button>}
      </div>
      {cats.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white/60 px-6 py-14 text-center">
          <Layers className="mx-auto size-8 text-slate-300" />
          <p className="mt-3 text-sm font-medium text-slate-700">{t("catalogues.empty.title")}</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">{d.rate_card ? t("catalogues.empty.body") : t("catalogues.empty.noCard")}</p>
          {canCreate && <Button className="mt-4" onClick={() => nav(newUrl)}><Plus className="size-4" />{t("catalogues.new")}</Button>}
        </div>
      ) : shown.length === 0 ? (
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
        <span>{t("catalogues.noCard", { name: d.account.name })}</span>
      </div>
    );
  }
  const card = d.rate_card;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl bg-white px-4 py-3 text-sm ring-1 ring-slate-200/80">
      {!embedded && <span className="font-semibold text-slate-900">{d.account.name}</span>}
      <span className="text-slate-600">
        {t("catalogues.costedFrom", { card: `v${card.version}${card.name ? ` · ${card.name}` : ""}`, currency: card.currency })}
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
  const Icon = catIcon(c.icon);
  const flags = c.countries.slice(0, 8);
  return (
    <Link to={`/catalogues/${c.id}`} className="group flex flex-col overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200/80 transition hover:-translate-y-0.5 hover:shadow-lg hover:ring-slate-300">
      <div className="relative h-28 bg-gradient-to-br from-brand/15 via-slate-100 to-white">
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
            <p className="text-xs text-slate-500">{t(`catalogues.kind.${c.kind}`)} · {t("catalogues.countries", { count: c.countries.length })}{c.supplier_name ? ` · ${c.supplier_name}` : ""}</p>
          </div>
          <CatalogueStatus status={c.status} />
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
            <p>{t("catalogues.bundlesOnSale", { count: c.active_bundles })}</p>
            {c.below_cost > 0 && <p className="font-medium text-red-700">{t("catalogues.belowCount", { count: c.below_cost })}</p>}
            {c.cost_changes > 0 && <p className="font-medium text-amber-700">{t("catalogues.costChanged", { count: c.cost_changes })}</p>}
          </div>
        </div>
      </div>
    </Link>
  );
}
