import { useMutation, useQuery } from "@tanstack/react-query";
import { useAccountLinks } from "@/modules/network/scope";
import { Ban, Eye, Pencil, ShieldCheck, ShieldX } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Card, EmptyRow, Field, Modal, Spinner, fmtDate } from "@/ui";
import { CustomerUsageCard } from "@/modules/usage/usage";
import { CustomerMvnoCard } from "@/modules/mvno/CustomerMvnoCard";
import { CustomerTokensCard } from "@/modules/tokens/CustomerTokensCard";
import { ServiceTable } from "./CustomersPage";
import { fmtDay, statusTone, useCustomer, useCustomersChanged, type CustomerDetail } from "./customers";

/** /customers/:customerId */
export function CustomerPage() {
  const t = useT();
  const { customerId = "" } = useParams();
  const q = useCustomer(customerId);
  const links = useAccountLinks();
  const scope = links.scope;
  const back = scope ? links.customers(scope.tenantId) : "/customers";
  const me = useMe().data;
  const canManage = !!me?.permissions.includes("customers.manage");
  const [editing, setEditing] = useState(false);
  const c = q.data;
  return (
    <div>
      <PageHeader refresh back={scope ? { to: back, label: t("partners.tabs.customers"), fixed: true } : undefined} title={c ? [c.title, c.first_name, c.last_name].filter(Boolean).join(" ") || c.email : t("customers.title")}
        subtitleIsData subtitle={c ? `${c.email} · ${c.tenant_name}` : undefined}
        actions={<div className="flex items-center gap-3">
          {c && canManage && <Button variant="secondary" onClick={() => setEditing(true)}><Pencil className="size-4" />{t("customers.edit")}</Button>}
          <Link to={back} className="text-sm font-medium text-slate-600 hover:text-slate-900">{t("customers.back")}</Link>
        </div>} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : c && (
        <div className="space-y-5">
          {c.status === "blocked" && <Alert><Ban className="mr-1 inline size-4" />{t("customers.blockedNote")}</Alert>}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <Profile c={c} />
            <Kyc c={c} canManage={canManage} />
          </div>
          <div>
            <h2 className="mb-2 text-sm font-semibold text-slate-800">{t("customers.servicesTitle")}</h2>
            <ServiceTable rows={c.services} />
          </div>
          <CustomerMvnoCard customerId={c.id} />
          <CustomerUsageCard customerId={c.id} />
          <Usage customerId={c.id} />
          <Orders c={c} />
          <CustomerTokensCard customerId={c.id} />
          <Emails c={c} />
          {c.notes && <Card title={t("customers.notes")}><p className="whitespace-pre-wrap text-sm text-slate-700">{c.notes}</p></Card>}
        </div>
      )}
      {editing && c && <EditCustomer c={c} onClose={() => setEditing(false)} />}
    </div>
  );
}

function Row({ k, v }: { k: string; v: string | null | undefined }) {
  return (
    <div className="flex justify-between gap-4 py-1.5 text-sm">
      <dt className="text-slate-500">{k}</dt>
      <dd className="text-right text-slate-800">{v || "—"}</dd>
    </div>
  );
}

function Profile({ c }: { c: CustomerDetail }) {
  const t = useT();
  const address = [c.address_line1, c.address_line2, c.city, c.state, c.postcode, c.country].filter(Boolean).join(", ");
  return (
    <Card title={t("customers.profile")}>
      <dl className="divide-y divide-slate-100">
        <Row k={t("customers.field.email")} v={c.email} />
        <Row k={t("customers.field.phone")} v={c.phone} />
        <Row k={t("customers.field.date_of_birth")} v={fmtDay(c.date_of_birth)} />
        <Row k={t("customers.field.nationality")} v={c.nationality} />
        <Row k={t("customers.address")} v={address} />
        <Row k={t("customers.boughtFrom")} v={[c.last_ip_country, c.last_ip].filter(Boolean).join(" · ")} />
        <Row k={t("customers.consent")} v={[c.terms_accepted_at ? t("customers.termsAccepted") : null, c.marketing_opt_in ? t("customers.marketingYes") : null].filter(Boolean).join(" · ")} />
        <Row k={t("customers.firstOrder")} v={fmtDate(c.first_order_at)} />
      </dl>
    </Card>
  );
}

