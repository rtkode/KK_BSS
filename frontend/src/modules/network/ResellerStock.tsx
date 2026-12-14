import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CardSim, Link2, PackagePlus, Plus, Printer, Search, Tag, Trash2 } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { api, call, type Schemas } from "@/api/client";
import { InstallActions, ResellerCommissions } from "./ResellerActivity";
import { PrintVouchers, VoucherPrints } from "./ResellerVouchers";
import { ResellerPnl } from "./ResellerPnl";
import { useCan } from "@/app/access";
import { useT } from "@/i18n";
import { Alert, Button, Check, Field, Modal, Select, Spinner, cx } from "@/ui";

type Plan = Schemas["ResellerPlanOut"];
type Move = Schemas["ResellerMoveResult"];
type Show = "all" | "free" | "ready" | "printed" | "active";
const keys = (id: string) => ({
  plans: ["resellers", id, "plans"] as const,
  stock: ["resellers", id, "stock"] as const,
  sims: (show: Show, q: string, plan: string, page: number) => ["resellers", id, "sims", show, q, plan, page] as const,
});

export const money = (v: string | number | null | undefined, currency?: string | null) =>
  v == null ? "—" : `${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ""}`;

/**
 * A reseller's plans and SIM stock. The account straight above can give plans and SIMs and bind
 * plans to SIMs; everyone else who can see the reseller (the reseller itself included) reads.
 */
