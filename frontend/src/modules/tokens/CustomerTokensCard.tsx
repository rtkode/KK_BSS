import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Lock, LockOpen, Plus, RotateCcw } from "lucide-react";
import { useState } from "react";
import { api, call } from "@/api/client";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Button, Card, Field, Modal, fmtDate } from "@/ui";
import { EntryTokens, KindChip } from "./TokensPage";
import { TokenIcon, fmtMoney, fmtTokens, tokenKeys, useCustomerTokens, type CustomerTokenWallet } from "./tokens";

/** The customer's token wallet on their page: balance, history, and the partner's tools. */
export function CustomerTokensCard({ customerId }: { customerId: string }) {
  const t = useT();
  const { data: me } = useMe();
  const q = useCustomerTokens(customerId, !!me?.permissions.includes("tokens.view"));
  const qc = useQueryClient();
  const [adjusting, setAdjusting] = useState(false);
  const [refunding, setRefunding] = useState<string | null>(null);
  const w = q.data;
  const can = !!me?.permissions.includes("tokens.manage");
  const done = (x: CustomerTokenWallet) => {
    qc.setQueryData(tokenKeys.customer(customerId), x);
    void qc.invalidateQueries({ queryKey: ["tokens"] });
    void qc.invalidateQueries({ queryKey: ["customers"] });
  };
  const freeze = useMutation({
    mutationFn: (frozen: boolean) => call(api.POST("/api/v1/tokens/customers/{customer_id}/freeze", { params: { path: { customer_id: customerId } }, body: { frozen } })),
    onSuccess: done,
  });
  if (!w || (!w.enabled && w.entries.length === 0 && w.balance === 0)) return null;
  const refunded = new Set(w.entries.filter((e) => e.kind === "refund" && e.order_id).map((e) => e.order_id));
  return (
    <Card title={t("tokens.customer.title", { name: w.token_name })} actions={can && (
      <div className="flex gap-2">
        <Button variant="secondary" onClick={() => setAdjusting(true)}><Plus className="size-4" />{t("tokens.customer.adjust")}</Button>
        <Button variant="secondary" busy={freeze.isPending} onClick={() => freeze.mutate(!w.frozen)}>
          {w.frozen ? <LockOpen className="size-4" /> : <Lock className="size-4" />}{w.frozen ? t("tokens.customer.unfreeze") : t("tokens.customer.freeze")}
        </Button>
      </div>
    )}>
      <div className="flex flex-wrap items-center gap-6">
        <div className="flex items-center gap-3">
          <span className="flex size-12 items-center justify-center overflow-hidden rounded-full bg-gradient-to-br from-amber-300 to-amber-500 text-amber-950 ring-4 ring-amber-100"><TokenIcon icon={w.icon} url={w.icon_url} className={w.icon === "image" ? "size-12" : "size-5"} /></span>
          <div>
            <p className="text-2xl font-semibold tabular-nums text-slate-900">{fmtTokens(w.balance, w.symbol)}</p>
            <p className="text-xs text-slate-500">{w.balance_value != null ? t("tokens.customer.worth", { value: fmtMoney(w.balance_value, w.currency) }) : ""}</p>
          </div>
        </div>
        <dl className="flex gap-6 text-sm">
          <div><dt className="text-xs text-slate-500">{t("tokens.wallets.bought")}</dt><dd className="font-medium tabular-nums text-slate-800">{fmtTokens(w.topped_up)}</dd></div>
          <div><dt className="text-xs text-slate-500">{t("tokens.wallets.spent")}</dt><dd className="font-medium tabular-nums text-slate-800">{fmtTokens(w.spent)}</dd></div>
        </dl>
        {w.frozen && <span className="rounded-full bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 ring-1 ring-red-200">{t("tokens.customer.frozen")}</span>}
      </div>
      {freeze.error && <div className="mt-3"><Alert>{freeze.error.message}</Alert></div>}
      <div className="mt-4 border-t border-slate-100 pt-3">
        {w.entries.length === 0 ? <p className="text-sm text-slate-500">{t("tokens.activity.none")}</p> : (
          <ul className="divide-y divide-slate-100">
            {w.entries.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                <span className="w-28 shrink-0 text-xs text-slate-500">{fmtDate(e.created_at)}</span>
                <KindChip kind={e.kind} />
                <span className="min-w-0 flex-1 truncate text-slate-700">{e.description}{e.note && <span className="text-slate-400"> · {e.note}</span>}</span>
                <EntryTokens e={e} symbol={w.symbol} />
                <span className="w-24 text-right text-xs tabular-nums text-slate-400">{t("tokens.customer.after", { balance: fmtTokens(e.balance_after) })}</span>
                {can && e.kind === "purchase" && e.order_id && !refunded.has(e.order_id) && (
                  <button type="button" onClick={() => setRefunding(e.order_id)} className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-brand">
                    <RotateCcw className="size-3.5" />{t("tokens.customer.refund")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {adjusting && <AdjustModal customerId={customerId} w={w} onClose={() => setAdjusting(false)} onDone={done} />}
      {refunding && <RefundModal orderId={refunding} onClose={() => setRefunding(null)} onDone={done} />}
    </Card>
  );
}

function AdjustModal({ customerId, w, onClose, onDone }: { customerId: string; w: CustomerTokenWallet; onClose: () => void; onDone: (x: CustomerTokenWallet) => void }) {
  const t = useT();
  const [sign, setSign] = useState<1 | -1>(1);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const n = Number(amount) || 0;
  const m = useMutation({
    mutationFn: () => call(api.POST("/api/v1/tokens/customers/{customer_id}/adjustments", { params: { path: { customer_id: customerId } }, body: { tokens: sign * n, reason } })),
    onSuccess: (x) => { onDone(x); onClose(); },
  });
  return (
    <Modal title={t("tokens.customer.adjustTitle")} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <div className="inline-flex rounded-xl bg-slate-100 p-1 text-sm">
          {([1, -1] as const).map((s) => (
            <button key={s} type="button" onClick={() => setSign(s)} className={`rounded-lg px-3 py-1.5 font-medium ${sign === s ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}>
              {s === 1 ? t("tokens.customer.add") : t("tokens.customer.remove")}
            </button>
          ))}
        </div>
        <Field label={t("tokens.customer.amount", { symbol: w.symbol })} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
          hint={n > 0 ? t("tokens.customer.newBalance", { balance: fmtTokens(w.balance + sign * n, w.symbol) }) : undefined} />
        <Field label={t("tokens.customer.reason")} value={reason} onChange={(e) => setReason(e.target.value)} hint={t("tokens.customer.reasonHint")} />
        {m.error && <Alert>{m.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" type="button" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={m.isPending} disabled={n <= 0 || reason.trim().length < 3}>{t("tokens.customer.apply")}</Button>
        </div>
      </form>
    </Modal>
  );
}

function RefundModal({ orderId, onClose, onDone }: { orderId: string; onClose: () => void; onDone: (x: CustomerTokenWallet) => void }) {
  const t = useT();
  const [reason, setReason] = useState("");
  const m = useMutation({
    mutationFn: () => call(api.POST("/api/v1/tokens/orders/{order_id}/refund", { params: { path: { order_id: orderId } }, body: { reason: reason || null } })),
    onSuccess: (x) => { onDone(x); onClose(); },
  });
  return (
    <Modal title={t("tokens.customer.refundTitle")} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <p className="text-sm text-slate-600">{t("tokens.customer.refundText")}</p>
        <Field label={t("tokens.customer.reason")} value={reason} onChange={(e) => setReason(e.target.value)} />
        {m.error && <Alert>{m.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" type="button" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={m.isPending}>{t("tokens.customer.refundGo")}</Button>
        </div>
      </form>
    </Modal>
  );
}
