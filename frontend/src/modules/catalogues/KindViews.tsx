import { ArrowLeft, ArrowRight, Eye, Pencil, Search, Wifi } from "lucide-react";
import { useAccountLinks } from "@/modules/network/scope";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Spinner, cx } from "@/ui";
import { Flag, useGeoNames } from "@/modules/geo/geo";
import { usePlans } from "./AllPlansPage";
import { Segmented } from "./CataloguesPage";
import { RowPlansEditor } from "./RowPlansEditor";
import { CatalogueStatus, KINDS, MarginChip, money, type Kind } from "./catalogues";

type Plan = Schemas["PlanItem"];
/** One country (single), region, global list or custom label of one catalogue, with its plans. */
type Row = { key: string; kind: Kind; name: string; iso: string | null; countries: string[]; catalogueId: string; catalogue: string; status: string; rate: number | null; plans: Plan[] };

const PAGE = 25;

/** A partner's catalogues seen the way the shop sells them, one type at a time: Single country
 *  lists every country with its rate and plans, Regional every region, Global the global lists
 *  under their own names, Custom label each label. Each row opens its catalogue. */
export function KindViews({ tenantId, kinds }: { tenantId: string; kinds: Record<Kind, number> }) {
  const t = useT();
  const links = useAccountLinks();
  const names = useGeoNames();
  const plans = usePlans(tenantId);
  const first = KINDS.find((k) => kinds[k] > 0) ?? "single";
  const [kind, setKind] = useState<Kind>(first);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const rows = useMemo(() => {
    const by = new Map<string, Row>();
    for (const p of plans.data?.items ?? []) {
      const k = `${p.catalogue_id}|${p.area}`;
      let r = by.get(k);
      if (!r) {
        const iso = p.kind === "single" ? p.area : null;
        r = {
          key: k, kind: p.kind as Kind, iso, countries: p.countries, catalogueId: p.catalogue_id, catalogue: p.catalogue_name, status: p.status, rate: p.rate_per_gb ?? null, plans: [],
          name: iso ? names.country({ iso2: iso, name: plans.data?.countries[iso] ?? iso }) : p.area_name || p.catalogue_name,
        };
        by.set(k, r);
      }
      r.plans.push(p);
    }
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name) || a.catalogue.localeCompare(b.catalogue));
  }, [plans.data, names]);
  if (plans.isPending) return <Spinner />;
  if (plans.error) return <Alert>{plans.error.message}</Alert>;
  const currency = plans.data.currency;
  const manage = plans.data.can_manage;
  const editing = open ? rows.find((r) => r.key === open) : undefined;
  const q = search.trim().toLowerCase();
  const shown = rows.filter((r) => r.kind === kind && (!q || r.name.toLowerCase().includes(q) || r.catalogue.toLowerCase().includes(q) || r.iso?.toLowerCase() === q));
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const at = Math.min(page, pages - 1);
  const slice = shown.slice(at * PAGE, (at + 1) * PAGE);
  const word = kind === "single" ? "single" : kind === "custom" ? "group" : "region";
  const count = (k: Kind) => new Set(rows.filter((r) => r.kind === k).map((r) => (r.iso ?? r.key))).size;

  return (
    <section className="rounded-2xl bg-white ring-1 ring-slate-200/80" data-testid="kind-views">
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-3">
        <Segmented value={kind} onChange={(k) => { setKind(k); setPage(0); }}
          options={KINDS.map((k) => [k, `${t(`catalogues.kind.${k}`)} · ${count(k)}`] as [Kind, string])} />
        <div className="relative min-w-[14rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} placeholder={t(`catalogues.views.find.${word}`)} aria-label={t(`catalogues.views.find.${word}`)}
            className="w-full rounded-xl border border-slate-200 py-2 pl-9 pr-3 text-sm focus:border-brand focus:outline-none" />
        </div>
      </div>
      <p className="px-4 pt-3 text-xs text-slate-500">{t(`catalogues.views.hint.${kind}`)}</p>
      {shown.length === 0 ? (
        <p className="px-4 py-10 text-center text-sm text-slate-500">{q ? t("catalogues.noMatch") : t(`catalogues.views.empty.${kind}`)}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="mt-2 w-full min-w-[760px] text-sm">
            <thead>
              <tr className="border-y border-slate-100 bg-slate-50/70 text-left text-[11px] font-medium uppercase tracking-wide text-slate-500">
                <th className="py-2 pl-4 pr-2">{t(`catalogues.views.col.${word}`)}</th>
                <th className="px-2 py-2 text-right">{t(kind === "single" ? "catalogues.views.ratePerGb" : "catalogues.views.avgPerGb")}</th>
                <th className="px-2 py-2">{t("catalogues.views.plans")}</th>
                <th className="px-2 py-2">{t("catalogues.views.catalogue")}</th>
                <th className="py-2 pl-2 pr-4 text-right"><span className="sr-only">{t("catalogues.views.edit")}</span></th>
              </tr>
            </thead>
            <tbody>
              {slice.map((r) => {
                const on = r.plans.filter((p) => p.on_sale).length;
                return (
                  <tr key={r.key} className="border-b border-slate-100 align-top last:border-0 hover:bg-slate-50/60">
                    <td className="py-2.5 pl-4 pr-2">
                      <Link to={links.catalogue(r.catalogueId)} className="flex items-center gap-2 font-medium text-slate-900 hover:text-brand">
                        {r.iso && <Flag iso2={r.iso} className="h-3 w-4 shrink-0 rounded-[2px]" />}{r.name}
                      </Link>
                      {!r.iso && <span className="text-xs text-slate-500">{t("catalogues.countries", { count: r.countries.length })}</span>}
                    </td>
                    <td className="px-2 py-2.5 text-right tabular-nums text-slate-700">
                      <Wifi className="mr-1 inline size-3 text-slate-400" />{r.rate != null ? money(r.rate, currency) : "—"}
                    </td>
                    <td className="px-2 py-2">
                      <div className="flex flex-wrap gap-1.5">
                        {r.plans.map((p) => (
                          <span key={p.bundle_id} title={p.cost != null ? `${t("catalogues.col.cost")} ${money(p.cost)}` : undefined}
                            className={cx("inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs ring-1", p.on_sale ? "bg-white ring-slate-200" : p.off ? "bg-slate-50 text-slate-400 line-through ring-slate-200" : "bg-slate-50 ring-slate-200")}>
                            <span className="font-medium">{p.data} · {t("catalogues.days", { count: p.validity_days })}</span>
                            <span className="font-semibold tabular-nums text-slate-900">{money(p.price)}</span>
                            {!p.off && <MarginChip m={p.margin} />}
                          </span>
                        ))}
                      </div>
                      <span className="mt-1 block text-[11px] text-slate-500">{t("catalogues.views.onSale", { on, total: r.plans.length })}</span>
                    </td>
                    <td className="px-2 py-2.5">
                      <Link to={links.catalogue(r.catalogueId)} className="block truncate text-slate-700 hover:text-brand">{r.catalogue}</Link>
                      <CatalogueStatus status={r.status} />
                    </td>
                    <td className="py-2.5 pl-2 pr-4 text-right">
                      <Button variant="secondary" onClick={() => setOpen(r.key)} aria-label={t("catalogues.views.editOf", { name: r.name })} data-testid="row-edit">
                        {manage ? <Pencil className="size-4" /> : <Eye className="size-4" />}{t(manage ? "catalogues.views.edit" : "catalogues.views.view")}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {editing && <RowPlansEditor key={editing.key} row={editing} tenantId={tenantId} currency={currency ?? null} manage={manage} onClose={() => setOpen(null)} />}
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-4 py-2 text-xs text-slate-500">
          <Button variant="secondary" disabled={at === 0} onClick={() => setPage(at - 1)} aria-label={t("catalogues.steps.back")}><ArrowLeft className="size-4" /></Button>
          {t("catalogues.grid.page", { from: at * PAGE + 1, to: Math.min(shown.length, (at + 1) * PAGE), total: shown.length })}
          <Button variant="secondary" disabled={at >= pages - 1} onClick={() => setPage(at + 1)} aria-label={t("catalogues.steps.next")}><ArrowRight className="size-4" /></Button>
        </div>
      )}
    </section>
  );
}
