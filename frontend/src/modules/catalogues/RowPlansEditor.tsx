import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAccountLinks } from "@/modules/network/scope";
import { ExternalLink, Pencil, RotateCcw, Save, ShieldCheck, Trash2, Undo2, Wifi } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Modal, cx } from "@/ui";
import { Flag } from "@/modules/geo/geo";
import { PriceInput, Switch, TypeChip, planKey, type Change } from "./AllPlansPage";
import { CatalogueStatus, MarginChip, catKeys, marginOf, money } from "./catalogues";
import { LiveConfirm } from "./LiveConfirm";

type Plan = Schemas["PlanItem"];
type PlansOut = Schemas["PlansOut"];

/** One row of the Catalogues page: a country, region, global list or label of one catalogue. */
export type EditRow = {
  name: string; iso: string | null; countries: string[]; catalogueId: string; catalogue: string; status: string;
  rate: number | null; plans: Plan[];
};

/**
 * The plans of one country (or region, list, label) in a popup: change a price, take a plan off
 * sale or put it back, or delete it here. Nothing is saved until the person confirms the list of
 * changes; a catalogue on sale also needs its name typed and the "authorised" tick.
 */
export function RowPlansEditor({ row, tenantId, currency, manage, onClose }: {
  row: EditRow; tenantId: string; currency: string | null; manage: boolean; onClose: () => void;
}) {
  const t = useT();
  const links = useAccountLinks();
  const qc = useQueryClient();
  const cur = currency ?? "";
  const [edits, setEdits] = useState<Record<string, Change>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [ask, setAsk] = useState(false);
  const live = row.status === "active";
  const byKey = new Map(row.plans.map((p) => [planKey(p), p]));
  const changes = Object.entries(edits).filter(([k]) => byKey.has(k));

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
  const now = (p: Plan) => {
    const c = edits[planKey(p)];
    return { price: c?.price ?? p.price ?? null, off: c?.off ?? p.off, gone: !!c?.delete, changed: !!c };
  };

  const save = useMutation({
    mutationFn: () => call(api.PATCH("/api/v1/catalogues/plans", {
      params: { query: { tenant_id: tenantId } },
      body: {
        confirm_live: true, confirm_below_cost: true,
        changes: changes.map(([k, c]) => {
          const p = byKey.get(k)!;
          if (c.delete) return { catalogue_id: p.catalogue_id, bundle_id: p.bundle_id, area: p.area, delete: true };
          return { catalogue_id: p.catalogue_id, bundle_id: p.bundle_id, area: p.area, price: c.price ?? null, off: c.off ?? null, delete: false };
        }),
      },
    })),
    onSuccess: (fresh: PlansOut) => {
      qc.setQueryData([...catKeys.all, "plans", tenantId], fresh);
      void qc.invalidateQueries({ queryKey: catKeys.all, predicate: (q) => q.queryKey[1] !== "plans" });
      onClose();
    },
  });

  const planName = (p: Plan) => `${p.bundle_name || p.data} · ${t("catalogues.days", { count: p.validity_days })}`;
  const lines = changes.flatMap(([k, c]) => {
    const p = byKey.get(k)!;
    const bundle = planName(p);
    const area = row.name;
    if (c.delete) return [t("catalogues.plans.deletedIn", { bundle, area })];
    const out: string[] = [];
    if (c.price != null) out.push(t("catalogues.live.areaPriceChanged", { bundle, area, from: money(p.price, cur), to: money(c.price, cur) }));
    if (c.off != null) out.push(t(c.off ? "catalogues.plans.offIn" : "catalogues.plans.onIn", { bundle, area }));
    return out;
  });
  const below = changes.filter(([k, c]) => {
    const p = byKey.get(k)!;
    const price = c.price ?? p.price;
    return !c.delete && price != null && p.cost != null && price < p.cost - 1e-9 && !(c.off ?? p.off);
  }).length;
  const onSale = row.plans.filter((p) => { const v = now(p); return live && !v.off && !v.gone && v.price != null && v.price > 0; }).length;

  return (
    <>
      <Modal title={row.name} onClose={onClose} wide="xl">
        <div data-testid="row-plans" className="space-y-4">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-slate-600">
            {row.iso && <Flag iso2={row.iso} className="h-4 w-6 rounded-[2px]" />}
            {!row.iso && <span>{t("catalogues.countries", { count: row.countries.length })}</span>}
            <span className="inline-flex items-center gap-1"><Wifi className="size-3.5 text-slate-400" />
              {t(row.iso ? "catalogues.views.ratePerGb" : "catalogues.views.avgPerGb")}: <b className="tabular-nums text-slate-900">{row.rate != null ? money(row.rate, cur) : "—"}</b>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Link to={links.catalogue(row.catalogueId)} className="inline-flex items-center gap-1 font-medium text-slate-900 hover:text-brand">
                {row.catalogue}<ExternalLink className="size-3.5" />
              </Link>
              <CatalogueStatus status={row.status} />
            </span>
            <span>{t("catalogues.views.onSale", { on: onSale, total: row.plans.length })}</span>
          </div>
          {!manage && <Alert tone="info">{t("catalogues.views.readOnly")}</Alert>}
          <div className="-mx-6 max-h-[58vh] overflow-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="sticky top-0 z-10 bg-white">
                <tr className="border-b border-slate-100 text-left text-[11px] font-medium uppercase tracking-wide text-slate-400">
                  <th className="px-6 py-2">{t("catalogues.plans.col.plan")}</th>
                  <th className="px-3 py-2 text-right">{t("catalogues.plans.col.cost")}</th>
                  <th className="px-3 py-2 text-right">{t("catalogues.plans.col.price")}</th>
                  <th className="px-3 py-2 text-right">{t("catalogues.plans.col.margin")}</th>
                  <th className="px-3 py-2 text-right">{t("catalogues.plans.col.active")}</th>
                  <th className="px-6 py-2 text-right"><span className="sr-only">{t("catalogues.plans.delete")}</span></th>
                </tr>
              </thead>
              <tbody>
                {row.plans.map((p) => {
                  const k = planKey(p);
                  const v = now(p);
                  const name = planName(p);
                  return (
                    <tr key={k} className={cx("border-b border-slate-50 last:border-0", v.changed && "bg-amber-50/60", v.gone && "bg-rose-50/60", v.off && !v.changed && "opacity-60")}>
                      <td className={cx("px-6 py-2.5", v.gone && "line-through decoration-rose-400")}>
                        <span className="flex items-center gap-2 whitespace-nowrap font-medium text-slate-800">{p.bundle_name || p.data} <TypeChip p={p} /></span>
                        <div className="text-xs text-slate-500">
                          {t("catalogues.days", { count: p.validity_days })}
                          {p.bundle_name && ` · ${p.data}`}
                          {p.service === "full" && ` · ${t("catalogues.live.voiceSms", { minutes: p.voice_minutes ?? 0, sms: p.sms_count ?? 0 })}`}
                        </div>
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
                        {edits[k]?.price != null && <div className="text-[11px] text-slate-400 line-through">{money(p.price, cur)}</div>}
                      </td>
                      <td className="px-3 py-2.5 text-right"><MarginChip m={marginOf(p.cost, v.price)} /></td>
                      <td className="px-3 py-2.5 text-right">
                        <Switch on={!v.off} disabled={!manage || v.gone} label={t("catalogues.plans.switch", { plan: name })} onChange={(on) => edit(p, { off: !on })} />
                      </td>
                      <td className="px-6 py-2.5 text-right">
                        {v.gone ? (
                          <button type="button" onClick={() => edit(p, { delete: false })} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100">
                            <Undo2 className="size-3.5" />{t("catalogues.plans.undoDelete")}
                          </button>
                        ) : (
                          <button type="button" disabled={!manage} onClick={() => edit(p, { delete: true })} aria-label={t("catalogues.plans.deleteOf", { plan: name })}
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
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-4">
            {changes.length > 0 ? (
              <>
                <span className="mr-auto text-sm text-amber-800">{t("catalogues.plans.pending", { count: changes.length })}</span>
                <Button variant="secondary" onClick={() => setEdits({})}><RotateCcw className="size-4" />{t("catalogues.plans.discard")}</Button>
                <Button onClick={() => setAsk(true)} data-testid="row-plans-save"><Save className="size-4" />{t("catalogues.plans.save")}</Button>
              </>
            ) : (
              <Button variant="secondary" onClick={onClose}>{t("catalogues.plans.close")}</Button>
            )}
          </div>
        </div>
      </Modal>
      {ask && live && (
        <LiveConfirm kind="update" name={row.catalogue} lines={lines} below={below} busy={save.isPending} error={save.error?.message}
          onConfirm={() => save.mutate()} onClose={() => setAsk(false)} />
      )}
      {ask && !live && (
        <Modal title={t("catalogues.views.confirmTitle")} onClose={() => setAsk(false)} wide>
          <div className="space-y-4" data-testid="row-plans-confirm">
            <p className="text-sm text-slate-600">{t("catalogues.views.confirmIntro", { name: row.catalogue })}</p>
            <ul className="space-y-1 rounded-xl border border-slate-200 p-4 text-sm text-slate-700">
              {lines.map((l, i) => <li key={i} className="flex gap-2"><span className="text-slate-400">•</span><span>{l}</span></li>)}
            </ul>
            {below > 0 && <p className="text-sm font-medium text-red-700">{t("catalogues.live.below", { count: below })}</p>}
            {save.error && <Alert>{save.error.message}</Alert>}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setAsk(false)}>{t("common.cancel")}</Button>
              <Button busy={save.isPending} onClick={() => save.mutate()}><ShieldCheck className="size-4" />{t("catalogues.views.confirmGo")}</Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
