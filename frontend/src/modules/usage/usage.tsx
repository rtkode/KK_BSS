import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Activity, FileText, Globe2, MessageSquare, Phone, Wifi } from "lucide-react";
import { useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Card, EmptyRow, Field, Spinner, cx, fmtDate } from "@/ui";
import { fmtBytes } from "@/modules/suppliers/cdr";

export type Usage = Schemas["UsageOut"];
type View = Schemas["UsageView"];

/**
 * Usage read from supplier CDRs: tiles (data, minutes, SMS, records), countries, and for the
 * platform the supplier's cost. Shared by CDR files, the partner page and the customer page.
 */

const day = (d: Date) => d.toISOString().slice(0, 10);
const monthAgo = () => day(new Date(Date.now() - 29 * 86400000));

export const fmtMinutes = (secs: number) => (secs / 60).toLocaleString(undefined, { maximumFractionDigits: 1 });

export function fmtCost(cost: Usage["cost"]) {
  return (cost ?? []).map((c) => {
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency: c.currency, maximumFractionDigits: 4 }).format(Number(c.amount));
    } catch {
      return `${c.amount} ${c.currency}`;
    }
  }).join(" + ");
}

/** One line: "1.2 GB · 3.5 min · 2 SMS · USD 0.04". */
export function UsageChips({ u, className, onUnpriced }: { u: Usage | null | undefined; className?: string; onUnpriced?: () => void }) {
  const t = useT();
  if (!u || !u.records) return null;
  const parts = [
    u.bytes_total ? fmtBytes(u.bytes_total) : null,
    u.seconds ? t("usage.minutes", { n: fmtMinutes(u.seconds) }) : null,
    u.sms ? t("usage.smsN", { n: u.sms }) : null,
    u.cost?.length ? fmtCost(u.cost) : null,
  ].filter(Boolean);
  return (
    <span className={cx("inline-flex flex-wrap items-center gap-x-2 text-xs text-slate-600", className)}>
      <Activity className="size-3.5 text-sky-600" />
      {parts.join(" · ") || t("usage.records", { count: u.records })}
      {!!u.unpriced && (onUnpriced ? (
        <button type="button" onClick={onUnpriced} className="font-medium text-amber-700 underline decoration-dotted underline-offset-2 hover:text-amber-900">
          {t("usage.unpriced", { count: u.unpriced })}
        </button>
      ) : <span className="text-amber-700">{t("usage.unpriced", { count: u.unpriced })}</span>)}
    </span>
  );
}

function Tile({ icon: Icon, label, value, sub }: { icon: typeof Wifi; label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
      <p className="flex items-center gap-1.5 text-[0.7rem] font-semibold uppercase tracking-[0.12em] text-slate-500"><Icon className="size-3.5" />{label}</p>
      <p className="font-display mt-1 text-xl tabular-nums text-slate-900">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-slate-500">{sub}</p>}
    </div>
  );
}

export function UsageTiles({ u }: { u: Usage }) {
  const t = useT();
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Tile icon={Wifi} label={t("usage.data")} value={fmtBytes(u.bytes_total)} />
      <Tile icon={Phone} label={t("usage.voice")} value={t("usage.minutes", { n: fmtMinutes(u.seconds) })} />
      <Tile icon={MessageSquare} label={t("usage.sms")} value={String(u.sms)} />
      <Tile icon={Activity} label={t("usage.recordsTitle")} value={u.records.toLocaleString()}
        sub={u.cost?.length ? fmtCost(u.cost) : u.unmatched ? t("usage.unmatched", { count: u.unmatched }) : undefined} />
    </div>
  );
}

