import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, History, Pencil, Smartphone, Trash2, Wifi, RefreshCcw, CreditCard } from "lucide-react";
import { useState, type ReactNode } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Modal, Spinner, cx } from "@/ui";
import { fmtDay, today } from "./rates";

export type ChargeKey =
  | "esim_activation" | "psim_activation" | "psim_delivery" | "plan_charge"
  | "monthly_recharge" | "network_fee_esim" | "network_fee_recharge";

/** The charges in groups, as the supplier's contract usually lists them. */
export const CHARGE_GROUPS: { key: "sim" | "recharge" | "network"; icon: ReactNode; charges: ChargeKey[] }[] = [
  { key: "sim", icon: <Smartphone className="size-4" />, charges: ["esim_activation", "psim_activation", "psim_delivery"] },
  { key: "recharge", icon: <RefreshCcw className="size-4" />, charges: ["plan_charge", "monthly_recharge"] },
  { key: "network", icon: <Wifi className="size-4" />, charges: ["network_fee_esim", "network_fee_recharge"] },
];
export const CHARGE_KEYS: ChargeKey[] = CHARGE_GROUPS.flatMap((g) => g.charges);

export const fmtCharge = (v: number | null | undefined, currency?: string) =>
  v == null ? "—" : `${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}${currency ? ` ${currency}` : ""}`;

type Policy = Schemas["PolicyOut"];
const key = (sid: string, type: string) => ["supplier-charges", sid, type] as const;

