import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, CircleDollarSign, Gift, Plus, RadioTower, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Check, Field, Modal, Select, Spinner, cx } from "@/ui";
import { money } from "./ResellerStock";

/** Ask the suppliers which of the reseller's plan SIMs are installed; mark some installed by hand. */
export function InstallActions({ tenantId, canMark }: { tenantId: string; canMark: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const [marking, setMarking] = useState(false);
  const check = useMutation({
    mutationFn: () => call(api.POST("/api/v1/resellers/{tenant_id}/sims/check", { params: { path: { tenant_id: tenantId } }, body: { limit: 200, only_printed: false } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["resellers"] }),
  });
  return (
    <div className="flex flex-wrap items-center gap-2" data-tour="reseller-installs">
      <Button variant="secondary" busy={check.isPending} onClick={() => check.mutate()}><RadioTower className="size-4" />{t("resellerAct.check")}</Button>
      {canMark && <Button variant="secondary" onClick={() => setMarking(true)}><BadgeCheck className="size-4" />{t("resellerAct.mark")}</Button>}
      {check.data && (
        <span className="text-sm text-slate-600">
          {t("resellerAct.checked", { n: check.data.checked, installed: check.data.installed.length })}
          {check.data.no_api.length > 0 && ` ${t("resellerAct.noApi", { names: check.data.no_api.join(", ") })}`}
        </span>
      )}
      {check.error && <Alert>{check.error.message}</Alert>}
      {marking && <MarkInstalled tenantId={tenantId} onClose={() => setMarking(false)} />}
    </div>
  );
}

function MarkInstalled({ tenantId, onClose }: { tenantId: string; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [sure, setSure] = useState(false);
  const run = useMutation({
    mutationFn: () => call(api.POST("/api/v1/resellers/{tenant_id}/sims/installed", { params: { path: { tenant_id: tenantId } }, body: { iccids: text.split(/[\s,;]+/).filter(Boolean), confirm: true } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["resellers"] }),
  });
  return (
    <Modal title={t("resellerAct.mark")} onClose={onClose}>
      {run.data ? (
        <div className="space-y-3">
          <Alert tone="success">{t("resellerAct.marked", { n: run.data.installed.length })}</Alert>
          {run.data.problems.length > 0 && <ul className="max-h-32 overflow-y-auto rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{run.data.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          <div className="flex justify-end"><Button onClick={onClose}>{t("common.done")}</Button></div>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">{t("resellerAct.markHint")}</p>
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-700">{t("resellerStock.iccids")}</span>
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} className="block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
          </label>
          <Check label={t("resellerAct.markSure")} checked={sure} onChange={setSure} />
          {run.error && <Alert>{run.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
            <Button disabled={!sure || !text.trim()} busy={run.isPending} onClick={() => run.mutate()}>{t("resellerAct.markGo")}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** What a reseller earned, what it is still owed and what it owes resellers below it. */
export function ResellerCommissions({ tenantId }: { tenantId: string }) {
  const t = useT();
  const qc = useQueryClient();
  const [show, setShow] = useState<"all" | "due" | "paid">("all");
  const q = useQuery({
    queryKey: ["resellers", tenantId, "commissions", show],
    queryFn: () => call(api.GET("/api/v1/resellers/{tenant_id}/commissions", { params: { path: { tenant_id: tenantId }, query: { show } } })),
  });
  const pay = useMutation({
    mutationFn: () => call(api.POST("/api/v1/resellers/{tenant_id}/commissions/pay", { params: { path: { tenant_id: tenantId } }, body: { all_due: true } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["resellers", tenantId, "commissions"] }),
  });
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const { totals, items, can_pay } = q.data;
  const cur = totals.currency;
  return (
    <section className="rounded-2xl border border-slate-200 bg-white" data-tour="reseller-commissions">
      <header className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3">
        <CircleDollarSign className="size-4 text-slate-400" />
        <h3 className="font-medium text-slate-900">{t("resellerAct.commission")}</h3>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <select value={show} onChange={(e) => setShow(e.target.value as typeof show)} aria-label={t("resellerStock.show")} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm">
            {(["all", "due", "paid"] as const).map((x) => <option key={x} value={x}>{t(`resellerAct.show.${x}`)}</option>)}
          </select>
          {can_pay && Number(totals.due) > 0 && <Button busy={pay.isPending} onClick={() => pay.mutate()}>{t("resellerAct.payAll", { amount: money(totals.due, cur) })}</Button>}
        </div>
      </header>
      <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-4">
        {([["earned", totals.earned], ["paid", totals.paid], ["due", totals.due], ["owing", totals.owing]] as const).map(([k, v]) => (
          <div key={k} className="rounded-xl bg-slate-50 px-3 py-2">
            <div className={cx("text-lg font-semibold tabular-nums", k === "due" ? "text-amber-700" : k === "owing" ? "text-rose-700" : "text-slate-900")}>{money(v, cur)}</div>
            <div className="text-xs text-slate-500">{t(`resellerAct.tot.${k}`)}</div>
          </div>
        ))}
      </div>
      {pay.error && <div className="px-4"><Alert>{pay.error.message}</Alert></div>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs font-medium uppercase tracking-wide text-slate-500">
            <tr><th className="px-4 py-2">ICCID</th><th className="px-4 py-2">{t("resellerStock.plan")}</th><th className="px-4 py-2 text-right">{t("resellerAct.price")}</th><th className="px-4 py-2 text-right">{t("resellerAct.commission")}</th><th className="px-4 py-2">{t("resellerAct.when")}</th><th className="px-4 py-2">{t("resellerStock.col.state")}</th></tr>
          </thead>
          <tbody>
            {items.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500">{t("resellerAct.none")}</td></tr>}
            {items.map((c) => (
              <tr key={c.id} className="border-t border-slate-50">
                <td className="px-4 py-2 font-mono text-xs">{c.iccid}</td>
                <td className="px-4 py-2">{c.plan_name}</td>
                <td className="px-4 py-2 text-right tabular-nums">{money(c.price, c.currency)}</td>
                <td className="px-4 py-2 text-right tabular-nums">{money(c.amount, c.currency)} <span className="text-xs text-slate-400">{c.kind === "percent" ? `${Number(c.rate)} %` : t("resellerAct.fixed")}</span></td>
                <td className="px-4 py-2 text-xs text-slate-500">{new Date(c.earned_at).toLocaleDateString()}</td>
                <td className="px-4 py-2"><span className={cx("inline-flex rounded-full px-2 py-0.5 text-xs font-medium", c.status === "paid" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800")}>{t(`resellerAct.status.${c.status}`)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

type Offer = Schemas["OfferOut"];

/** Bonus data offers on resellers' SIMs, set by this account. */
export function ResellerOffers({ resellers }: { resellers: { id: string; name: string; depth: number }[] }) {
  const t = useT();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["reseller-offers"], queryFn: () => call(api.GET("/api/v1/reseller-offers")) });
  const [edit, setEdit] = useState<Offer | "new" | null>(null);
  const del = useMutation({
    mutationFn: (id: string) => call(api.DELETE("/api/v1/reseller-offers/{offer_id}", { params: { path: { offer_id: id } } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["reseller-offers"] }),
  });
  return (
    <section className="rounded-2xl border border-slate-200 bg-white" data-tour="reseller-offers">
      <header className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3">
        <Gift className="size-4 text-slate-400" />
        <h3 className="font-medium text-slate-900">{t("resellerAct.offers")}</h3>
        <Button className="ml-auto" variant="secondary" onClick={() => setEdit("new")}><Plus className="size-4" />{t("resellerAct.newOffer")}</Button>
      </header>
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : q.data.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-slate-500">{t("resellerAct.noOffers")}</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {q.data.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <span className="grid size-9 place-items-center rounded-xl bg-amber-50 text-amber-600"><Gift className="size-4" /></span>
              <button type="button" onClick={() => setEdit(o)} className="min-w-0 flex-1 text-left">
                <span className="block font-medium text-slate-900">{o.name} <span className="text-amber-700">+{Number(o.bonus_pct)} %</span></span>
                <span className="block text-xs text-slate-500">
                  {[o.reseller_name ?? t("resellerAct.everyReseller"), o.plan_name ?? t("resellerAct.everyPlan"), o.iccids ? t("resellerAct.nIccids", { n: o.iccids }) : null,
                    o.ends_at ? t("resellerAct.until", { date: new Date(o.ends_at).toLocaleDateString() }) : null].filter(Boolean).join(" · ")}
                </span>
              </button>
              <span className={cx("rounded-full px-2 py-0.5 text-xs font-medium", o.live ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600")}>{t(o.live ? "resellerAct.live" : "resellerAct.notLive")}</span>
              <button type="button" onClick={() => del.mutate(o.id)} aria-label={t("common.delete")} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="size-4" /></button>
            </li>
          ))}
        </ul>
      )}
      {edit && <OfferForm offer={edit === "new" ? null : edit} resellers={resellers} onClose={() => setEdit(null)} />}
    </section>
  );
}

function OfferForm({ offer, resellers, onClose }: { offer: Offer | null; resellers: { id: string; name: string; depth: number }[]; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const direct = resellers.filter((r) => r.depth === 1);
  const [name, setName] = useState(offer?.name ?? "");
  const [rid, setRid] = useState(offer?.reseller_id ?? "");
  const [planKey, setPlanKey] = useState(offer?.bundle_id ? `${offer.bundle_id}.${offer.area}` : "");
  const [bonus, setBonus] = useState(offer ? String(Number(offer.bonus_pct)) : "20");
  const [ends, setEnds] = useState(offer?.ends_at ? offer.ends_at.slice(0, 10) : "");
  const [iccids, setIccids] = useState("");
  const [active, setActive] = useState(offer?.is_active ?? true);
  const plans = useQuery({
    queryKey: ["resellers", rid, "plans"], enabled: !!rid,
    queryFn: () => call(api.GET("/api/v1/resellers/{tenant_id}/plans", { params: { path: { tenant_id: rid } } })),
  });
  const plan = plans.data?.plans.find((p) => `${p.bundle_id}.${p.area}` === planKey);
  const save = useMutation({
    mutationFn: () => {
      const body = { name, area: "", reseller_id: rid || null, plan_id: plan?.id ?? null, bonus_pct: bonus, ends_at: ends ? `${ends}T23:59:59` : null,
        iccids: iccids.trim() || !offer ? iccids.split(/[\s,;]+/).filter(Boolean) : null, is_active: active };
      return offer
        ? call(api.PUT("/api/v1/reseller-offers/{offer_id}", { params: { path: { offer_id: offer.id } }, body }))
        : call(api.POST("/api/v1/reseller-offers", { body }));
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["reseller-offers"] }); onClose(); },
  });
  return (
    <Modal title={offer ? offer.name : t("resellerAct.newOffer")} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <p className="text-sm text-slate-600">{t("resellerAct.offerHint")}</p>
        <Field label={t("resellerAct.offerName")} required minLength={2} value={name} onChange={(e) => setName(e.target.value)} placeholder="Songkran +50 %" />
        <Select label={t("resellerAct.forReseller")} value={rid} onChange={(e) => { setRid(e.target.value); setPlanKey(""); }}
          options={[{ value: "", label: t("resellerAct.everyReseller") }, ...direct.map((r) => ({ value: r.id, label: r.name }))]} />
        {rid && (
          <Select label={t("resellerAct.forPlan")} value={planKey} onChange={(e) => setPlanKey(e.target.value)}
            options={[{ value: "", label: t("resellerAct.everyPlan") }, ...(plans.data?.plans ?? []).map((p) => ({ value: `${p.bundle_id}.${p.area}`, label: p.name }))]} />
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("resellerAct.bonus")} type="number" min={1} max={1000} required value={bonus} onChange={(e) => setBonus(e.target.value)} />
          <Field label={t("resellerAct.ends")} type="date" value={ends} onChange={(e) => setEnds(e.target.value)} />
        </div>
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-slate-700">{t("resellerAct.onlyIccids")}</span>
          <textarea value={iccids} onChange={(e) => setIccids(e.target.value)} rows={3} placeholder={offer?.iccids ? t("resellerAct.nIccids", { n: offer.iccids }) : ""} className="block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
        </label>
        <Check label={t("resellerAct.active")} checked={active} onChange={setActive} />
        {save.error && <Alert>{save.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={save.isPending}>{t("common.save")}</Button>
        </div>
      </form>
    </Modal>
  );
}