export function CountriesTable({ rows }: { rows: Usage["countries"] }) {
  const t = useT();
  if (!rows?.length) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
            <th className="py-2 pr-2 font-medium"><Globe2 className="mr-1 inline size-3.5" />{t("usage.country")}</th>
            <th className="px-2 py-2 text-right font-medium">{t("usage.data")}</th>
            <th className="px-2 py-2 text-right font-medium">{t("usage.voice")}</th>
            <th className="px-2 py-2 text-right font-medium">{t("usage.sms")}</th>
            <th className="py-2 pl-2 text-right font-medium">{t("usage.recordsTitle")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((c) => (
            <tr key={c.country_iso2 ?? "-"}>
              <td className="py-1.5 pr-2 text-slate-700">{c.country_iso2 ?? t("usage.unknownCountry")}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{fmtBytes(c.bytes_total)}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{fmtMinutes(c.seconds)}</td>
              <td className="px-2 py-1.5 text-right tabular-nums">{c.sms}</td>
              <td className="py-1.5 pl-2 text-right tabular-nums text-slate-500">{c.records}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Period({ from, to, setFrom, setTo }: { from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void }) {
  const t = useT();
  return (
    <div className="grid max-w-md grid-cols-2 gap-3">
      <Field label={t("usage.from")} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
      <Field label={t("usage.to")} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
    </div>
  );
}

export function useAccountUsage(tenantId: string, from?: string, to?: string, enabled = true) {
  const query = { day_from: from || undefined, day_to: to || undefined };
  return useQuery({
    queryKey: ["usage", "account", tenantId, query], enabled: enabled && !!tenantId, placeholderData: keepPreviousData,
    queryFn: () => call(api.GET("/api/v1/usage/accounts/{tenant_id}", { params: { path: { tenant_id: tenantId }, query } })),
  });
}

/** Partner page > Usage: the account's usage and the accounts below it. */
export function AccountUsagePanel({ tenantId, onInvoice }: { tenantId: string; onInvoice?: (month: string) => void }) {
  const t = useT();
  const [invMonth, setInvMonth] = useState(() => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return d.toISOString().slice(0, 7); });
  const [from, setFrom] = useState(monthAgo);
  const [to, setTo] = useState(() => day(new Date()));
  const q = useAccountUsage(tenantId, from, to);
  const v: View | undefined = q.data;
  return (
    <div data-tour="partner-usage" className="space-y-5">
      <Card title={t("usage.title")}>
        <p className="mb-4 text-sm text-slate-600">{t("usage.accountIntro")}</p>
        <Period from={from} to={to} setFrom={setFrom} setTo={setTo} />
        <div className="mt-4">
          {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : v && <UsageTiles u={v.usage} />}
        </div>
        {onInvoice && (
          <div className="mt-5 flex flex-wrap items-end gap-3 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
            <div className="min-w-0 flex-1 text-sm text-emerald-900">
              <div className="font-semibold">{t("usage.invoice.title")}</div>
              <p className="text-xs text-emerald-800">{t("usage.invoice.hint")}</p>
            </div>
            <input type="month" value={invMonth} max={new Date().toISOString().slice(0, 7)} onChange={(e) => e.target.value && setInvMonth(e.target.value)} className="rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-sm" />
            <Button onClick={() => onInvoice(invMonth)}><FileText className="size-4" />{t("usage.invoice.go")}</Button>
          </div>
        )}
      </Card>
      {v && v.accounts.length > 1 && (
        <Card title={t("usage.byAccount")}>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="py-2 pr-2 font-medium">{t("usage.account")}</th>
                <th className="px-2 py-2 text-right font-medium">{t("usage.data")}</th>
                <th className="px-2 py-2 text-right font-medium">{t("usage.voice")}</th>
                <th className="px-2 py-2 text-right font-medium">{t("usage.sms")}</th>
                <th className="py-2 pl-2 text-right font-medium">{t("usage.recordsTitle")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {v.accounts.map((a) => (
                <tr key={a.tenant_id}>
                  <td className="py-1.5 pr-2 text-slate-700">{a.name}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{fmtBytes(a.usage.bytes_total)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{fmtMinutes(a.usage.seconds)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{a.usage.sms}</td>
                  <td className="py-1.5 pl-2 text-right tabular-nums text-slate-500">{a.usage.records}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {v && !!v.usage.countries?.length && <Card title={t("usage.byCountry")}><CountriesTable rows={v.usage.countries} /></Card>}
    </div>
  );
}

/** Customer page: usage on the customer's SIMs, with the latest records. */
export function CustomerUsageCard({ customerId }: { customerId: string }) {
  const t = useT();
  const [from, setFrom] = useState(monthAgo);
  const [to, setTo] = useState(() => day(new Date()));
  const query = { day_from: from || undefined, day_to: to || undefined };
  const q = useQuery({
    queryKey: ["usage", "customer", customerId, query], placeholderData: keepPreviousData,
    queryFn: () => call(api.GET("/api/v1/usage/customers/{customer_id}", { params: { path: { customer_id: customerId }, query } })),
  });
  const v = q.data;
  return (
    <Card title={t("usage.title")}>
      <Period from={from} to={to} setFrom={setFrom} setTo={setTo} />
      <div className="mt-4 space-y-4">
        {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : v && (
          <>
            <UsageTiles u={v.usage} />
            <div className="-mx-6 overflow-x-auto">
              <table className="w-full min-w-[40rem] text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                    <th className="px-6 py-2 font-medium">{t("usage.when")}</th>
                    <th className="px-2 py-2 font-medium">{t("usage.plan")}</th>
                    <th className="px-2 py-2 font-medium">{t("usage.country")}</th>
                    <th className="px-6 py-2 text-right font-medium">{t("usage.used")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {!v.lines.length ? <EmptyRow cols={4}>{t("usage.none")}</EmptyRow> : v.lines.map((r) => (
                    <tr key={r.id}>
                      <td className="whitespace-nowrap px-6 py-1.5 text-slate-600">{fmtDate(r.started_at)}</td>
                      <td className="px-2 py-1.5 text-slate-700">{r.plan_name ?? "—"}<span className="ml-2 font-mono text-[11px] text-slate-400">{r.iccid}</span></td>
                      <td className="px-2 py-1.5 text-slate-600">{[r.country_iso2, r.network].filter(Boolean).join(" · ") || "—"}</td>
                      <td className="whitespace-nowrap px-6 py-1.5 text-right tabular-nums">
                        {r.usage_type === "data" ? fmtBytes(r.bytes_total) : r.usage_type === "voice" ? t("usage.minutes", { n: fmtMinutes(r.seconds) }) : t("usage.smsN", { n: r.events })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}