function Kyc({ c, canManage }: { c: CustomerDetail; canManage: boolean }) {
  const t = useT();
  const changed = useCustomersChanged();
  const [note, setNote] = useState("");
  const [number, setNumber] = useState<string | null>(null);
  const review = useMutation({
    mutationFn: (decision: "approve" | "reject") => call(api.POST("/api/v1/customers/{customer_id}/kyc", { params: { path: { customer_id: c.id } }, body: { decision, note: note || null } })),
    onSuccess: () => { setNote(""); changed(); },
  });
  const show = useMutation({
    mutationFn: () => call(api.POST("/api/v1/customers/{customer_id}/kyc/document", { params: { path: { customer_id: c.id } } })),
    onSuccess: (d) => setNumber(d.document_number ?? ""),
  });
  return (
    <Card title={t("customers.kycTitle")} actions={<Badge tone={statusTone(c.kyc_status)}>{t(`customers.kyc.${c.kyc_status}`)}</Badge>}>
      {c.kyc_status === "none" ? <p className="text-sm text-slate-500">{t("customers.kycNone")}</p> : (
        <>
          <dl className="divide-y divide-slate-100">
            <Row k={t("customers.document")} v={c.kyc_document_type ? t(`customers.doc.${c.kyc_document_type}`) : null} />
            <div className="flex justify-between gap-4 py-1.5 text-sm">
              <dt className="text-slate-500">{t("customers.documentNumber")}</dt>
              <dd className="flex items-center gap-2 font-mono text-slate-800">
                {number ?? (c.kyc_document_hint ? `•••• ${c.kyc_document_hint}` : "—")}
                {canManage && number == null && <button onClick={() => show.mutate()} className="text-slate-400 hover:text-brand" title={t("customers.showNumber")}><Eye className="size-4" /></button>}
              </dd>
            </div>
            <Row k={t("customers.issuedBy")} v={c.kyc_document_country} />
            <Row k={t("customers.expires")} v={fmtDay(c.kyc_document_expiry)} />
            <Row k={t("customers.submitted")} v={fmtDate(c.kyc_submitted_at)} />
            {c.kyc_reviewed_at && <Row k={t("customers.reviewed")} v={`${fmtDate(c.kyc_reviewed_at)} · ${c.kyc_reviewed_by ?? ""}`} />}
            {c.kyc_note && <Row k={t("customers.reviewNote")} v={c.kyc_note} />}
          </dl>
          {canManage && c.kyc_status === "submitted" && (
            <div className="mt-4 space-y-2">
              <p className="text-xs text-slate-500">{t("customers.reviewHint")}</p>
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("customers.reviewPlaceholder")} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
              <div className="flex gap-2">
                <Button busy={review.isPending} onClick={() => review.mutate("approve")}><ShieldCheck className="size-4" />{t("customers.approve")}</Button>
                <Button variant="danger" busy={review.isPending} onClick={() => review.mutate("reject")}><ShieldX className="size-4" />{t("customers.reject")}</Button>
              </div>
            </div>
          )}
          {review.error && <div className="mt-2"><Alert>{review.error.message}</Alert></div>}
          {show.error && <div className="mt-2"><Alert>{show.error.message}</Alert></div>}
        </>
      )}
    </Card>
  );
}

