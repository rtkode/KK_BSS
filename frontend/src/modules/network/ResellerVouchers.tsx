import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Printer, QrCode } from "lucide-react";
import { useState } from "react";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Check, Field, Modal, Select, cx } from "@/ui";
import { esc, openPrint } from "./voucherPrint";

type Template = "card" | "sheet" | "label";
type Plan = { bundle_id: string; area: string; name: string };

const TEMPLATES: Template[] = ["card", "sheet", "label"];

/** Print QR vouchers for a reseller's SIMs (the reseller itself or an account above it). */
export function PrintVouchers({ tenantId, plans, ready, onClose }: { tenantId: string; plans: Plan[]; ready: number; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [template, setTemplate] = useState<Template>("card");
  const [how, setHow] = useState<"ready" | "iccids">("ready");
  const [plan, setPlan] = useState("");
  const [count, setCount] = useState(String(Math.min(Math.max(ready, 1), 10)));
  const [iccids, setIccids] = useState("");
  const [reprint, setReprint] = useState(false);
  const [price, setPrice] = useState(false);
  const run = useMutation({
    mutationFn: async (win: Window | null) => {
      const body = how === "ready"
        ? { template, plan: plan || null, count: Number(count) || 1, reprint: false }
        : { template, iccids: iccids.split(/[\s,;]+/).filter(Boolean), reprint, count: 1 };
      const sheet = await call(api.POST("/api/v1/resellers/{tenant_id}/vouchers", { params: { path: { tenant_id: tenantId } }, body }));
      if (sheet.vouchers.length) await openPrint(t, sheet, price, win);
      else win?.close();
      return sheet;
    },
    onError: (_e, win) => win?.close(),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["resellers", tenantId] }),
  });
  const start = () => {
    // Open the window now, while the click still counts, so pop-up blockers let it through.
    const win = window.open("", "_blank");
    win?.document.write(`<p style="font:14px system-ui;padding:24px">${esc(t("vouchers.preparing"))}</p>`);
    run.mutate(win);
  };
  const sheet = run.data;
  return (
    <Modal title={t("vouchers.title")} onClose={onClose} wide>
      {sheet ? (
        <div className="space-y-3">
          {sheet.vouchers.length > 0 && <Alert tone="success">{t("vouchers.printed", { n: sheet.vouchers.length })}</Alert>}
          {sheet.problems.length > 0 && <ul className="max-h-40 overflow-y-auto rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{sheet.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          <div className="flex justify-end gap-2">
            {sheet.vouchers.length > 0 && <Button variant="secondary" onClick={() => void openPrint(t, sheet, price, window.open("", "_blank"))}><Printer className="size-4" />{t("vouchers.printAgain")}</Button>}
            <Button onClick={onClose}>{t("common.done")}</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label={t("vouchers.template")}>
            {TEMPLATES.map((k) => (
              <button key={k} type="button" role="radio" aria-checked={template === k} onClick={() => setTemplate(k)}
                className={cx("rounded-xl border px-3 py-3 text-left transition", template === k ? "border-brand ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
                <TemplateIcon k={k} />
                <span className="mt-2 block text-sm font-medium text-slate-900">{t(`vouchers.tpl.${k}`)}</span>
                <span className="block text-xs text-slate-500">{t(`vouchers.tplHint.${k}`)}</span>
              </button>
            ))}
          </div>
          <div className="flex gap-4 text-sm">
            {(["ready", "iccids"] as const).map((k) => (
              <label key={k} className="inline-flex items-center gap-2"><input type="radio" checked={how === k} onChange={() => setHow(k)} />{t(`vouchers.how.${k}`)}</label>
            ))}
          </div>
          {how === "ready" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Select label={t("resellerStock.plan")} value={plan} onChange={(e) => setPlan(e.target.value)}
                options={[{ value: "", label: t("resellerStock.anyPlan") }, ...plans.map((p) => ({ value: `${p.bundle_id}.${p.area}`, label: p.name }))]} />
              <Field label={t("vouchers.count", { n: ready })} type="number" min={1} max={2000} value={count} onChange={(e) => setCount(e.target.value)} />
            </div>
          ) : (
            <>
              <label className="block">
                <span className="mb-1 block text-sm font-medium text-slate-700">{t("resellerStock.iccids")}</span>
                <textarea value={iccids} onChange={(e) => setIccids(e.target.value)} rows={4} className="block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
              </label>
              <Check label={t("vouchers.reprint")} checked={reprint} onChange={setReprint} />
            </>
          )}
          <Check label={t("vouchers.showPrice")} checked={price} onChange={setPrice} />
          <p className="text-xs text-slate-500">{t("vouchers.note")}</p>
          {run.error && <Alert>{run.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
            <Button busy={run.isPending} disabled={how === "iccids" ? !iccids.trim() : ready === 0} onClick={start}><Printer className="size-4" />{t("vouchers.print")}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function TemplateIcon({ k }: { k: Template }) {
  const box = { card: "h-7 w-11", sheet: "h-11 w-8", label: "h-6 w-8" }[k];
  return <span className={cx("grid place-items-center rounded-md bg-slate-100 text-slate-500", box)}><QrCode className="size-4" /></span>;
}

/** Every run of printed vouchers for this reseller. */
export function VoucherPrints({ tenantId }: { tenantId: string }) {
  const t = useT();
  const q = useQuery({
    queryKey: ["resellers", tenantId, "voucher-prints"],
    queryFn: () => call(api.GET("/api/v1/resellers/{tenant_id}/vouchers/prints", { params: { path: { tenant_id: tenantId } } })),
  });
  if (!q.data?.length) return null;
  return (
    <section className="rounded-2xl border border-slate-200 bg-white" data-tour="reseller-voucher-prints">
      <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-3"><Printer className="size-4 text-slate-400" /><h3 className="font-medium text-slate-900">{t("vouchers.runs")}</h3></header>
      <ul className="divide-y divide-slate-100 text-sm">
        {q.data.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2">
            <span className="w-40 text-slate-500">{new Date(r.created_at).toLocaleString()}</span>
            <span className="font-medium text-slate-900">{t("vouchers.runN", { n: r.count })}{r.reprints > 0 && <span className="ml-1 text-amber-700">({t("vouchers.reprintsN", { n: r.reprints })})</span>}</span>
            <span className="text-slate-500">{t(`vouchers.tpl.${r.template as Template}`)}</span>
            <span className="font-mono text-xs text-slate-500">{r.first_iccid}{r.last_iccid && r.last_iccid !== r.first_iccid ? ` … ${r.last_iccid}` : ""}</span>
            <span className="ml-auto text-xs text-slate-500">{r.printed_by}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
