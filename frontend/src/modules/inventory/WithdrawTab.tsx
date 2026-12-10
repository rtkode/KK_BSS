import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownToLine, ArrowRight, Mail, MessageSquareText, Search, ShieldAlert } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Card, Check, EmptyRow, Modal, Spinner, cx, fmtDate } from "@/ui";
import { FormChip, fmtNum, invKeys, useServiceName } from "./inventory";

type PartnerStock = Schemas["PartnerStock"];
type StockLine = Schemas["StockLine"];
type WithdrawIn = Schemas["WithdrawIn"];
type WithdrawResult = Schemas["WithdrawResult"];
type WithdrawLine = Schemas["WithdrawLine"];

const keys = {
  options: [...invKeys.all, "withdraw", "options"] as const,
  history: [...invKeys.all, "withdraw", "history"] as const,
};

/**
 * Inventory > Withdraw stock: take SIMs still available in a partner's stock back, all of them
 * or a number, by supplier and kind. Remarks and a confirmation are required, the partner can be
 * emailed, and every withdrawal is kept in the record below.
 */
export function WithdrawTab() {
  const t = useT();
  const opts = useQuery({ queryKey: keys.options, queryFn: () => call(api.GET("/api/v1/inventory/withdrawals/options")) });
  const history = useQuery({ queryKey: keys.history, queryFn: () => call(api.GET("/api/v1/inventory/withdrawals")) });
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<PartnerStock | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const o = opts.data;
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (o?.partners ?? []).filter((p) => !s || p.name.toLowerCase().includes(s) || (p.parent_name ?? "").toLowerCase().includes(s));
  }, [o, q]);

  return (
    <div className="space-y-6">
      {done && <Alert tone="success">{done}</Alert>}
      {o?.can_withdraw !== false && (
        <Card title={t("inventory.withdraw.title")}
          actions={o && o.partners.length > 6 && (
            <label className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("inventory.withdraw.search")}
                className="w-56 rounded-lg border border-slate-300 py-2 pl-8 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" />
            </label>
          )}>
          <p className="-mt-1 mb-4 text-sm text-slate-500">
            {t(o?.destination === "own" ? "inventory.withdraw.introOwn" : "inventory.withdraw.introPlatform", { account: o?.account_name ?? "" })}
          </p>
          {opts.isPending ? <Spinner /> : opts.error ? <Alert>{opts.error.message}</Alert> : (
            <div className="-mx-2 overflow-x-auto">
              <table className="w-full min-w-[48rem] text-left text-sm">
                <thead className="text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-2 py-2">{t("inventory.withdraw.partner")}</th>
                    <th className="px-2 py-2">{t("inventory.withdraw.stock")}</th>
                    <th className="px-2 py-2 text-right">{t("inventory.withdraw.available")}</th>
                    <th className="px-2 py-2 text-right">{t("inventory.withdraw.inUse")}</th>
                    <th className="px-2 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {!shown.length && <EmptyRow cols={5}>{t(q ? "inventory.withdraw.noMatch" : "inventory.withdraw.none")}</EmptyRow>}
                  {shown.map((p) => (
                    <tr key={p.id} className="align-top">
                      <td className="px-2 py-3">
                        <div className="font-medium text-slate-900">{p.name}</div>
                        <div className="text-xs text-slate-500">
                          {p.parent_name ? t("inventory.withdraw.under", { name: p.parent_name }) : t(`inventory.withdraw.type.${p.type}`)}
                          {p.status !== "active" && <> · <span className="text-amber-700">{t(`inventory.withdraw.status.${p.status}`)}</span></>}
                        </div>
                      </td>
                      <td className="px-2 py-3"><LineChips lines={p.lines} /></td>
                      <td className="px-2 py-3 text-right text-base font-semibold tabular-nums text-emerald-700">{fmtNum(p.available)}</td>
                      <td className="px-2 py-3 text-right tabular-nums text-slate-500">{fmtNum(p.in_use)}</td>
                      <td className="px-2 py-3 text-right">
                        <Button variant="secondary" disabled={!p.available || !o?.can_withdraw} onClick={() => { setDone(null); setOpen(p); }}>
                          <ArrowDownToLine className="h-4 w-4" /> {t("inventory.withdraw.button")}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      <Card title={t("inventory.withdraw.record")}>
        {history.isPending ? <Spinner /> : history.error ? <Alert>{history.error.message}</Alert> : (
          <div className="-mx-2 overflow-x-auto">
            <table className="w-full min-w-[56rem] text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-2 py-2">{t("inventory.withdraw.when")}</th>
                  <th className="px-2 py-2">{t("inventory.withdraw.from")}</th>
                  <th className="px-2 py-2 text-right">{t("inventory.withdraw.sims")}</th>
                  <th className="px-2 py-2">{t("inventory.withdraw.what")}</th>
                  <th className="px-2 py-2">{t("inventory.withdraw.remarks")}</th>
                  <th className="px-2 py-2">{t("inventory.withdraw.emailed")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {!history.data.length && <EmptyRow cols={6}>{t("inventory.withdraw.noRecord")}</EmptyRow>}
                {history.data.map((w) => (
                  <tr key={w.id} className="align-top">
                    <td className="whitespace-nowrap px-2 py-2.5 text-xs text-slate-600">{fmtDate(w.at)}<div className="text-slate-400">{w.created_by}</div></td>
                    <td className="px-2 py-2.5">
                      <div className="font-medium text-slate-900">{w.partner_name}</div>
                      <div className="text-xs text-slate-500">{t("inventory.withdraw.by", { name: w.by_account })}</div>
                    </td>
                    <td className="px-2 py-2.5 text-right">
                      <div className="font-semibold tabular-nums text-slate-900">{fmtNum(w.quantity)}</div>
                      <Badge tone={w.mode === "full" ? "amber" : "slate"}>{t(`inventory.withdraw.mode.${w.mode}`)}</Badge>
                    </td>
                    <td className="px-2 py-2.5"><DoneLines lines={w.lines} /></td>
                    <td className="max-w-[20rem] px-2 py-2.5 text-slate-700"><span className="line-clamp-3 whitespace-pre-line">{w.remarks}</span></td>
                    <td className="px-2 py-2.5 text-xs">
                      {w.notify ? (w.notified ? <Badge tone="green">{t("inventory.withdraw.emailedN", { count: w.notified })}</Badge> : <Badge tone="amber">{t("inventory.withdraw.notSent")}</Badge>)
                        : <span className="text-slate-400">{t("inventory.withdraw.notAsked")}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {open && o && (
        <WithdrawDialog partner={open} destination={o.destination} account={o.account_name}
          onClose={() => setOpen(null)}
          onDone={(r) => { setOpen(null); setDone(t("inventory.withdraw.doneMsg", { count: r.matched, name: open.name })); }} />
      )}
    </div>
  );
}

function LineChips({ lines }: { lines: StockLine[] }) {
  const serviceName = useServiceName();
  return (
    <div className="flex flex-wrap gap-1.5">
      {lines.map((l) => (
        <span key={`${l.supplier_id}.${l.form_factor}.${l.service_type}`}
          className={cx("inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs ring-1", l.available ? "bg-white text-slate-700 ring-slate-200" : "bg-slate-50 text-slate-400 ring-slate-100")}>
          <FormChip form={l.form_factor} />
          <span className="font-medium">{l.supplier_name}</span>
          <span className="text-slate-400">{serviceName(l.service_type)}</span>
          <span className="font-semibold tabular-nums text-emerald-700">{fmtNum(l.available)}</span>
        </span>
      ))}
    </div>
  );
}

function DoneLines({ lines }: { lines: WithdrawLine[] }) {
  const serviceName = useServiceName();
  return (
    <ul className="space-y-0.5 text-xs text-slate-600">
      {lines.map((l) => (
        <li key={`${l.supplier_id}.${l.form_factor}.${l.service_type}`} className="flex items-center gap-1.5">
          <span className="font-semibold tabular-nums text-slate-800">{fmtNum(l.count)}</span> ×
          <FormChip form={l.form_factor} /> {l.supplier_name} <span className="text-slate-400">{serviceName(l.service_type)}</span>
        </li>
      ))}
    </ul>
  );
}

const lineKey = (l: StockLine) => `${l.supplier_id}|${l.form_factor}|${l.service_type}`;

/** Pick what to withdraw and write the remarks; then a confirmation step before anything moves. */
function WithdrawDialog({ partner, destination, account, onClose, onDone }: {
  partner: PartnerStock; destination: "unallocated" | "own"; account: string;
  onClose: () => void; onDone: (r: WithdrawResult) => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const serviceName = useServiceName();
  const lines = partner.lines.filter((l) => l.available > 0);
  const [line, setLine] = useState(lines.length === 1 ? lineKey(lines[0]!) : "");
  const [mode, setMode] = useState<"partial" | "full">("partial");
  const [qty, setQty] = useState("");
  const [remarks, setRemarks] = useState("");
  const [notify, setNotify] = useState(false);
  const [step, setStep] = useState<"form" | "confirm">("form");
  const [agree, setAgree] = useState(false);
  const picked = lines.find((l) => lineKey(l) === line);
  const max = picked ? picked.available : partner.available;
  const n = Number(qty);
  const qtyOk = mode === "full" || (Number.isInteger(n) && n >= 1 && n <= max);
  const remarksOk = remarks.trim().length >= 3;

  const body = (extra: Partial<WithdrawIn> = {}): WithdrawIn => ({
    partner_id: partner.id,
    supplier_id: picked?.supplier_id ?? null,
    form_factor: (picked?.form_factor as WithdrawIn["form_factor"]) ?? null,
    service_type: (picked?.service_type as WithdrawIn["service_type"]) ?? null,
    mode, quantity: mode === "partial" ? n : null, remarks, notify, iccids: [], apply: false, confirm: false, ...extra,
  });

  // What would move, worked out by the server as the choices change.
  const [preview, setPreview] = useState<WithdrawResult | null>(null);
  const [previewErr, setPreviewErr] = useState<string | null>(null);
  useEffect(() => {
    if (!qtyOk) { setPreview(null); return; }
    let live = true;
    const h = setTimeout(() => {
      call(api.POST("/api/v1/inventory/withdrawals", { body: body() }))
        .then((r) => { if (live) { setPreview(r); setPreviewErr(null); } })
        .catch((e: Error) => { if (live) { setPreview(null); setPreviewErr(e.message); } });
    }, 250);
    return () => { live = false; clearTimeout(h); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line, mode, qty, qtyOk]);

  const run = useMutation({
    mutationFn: () => call(api.POST("/api/v1/inventory/withdrawals", { body: body({ apply: true, confirm: true }) })),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: invKeys.all }); onDone(r); },
  });

  const to = destination === "own" ? t("inventory.withdraw.toOwn", { account }) : t("inventory.withdraw.toPool");
  const count = preview?.matched ?? 0;
  const next = (e: FormEvent) => { e.preventDefault(); if (qtyOk && remarksOk && count > 0) setStep("confirm"); };

  return (
    <Modal title={t("inventory.withdraw.dialogTitle", { name: partner.name })} onClose={onClose} wide>
      {step === "form" ? (
        <form className="space-y-5" onSubmit={next} data-testid="withdraw-form">
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat label={t("inventory.withdraw.available")} value={fmtNum(partner.available)} tone="text-emerald-700" />
            <Stat label={t("inventory.withdraw.inUse")} value={fmtNum(partner.in_use)} hint={t("inventory.withdraw.inUseHint")} />
            <Stat label={t("inventory.withdraw.goesTo")} value={destination === "own" ? account : t("inventory.withdraw.pool")} small />
          </div>

          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("inventory.withdraw.which")}</span>
            <select value={line} onChange={(e) => setLine(e.target.value)} data-testid="withdraw-line"
              className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30">
              {lines.length > 1 && <option value="">{t("inventory.withdraw.allLines", { count: partner.available })}</option>}
              {lines.map((l) => (
                <option key={lineKey(l)} value={lineKey(l)}>
                  {`${l.supplier_name} · ${l.form_factor === "esim" ? "eSIM" : "pSIM"} · ${serviceName(l.service_type)} — ${t("inventory.withdraw.nAvailable", { count: l.available })}`}
                </option>
              ))}
            </select>
          </label>

          <fieldset>
            <legend className="mb-1.5 text-sm font-medium text-slate-700">{t("inventory.withdraw.howMany")}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {(["partial", "full"] as const).map((m) => (
                <label key={m} className={cx("flex cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3 transition",
                  mode === m ? "border-brand bg-brand/5 ring-2 ring-brand/15" : "border-slate-200 hover:border-slate-300")}>
                  <input type="radio" name="mode" className="mt-1 accent-[var(--brand-primary)]" checked={mode === m} onChange={() => setMode(m)} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-slate-900">{t(`inventory.withdraw.modeLong.${m}`)}</span>
                    <span className="block text-xs text-slate-500">{m === "full" ? t("inventory.withdraw.fullHint", { count: max }) : t("inventory.withdraw.partialHint", { count: max })}</span>
                    {m === "partial" && mode === "partial" && (
                      <input type="number" min={1} max={max} value={qty} autoFocus onChange={(e) => setQty(e.target.value)} placeholder="0"
                        aria-label={t("inventory.withdraw.quantity")} data-testid="withdraw-qty"
                        className="mt-2 w-32 rounded-lg border border-slate-300 px-3 py-1.5 text-sm tabular-nums outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" />
                    )}
                  </span>
                </label>
              ))}
            </div>
            {mode === "partial" && qty !== "" && !qtyOk && <p className="mt-1.5 text-xs text-red-700">{t("inventory.withdraw.qtyBad", { count: max })}</p>}
          </fieldset>

          <label className="block">
            <span className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-slate-700"><MessageSquareText className="h-4 w-4 text-slate-400" />{t("inventory.withdraw.remarks")} <span className="text-red-600">*</span></span>
            <textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} rows={3} maxLength={2000} data-testid="withdraw-remarks"
              placeholder={t("inventory.withdraw.remarksPlaceholder")}
              className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none placeholder:text-slate-400 focus:border-brand focus:ring-2 focus:ring-brand/20" />
            <span className="mt-1 block text-xs text-slate-500">{t("inventory.withdraw.remarksHint")}</span>
          </label>

          <div className="rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-3">
            <Check checked={notify} onChange={setNotify} label={<span className="inline-flex items-center gap-1.5"><Mail className="h-4 w-4 text-slate-500" />{t("inventory.withdraw.notify", { name: partner.name })}</span>}
              hint={preview ? (preview.recipients.length ? t("inventory.withdraw.notifyTo", { list: preview.recipients.join(", ") }) : t("inventory.withdraw.notifyNobody")) : t("inventory.withdraw.notifyHint")} />
          </div>

          {previewErr && <Alert>{previewErr}</Alert>}
          {preview && preview.problems.length > 0 && <Alert tone="info">{preview.problems.join(" ")}</Alert>}
          {preview && qtyOk && (
            <p className="flex items-center gap-2 text-sm text-slate-700" data-testid="withdraw-preview">
              <span className="font-semibold tabular-nums">{t("inventory.withdraw.willMove", { count: preview.matched })}</span>
              <span className="text-slate-500">{partner.name}</span><ArrowRight className="h-4 w-4 text-slate-400" /><span className="text-slate-500">{to}</span>
            </p>
          )}

          <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
            <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={!qtyOk || !remarksOk || !count}>{t("inventory.withdraw.review")}</Button>
          </div>
        </form>
      ) : (
        <div className="space-y-4" data-testid="withdraw-confirm">
          <div className="flex gap-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
            <ShieldAlert className="mt-0.5 size-5 shrink-0 text-amber-600" />
            <div className="space-y-1">
              <p className="font-medium">{t("inventory.withdraw.confirmIntro", { count, name: partner.name })}</p>
              <p>{t("inventory.withdraw.confirmAfter", { to, name: partner.name })}</p>
            </div>
          </div>
          <dl className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
            <Row label={t("inventory.withdraw.from")} value={partner.name} />
            <Row label={t("inventory.withdraw.goesTo")} value={to} />
            <Row label={t("inventory.withdraw.sims")} value={<><span className="font-semibold">{fmtNum(count)}</span> <Badge tone={mode === "full" ? "amber" : "slate"}>{t(`inventory.withdraw.mode.${mode}`)}</Badge></>} />
            <Row label={t("inventory.withdraw.what")} value={<DoneLines lines={preview?.lines ?? []} />} />
            <Row label={t("inventory.withdraw.remarks")} value={<span className="whitespace-pre-line">{remarks.trim()}</span>} />
            <Row label={t("inventory.withdraw.emailed")} value={notify ? t("inventory.withdraw.notifyYes", { list: preview?.recipients.join(", ") || "—" }) : t("inventory.withdraw.notifyNo")} />
          </dl>
          <Check checked={agree} onChange={setAgree} label={t("inventory.withdraw.agree", { name: partner.name })} />
          {run.error && <Alert>{run.error.message}</Alert>}
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
            <Button type="button" variant="secondary" onClick={() => { setStep("form"); setAgree(false); }}>{t("inventory.withdraw.back")}</Button>
            <Button type="button" disabled={!agree} busy={run.isPending} onClick={() => run.mutate()}>
              <ArrowDownToLine className="h-4 w-4" /> {t("inventory.withdraw.confirmButton", { count })}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function Stat({ label, value, hint, tone, small }: { label: string; value: string; hint?: string; tone?: string; small?: boolean }) {
  return (
    <div className="rounded-xl bg-slate-50 px-3.5 py-2.5 ring-1 ring-slate-100">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className={cx("truncate font-semibold tabular-nums", small ? "mt-1 text-sm" : "text-xl", tone ?? "text-slate-900")}>{value}</div>
      {hint && <div className="text-[0.7rem] text-slate-500">{hint}</div>}
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[9rem_1fr] gap-3 px-4 py-2.5 text-sm">
      <dt className="text-slate-500">{label}</dt>
      <dd className="text-slate-800">{value}</dd>
    </div>
  );
}
