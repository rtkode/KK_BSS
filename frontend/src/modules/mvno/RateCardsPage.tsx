import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowRight, Wand2 } from "lucide-react";
import { useState } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { api, call, ApiError, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { NeedBar, StatePill, StateLegend, byState, legendOf, stateCard, type CardState } from "@/app/CardState";
import { useT } from "@/i18n";
import { partnerArea } from "@/modules/network/scope";
import { Alert, Button, Card, Check, Field, Spinner, cx } from "@/ui";
import { Allowance, DriftNote, FirmConfirm, MarginInput, PanelHead, decimals, money, mvnoKeys, priceWith, termLabel, useMvnoChanged, useMvnoLinks, useRateCard, type Margin, type OfferPackage, type RateCard } from "./mvno";
import { PackagePlaces } from "./PackagesPage";

type Row = Schemas["MvnoCardRow"];
const stateOf = (r: Row): CardState => (r.status === "active" ? (r.drift ? "part" : "live") : r.status ? "part" : "off");

/** /mvno/rate-cards: what each partner right below pays. */
export function MvnoRateCardsPage() {
  const t = useT();
  const links = useMvnoLinks();
  const q = useQuery({ queryKey: mvnoKeys.cards, queryFn: () => call(api.GET("/api/v1/mvno/rate-cards")) });
  const [pick, setPick] = useState<CardState | null>(null);
  const rows = q.data ?? [];
  return (
    <div>
      <PageHeader refresh title={t("mvno.cards.title")} subtitle={t("mvno.cards.subtitle")} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : rows.length === 0 ? (
        <Card><p className="text-center text-sm text-slate-600">{t("mvno.cards.none")} <Link to="/network" className="font-medium text-brand">{t("mvno.cards.openPartners")}</Link></p></Card>
      ) : (
        <div className="space-y-4">
          <StateLegend value={pick} onPick={setPick} items={legendOf(rows, stateOf, { live: t("mvno.cards.live"), part: t("mvno.cards.part"), off: t("mvno.cards.off") })} />
          <div data-tour="mvno-cards" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {byState(rows.filter((r) => !pick || stateOf(r) === pick), stateOf).map((r) => {
              const st = stateOf(r);
              return (
                <Link key={r.tenant_id} to={links.card(r.tenant_id)} data-state={st} className={cx("flex flex-col rounded-2xl bg-white ring-1 ring-slate-200/80 transition hover:shadow-md", stateCard(st))}>
                  <div className="flex items-start justify-between gap-2 p-4">
                    <div className="min-w-0">
                      <h3 className="truncate text-sm font-semibold text-slate-900">{r.name}</h3>
                      <p className="mt-1 text-3xl font-semibold tabular-nums">{r.margin != null ? `${r.margin}%` : "—"}</p>
                      <p className="text-xs text-slate-500">{t("mvno.cards.marginNote", { count: r.packages })}</p>
                    </div>
                    <StatePill state={st}>{t(r.status === "active" ? (r.drift ? "mvno.cards.costsMoved" : "mvno.cards.inUse") : r.status ? "mvno.cards.draft" : "mvno.cards.notSet")}</StatePill>
                  </div>
                  {st === "off" ? <NeedBar className="mt-auto" action={<>{t("mvno.setUp")}<ArrowRight className="size-3.5" /></>}>{t("mvno.need.rateCard")}</NeedBar>
                    : <p className="mt-auto border-t border-slate-100 px-4 py-2 text-xs text-slate-500">{t("mvno.activeNumbers", { count: r.subscribers })}</p>}
                </Link>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** A partner's MVNO rate card, inside the partner's own page. */
export function MvnoRateCardPanel({ tenantId }: { tenantId: string }) {
  const t = useT();
  const q = useRateCard(tenantId);
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const { name, parent_name: parent, can_edit: can, status } = q.data;
  return (
    <>
      <PanelHead title={t("mvno.card.title", { name })} hint={t("mvno.card.from", { name, parent })}
        actions={can && status === "active" ? <Link to={partnerArea(tenantId, "mvnoPlans")} className="inline-flex items-center gap-1 text-sm font-medium text-brand">{t("mvno.card.toPlans", { name })}<ArrowRight className="size-4" /></Link> : undefined} />
      <CardForm key={q.dataUpdatedAt} tenantId={tenantId} d={q.data} />
    </>
  );
}

/** /mvno/rate-cards/:tenantId: the caller's own card; a partner's opens inside the partner. */
export function MvnoRateCardPage() {
  const t = useT();
  const { tenantId = "" } = useParams();
  const links = useMvnoLinks();
  const inside = links.inside(tenantId);
  const q = useRateCard(tenantId, !inside);
  if (inside) return <Navigate replace to={links.card(tenantId)} />;
  return (
    <div>
      <PageHeader title={q.data ? t(q.data.can_edit ? "mvno.card.title" : "mvno.card.mine", { name: q.data.name }) : t("mvno.cards.title")} subtitle={q.data ? t(q.data.can_edit ? "mvno.card.subtitle" : "mvno.card.mineSubtitle", { name: q.data.name, parent: q.data.parent_name }) : undefined}
        actions={<Link to={q.data?.can_edit ? "/mvno/rate-cards" : "/mvno"} className="text-sm font-medium text-slate-600 hover:text-slate-900">{t("mvno.back")}</Link>} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : <CardForm key={q.dataUpdatedAt} tenantId={tenantId} d={q.data} />}
    </div>
  );
}

type Line = { on: boolean; type: Margin; value: string };
const key = (p: string, term: number) => `${p}:${term}`;

function CardForm({ tenantId, d }: { tenantId: string; d: RateCard }) {
  const t = useT();
  const changed = useMvnoChanged();
  const can = d.can_edit;
  const [currency, setCurrency] = useState(d.currency ?? d.default_currency ?? d.packages[0]?.currency ?? "USD");
  const [roaming, setRoaming] = useState(String(d.roaming_margin));
  const [lines, setLines] = useState<Record<string, Line>>(() => Object.fromEntries(d.lines.map((l) => [key(l.package_id, l.term), { on: true, type: l.margin_type as Margin, value: String(Number(l.margin_value)) }])));
  const [every, setEvery] = useState("20");
  const [firm, setFirm] = useState<"save" | "refresh" | null>(null);
  const usable = d.packages.filter((p) => p.currency === currency);
  const at = (p: OfferPackage, term: number): Line => lines[key(p.id, term)] ?? { on: false, type: "percent", value: every || "20" };
  const set = (p: OfferPackage, term: number, x: Partial<Line>) => setLines((o) => ({ ...o, [key(p.id, term)]: { ...at(p, term), ...x } }));
  const picked = usable.flatMap((p) => p.terms.filter((x) => at(p, x.term).on).map((x) => ({ p, x, l: at(p, x.term) })));
  const applyAll = () => setLines(Object.fromEntries(usable.flatMap((p) => p.terms.map((x) => [key(p.id, x.term), { on: true, type: "percent" as Margin, value: every }]))));
  const save = useMutation({
    mutationFn: (status: "draft" | "active") => call(api.PUT("/api/v1/mvno/rate-cards/{tenant_id}", {
      params: { path: { tenant_id: tenantId } },
      body: { currency, status, roaming_margin: Number(roaming) || 0, confirm_live: status === "active" || d.status === "active",
        lines: picked.map(({ p, x, l }) => ({ package_id: p.id, term: x.term as 1 | 3 | 6 | 12, margin_type: l.type, margin_value: l.value })) },
    })),
    onSuccess: () => { setFirm(null); changed(); },
  });
  const refresh = useMutation({
    mutationFn: () => call(api.POST("/api/v1/mvno/rate-cards/{tenant_id}/refresh", { params: { path: { tenant_id: tenantId } }, body: { confirm_live: true } })),
    onSuccess: () => { setFirm(null); changed(); },
  });
  const err = (save.error ?? refresh.error) as ApiError | null;
  if (!d.packages.length && !d.lines.length) {
    return <Card><p className="text-center text-sm text-slate-600">{can
      ? <>{t(d.suppliers_assigned ? "mvno.card.noPackages" : "mvno.card.noSupplier")} <Link className="font-medium text-brand" to={d.suppliers_assigned ? "/mvno/packages" : `/network/${tenantId}?tab=suppliers`}>{t(d.suppliers_assigned ? "mvno.packages.title" : "mvno.card.assign")}</Link></>
      : t("mvno.card.waiting", { parent: d.parent_name })}</p></Card>;
  }
  return (
    <div className="space-y-5">
      <DriftNote rows={d.drift} currency={d.currency} canEdit={can} busy={refresh.isPending} onRefresh={() => setFirm("refresh")} />
      {err && !firm && <Alert>{err.message}</Alert>}
      {can && (
        <Card>
          <div data-tour="mvno-card-margin" className="grid items-end gap-4 sm:grid-cols-[7rem_1fr_1fr]">
            <Field label={t("mvno.currency")} name="card_currency" maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
            <div>
              <p className="mb-1.5 text-sm font-medium text-slate-700">{t("mvno.card.every")}</p>
              <div className="flex gap-2">
                <MarginInput label={t("mvno.card.every")} type="percent" value={every} currency={currency} onType={() => undefined} onValue={setEvery} />
                <Button type="button" variant="secondary" onClick={applyAll}><Wand2 className="size-4" />{t("mvno.card.applyAll")}</Button>
              </div>
            </div>
            <Field label={t("mvno.card.roaming")} name="roaming_margin" inputMode="decimal" value={roaming} onChange={(e) => setRoaming(decimals(e.target.value))} hint={t("mvno.card.roamingHint")} trailing={<span className="pr-2 text-sm text-slate-400">%</span>} />
          </div>
          {usable.length < d.packages.length && <p className="mt-3 text-xs text-amber-700">{t("mvno.card.otherCurrency", { count: d.packages.length - usable.length, currency })}</p>}
        </Card>
      )}
      <div data-tour="mvno-card-lines" className="grid gap-3 *:min-w-0 xl:grid-cols-2">
        {(can ? usable : d.packages).map((p) => (
          <article key={p.id} className="rounded-2xl bg-white p-4 ring-1 ring-slate-200/80">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0"><h3 className="truncate text-sm font-semibold text-slate-900">{p.name}</h3>
                <p className="text-xs text-slate-500"><PackagePlaces codes={p.countries} region={p.region_name} /></p></div>
              {p.supplier_name && <span className="shrink-0 text-xs text-slate-400">{p.supplier_name}</span>}
            </div>
            <Allowance x={p} className="mt-3" />
            <div className="mt-3 overflow-x-auto"><table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-500"><tr><th className="py-1 font-medium">{t("mvno.termHead")}</th><th className="py-1 font-medium">{t(can ? "mvno.cost" : "mvno.youPay")}</th>{can && <><th className="py-1 font-medium">{t("mvno.marginHead")}</th><th className="py-1 text-right font-medium">{t("mvno.partnerPays")}</th></>}</tr></thead>
              <tbody>
                {p.terms.map((x) => {
                  const l = at(p, x.term);
                  const price = priceWith(x.cost, l.type, l.value);
                  const low = price != null && price < Number(x.cost);
                  return (
                    <tr key={x.term} className="border-t border-slate-100">
                      <td className="py-2 pr-2">{can ? <Check label={termLabel(t, x.term)} checked={l.on} onChange={(v) => set(p, x.term, { on: v })} /> : termLabel(t, x.term)}</td>
                      <td className="py-2 pr-2 tabular-nums">{money(x.cost, p.currency)}</td>
                      {can && <td className="py-2 pr-2"><MarginInput label={`${p.name} ${termLabel(t, x.term)}`} disabled={!l.on} type={l.type} value={l.value} currency={currency} onType={(v) => set(p, x.term, { type: v })} onValue={(v) => set(p, x.term, { value: v })} /></td>}
                      {can && <td className={cx("py-2 text-right font-semibold tabular-nums", !l.on ? "text-slate-300" : low ? "text-red-600" : "text-slate-900")}>{l.on ? money(price, currency) : "—"}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table></div>
          </article>
        ))}
      </div>
      {can && (
        <div className="sticky bottom-3 z-10 flex flex-wrap items-center gap-2 rounded-2xl bg-white/95 p-3 shadow-lg ring-1 ring-slate-200 backdrop-blur">
          <span className="min-w-0 flex-1 text-sm text-slate-600">{t("mvno.card.picked", { count: picked.length })}</span>
          {d.status !== "active" && <Button variant="secondary" busy={save.isPending && !firm} onClick={() => save.mutate("draft")}>{t("mvno.saveDraft")}</Button>}
          <Button disabled={!picked.length} onClick={() => { save.reset(); setFirm("save"); }}>{t(d.status === "active" ? "mvno.card.update" : "mvno.card.use")}</Button>
        </div>
      )}
      {firm && <FirmConfirm title={t(firm === "refresh" ? "mvno.drift.refresh" : "mvno.card.confirmTitle")} intro={t("mvno.card.confirmIntro", { name: d.name })} name={d.name} go={t(firm === "refresh" ? "mvno.drift.refresh" : "mvno.card.use")}
        lines={firm === "save" ? picked.map(({ p, x, l }) => `${p.name}, ${termLabel(t, x.term)}: ${money(x.cost, currency)} → ${money(priceWith(x.cost, l.type, l.value), currency)}`) : undefined}
        busy={save.isPending || refresh.isPending} error={err?.message} onConfirm={() => (firm === "refresh" ? refresh.mutate() : save.mutate("active"))} onClose={() => setFirm(null)} />}
    </div>
  );
}
