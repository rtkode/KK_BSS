import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Ban, Banknote, CheckCircle2, Download, FileCheck2, FilePlus2, FileText, Printer, RefreshCw, Send, ShieldCheck, Trash2 } from "lucide-react";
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

const OPEN = ["issued", "partially_paid", "overdue"];
const TONES: Record<string, "slate" | "green" | "red" | "amber" | "blue"> = {
  draft: "slate", generated: "slate", approved: "blue", issued: "blue", partially_paid: "amber",
  paid: "green", overdue: "red", cancelled: "red", void: "red",
};

export function InvoiceStatus({ status }: { status: string }) {
  const t = useT();
  return <Badge tone={TONES[status] ?? "amber"}>{t(`invoices.status.${status}`)}</Badge>;
}

/** Where an invoice list lives: a partner billed by this account, or a supplier the platform
 *  owes (same life cycle, different paths). */
export type InvoiceOwner = { kind: "partner"; tenantId: string } | { kind: "supplier"; supplierId: string };
type Action = "refresh" | "generate" | "approve" | "issue" | "payments" | "paid" | "cancel";

function ops(owner: InvoiceOwner) {
  if (owner.kind === "partner") {
    const tenant_id = owner.tenantId;
    return {
      key: invKeys.list(tenant_id),
      list: () => call(api.GET("/api/v1/partners/{tenant_id}/invoices", { params: { path: { tenant_id } } })),
      make: (month: string, tax_pct: number | null) => call(api.POST("/api/v1/partners/{tenant_id}/invoices", { params: { path: { tenant_id } }, body: { month, tax_pct } })),
      one: (invoice_id: string) => call(api.GET("/api/v1/partners/{tenant_id}/invoices/{invoice_id}", { params: { path: { tenant_id, invoice_id } } })),
      csv: (id: string) => `/api/v1/partners/${tenant_id}/invoices/${id}/items.csv`,
      del: (invoice_id: string) => call(api.DELETE("/api/v1/partners/{tenant_id}/invoices/{invoice_id}", { params: { path: { tenant_id, invoice_id } } })),
      act: (invoice_id: string, a: Action, body: Record<string, unknown>) => {
        const path = { tenant_id, invoice_id };
        switch (a) {
          case "refresh": return call(api.POST("/api/v1/partners/{tenant_id}/invoices/{invoice_id}/refresh", { params: { path } }));
          case "generate": return call(api.POST("/api/v1/partners/{tenant_id}/invoices/{invoice_id}/generate", { params: { path }, body }));
          case "approve": return call(api.POST("/api/v1/partners/{tenant_id}/invoices/{invoice_id}/approve", { params: { path }, body }));
          case "issue": return call(api.POST("/api/v1/partners/{tenant_id}/invoices/{invoice_id}/issue", { params: { path }, body }));
          case "payments": return call(api.POST("/api/v1/partners/{tenant_id}/invoices/{invoice_id}/payments", { params: { path }, body: body as { amount: number } }));
          case "paid": return call(api.POST("/api/v1/partners/{tenant_id}/invoices/{invoice_id}/paid", { params: { path } }));
          case "cancel": return call(api.POST("/api/v1/partners/{tenant_id}/invoices/{invoice_id}/cancel", { params: { path }, body: body as { reason: string } }));
        }
      },
    };
  }
  const supplier_id = owner.supplierId;
  return {
    key: ["partner-invoices", "supplier", supplier_id] as readonly string[],
    list: () => call(api.GET("/api/v1/suppliers/{supplier_id}/invoices", { params: { path: { supplier_id } } })),
    make: (month: string, tax_pct: number | null) => call(api.POST("/api/v1/suppliers/{supplier_id}/invoices", { params: { path: { supplier_id } }, body: { month, tax_pct } })),
    one: (invoice_id: string) => call(api.GET("/api/v1/suppliers/{supplier_id}/invoices/{invoice_id}", { params: { path: { supplier_id, invoice_id } } })),
    csv: (id: string) => `/api/v1/suppliers/${supplier_id}/invoices/${id}/items.csv`,
    del: null,
    act: (invoice_id: string, a: Action, body: Record<string, unknown>) =>
      a === "refresh"
        ? call(api.POST("/api/v1/suppliers/{supplier_id}/invoices", { params: { path: { supplier_id } }, body: { month: String(body.month) } }))
        : call(api.POST("/api/v1/suppliers/{supplier_id}/invoices/{invoice_id}/{action}", { params: { path: { supplier_id, invoice_id, action: a } }, body })),
  };
}