export function ResellerStock({ tenantId, own = false }: { tenantId: string; own?: boolean }) {
  const t = useT();
  const k = keys(tenantId);
  const plans = useQuery({ queryKey: k.plans, queryFn: () => call(api.GET("/api/v1/resellers/{tenant_id}/plans", { params: { path: { tenant_id: tenantId } } })) });
  const stock = useQuery({ queryKey: k.stock, queryFn: () => call(api.GET("/api/v1/resellers/{tenant_id}/stock", { params: { path: { tenant_id: tenantId } } })) });
  const [dialog, setDialog] = useState<null | "plans" | "give" | "bind" | "print">(null);
  const canPrint = useCan("tenants.manage", "inventory.manage");
  const canSeePrints = useCan("inventory.view");
  const [show, setShow] = useState<Show>("all");
  const can = !!plans.data?.can_manage;
  const lines = stock.data?.lines ?? [];
  const sum = lines.reduce((a, l) => ({ total: a.total + l.total, free: a.free + l.free, ready: a.ready + l.ready, printed: a.printed + l.printed, active: a.active + l.active }),
    { total: 0, free: 0, ready: 0, printed: 0, active: 0 });

  if (plans.isPending || stock.isPending) return <Spinner />;
  if (plans.error) return <Alert>{plans.error.message}</Alert>;
  if (stock.error) return <Alert>{stock.error.message}</Alert>;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5" data-tour="reseller-stock-tiles">
        {([["total", sum.total, "text-slate-800"], ["free", sum.free, "text-slate-600"], ["ready", sum.ready, "text-sky-600"], ["printed", sum.printed, "text-violet-600"], ["active", sum.active, "text-emerald-600"]] as const).map(([key, v, tone]) => (
          <button key={key} type="button" onClick={() => setShow(key === "total" ? "all" : key)}
            className={cx("rounded-2xl bg-white px-4 py-3 text-left shadow-card ring-1 ring-slate-200/70 transition hover:ring-slate-300", (show === key || (key === "total" && show === "all")) && "ring-2 ring-brand/40")}>
            <div className={cx("text-2xl font-semibold tabular-nums", tone)}>{v.toLocaleString()}</div>
            <div className="mt-0.5 text-xs font-medium text-slate-500">{t(`resellerStock.tile.${key}`)}</div>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {canPrint && <Button onClick={() => setDialog("print")}><Printer className="size-4" />{t("vouchers.print")}</Button>}
        <InstallActions tenantId={tenantId} canMark={can && !own} />
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white" data-tour="reseller-plans">
        <header className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3">
          <Tag className="size-4 text-slate-400" />
          <h3 className="font-medium text-slate-900">{t(own ? "resellerStock.myPlans" : "resellerStock.plans")}</h3>
          {can && (
            <div className="ml-auto flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setDialog("plans")}><Plus className="size-4" />{t("resellerStock.givePlans")}</Button>
              <Button variant="secondary" disabled={!plans.data.plans.length || !sum.free} onClick={() => setDialog("bind")}><Link2 className="size-4" />{t("resellerStock.bind")}</Button>
              <Button onClick={() => setDialog("give")}><PackagePlus className="size-4" />{t("resellerStock.give")}</Button>
            </div>
          )}
        </header>
        {plans.data.plans.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-slate-500">{t(own ? "resellerStock.noPlansOwn" : "resellerStock.noPlans")}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {plans.data.plans.map((p) => <PlanLine key={p.id} p={p} tenantId={tenantId} can={can} />)}
          </ul>
        )}
      </section>

      {lines.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white">
          <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-3"><CardSim className="size-4 text-slate-400" /><h3 className="font-medium text-slate-900">{t("resellerStock.bySupplier")}</h3></header>
          <table className="w-full text-sm">
            <thead className="text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr><th className="px-4 py-2">{t("resellerStock.col.supplier")}</th>{(["total", "free", "ready", "printed", "active"] as const).map((x) => <th key={x} className="px-4 py-2 text-right">{t(`resellerStock.tile.${x}`)}</th>)}</tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={`${l.supplier_id}-${l.form_factor}`} className="border-t border-slate-50">
                  <td className="px-4 py-2">{l.supplier_name} <span className="text-xs uppercase text-slate-400">{l.form_factor}</span></td>
                  {([l.total, l.free, l.ready, l.printed, l.active]).map((v, i) => <td key={i} className="px-4 py-2 text-right tabular-nums">{v.toLocaleString()}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <SimList tenantId={tenantId} show={show} setShow={setShow} plans={plans.data.plans} />

      <ResellerCommissions tenantId={tenantId} />
      {!own && <ResellerPnl tenantId={tenantId} />}
      {canSeePrints && <VoucherPrints tenantId={tenantId} />}

      {dialog === "plans" && <GivePlans tenantId={tenantId} have={plans.data.plans} onClose={() => setDialog(null)} />}
      {dialog === "give" && <GiveStock tenantId={tenantId} plans={plans.data.plans} pool={stock.data.pool} onClose={() => setDialog(null)} />}
      {dialog === "print" && <PrintVouchers tenantId={tenantId} plans={plans.data.plans} ready={sum.ready} onClose={() => setDialog(null)} />}
      {dialog === "bind" && <BindPlan tenantId={tenantId} plans={plans.data.plans} onClose={() => setDialog(null)} />}
    </div>
  );
}

export function planFacts(t: ReturnType<typeof useT>, p: Pick<Plan, "service" | "voice_minutes" | "sms_count" | "catalogue_name" | "supplier_name">) {
  const extras = [p.voice_minutes ? t("resellerStock.minutes", { n: p.voice_minutes }) : null, p.sms_count ? t("resellerStock.sms", { n: p.sms_count }) : null].filter(Boolean);
  return [p.catalogue_name, p.supplier_name, ...extras].filter(Boolean).join(" · ");
}

function PlanLine({ p, tenantId, can }: { p: Plan; tenantId: string; can: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const [ask, setAsk] = useState(false);
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/resellers/{tenant_id}/plans/{plan_id}", { params: { path: { tenant_id: tenantId, plan_id: p.id! } } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["resellers"] }); setAsk(false); },
  });
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3">
      <span className="grid size-9 place-items-center rounded-xl bg-sky-50 text-sky-600"><Tag className="size-4" /></span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-slate-900">{p.name}{p.custom && <CustomTag />}</span>
        <span className="block text-xs text-slate-500">{planFacts(t, p)}</span>
      </span>
      <span className="text-right text-sm">
        <span className="block font-medium tabular-nums text-slate-900">{money(p.price, p.currency)}</span>
        <span className="block text-xs text-slate-500">{t("resellerStock.planSims", { free: p.sims_free.toLocaleString(), used: p.sims_used.toLocaleString() })}</span>
      </span>
      {can && (ask ? (
        <span className="flex items-center gap-2 text-xs">
          <span className="text-slate-600">{t("resellerStock.removeAsk", { n: p.sims_free })}</span>
          <Button variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>{t("resellerStock.remove")}</Button>
          <Button variant="secondary" onClick={() => setAsk(false)}>{t("common.cancel")}</Button>
        </span>
      ) : (
        <button type="button" onClick={() => setAsk(true)} title={t("resellerStock.remove")} aria-label={t("resellerStock.remove")} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="size-4" /></button>
      ))}
      {remove.error && <Alert>{remove.error.message}</Alert>}
    </li>
  );
}

function SimList({ tenantId, show, setShow, plans }: { tenantId: string; show: Show; setShow: (s: Show) => void; plans: Plan[] }) {
  const t = useT();
  const [q, setQ] = useState("");
  const [plan, setPlan] = useState("");
  const [page, setPage] = useState(1);
  const sims = useQuery({
    queryKey: keys(tenantId).sims(show, q, plan, page),
    queryFn: () => call(api.GET("/api/v1/resellers/{tenant_id}/sims", { params: { path: { tenant_id: tenantId }, query: { show, q: q || undefined, plan: plan || undefined, page, size: 50 } } })),
  });
  const pages = Math.max(1, Math.ceil((sims.data?.total ?? 0) / 50));
  const state = (s: Schemas["ResellerSimRow"]) => s.installed_at || ["assigned", "active", "reserved"].includes(s.status) ? "active" : s.status !== "available" ? s.status : s.printed_at ? "printed" : s.plan_bundle_id ? "ready" : "free";
  return (
    <section className="rounded-2xl border border-slate-200 bg-white" data-tour="reseller-sims">
      <div className="flex flex-wrap items-end gap-2 border-b border-slate-100 p-3">
        <label className="relative min-w-[12rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder={t("resellerStock.searchIccid")} inputMode="numeric"
            className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
        </label>
        <select value={show} onChange={(e) => { setShow(e.target.value as Show); setPage(1); }} aria-label={t("resellerStock.show")} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
          {(["all", "free", "ready", "printed", "active"] as const).map((x) => <option key={x} value={x}>{t(`resellerStock.state.${x}`)}</option>)}
        </select>
        {plans.length > 0 && (
          <select value={plan} onChange={(e) => { setPlan(e.target.value); setPage(1); }} aria-label={t("resellerStock.plan")} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
            <option value="">{t("resellerStock.anyPlan")}</option>
            {plans.map((p) => <option key={p.id} value={`${p.bundle_id}.${p.area}`}>{p.name}</option>)}
          </select>
        )}
      </div>
      {sims.isPending ? <Spinner /> : sims.error ? <Alert>{sims.error.message}</Alert> : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                <tr><th className="px-4 py-2">ICCID</th><th className="px-4 py-2">{t("resellerStock.col.supplier")}</th><th className="px-4 py-2">{t("resellerStock.plan")}</th><th className="px-4 py-2">{t("resellerStock.col.state")}</th><th className="px-4 py-2">{t("resellerStock.col.since")}</th></tr>
              </thead>
              <tbody>
                {sims.data.items.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-500">{t("resellerStock.noSims")}</td></tr>}
                {sims.data.items.map((s) => {
                  const st = state(s);
                  return (
                    <tr key={s.id} className="border-t border-slate-50">
                      <td className="px-4 py-2 font-mono text-xs">{s.iccid}</td>
                      <td className="px-4 py-2">{s.supplier_name} <span className="text-xs uppercase text-slate-400">{s.form_factor}</span></td>
                      <td className="px-4 py-2">{s.plan_name ?? <span className="text-slate-400">—</span>}</td>
                      <td className="px-4 py-2"><StateChip state={st} /></td>
                      <td className="px-4 py-2 text-xs text-slate-500">{fmtDate(s.installed_at ?? s.activated_at ?? s.printed_at ?? s.allocated_at)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-4 py-2 text-sm">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t("resellerStock.prev")}</Button>
              <span className="text-slate-500">{page} / {pages}</span>
              <Button variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>{t("resellerStock.next")}</Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

const fmtDate = (v: string | null | undefined) => (v ? new Date(v).toLocaleDateString() : "—");

const TONE: Record<string, string> = {
  free: "bg-slate-100 text-slate-700", ready: "bg-sky-50 text-sky-700", printed: "bg-violet-50 text-violet-700", active: "bg-emerald-50 text-emerald-700",
};

function StateChip({ state }: { state: string }) {
  const t = useT();
  return <span className={cx("inline-flex rounded-full px-2 py-0.5 text-xs font-medium", TONE[state] ?? "bg-red-50 text-red-700")}>{t(`resellerStock.state.${state}`, { defaultValue: state })}</span>;
}

function useDone(onClose: () => void) {
  const qc = useQueryClient();
  return () => { void qc.invalidateQueries({ queryKey: ["resellers"] }); onClose(); };
}

function GivePlans({ tenantId, have, onClose }: { tenantId: string; have: Plan[]; onClose: () => void }) {
  const t = useT();
  const done = useDone(onClose);
  const opts = useQuery({ queryKey: ["resellers", tenantId, "plan-options"], queryFn: () => call(api.GET("/api/v1/resellers/{tenant_id}/plans/options", { params: { path: { tenant_id: tenantId } } })) });
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const owned = new Set(have.map((p) => `${p.bundle_id}.${p.area}`));
  const term = q.trim().toLowerCase();
  const list = (opts.data ?? []).filter((o) => !owned.has(`${o.bundle_id}.${o.area}`) && (!term || `${o.name} ${o.catalogue_name}`.toLowerCase().includes(term)));
  const save = useMutation({
    mutationFn: () => call(api.POST("/api/v1/resellers/{tenant_id}/plans", { params: { path: { tenant_id: tenantId } }, body: { items: [...picked].map((x) => { const [bundle_id, ...a] = x.split("."); return { bundle_id: bundle_id!, area: a.join(".") }; }) } })),
    onSuccess: done,
  });
  const toggle = (key: string) => setPicked((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const [custom, setCustom] = useState(false);
  if (custom) return <CustomPlan tenantId={tenantId} onBack={() => setCustom(false)} onClose={onClose} />;
  return (
    <Modal title={t("resellerStock.givePlans")} onClose={onClose} wide>
      <div className="mb-3 flex flex-wrap items-start gap-3">
        <p className="flex-1 text-sm text-slate-600">{t("resellerStock.givePlansHint")}</p>
        <Button variant="secondary" onClick={() => setCustom(true)}><Plus className="size-4" />{t("resellerStock.custom.new")}</Button>
      </div>
      <Field label={t("resellerStock.searchPlans")} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Japan" />
      <div className="mt-3 max-h-[50vh] overflow-y-auto rounded-xl ring-1 ring-slate-200">
        {opts.isPending ? <Spinner /> : list.length === 0 ? <p className="p-4 text-sm text-slate-500">{t("resellerStock.noOptions")}</p> : list.map((o) => {
          const key = `${o.bundle_id}.${o.area}`;
          return (
            <label key={key} className="flex cursor-pointer items-center gap-3 border-b border-slate-100 px-3 py-2 last:border-0 hover:bg-slate-50">
              <input type="checkbox" checked={picked.has(key)} onChange={() => toggle(key)} className="size-4 accent-brand" />
              <span className="min-w-0 flex-1"><span className="block text-sm font-medium text-slate-900">{o.name}{o.custom && <CustomTag />}</span><span className="block text-xs text-slate-500">{planFacts(t, o)}</span></span>
              <span className="text-sm tabular-nums text-slate-700">{money(o.price, o.currency)}</span>
            </label>
          );
        })}
      </div>
      {save.error && <div className="mt-3"><Alert>{save.error.message}</Alert></div>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
        <Button disabled={!picked.size} busy={save.isPending} onClick={() => save.mutate()}>{t("resellerStock.givePicked", { n: picked.size })}</Button>
      </div>
    </Modal>
  );
}

function CustomTag() {
  const t = useT();
  return <span className="ml-1.5 rounded-full bg-violet-50 px-1.5 py-0.5 text-[11px] font-medium text-violet-700">{t("resellerStock.custom.tag")}</span>;
}

/** A plan made for this reseller only: in one of your catalogues, but not in the shop. */
function CustomPlan({ tenantId, onBack, onClose }: { tenantId: string; onBack: () => void; onClose: () => void }) {
  const t = useT();
  const done = useDone(onClose);
  const cats = useQuery({ queryKey: ["resellers", tenantId, "plan-catalogues"], queryFn: () => call(api.GET("/api/v1/resellers/{tenant_id}/plans/catalogues", { params: { path: { tenant_id: tenantId } } })) });
  const [catId, setCatId] = useState("");
  const [area, setArea] = useState("");
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("5");
  // "UNL": unlimited data, costed on `amount` GB (default 1 GB for each day).
  const [unit, setUnit] = useState<"GB" | "MB" | "UNL">("GB");
  const [days, setDays] = useState("4");
  const [price, setPrice] = useState("");
  const c = cats.data?.find((x) => x.id === catId) ?? cats.data?.[0];
  const a = c?.areas.find((x) => x.key === area) ?? c?.areas[0];
  const save = useMutation({
    mutationFn: () => call(api.POST("/api/v1/resellers/{tenant_id}/plans/custom", { params: { path: { tenant_id: tenantId } },
      body: { catalogue_id: c!.id, area: a!.key, name: name.trim() || null, service: "data", data_amount: amount, data_unit: unit === "UNL" ? "GB" : unit, data_unlimited: unit === "UNL", validity_days: Number(days), price } })),
    onSuccess: done,
  });
  return (
    <Modal title={t("resellerStock.custom.title")} onClose={onClose}>
      {cats.isPending ? <Spinner /> : !cats.data?.length ? (
        <Alert tone="info">{t("resellerStock.custom.noCatalogues")}</Alert>
      ) : (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <p className="text-sm text-slate-600">{t("resellerStock.custom.hint")}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Select label={t("resellerStock.custom.catalogue")} value={c?.id ?? ""} onChange={(e) => { setCatId(e.target.value); setArea(""); }}
              options={cats.data.map((x) => ({ value: x.id, label: x.name }))} />
            <Select label={t("resellerStock.custom.area")} value={a?.key ?? ""} onChange={(e) => setArea(e.target.value)}
              options={(c?.areas ?? []).map((x) => ({ value: x.key, label: x.name }))} />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label={unit === "UNL" ? `${t("catalogues.pricedAs")} (GB)` : t("resellerStock.custom.data")} title={unit === "UNL" ? t("catalogues.pricedAsHint") : undefined} type="number" min={0.01} step="any" required value={amount} onChange={(e) => setAmount(e.target.value)} />
            <Select label={t("resellerStock.custom.unit")} value={unit} onChange={(e) => { const u = e.target.value as "GB" | "MB" | "UNL"; if (u === "UNL" && unit !== "UNL") setAmount(String(Number(days) || 1)); setUnit(u); }}
              options={[{ value: "GB", label: "GB" }, { value: "MB", label: "MB" }, { value: "UNL", label: t("catalogues.unlimited") }]} />
            <Field label={t("resellerStock.custom.days")} type="number" min={1} required value={days} onChange={(e) => setDays(e.target.value)} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("resellerStock.custom.price", { currency: c?.currency ?? "" })} type="number" min={0} step="0.01" required value={price} onChange={(e) => setPrice(e.target.value)} />
            <Field label={t("resellerStock.custom.name")} value={name} onChange={(e) => setName(e.target.value)} placeholder={`${a?.name ?? ""} ${unit === "UNL" ? t("catalogues.unlimited") : `${amount} ${unit}`} ${days} days`} />
          </div>
          {save.error && <Alert>{save.error.message}</Alert>}
          <div className="flex justify-between gap-2">
            <Button type="button" variant="secondary" onClick={onBack}>{t("resellerStock.prev")}</Button>
            <Button type="submit" busy={save.isPending} disabled={!price}>{t("resellerStock.custom.save")}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function Preview({ r, verb }: { r: Move | undefined; verb: string }): ReactNode {
  const t = useT();
  if (!r) return null;
  return (
    <div className="space-y-2">
      <Alert tone={r.matched ? "info" : "error"}>{t(r.applied ? "resellerStock.moved" : "resellerStock.wouldMove", { n: r.matched.toLocaleString(), of: r.held.toLocaleString(), verb })}</Alert>
      {r.problems.length > 0 && <ul className="max-h-32 overflow-y-auto rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{r.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
    </div>
  );
}

function HowMany({ by, setBy, qty, setQty, iccids, setIccids }: { by: "qty" | "iccids"; setBy: (b: "qty" | "iccids") => void; qty: string; setQty: (v: string) => void; iccids: string; setIccids: (v: string) => void }) {
  const t = useT();
  return (
    <>
      <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-sm">
        {(["qty", "iccids"] as const).map((x) => (
          <button key={x} type="button" onClick={() => setBy(x)} className={cx("rounded-md px-3 py-1", by === x ? "bg-white shadow-sm" : "text-slate-600")}>{t(`resellerStock.by.${x}`)}</button>
        ))}
      </div>
      {by === "qty"
        ? <Field label={t("resellerStock.quantity")} type="number" min={1} required value={qty} onChange={(e) => setQty(e.target.value)} />
        : (
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-700">{t("resellerStock.iccids")}</span>
            <textarea value={iccids} onChange={(e) => setIccids(e.target.value)} rows={5} className="block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
          </label>
        )}
    </>
  );
}

const splitIccids = (s: string) => s.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);

function GiveStock({ tenantId, plans, pool, onClose }: { tenantId: string; plans: Plan[]; pool: Schemas["ResellerPoolLine"][]; onClose: () => void }) {
  const t = useT();
  const done = useDone(onClose);
  const [line, setLine] = useState(pool[0] ? `${pool[0].supplier_id}|${pool[0].form_factor}` : "");
  const [planId, setPlanId] = useState("");
  const [by, setBy] = useState<"qty" | "iccids">("qty");
  const [qty, setQty] = useState("");
  const [iccids, setIccids] = useState("");
  const [supplier, form] = line.split("|");
  const body = (apply: boolean) => ({
    supplier_id: by === "qty" ? supplier || null : null, form_factor: by === "qty" ? (form as "esim" | "psim") || null : null,
    quantity: by === "qty" ? Number(qty) || null : null, iccids: by === "iccids" ? splitIccids(iccids) : [], plan_id: planId || null, apply,
  });
  const run = useMutation({
    mutationFn: (apply: boolean) => call(api.POST("/api/v1/resellers/{tenant_id}/stock/assign", { params: { path: { tenant_id: tenantId } }, body: body(apply) })),
    onSuccess: (r) => { if (r.applied) done(); },
  });
  const poolOpts = useMemo(() => pool.map((p) => ({ value: `${p.supplier_id}|${p.form_factor}`, label: `${p.supplier_name} · ${p.form_factor.toUpperCase()} · ${t("resellerStock.freeN", { n: p.free.toLocaleString() })}` })), [pool, t]);
  return (
    <Modal title={t("resellerStock.give")} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">{t("resellerStock.giveHint")}</p>
        {pool.length === 0 ? <Alert tone="info">{t("resellerStock.noPool")}</Alert> : (
          <>
            {by === "qty" && <Select label={t("resellerStock.from")} value={line} onChange={(e) => { setLine(e.target.value); run.reset(); }} options={poolOpts} />}
            <HowMany by={by} setBy={(b) => { setBy(b); run.reset(); }} qty={qty} setQty={(v) => { setQty(v); run.reset(); }} iccids={iccids} setIccids={(v) => { setIccids(v); run.reset(); }} />
            <Select label={t("resellerStock.withPlan")} value={planId} onChange={(e) => { setPlanId(e.target.value); run.reset(); }}
              options={[{ value: "", label: t("resellerStock.noPlanYet") }, ...plans.map((p) => ({ value: p.id!, label: p.name }))]} />
            <Preview r={run.data} verb={t("resellerStock.verbGive")} />
            {run.error && <Alert>{run.error.message}</Alert>}
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          {pool.length > 0 && (!run.data || run.data.applied ? (
            <Button busy={run.isPending} onClick={() => run.mutate(false)}>{t("resellerStock.check")}</Button>
          ) : (
            <Button busy={run.isPending} disabled={!run.data.matched} onClick={() => run.mutate(true)}>{t("resellerStock.giveN", { n: run.data.matched.toLocaleString() })}</Button>
          ))}
        </div>
      </div>
    </Modal>
  );
}

function BindPlan({ tenantId, plans, onClose }: { tenantId: string; plans: Plan[]; onClose: () => void }) {
  const t = useT();
  const done = useDone(onClose);
  const [planId, setPlanId] = useState(plans[0]?.id ?? "");
  const [by, setBy] = useState<"qty" | "iccids">("qty");
  const [qty, setQty] = useState("");
  const [iccids, setIccids] = useState("");
  const [rebind, setRebind] = useState(false);
  const run = useMutation({
    mutationFn: (apply: boolean) => call(api.POST("/api/v1/resellers/{tenant_id}/stock/bind", { params: { path: { tenant_id: tenantId } }, body: {
      plan_id: planId, quantity: by === "qty" ? Number(qty) || null : null, iccids: by === "iccids" ? splitIccids(iccids) : [], rebind, apply,
    } })),
    onSuccess: (r) => { if (r.applied) done(); },
  });
  return (
    <Modal title={t("resellerStock.bind")} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">{t("resellerStock.bindHint")}</p>
        <Select label={t("resellerStock.plan")} value={planId} onChange={(e) => { setPlanId(e.target.value); run.reset(); }} options={plans.map((p) => ({ value: p.id!, label: p.name }))} />
        <HowMany by={by} setBy={(b) => { setBy(b); run.reset(); }} qty={qty} setQty={(v) => { setQty(v); run.reset(); }} iccids={iccids} setIccids={(v) => { setIccids(v); run.reset(); }} />
        <Check label={t("resellerStock.rebind")} checked={rebind} onChange={(v) => { setRebind(v); run.reset(); }} />
        <Preview r={run.data} verb={t("resellerStock.verbBind")} />
        {run.error && <Alert>{run.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          {!run.data || run.data.applied ? (
            <Button busy={run.isPending} onClick={() => run.mutate(false)}>{t("resellerStock.check")}</Button>
          ) : (
            <Button busy={run.isPending} disabled={!run.data.matched} onClick={() => run.mutate(true)}>{t("resellerStock.bindN", { n: run.data.matched.toLocaleString() })}</Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