/** Suppliers > (a supplier) > Rate card: the supplier's fixed charges for one type. */
export function SupplierCharges({ supplierId, supplyType, canManage }: { supplierId: string; supplyType: string; canManage: boolean }) {
  const t = useT();
  const q = useQuery({
    queryKey: key(supplierId, supplyType),
    queryFn: () => call(api.GET("/api/v1/suppliers/{supplier_id}/charges", { params: { path: { supplier_id: supplierId }, query: { type: supplyType } } })),
  });
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  if (q.isPending) return <div className="mb-6"><Spinner /></div>;
  if (q.error) return <div className="mb-6"><Alert>{q.error.message}</Alert></div>;
  const d = q.data;
  const cur = d.current;
  const scheduled = d.policies.filter((p) => p.state === "scheduled").sort((a, b) => a.effective_from.localeCompare(b.effective_from));
  const currency = cur?.currency ?? d.currency ?? "USD";

  return (
    <section data-tour="sr-charges" className="mb-6 rounded-2xl border border-slate-200 bg-white p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-[0.95rem] font-semibold tracking-tight text-slate-900"><CreditCard className="size-4 text-brand" />{t("charges.title")}</h2>
          <p className="mt-0.5 text-xs text-slate-500">{cur ? t("charges.since", { date: fmtDay(cur.effective_from), currency }) : t("charges.none")}</p>
        </div>
        <div className="flex gap-2">
          {d.policies.length > 0 && <Button variant="secondary" onClick={() => setHistory(!history)}><History className="size-4" />{t("charges.history")}</Button>}
          {canManage && <Button variant={cur ? "secondary" : "primary"} onClick={() => setEditing(true)}><Pencil className="size-4" />{cur ? t("charges.edit") : t("charges.set")}</Button>}
        </div>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        {CHARGE_GROUPS.map((g) => (
          <div key={g.key} className="rounded-xl bg-slate-50/80 p-3 ring-1 ring-slate-200/70">
            <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">{g.icon}{t(`charges.group.${g.key}`)}</div>
            <dl className="space-y-1.5">
              {g.charges.map((c) => {
                const v = cur?.charges[c];
                return (
                  <div key={c} className="flex items-baseline justify-between gap-2 text-sm">
                    <dt className="text-slate-600" title={t(`charges.hint.${c}`)}>{t(`charges.name.${c}`)}</dt>
                    <dd className={cx("tabular-nums", v == null ? "text-slate-400" : "font-semibold text-slate-900")}>{v == null ? t("charges.notCharged") : fmtCharge(v, currency)}</dd>
                  </div>
                );
              })}
            </dl>
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-slate-500">{t("charges.passDown")}</p>
      {scheduled.map((p) => (
        <div key={p.id} className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-sky-50 px-3 py-2 text-sm text-sky-900 ring-1 ring-sky-200">
          <CalendarClock className="size-4" />{t("charges.scheduled", { date: fmtDay(p.effective_from) })}
          <span className="text-xs text-sky-800">{CHARGE_KEYS.filter((c) => p.charges[c] != null).map((c) => `${t(`charges.name.${c}`)} ${fmtCharge(p.charges[c], p.currency)}`).join(" · ")}</span>
        </div>
      ))}
      {history && <PolicyHistory policies={d.policies} supplierId={supplierId} supplyType={supplyType} canManage={canManage} />}
      {editing && <EditCharges supplierId={supplierId} supplyType={supplyType} current={cur ?? null} currency={currency} onClose={() => setEditing(false)} />}
    </section>
  );
}

function PolicyHistory({ policies, supplierId, supplyType, canManage }: { policies: Policy[]; supplierId: string; supplyType: string; canManage: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: (id: string) => call(api.DELETE("/api/v1/suppliers/{supplier_id}/charges/{policy_id}", { params: { path: { supplier_id: supplierId, policy_id: id } } })),
    onSuccess: (d) => qc.setQueryData(key(supplierId, supplyType), d),
  });
  return (
    <div className="-mx-5 mt-4 overflow-x-auto border-t border-slate-100">
      {remove.error && <div className="px-5 pt-3"><Alert>{remove.error.message}</Alert></div>}
      <table className="w-full min-w-[760px] text-sm">
        <thead>
          <tr className="text-left text-xs font-medium uppercase tracking-wide text-slate-500">
            <th className="py-2 pl-5 pr-3">{t("charges.from")}</th>
            {CHARGE_KEYS.map((c) => <th key={c} className="px-2 py-2 text-right">{t(`charges.short.${c}`)}</th>)}
            <th className="py-2 pl-2 pr-5" />
          </tr>
        </thead>
        <tbody>
          {policies.map((p) => (
            <tr key={p.id} className="border-t border-slate-100">
              <td className="py-2 pl-5 pr-3">
                <span className="font-medium text-slate-900">{fmtDay(p.effective_from)}</span>{" "}
                <span className={cx("ml-1 rounded-full px-2 py-0.5 text-xs", p.state === "current" ? "bg-emerald-50 text-emerald-700" : p.state === "scheduled" ? "bg-sky-50 text-sky-700" : "bg-slate-100 text-slate-500")}>{t(`charges.state.${p.state}`)}</span>
                <span className="block text-xs text-slate-500">{p.created_by}</span>
              </td>
              {CHARGE_KEYS.map((c) => <td key={c} className="px-2 py-2 text-right tabular-nums">{fmtCharge(p.charges[c])}</td>)}
              <td className="py-2 pl-2 pr-5 text-right">
                {canManage && p.state === "scheduled" && <button type="button" aria-label={t("charges.remove")} title={t("charges.remove")} onClick={() => remove.mutate(p.id)} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="size-4" /></button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EditCharges({ supplierId, supplyType, current, currency, onClose }: {
  supplierId: string; supplyType: string; current: Policy | null; currency: string; onClose: () => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [vals, setVals] = useState<Record<string, string>>(() =>
    Object.fromEntries(CHARGE_KEYS.map((c) => [c, current?.charges[c] != null ? String(current.charges[c]) : ""])));
  const [from, setFrom] = useState(today());
  const [cur, setCur] = useState(currency);
  const [notes, setNotes] = useState("");
  const bad = CHARGE_KEYS.filter((c) => vals[c] !== "" && !(Number(vals[c]) >= 0));
  const save = useMutation({
    mutationFn: () => call(api.POST("/api/v1/suppliers/{supplier_id}/charges", {
      params: { path: { supplier_id: supplierId } },
      body: {
        supply_type: supplyType, effective_from: from, currency: cur.toUpperCase(), notes: notes.trim() || null,
        charges: Object.fromEntries(CHARGE_KEYS.map((c) => [c, vals[c] === "" ? null : Number(vals[c])])),
      },
    })),
    onSuccess: (d) => { qc.setQueryData(key(supplierId, supplyType), d); onClose(); },
  });
  return (
    <Modal title={t("charges.editTitle")} onClose={onClose} wide>
      <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); if (!bad.length) save.mutate(); }}>
        <p className="text-sm text-slate-600">{t("charges.editIntro")}</p>
        {CHARGE_GROUPS.map((g) => (
          <section key={g.key}>
            <h3 className="mb-2 flex items-center gap-1.5 text-sm font-medium text-slate-700">{g.icon}{t(`charges.group.${g.key}`)}</h3>
            <div className="grid gap-3 sm:grid-cols-3">
              {g.charges.map((c) => (
                <label key={c} className="block text-sm">
                  <span className="mb-1 block font-medium text-slate-700">{t(`charges.name.${c}`)}</span>
                  <span className="relative block">
                    <input inputMode="decimal" value={vals[c]} placeholder={t("charges.notCharged")} aria-invalid={bad.includes(c)}
                      onChange={(e) => setVals({ ...vals, [c]: e.target.value.replace(",", ".").trim() })}
                      className={cx("w-full rounded-lg border px-3 py-2 pr-12 text-right tabular-nums outline-none focus:border-brand focus:ring-2 focus:ring-brand/30", bad.includes(c) ? "border-red-400" : "border-slate-300")} />
                    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400">{cur}</span>
                  </span>
                  <span className="mt-1 block text-xs text-slate-500">{t(`charges.hint.${c}`)}</span>
                </label>
              ))}
            </div>
          </section>
        ))}
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{t("charges.from")}</span>
            <input type="date" min={today()} value={from} onChange={(e) => setFrom(e.target.value || today())} className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
          </label>
          <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{t("charges.currency")}</span>
            <input value={cur} maxLength={3} onChange={(e) => setCur(e.target.value.toUpperCase())} className="w-full rounded-lg border border-slate-300 px-3 py-2 uppercase outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
          </label>
          <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{t("charges.notes")}</span>
            <input value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} placeholder={t("charges.notesPlaceholder")} className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
          </label>
        </div>
        <p className="text-xs text-slate-500">{t("charges.fromHint")}</p>
        {save.error && <Alert>{save.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={save.isPending} disabled={bad.length > 0}>{t("charges.save")}</Button>
        </div>
      </form>
    </Modal>
  );
}
