import { useMutation } from "@tanstack/react-query";
import { BellRing, CircleCheck, Clock } from "lucide-react";
import { useState, type FormEvent } from "react";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Field, Modal, cx } from "@/ui";
import { fmtMoney, useWalletSaved, type WalletRow } from "./wallets";

const toNum = (s: string) => Number(s.replace(",", "."));
const validMoney = (s: string) => /^\d{1,10}([.,]\d{1,2})?$/.test(s.trim());

export function TopUpDialog({ w, onClose }: { w: WalletRow; onClose: () => void }) {
  const t = useT();
  const saved = useWalletSaved(w.tenant_id);
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const m = useMutation({
    mutationFn: () => call(api.POST("/api/v1/wallets/{tenant_id}/top-ups", { params: { path: { tenant_id: w.tenant_id } },
      body: { amount: toNum(amount), reference: reference.trim() || null, note: note.trim() || null } })),
    onSuccess: (x) => { saved(x); onClose(); },
  });
  const ok = validMoney(amount) && toNum(amount) > 0;
  const after = ok ? w.balance + toNum(amount) : null;
  const submit = (e: FormEvent) => { e.preventDefault(); if (ok) m.mutate(); };
  return (
    <Modal title={t("wallets.dlg.topUpTitle", { name: w.name })} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-slate-600">{t("wallets.dlg.topUpIntro")}</p>
        <Field label={t("wallets.dlg.amount", { currency: w.currency })} inputMode="decimal" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
        <div className="flex flex-wrap gap-2">
          {[100, 250, 500, 1000].map((v) => (
            <button key={v} type="button" onClick={() => setAmount(String(v))} className="rounded-lg bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200">{fmtMoney(v, w.currency)}</button>
          ))}
        </div>
        <Field label={t("wallets.dlg.reference")} hint={t("wallets.dlg.referenceHint")} value={reference} maxLength={100} onChange={(e) => setReference(e.target.value)} />
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("wallets.dlg.note")}</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={2000}
            className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15" />
          <span className="mt-1 block text-xs text-slate-500">{t("wallets.dlg.noteHint")}</span>
        </label>
        <div className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3 text-sm">
          <span className="text-slate-500">{t("wallets.dlg.newBalance")}</span>
          <span className="font-semibold tabular-nums text-slate-900">{after != null ? fmtMoney(after, w.currency) : "—"}</span>
        </div>
        {w.state === "paused" && <p className="flex items-center gap-2 text-xs text-emerald-700"><CircleCheck className="size-4" />{t("wallets.dlg.resumes")}</p>}
        {m.error && <Alert>{m.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" disabled={!ok} busy={m.isPending}>{t("wallets.dlg.addFunds")}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function AdjustDialog({ w, onClose }: { w: WalletRow; onClose: () => void }) {
  const t = useT();
  const saved = useWalletSaved(w.tenant_id);
  const [dir, setDir] = useState<"in" | "out">("out");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const value = validMoney(amount) ? toNum(amount) * (dir === "out" ? -1 : 1) : 0;
  const m = useMutation({
    mutationFn: () => call(api.POST("/api/v1/wallets/{tenant_id}/adjustments", { params: { path: { tenant_id: w.tenant_id } }, body: { amount: value, reason: reason.trim() } })),
    onSuccess: (x) => { saved(x); onClose(); },
  });
  const ok = value !== 0 && reason.trim().length >= 3;
  return (
    <Modal title={t("wallets.dlg.adjustTitle")} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (ok) m.mutate(); }} className="space-y-4">
        <p className="text-sm text-slate-600">{t("wallets.dlg.adjustIntro")}</p>
        <div className="inline-flex rounded-xl bg-slate-100 p-1 text-sm">
          {(["out", "in"] as const).map((x) => (
            <button key={x} type="button" onClick={() => setDir(x)} className={cx("rounded-lg px-3 py-1.5 font-medium", dir === x ? "bg-white text-slate-900 shadow-sm" : "text-slate-500")}>
              {t(`wallets.dlg.${x}`)}
            </button>
          ))}
        </div>
        <Field label={t("wallets.dlg.amount", { currency: w.currency })} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("wallets.dlg.reason")}</span>
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={2000}
            className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15" />
          <span className="mt-1 block text-xs text-slate-500">{t("wallets.dlg.reasonHint")}</span>
        </label>
        <div className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3 text-sm">
          <span className="text-slate-500">{t("wallets.dlg.newBalance")}</span>
          <span className={cx("font-semibold tabular-nums", w.balance + value < 0 ? "text-red-600" : "text-slate-900")}>{value ? fmtMoney(w.balance + value, w.currency) : "—"}</span>
        </div>
        {m.error && <Alert>{m.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" disabled={!ok} busy={m.isPending}>{t("wallets.dlg.saveCorrection")}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function SettingsDialog({ w, onClose }: { w: WalletRow; onClose: () => void }) {
  const t = useT();
  const saved = useWalletSaved(w.tenant_id);
  const [threshold, setThreshold] = useState(w.threshold != null ? String(w.threshold) : "");
  const [currency, setCurrency] = useState(w.currency);
  const okThreshold = validMoney(threshold) && toNum(threshold) > 0;
  const okCurrency = /^[A-Za-z]{3}$/.test(currency);
  const m = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/wallets/{tenant_id}/settings", { params: { path: { tenant_id: w.tenant_id } },
      body: { threshold: toNum(threshold), currency: w.can_change_currency ? currency.toUpperCase() : null } })),
    onSuccess: (x) => { saved(x); onClose(); },
  });
  return (
    <Modal title={t("wallets.dlg.settingsTitle")} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (okThreshold && okCurrency) m.mutate(); }} className="space-y-4">
        <Field label={`${t("wallets.dlg.threshold", { currency: w.currency })} *`} autoFocus hint={t("wallets.dlg.thresholdHint")} inputMode="decimal" value={threshold} onChange={(e) => setThreshold(e.target.value)} placeholder="0.00" required />
        <div className="rounded-xl bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">
          <p className="flex items-center gap-1.5 font-medium text-slate-700"><BellRing className="size-3.5" />{t("wallets.dlg.whoTitle")}</p>
          <p className="mt-1">{t("wallets.dlg.whoBody")}</p>
        </div>
        {w.can_change_currency ? (
          <Field label={t("wallets.currency")} hint={t("wallets.dlg.currencyHint")} maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
        ) : (
          <p className="flex items-center gap-1.5 text-xs text-slate-500"><Clock className="size-3.5" />{t("wallets.dlg.currencyFixed", { currency: w.currency })}</p>
        )}
        {m.error && <Alert>{m.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" disabled={!okThreshold || !okCurrency} busy={m.isPending}>{t("common.save")}</Button>
        </div>
      </form>
    </Modal>
  );
}