/** Partners > (a partner) > Invoices: what this account bills the partner each month. */
export function PartnerInvoices({ tenantId, name }: { tenantId: string; name: string }) {
  return <Invoices owner={{ kind: "partner", tenantId }} name={name} />;
}

/** Suppliers > (a supplier) > Invoices: what the platform owes the supplier each month. */
export function SupplierInvoices({ supplierId, name }: { supplierId: string; name: string }) {
  return <Invoices owner={{ kind: "supplier", supplierId }} name={name} />;
}

function Invoices({ owner, name }: { owner: InvoiceOwner; name: string }) {
  const t = useT();
  const qc = useQueryClient();
  const o = ops(owner);
  const [params, setParams] = useSearchParams();
  const open = params.get("invoice");
  const setOpen = (id: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (id) n.set("invoice", id); else n.delete("invoice"); n.delete("month"); return n; }, { replace: true });
  const q = useQuery({ queryKey: o.key, queryFn: o.list });
  const asked = params.get("month") ?? "";
  const [month, setMonth] = useState(asked);
  const [tax, setTax] = useState("");
  const make = useMutation({
    mutationFn: (m: string) => o.make(m, tax === "" ? null : Number(tax)),
    onSuccess: (x) => { void qc.invalidateQueries({ queryKey: invKeys.all }); setOpen(x.id); },
  });
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const d = q.data;
  const sup = owner.kind === "supplier";
  const thisMonth = new Date().toISOString().slice(0, 7);
  const pick = (month && d.months_open.includes(month) ? month : "") || d.months_open.find((m) => m !== thisMonth) || d.months_open[0] || "";
  const askedDone = asked && !d.months_open.includes(asked) ? d.invoices.find((i) => i.period_start.startsWith(asked) && i.status !== "cancelled") : undefined;
  const counted = d.invoices.filter((i) => i.status !== "cancelled" && i.status !== "void");
  const due = counted.filter((i) => OPEN.includes(i.status)).reduce((a, i) => a + i.balance, 0);
  const overdue = counted.some((i) => i.status === "overdue");
  const paid = counted.reduce((a, i) => a + i.paid_total, 0);
  const margin = counted.filter((i) => i.issued_at).reduce((a, i) => a + (i.margin ?? 0), 0);
  const cur = d.invoices[0]?.currency ?? "USD";

  return (
    <div data-tour="partner-invoices" className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: t("invoices.tiles.count"), value: String(counted.length) },
          { label: t(sup ? "invoices.tiles.owed" : "invoices.tiles.due"), value: fmtMoney(due, cur), warn: due > 0, bad: overdue },
          { label: t("invoices.tiles.paid"), value: fmtMoney(paid, cur) },
          ...(sup ? [] : [{ label: t("invoices.tiles.margin"), value: fmtMoney(margin, cur) }]),
        ].map((x) => (
          <div key={x.label} className={cx("rounded-2xl border bg-white px-4 py-3", "bad" in x && x.bad ? "border-red-300" : "warn" in x && x.warn ? "border-amber-300" : "border-slate-200")}>
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{x.label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{x.value}</div>
          </div>
        ))}
      </div>
      <Card>
        <div className="-mt-1 mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-[0.95rem] font-semibold tracking-tight text-slate-900">{t(sup ? "invoices.supplier.title" : "invoices.partner.title", { name })}</h2>
            <p className="text-xs text-slate-500">{sup ? t("invoices.supplier.subtitle") : d.basis === "allowance" ? t("invoices.partner.subtitleFixed") : t("invoices.partner.subtitle")}</p>
          </div>
          {d.can_manage && d.months_open.length > 0 && (
            <div className="flex items-end gap-2">
              <label className="text-sm"><span className="mb-1 block text-xs font-medium text-slate-600">{t("invoices.month")}</span>
                <select value={pick} onChange={(e) => setMonth(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                  {d.months_open.map((m) => <option key={m} value={m}>{fmtMonth(m)}</option>)}
                </select>
              </label>
              <label className="text-sm"><span className="mb-1 block text-xs font-medium text-slate-600">{t("invoices.taxPct")}</span>
                <input type="number" min={0} max={100} step="0.01" value={tax} onChange={(e) => setTax(e.target.value)} placeholder="0" className="w-20 rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </label>
              <Button busy={make.isPending} onClick={() => make.mutate(pick)}><FilePlus2 className="size-4" />{t("invoices.make")}</Button>
            </div>
          )}
        </div>
        {make.error && <div className="mb-3"><Alert>{make.error.message}</Alert></div>}
        {!d.can_manage && <div className="mb-3"><Alert tone="info">{t("invoices.cantMake")}</Alert></div>}
        {d.can_manage && asked && !open && (
          <div className="mb-3"><Alert tone="info">{askedDone
            ? t("invoices.askedDone", { month: fmtMonth(`${asked}-01`), number: askedDone.number ?? t("invoices.draftNumber") })
            : t("invoices.howTo", { month: fmtMonth(`${asked}-01`) })}</Alert></div>
        )}
        <InvoiceTable rows={d.invoices} costs={!sup} onOpen={(i) => setOpen(i.id)} empty={t(sup ? "invoices.supplier.empty" : "invoices.partner.empty")} />
      </Card>
      {open && <InvoiceModal owner={owner} invoiceId={open} canManage={d.can_manage} onClose={() => setOpen(null)} />}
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
            <tr key={i.id} onClick={() => onOpen(i)} className={cx("cursor-pointer border-b border-slate-100 last:border-0 hover:bg-slate-50/60", (i.status === "void" || i.status === "cancelled") && "opacity-60")}>
              <td className="py-2.5 pl-6 pr-3 font-medium text-slate-900"><span className="inline-flex items-center gap-2"><FileText className="size-4 text-slate-400" />{i.number ?? t("invoices.draftNumber")}</span></td>
              {who && <td className="px-3 py-2.5 text-slate-700">{who === "partner" ? i.partner_name : i.issuer_name}</td>}
              <td className="px-3 py-2.5 text-slate-700">{fmtMonth(i.period_start)}</td>
              <td className="px-3 py-2.5"><InvoiceStatus status={i.status} /></td>
              <td className="px-3 py-2.5 text-slate-600">{fmtD(i.due_on)}</td>
              <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-slate-900">{fmtMoney(i.total, i.currency)}{OPEN.includes(i.status) && i.paid_total > 0 && <div className="text-xs font-normal text-slate-500">{fmtMoney(i.balance, i.currency)}</div>}</td>
              {costs && <td className={cx("px-3 py-2.5 pr-6 text-right tabular-nums", (i.margin ?? 0) < 0 ? "text-red-700" : "text-emerald-700")}>{fmtMoney(i.margin, i.currency)}</td>}
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={7} className="py-10 text-center text-sm text-slate-500">{empty}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function InvoiceModal({ owner, invoiceId, canManage, onClose }: { owner: InvoiceOwner; invoiceId: string; canManage: boolean; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const o = ops(owner);
  const key = [...o.key, "one", invoiceId];
  const q = useQuery({ queryKey: key, queryFn: () => o.one(invoiceId) });
  const [voiding, setVoiding] = useState(false);
  const [paying, setPaying] = useState(false);
  const [reason, setReason] = useState("");
  const [accept, setAccept] = useState("");
  const [due, setDue] = useState("");
  const [pay, setPay] = useState({ amount: "", paid_on: "", reference: "", method: "" });
  const after = (x: InvoiceFull) => { qc.setQueryData(key, x); void qc.invalidateQueries({ queryKey: invKeys.all }); };
  const act = useMutation({
    mutationFn: ({ a, body }: { a: Action; body?: Record<string, unknown> }) => o.act(invoiceId, a, body ?? {}),
    onSuccess: (x, v) => { after(x); if (v.a === "cancel") setVoiding(false); if (v.a === "payments") { setPaying(false); setPay({ amount: "", paid_on: "", reference: "", method: "" }); } },
  });
  const del = useMutation({ mutationFn: () => o.del!(invoiceId), onSuccess: () => { void qc.invalidateQueries({ queryKey: invKeys.all }); onClose(); } });
  const err = act.error ?? del.error;
  const inv = q.data;
  const monthOver = inv ? inv.period_end < new Date().toISOString().slice(0, 10) : false;
  const busy = (a: Action) => act.isPending && act.variables?.a === a;
  const before = inv ? ["draft", "generated"].includes(inv.status) : false;
  const missingAsk = !!err?.message.includes("missing_rates");
  const reapprove = inv?.status === "approved" && missingAsk;
  return (
    <Modal title={inv ? (inv.number ?? t("invoices.draftTitle", { month: fmtMonth(inv.period_start) })) : t("invoices.loading")} onClose={onClose} wide="xl">
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : inv && (
        <div className="space-y-4">
          {canManage && (
            <div className="flex flex-wrap items-end gap-2 print:hidden">
              {before && (
                <>
                  <Button variant="secondary" busy={busy("refresh")} onClick={() => act.mutate({ a: "refresh", body: { month: inv.period_start.slice(0, 7) } })}><RefreshCw className="size-4" />{t("invoices.refresh")}</Button>
                  {inv.status === "draft" && <Button variant="secondary" busy={busy("generate")} onClick={() => act.mutate({ a: "generate" })}><FileCheck2 className="size-4" />{t("invoices.generate")}</Button>}
                </>
              )}
              {(before || reapprove) && (
                <Button variant="secondary" busy={busy("approve")} disabled={(inv.missing_rates > 0 || reapprove) && accept.trim().length < 3} onClick={() => act.mutate({ a: "approve", body: { reason: accept || null } })}><ShieldCheck className="size-4" />{t("invoices.approve")}</Button>
              )}
              {o.del && ["draft", "generated", "approved"].includes(inv.status) && <Button variant="secondary" busy={del.isPending} onClick={() => del.mutate()}><Trash2 className="size-4" />{t("invoices.delete")}</Button>}
              {["draft", "generated", "approved"].includes(inv.status) && (
                <>
                  <span className="ml-auto" />
                  <label className="text-sm"><span className="mb-1 block text-xs font-medium text-slate-600">{t("invoices.dueOn")}</span>
                    <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
                  </label>
                  <Button busy={busy("issue")} disabled={!monthOver || (inv.missing_rates > 0 && inv.status !== "approved")} title={monthOver ? undefined : t("invoices.notOver")} onClick={() => act.mutate({ a: "issue", body: { due_on: due || null } })}><Send className="size-4" />{t(owner.kind === "supplier" ? "invoices.book" : "invoices.issue")}</Button>
                </>
              )}
              {OPEN.includes(inv.status) && (
                <>
                  <Button variant="secondary" onClick={() => setPaying(!paying)}><Banknote className="size-4" />{t("invoices.recordPayment")}</Button>
                  <Button busy={busy("paid")} onClick={() => act.mutate({ a: "paid" })}><CheckCircle2 className="size-4" />{t("invoices.markPaid")}</Button>
                  {inv.paid_total === 0 && <Button variant="secondary" onClick={() => setVoiding(true)}><Ban className="size-4" />{t("invoices.void")}</Button>}
                </>
              )}
              {inv.basis === "usage" && inv.id !== "preview" && <a href={o.csv(inv.id)} className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-2 text-sm font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50"><Download className="size-4" />{t("invoices.csv")}</a>}
              <Button variant="secondary" onClick={() => window.print()}><Printer className="size-4" />{t("invoices.print")}</Button>
            </div>
          )}
          {(before || inv.status === "approved") && !monthOver && <Alert tone="info">{t("invoices.notOver")}</Alert>}
          {(before || reapprove) && inv.missing_rates > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm print:hidden">
              <p className="font-medium text-amber-900">{t("invoices.missing", { count: inv.missing_rates })}</p>
              {canManage && (
                <label className="mt-2 block"><span className="mb-1 block text-amber-900">{t("invoices.acceptReason")}</span>
                  <input value={accept} onChange={(e) => setAccept(e.target.value)} maxLength={500} className="w-full rounded-lg border border-amber-200 bg-white px-3 py-2" />
                </label>
              )}
            </div>
          )}
          {paying && (
            <div className="grid gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm sm:grid-cols-5">
              <label><span className="mb-1 block text-xs font-medium text-slate-600">{t("invoices.pay.amount")}</span>
                <input type="number" min={0} step="0.01" value={pay.amount} placeholder={String(inv.balance)} onChange={(e) => setPay({ ...pay, amount: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5" /></label>
              <label><span className="mb-1 block text-xs font-medium text-slate-600">{t("invoices.pay.on")}</span>
                <input type="date" value={pay.paid_on} onChange={(e) => setPay({ ...pay, paid_on: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5" /></label>
              <label><span className="mb-1 block text-xs font-medium text-slate-600">{t("invoices.pay.method")}</span>
                <input value={pay.method} maxLength={30} onChange={(e) => setPay({ ...pay, method: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5" /></label>
              <label><span className="mb-1 block text-xs font-medium text-slate-600">{t("invoices.pay.reference")}</span>
                <input value={pay.reference} maxLength={120} onChange={(e) => setPay({ ...pay, reference: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5" /></label>
              <div className="flex items-end"><Button busy={busy("payments")} disabled={!(Number(pay.amount) > 0)} onClick={() => act.mutate({ a: "payments", body: { amount: Number(pay.amount), paid_on: pay.paid_on || null, method: pay.method || null, reference: pay.reference || null } })}>{t("invoices.pay.save")}</Button></div>
            </div>
          )}
          {voiding && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm">
              <label className="block"><span className="mb-1 block font-medium text-red-900">{t("invoices.voidReason")}</span>
                <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className="w-full rounded-lg border border-red-200 bg-white px-3 py-2" />
              </label>
              <div className="mt-2 flex justify-end gap-2">
                <Button variant="secondary" onClick={() => setVoiding(false)}>{t("common.cancel")}</Button>
                <Button variant="danger" disabled={reason.trim().length < 3} busy={busy("cancel")} onClick={() => act.mutate({ a: "cancel", body: { reason } })}>{t("invoices.voidGo")}</Button>
              </div>
            </div>
          )}
          {err && <Alert>{missingAsk ? t(reapprove ? "invoices.missingAgain" : "invoices.missing", { count: inv.missing_rates }) : err.message}</Alert>}
          <InvoiceDocument inv={inv} csv={inv.basis === "usage" ? o.csv(inv.id) : undefined} />
        </div>
      )}
    </Modal>
  );
}

/** The invoice as the partner reads it (plus cost and margin for the account billing). */
export function InvoiceDocument({ inv, csv }: { inv: InvoiceFull; csv?: string }) {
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
          <dt className="text-slate-500">{t("invoices.doc.basis")}</dt><dd className="text-slate-900">{t(`invoices.basis.${inv.basis}`)}</dd>
          {inv.approved_at && <><dt className="text-slate-500">{t("invoices.doc.approved")}</dt><dd className="text-slate-900">{fmtD(inv.approved_at)}{inv.approved_by ? ` · ${inv.approved_by}` : ""}</dd></>}
        </dl>
      </div>
      {inv.warnings.length > 0 && (
        <div className="mx-5 mt-4 space-y-1 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
          {inv.warnings.map((w) => <p key={w} className="flex items-start gap-1.5"><AlertTriangle className="mt-0.5 size-4 shrink-0" />{w}</p>)}
        </div>
      )}
      {(inv.status === "void" || inv.status === "cancelled") && inv.void_reason && <div className="mx-5 mt-4"><Alert>{t("invoices.doc.voided", { reason: inv.void_reason })}</Alert></div>}
      {inv.accepted_reason && <div className="mx-5 mt-4"><Alert tone="info">{t("invoices.doc.accepted", { reason: inv.accepted_reason })}</Alert></div>}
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
              {lines.map((ln, n) => {
                const unit = ln.unit ?? (ln.kind === "plan_data" ? "MB" : ln.kind === "plan_voice" ? "min" : "");
                const rate = ln.unit_rate ?? (ln.quantity ? ln.amount / ln.quantity : null);
                return (
                  <tr key={`${ln.kind}-${n}`} className={cx("border-b border-slate-100", ln.missing > 0 && "bg-amber-50/60")}>
                    <td className="py-2 pr-3 text-slate-800">
                      {t(`invoices.kind.${ln.kind}`)}{ln.adjustment && <span className="ml-1 text-xs text-slate-500">({t("invoices.doc.adjustment")})</span>}
                      {(ln.country_iso2 || ln.rate_card_version != null) && <span className="ml-2 text-xs text-slate-500">{[ln.country_iso2, ln.rate_card_version != null ? t("invoices.doc.version", { n: ln.rate_card_version }) : null].filter(Boolean).join(" · ")}</span>}
                      {ln.missing > 0 && <span className="ml-2 text-xs font-medium text-amber-800">{t("invoices.doc.noRate", { count: ln.missing })}</span>}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-600">{fmtQty(ln.quantity)}{unit && unit !== "each" ? ` ${unit}` : ""}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-600">{rate != null ? rate.toLocaleString(undefined, { maximumFractionDigits: 6 }) : "—"}</td>
                    {costs && <td className="px-3 py-2 text-right tabular-nums text-slate-500">{fmtMoney(ln.cost, inv.currency)}</td>}
                    <td className="py-2 pl-3 text-right font-medium tabular-nums text-slate-900">{fmtMoney(ln.amount, inv.currency)}</td>
                  </tr>
                );
              })}
            </tbody>
          ))}
          {inv.lines.length === 0 && <tbody><tr><td colSpan={5} className="py-8 text-center text-slate-500">{t("invoices.doc.nothing")}</td></tr></tbody>}
          <tfoot>
            {(inv.tax_total !== 0 || inv.adjustment_total !== 0) && (
              <tr><td colSpan={costs ? 4 : 3} className="pt-4 text-right text-sm text-slate-600">{t("invoices.doc.subtotal")}</td>
                <td className="pl-3 pt-4 text-right tabular-nums text-slate-900">{fmtMoney(inv.subtotal, inv.currency)}</td></tr>
            )}
            {inv.adjustment_total !== 0 && (
              <tr><td colSpan={costs ? 4 : 3} className="pt-1 text-right text-xs text-slate-500">{t("invoices.doc.adjustments")}</td>
                <td className="pl-3 pt-1 text-right text-sm tabular-nums text-slate-600">{fmtMoney(inv.adjustment_total, inv.currency)}</td></tr>
            )}
            {inv.tax_total !== 0 && (
              <tr><td colSpan={costs ? 4 : 3} className="pt-1 text-right text-sm text-slate-600">{t("invoices.doc.tax", { pct: inv.tax_pct })}</td>
                <td className="pl-3 pt-1 text-right tabular-nums text-slate-900">{fmtMoney(inv.tax_total, inv.currency)}</td></tr>
            )}
            <tr>
              <td colSpan={3} className="pt-4 text-right text-sm font-semibold text-slate-700">{t("invoices.doc.total")}</td>
              {costs && <td className="px-3 pt-4 text-right tabular-nums text-slate-500">{fmtMoney(inv.cost_total, inv.currency)}</td>}
              <td className="pl-3 pt-4 text-right text-lg font-semibold tabular-nums text-slate-900">{fmtMoney(inv.total, inv.currency)}</td>
            </tr>
            {costs && (
              <tr><td colSpan={4} className="pt-1 text-right text-xs text-slate-500">{t("invoices.doc.margin")}</td>
                <td className={cx("pl-3 pt-1 text-right text-sm tabular-nums", (inv.margin ?? 0) < 0 ? "text-red-700" : "text-emerald-700")}>{fmtMoney(inv.margin, inv.currency)}</td></tr>
            )}
            {inv.paid_total > 0 && (
              <>
                <tr><td colSpan={costs ? 4 : 3} className="pt-2 text-right text-sm text-slate-600">{t("invoices.doc.paid")}</td>
                  <td className="pl-3 pt-2 text-right tabular-nums text-emerald-700">{fmtMoney(inv.paid_total, inv.currency)}</td></tr>
                <tr><td colSpan={costs ? 4 : 3} className="pt-1 text-right text-sm font-semibold text-slate-700">{t("invoices.doc.balance")}</td>
                  <td className="pl-3 pt-1 text-right font-semibold tabular-nums text-slate-900">{fmtMoney(inv.balance, inv.currency)}</td></tr>
              </>
            )}
          </tfoot>
        </table>
        {inv.notes && <p className="mt-4 whitespace-pre-line text-sm text-slate-600">{inv.notes}</p>}
        {inv.payments.length > 0 && (
          <div className="mt-5">
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("invoices.doc.payments")}</div>
            <table className="w-full text-xs">
              <tbody>
                {inv.payments.map((p) => (
                  <tr key={p.id} className="border-t border-slate-100">
                    <td className="py-1 pr-2 text-slate-600">{fmtD(p.paid_on)}</td>
                    <td className="px-2 py-1 text-slate-600">{[p.method, p.reference].filter(Boolean).join(" · ")}</td>
                    <td className="px-2 py-1 text-slate-500">{p.recorded_by}</td>
                    <td className="py-1 pl-2 text-right tabular-nums">{fmtMoney(p.amount, p.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {inv.items.length > 0 && (
          <div className="mt-5 print:hidden">
            <button type="button" className="text-sm font-medium text-brand-ink hover:underline" onClick={() => setItems(!items)}>{items ? t("invoices.doc.hideItems") : t("invoices.doc.showItems", { count: inv.items_total })}</button>
            {csv && <a href={csv} className="ml-4 inline-flex items-center gap-1 text-sm font-medium text-brand-ink hover:underline"><Download className="size-3.5" />{t("invoices.csv")}</a>}
            {items && inv.items_total > inv.items.length && <p className="mt-1 text-xs text-slate-500">{t("invoices.doc.firstItems", { n: inv.items.length })}</p>}
            {items && (
              <table className="mt-2 w-full text-xs">
                <thead><tr className="text-left text-slate-500"><th className="py-1 pr-2">{t("invoices.doc.when")}</th><th className="px-2 py-1">{t("invoices.doc.charge")}</th><th className="px-2 py-1">{t("invoices.doc.account")}</th><th className="px-2 py-1">{t("invoices.doc.plan")}</th><th className="px-2 py-1">ICCID</th><th className="py-1 pl-2 text-right">{t("invoices.doc.amount")}</th></tr></thead>
                <tbody>
                  {inv.items.map((i, n) => (
                    <tr key={n} className="border-t border-slate-100">
                      <td className="py-1 pr-2 text-slate-600">{fmtD(i.at)}</td>
                      <td className="px-2 py-1 text-slate-800">{t(`invoices.kind.${i.kind}`)}</td>
                      <td className="px-2 py-1 text-slate-600">{i.account ?? i.country_iso2}</td>
                      <td className="px-2 py-1 text-slate-600">{i.plan ?? fmtQty(i.quantity)}</td>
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