function Orders({ c }: { c: CustomerDetail }) {
  const t = useT();
  return (
    <Card title={t("customers.ordersTitle")}>
      <table className="w-full text-sm">
        <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
          <tr><th className="py-2 pr-4">{t("customers.col.order")}</th><th className="py-2 pr-4">{t("customers.col.plan")}</th><th className="py-2 pr-4">{t("customers.col.total")}</th><th className="py-2 pr-4">{t("customers.col.payment")}</th><th className="py-2">{t("customers.col.delivery")}</th></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {c.orders.length === 0 ? <EmptyRow cols={5}>{t("customers.noOrders")}</EmptyRow> : c.orders.map((o) => (
            <tr key={o.id}>
              <td className="py-2 pr-4"><div className="font-medium text-slate-800">{o.number}</div><div className="text-xs text-slate-500">{fmtDate(o.created_at)}{o.mode === "test" && ` · ${t("payments.mode.test")}`}</div></td>
              <td className="py-2 pr-4 text-slate-700">{o.plan_name}</td>
              <td className="py-2 pr-4 text-slate-700">{o.total.toFixed(2)} {o.currency}</td>
              <td className="py-2 pr-4"><Badge tone={o.status === "paid" ? "green" : o.status === "pending" ? "slate" : "amber"}>{o.status}</Badge></td>
              <td className="py-2">{o.fulfilment ? <Badge tone={o.fulfilment === "delivered" ? "green" : o.fulfilment === "cancelled" ? "red" : "amber"}>{t(`customers.fulfilment.${o.fulfilment}`)}</Badge> : "—"}
                {o.fulfilment_note && <div className="mt-1 text-xs text-slate-500">{o.fulfilment_note}</div>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

/** Usage per plan from the supplier's CDRs, and what the selling account owes on it. */
function Usage({ customerId }: { customerId: string }) {
  const t = useT();
  const q = useQuery({
    queryKey: ["customers", customerId, "usage"],
    queryFn: () => call(api.GET("/api/v1/customers/{customer_id}/usage", { params: { path: { customer_id: customerId } } })),
  });
  const rows = (q.data ?? []).filter((u) => u.records > 0 || u.fixed_amount > 0);
  const amt = (v: number, cur: string | null | undefined) => `${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}${cur ? ` ${cur}` : ""}`;
  return (
    <Card title={t("customers.usage.title")}>
      <p className="mb-3 text-xs text-slate-500">{t("customers.usage.hint")}</p>
      <table className="w-full text-sm">
        <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
          <tr>
            <th className="py-2 pr-4">{t("customers.col.plan")}</th>
            <th className="py-2 pr-4 text-right">{t("customers.usage.data")}</th>
            <th className="py-2 pr-4 text-right">{t("customers.usage.voiceSms")}</th>
            <th className="py-2 pr-4">{t("customers.usage.where")}</th>
            <th className="py-2 pr-4 text-right">{t("customers.usage.usageAmount")}</th>
            <th className="py-2 text-right">{t("customers.usage.fixedAmount")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {q.isPending ? <EmptyRow cols={6}><Spinner /></EmptyRow> : rows.length === 0 ? <EmptyRow cols={6}>{t("customers.usage.none")}</EmptyRow> : rows.map((u) => (
            <tr key={u.service_id}>
              <td className="py-2 pr-4"><div className="font-medium text-slate-800">{u.plan}</div><div className="font-mono text-xs text-slate-500">{u.iccid ?? "—"}</div></td>
              <td className="py-2 pr-4 text-right tabular-nums">{u.mb >= 1024 ? `${(u.mb / 1024).toFixed(2)} GB` : `${u.mb.toFixed(1)} MB`}
                {u.last_used_at && <div className="text-xs text-slate-500">{fmtDate(u.last_used_at)}</div>}</td>
              <td className="py-2 pr-4 text-right tabular-nums text-slate-700">{t("customers.usage.minSms", { min: u.minutes, sms: u.sms })}</td>
              <td className="py-2 pr-4 text-slate-700">{u.countries.join(", ") || "—"}</td>
              <td className="py-2 pr-4 text-right tabular-nums text-slate-800">{amt(u.usage_amount, u.currency)}</td>
              <td className="py-2 text-right tabular-nums text-slate-600">{amt(u.fixed_amount, u.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function Emails({ c }: { c: CustomerDetail }) {
  const t = useT();
  return (
    <Card title={t("customers.emailsTitle")}>
      <table className="w-full text-sm">
        <tbody className="divide-y divide-slate-100">
          {c.emails.length === 0 ? <EmptyRow cols={3}>{t("customers.noEmails")}</EmptyRow> : c.emails.map((m, i) => (
            <tr key={i}>
              <td className="py-2 pr-4 text-slate-500">{fmtDate(m.created_at)}</td>
              <td className="py-2 pr-4 text-slate-800">{m.subject}</td>
              <td className="py-2 text-right"><Badge tone={m.status === "sent" ? "green" : m.status === "failed" ? "red" : "slate"}>{m.status}</Badge>
                {m.error && <div className="text-xs text-slate-500">{m.error}</div>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

const EDIT_FIELDS = ["email", "title", "first_name", "last_name", "phone", "date_of_birth", "nationality", "address_line1", "address_line2", "city", "state", "postcode", "country"] as const;
type EditKey = (typeof EDIT_FIELDS)[number];

function EditCustomer({ c, onClose }: { c: CustomerDetail; onClose: () => void }) {
  const t = useT();
  const changed = useCustomersChanged();
  const [f, setF] = useState<Record<EditKey | "notes" | "status", string>>(() => ({
    ...Object.fromEntries(EDIT_FIELDS.map((k) => [k, (c[k] as string | null) ?? ""])) as Record<EditKey, string>,
    notes: c.notes ?? "", status: c.status,
  }));
  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/customers/{customer_id}", { params: { path: { customer_id: c.id } }, body: {
      ...Object.fromEntries(EDIT_FIELDS.map((k) => [k, f[k] || null])), email: f.email, notes: f.notes || null, status: f.status as "active",
    } })),
    onSuccess: () => { changed(); onClose(); },
  });
  return (
    <Modal title={t("customers.edit")} onClose={onClose} wide>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {EDIT_FIELDS.map((k) => (
          <Field key={k} label={t(`customers.field.${k}`)} type={k === "date_of_birth" ? "date" : "text"} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
        ))}
        <label className="text-sm font-medium text-slate-700">{t("customers.col.status")}
          <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-normal">
            <option value="active">{t("customers.statusActive")}</option>
            <option value="blocked">{t("customers.blocked")}</option>
          </select>
        </label>
        <label className="text-sm font-medium text-slate-700 sm:col-span-2">{t("customers.notes")}
          <textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} rows={3} className="mt-1 block w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-normal" />
        </label>
      </div>
      {save.error && <div className="mt-3"><Alert>{save.error.message}</Alert></div>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>{t("customers.cancel")}</Button>
        <Button busy={save.isPending} onClick={() => save.mutate()}>{t("customers.save")}</Button>
      </div>
    </Modal>
  );
}
