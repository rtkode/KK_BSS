import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Card, Modal, Spinner, cx } from "@/ui";
import { InvoiceDocument, InvoiceTable, invKeys } from "@/modules/network/PartnerInvoices";

/** Accounts > Invoices: what this account billed the partners below it, and what it was billed
 * by the account above (without that account's costs). */
export function InvoicesPage() {
  const t = useT();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "received" ? "received" : "sent";
  const open = params.get("invoice");
  const set = (k: string, v: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const sent = useQuery({ queryKey: invKeys.sent, queryFn: () => call(api.GET("/api/v1/invoices/sent")) });
  const received = useQuery({ queryKey: invKeys.received, queryFn: () => call(api.GET("/api/v1/invoices/received")) });
  const q = tab === "sent" ? sent : received;
  return (
    <>
      <PageHeader refresh title={t("invoices.page.title")} subtitle={t("invoices.page.subtitle")} />
      <div data-tour="inv-tabs" role="tablist" className="mb-4 inline-flex rounded-xl bg-slate-100 p-1">
        {(["sent", "received"] as const).map((k) => (
          <button key={k} role="tab" type="button" aria-selected={tab === k} onClick={() => set("tab", k === "sent" ? null : k)}
            className={cx("rounded-lg px-4 py-1.5 text-sm font-medium", tab === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
            {t(`invoices.page.${k}`)}{" "}<span className="tabular-nums opacity-60">{(k === "sent" ? sent : received).data?.length ?? ""}</span>
          </button>
        ))}
      </div>
      <div data-tour="inv-list"><Card>
        <p className="-mt-1 mb-4 text-xs text-slate-500">{tab === "sent" ? t("invoices.page.sentHint") : t("invoices.page.receivedHint")}</p>
        {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : (
          <InvoiceTable rows={q.data} costs={tab === "sent"} who={tab === "sent" ? "partner" : "issuer"}
            empty={tab === "sent" ? t("invoices.page.sentEmpty") : t("invoices.page.receivedEmpty")}
            onOpen={(i) => (tab === "sent" ? nav(`/network/${i.partner_id}?tab=invoices&invoice=${i.id}`) : set("invoice", i.id))} />
        )}
      </Card></div>
      {tab === "received" && open && <Received id={open} onClose={() => set("invoice", null)} />}
    </>
  );
}

function Received({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useT();
  const q = useQuery({ queryKey: [...invKeys.received, id], queryFn: () => call(api.GET("/api/v1/invoices/received/{invoice_id}", { params: { path: { invoice_id: id } } })) });
  return (
    <Modal title={q.data?.number ?? t("invoices.loading")} onClose={onClose} wide="xl">
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : <InvoiceDocument inv={q.data} />}
    </Modal>
  );
}
