import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Ban, CheckCircle2, FilePlus2, FileText, Printer, RefreshCw, Send, Trash2 } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Card, Modal, Spinner, cx } from "@/ui";

export type Invoice = Schemas["InvoiceSummary"];
export type InvoiceFull = Schemas["InvoiceDetail"];

export const invKeys = {
  all: ["partner-invoices"] as const,
  list: (pid: string) => ["partner-invoices", pid] as const,
  sent: ["partner-invoices", "sent"] as const,
  received: ["partner-invoices", "received"] as const,
};

export const fmtMoney = (v: number | null | undefined, currency: string) =>
  v == null ? "—" : v.toLocaleString(undefined, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtQty = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 2 });
export const fmtMonth = (d: string) => new Date(`${d.slice(0, 7)}-01T12:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" });
const fmtD = (d: string | null | undefined) => (d ? new Date(d.length === 10 ? `${d}T12:00:00` : d).toLocaleDateString() : "—");

export function InvoiceStatus({ status }: { status: string }) {
  const t = useT();
  const tone = status === "paid" ? "green" : status === "issued" ? "blue" : status === "void" ? "red" : "amber";
  return <Badge tone={tone}>{t(`invoices.status.${status}`)}</Badge>;
}

/** Partners > (a partner) > Invoices: what this account bills the partner each month. */
export function PartnerInvoices({ tenantId, name }: { tenantId: string; name: string }) {
  const t = useT();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const open = params.get("invoice");
  const setOpen = (id: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (id) n.set("invoice", id); else n.delete("invoice"); return n; }, { replace: true });
  const q = useQuery({
    queryKey: invKeys.list(tenantId),
    queryFn: () => call(api.GET("/api/v1/partners/{tenant_id}/invoices", { params: { path: { tenant_id: tenantId } } })),
  });
  const [month, setMonth] = useState("");
  const make = useMutation({
    mutationFn: (m: string) => call(api.POST("/api/v1/partners/{tenant_id}/invoices", { params: { path: { tenant_id: tenantId } }, body: { month: m } })),
    onSuccess: (x) => { void qc.invalidateQueries({ queryKey: invKeys.all }); setOpen(x.id); },
  });
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const d = q.data;
  const thisMonth = new Date().toISOString().slice(0, 7);
  const pick = month || d.months_open.find((m) => m !== thisMonth) || d.months_open[0] || "";
  const counted = d.invoices.filter((i) => i.status !== "void");
  const due = counted.filter((i) => i.status === "issued").reduce((a, i) => a + i.total, 0);
  const paid = counted.filter((i) => i.status === "paid").reduce((a, i) => a + i.total, 0);
  const margin = counted.filter((i) => i.status !== "draft").reduce((a, i) => a + (i.margin ?? 0), 0);
  const cur = d.invoices[0]?.currency ?? "USD";

  return (
    <div data-tour="partner-invoices" className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: t("invoices.tiles.count"), value: String(counted.length) },
          { label: t("invoices.tiles.due"), value: fmtMoney(due, cur), warn: due > 0 },
          { label: t("invoices.tiles.paid"), value: fmtMoney(paid, cur) },
          { label: t("invoices.tiles.margin"), value: fmtMoney(margin, cur) },
        ].map((x) => (
          <div key={x.label} className={cx("rounded-2xl border bg-white px-4 py-3", x.warn ? "border-amber-300" : "border-slate-200")}>
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{x.label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{x.value}</div>
          </div>
        ))}
      </div>
      <Card>
        <div className="-mt-1 mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-[0.95rem] font-semibold tracking-tight text-slate-900">{t("invoices.partner.title", { name })}</h2>
            <p className="text-xs text-slate-500">{t("invoices.partner.subtitle")}</p>
          </div>
          {d.can_manage && d.months_open.length > 0 && (
            <div className="flex items-end gap-2">
              <label className="text-sm"><span className="mb-1 block text-xs font-medium text-slate-600">{t("invoices.month")}</span>
                <select value={pick} onChange={(e) => setMonth(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                  {d.months_open.map((m) => <option key={m} value={m}>{fmtMonth(m)}</option>)}
                </select>
              </label>
              <Button busy={make.isPending} onClick={() => make.mutate(pick)}><FilePlus2 className="size-4" />{t("invoices.make")}</Button>
            </div>
          )}
        </div>
        {make.error && <div className="mb-3"><Alert>{make.error.message}</Alert></div>}
        <InvoiceTable rows={d.invoices} costs onOpen={(i) => setOpen(i.id)} empty={t("invoices.partner.empty")} />
      </Card>
      {open && <PartnerInvoiceModal tenantId={tenantId} invoiceId={open} canManage={d.can_manage} onClose={() => setOpen(null)} />}
    </div>
  );
}

export function InvoiceTable({ rows, costs, onOpen, empty, who }: { rows: Invoice[]; costs?: boolean; onOpen: (i: Invoice) => void; empty: string; who?: "partner" | "issuer" }) {
  const t = useT();
  return (
    <div className="-mx-6 overflow-x-auto">
      <table className="w-full min-w-[720px] text-sm">
        <thead>
          <tr className="border-y border-slate-100 bg-slate-50/60 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
            <th className="py-2 pl-6 pr-3">{t("invoices.col.number")}</th>
            {who && <th className="px-3 py-2">{who === "partner" ? t("invoices.col.partner") : t("invoices.col.from")}</th>}
            <th className="px-3 py-2">{t("invoices.col.month")}</th>
            <th className="px-3 py-2">{t("invoices.col.status")}</th>
            <th className="px-3 py-2">{t("invoices.col.due")}</th>
            <th className="px-3 py-2 text-right">{t("invoices.col.total")}</th>
            {costs && <th className="px-3 py-2 pr-6 text-right">{t("invoices.col.margin")}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((i) => (
            <tr key={i.id} onClick={() => onOpen(i)} className={cx("cursor-pointer border-b border-slate-100 last:border-0 hover:bg-slate-50/60", i.status === "void" && "opacity-60")}>
              <td className="py-2.5 pl-6 pr-3 font-medium text-slate-900"><span className="inline-flex items-center gap-2"><FileText className="size-4 text-slate-400" />{i.number ?? t("invoices.draftNumber")}</span></td>
              {who && <td className="px-3 py-2.5 text-slate-700">{who === "partner" ? i.partner_name : i.issuer_name}</td>}
              <td className="px-3 py-2.5 text-slate-700">{fmtMonth(i.period_start)}</td>
              <td className="px-3 py-2.5"><InvoiceStatus status={i.status} /></td>
              <td className="px-3 py-2.5 text-slate-600">{fmtD(i.due_on)}</td>
              <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-slate-900">{fmtMoney(i.total, i.currency)}</td>
              {costs && <td className={cx("px-3 py-2.5 pr-6 text-right tabular-nums", (i.margin ?? 0) < 0 ? "text-red-700" : "text-emerald-700")}>{fmtMoney(i.margin, i.currency)}</td>}
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={7} className="py-10 text-center text-sm text-slate-500">{empty}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function PartnerInvoiceModal({ tenantId, invoiceId, canManage, onClose }: { tenantId: string; invoiceId: string; canManage: boolean; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const path = { tenant_id: tenantId, invoice_id: invoiceId };
  const key = ["partner-invoices", tenantId, "one", invoiceId];
  const q = useQuery({ queryKey: key, queryFn: () => call(api.GET("/api/v1/partners/{tenant_id}/invoices/{invoice_id}", { params: { path } })) });
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const [due, setDue] = useState("");
  const after = (x: InvoiceFull) => { qc.setQueryData(key, x); void qc.invalidateQueries({ queryKey: invKeys.all }); };
  const refresh = useMutation({ mutationFn: () => call(api.POST("/api/v1/partners/{tenant_id}/invoices/{invoice_id}/refresh", { params: { path } })), onSuccess: after });
  const issue = useMutation({ mutationFn: () => call(api.POST("/api/v1/partners/{tenant_id}/invoices/{invoice_id}/issue", { params: { path }, body: { due_on: due || null } })), onSuccess: after });
  const paid = useMutation({ mutationFn: () => call(api.POST("/api/v1/partners/{tenant_id}/invoices/{invoice_id}/paid", { params: { path } })), onSuccess: after });
  const voidIt = useMutation({ mutationFn: () => call(api.POST("/api/v1/partners/{tenant_id}/invoices/{invoice_id}/void", { params: { path }, body: { reason } })), onSuccess: (x) => { after(x); setVoiding(false); } });
  const del = useMutation({ mutationFn: () => call(api.DELETE("/api/v1/partners/{tenant_id}/invoices/{invoice_id}", { params: { path } })), onSuccess: () => { void qc.invalidateQueries({ queryKey: invKeys.all }); onClose(); } });
  const err = refresh.error ?? issue.error ?? paid.error ?? voidIt.error ?? del.error;
  const inv = q.data;
  const monthOver = inv ? inv.period_end < new Date().toISOString().slice(0, 10) : false;
  return (
    <Modal title={inv ? (inv.number ?? t("invoices.draftTitle", { month: fmtMonth(inv.period_start) })) : t("invoices.loading")} onClose={onClose} wide="xl">
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : inv && (
        <div className="space-y-4">
          {canManage && (
            <div className="flex flex-wrap items-end gap-2 print:hidden">
              {inv.status === "draft" && (
                <>
                  <Button variant="secondary" busy={refresh.isPending} onClick={() => refresh.mutate()}><RefreshCw className="size-4" />{t("invoices.refresh")}</Button>
                  <Button variant="secondary" busy={del.isPending} onClick={() => del.mutate()}><Trash2 className="size-4" />{t("invoices.delete")}</Button>
                  <span className="ml-auto" />
                  <label className="text-sm"><span className="mb-1 block text-xs font-medium text-slate-600">{t("invoices.dueOn")}</span>
                    <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
                  </label>
                  <Button busy={issue.isPending} disabled={!monthOver} title={monthOver ? undefined : t("invoices.notOver")} onClick={() => issue.mutate()}><Send className="size-4" />{t("invoices.issue")}</Button>
                </>
              )}
              {inv.status === "issued" && <Button busy={paid.isPending} onClick={() => paid.mutate()}><CheckCircle2 className="size-4" />{t("invoices.markPaid")}</Button>}
              {(inv.status === "issued" || inv.status === "paid") && <Button variant="secondary" onClick={() => setVoiding(true)}><Ban className="size-4" />{t("invoices.void")}</Button>}
              <Button variant="secondary" onClick={() => window.print()}><Printer className="size-4" />{t("invoices.print")}</Button>
            </div>
          )}
          {inv.status === "draft" && !monthOver && <Alert tone="info">{t("invoices.notOver")}</Alert>}
          {voiding && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm">
              <label className="block"><span className="mb-1 block font-medium text-red-900">{t("invoices.voidReason")}</span>
                <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className="w-full rounded-lg border border-red-200 bg-white px-3 py-2" />
              </label>
              <div className="mt-2 flex justify-end gap-2">
                <Button variant="secondary" onClick={() => setVoiding(false)}>{t("common.cancel")}</Button>
                <Button variant="danger" disabled={reason.trim().length < 3} busy={voidIt.isPending} onClick={() => voidIt.mutate()}>{t("invoices.voidGo")}</Button>
              </div>
            </div>
          )}
          {err && <Alert>{err.message}</Alert>}
          <InvoiceDocument inv={inv} />
        </div>
      )}
    </Modal>
  );
}

/** The invoice as the partner reads it (plus cost and margin for the account billing). */
export function InvoiceDocument({ inv }: { inv: InvoiceFull }) {
  const t = useT();
  const [items, setItems] = useState(false);
  const costs = inv.cost_total != null;
  const groups = new Map<string, InvoiceFull["lines"]>();
  for (const ln of inv.lines) {
    const k = `${ln.supplier_name ?? ln.supplier_id ?? ""}|${ln.supply_type}`;
    groups.set(k, [...(groups.get(k) ?? []), ln]);
  }
  return (
    <div className="rounded-2xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 p-5">
        <div>
          <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{t("invoices.doc.from")}</div>
          <div className="text-base font-semibold text-slate-900">{inv.issuer_name}</div>
          <div className="mt-3 text-xs font-medium uppercase tracking-wide text-slate-500">{t("invoices.doc.to")}</div>
          <div className="text-base font-semibold text-slate-900">{inv.partner_name}</div>
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm">
          <dt className="text-slate-500">{t("invoices.col.number")}</dt><dd className="font-medium text-slate-900">{inv.number ?? t("invoices.draftNumber")}</dd>
          <dt className="text-slate-500">{t("invoices.col.status")}</dt><dd><InvoiceStatus status={inv.status} /></dd>
          <dt className="text-slate-500">{t("invoices.doc.period")}</dt><dd className="text-slate-900">{fmtD(inv.period_start)} – {fmtD(inv.period_end)}</dd>
          <dt className="text-slate-500">{t("invoices.doc.issued")}</dt><dd className="text-slate-900">{fmtD(inv.issued_at)}</dd>
          <dt className="text-slate-500">{t("invoices.col.due")}</dt><dd className="text-slate-900">{fmtD(inv.due_on)}</dd>
        </dl>
      </div>
      {inv.warnings.length > 0 && (
        <div className="mx-5 mt-4 space-y-1 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
          {inv.warnings.map((w) => <p key={w} className="flex items-start gap-1.5"><AlertTriangle className="mt-0.5 size-4 shrink-0" />{w}</p>)}
        </div>
      )}
      {inv.status === "void" && inv.void_reason && <div className="mx-5 mt-4"><Alert>{t("invoices.doc.voided", { reason: inv.void_reason })}</Alert></div>}
      <div className="overflow-x-auto p-5">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <th className="py-2 pr-3">{t("invoices.doc.charge")}</th>
              <th className="px-3 py-2 text-right">{t("invoices.doc.qty")}</th>
              <th className="px-3 py-2 text-right">{t("invoices.doc.unit")}</th>
              {costs && <th className="px-3 py-2 text-right">{t("invoices.doc.cost")}</th>}
              <th className="py-2 pl-3 text-right">{t("invoices.doc.amount")}</th>
            </tr>
          </thead>
          {[...groups].map(([k, lines]) => (
            <tbody key={k}>
              <tr><td colSpan={5} className="pb-1 pt-3 text-xs font-semibold text-slate-700">{lines[0]?.supplier_name ?? t("invoices.doc.noSupplier")} · {t(`supply.types.${lines[0]?.supply_type ?? "travel"}`)}</td></tr>
              {lines.map((ln) => (
                <tr key={ln.kind} className="border-b border-slate-100">
                  <td className="py-2 pr-3 text-slate-800">{t(`invoices.kind.${ln.kind}`)}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-slate-600">{fmtQty(ln.quantity)}{ln.kind === "plan_data" ? " MB" : ln.kind === "plan_voice" ? " min" : ""}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-slate-600">{ln.quantity ? (ln.amount / ln.quantity).toLocaleString(undefined, { maximumFractionDigits: ln.kind.startsWith("plan_") && ln.kind !== "plan_charge" ? 6 : 4 }) : "—"}</td>
                  {costs && <td className="px-3 py-2 text-right tabular-nums text-slate-500">{fmtMoney(ln.cost, inv.currency)}</td>}
                  <td className="py-2 pl-3 text-right font-medium tabular-nums text-slate-900">{fmtMoney(ln.amount, inv.currency)}</td>
                </tr>
              ))}
            </tbody>
          ))}
          {inv.lines.length === 0 && <tbody><tr><td colSpan={5} className="py-8 text-center text-slate-500">{t("invoices.doc.nothing")}</td></tr></tbody>}
          <tfoot>
            <tr>
              <td colSpan={costs ? 3 : 3} className="pt-4 text-right text-sm font-semibold text-slate-700">{t("invoices.doc.total")}</td>
              {costs && <td className="px-3 pt-4 text-right tabular-nums text-slate-500">{fmtMoney(inv.cost_total, inv.currency)}</td>}
              <td className="pl-3 pt-4 text-right text-lg font-semibold tabular-nums text-slate-900">{fmtMoney(inv.total, inv.currency)}</td>
            </tr>
            {costs && (
              <tr><td colSpan={4} className="pt-1 text-right text-xs text-slate-500">{t("invoices.doc.margin")}</td>
                <td className={cx("pl-3 pt-1 text-right text-sm tabular-nums", (inv.margin ?? 0) < 0 ? "text-red-700" : "text-emerald-700")}>{fmtMoney(inv.margin, inv.currency)}</td></tr>
            )}
          </tfoot>
        </table>
        {inv.notes && <p className="mt-4 whitespace-pre-line text-sm text-slate-600">{inv.notes}</p>}
        {inv.items.length > 0 && (
          <div className="mt-5 print:hidden">
            <button type="button" className="text-sm font-medium text-brand-ink hover:underline" onClick={() => setItems(!items)}>{items ? t("invoices.doc.hideItems") : t("invoices.doc.showItems", { count: inv.items.length })}</button>
            {items && (
              <table className="mt-2 w-full text-xs">
                <thead><tr className="text-left text-slate-500"><th className="py-1 pr-2">{t("invoices.doc.when")}</th><th className="px-2 py-1">{t("invoices.doc.charge")}</th><th className="px-2 py-1">{t("invoices.doc.account")}</th><th className="px-2 py-1">{t("invoices.doc.plan")}</th><th className="px-2 py-1">ICCID</th><th className="py-1 pl-2 text-right">{t("invoices.doc.amount")}</th></tr></thead>
                <tbody>
                  {inv.items.map((i, n) => (
                    <tr key={n} className="border-t border-slate-100">
                      <td className="py-1 pr-2 text-slate-600">{fmtD(i.at)}</td>
                      <td className="px-2 py-1 text-slate-800">{t(`invoices.kind.${i.kind}`)}</td>
                      <td className="px-2 py-1 text-slate-600">{i.account}</td>
                      <td className="px-2 py-1 text-slate-600">{i.plan}</td>
                      <td className="px-2 py-1 font-mono text-slate-500">{i.iccid}</td>
                      <td className="py-1 pl-2 text-right tabular-nums">{fmtMoney(i.amount, inv.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
