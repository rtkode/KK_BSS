import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Card, Spinner, cx } from "@/ui";
import { fmtMoney } from "@/modules/network/PartnerInvoices";

const lastMonth = () => {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return d.toISOString().slice(0, 7);
};
const fmtD = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString();
const BUCKETS = ["current", "d1_30", "d31_60", "d61_90", "d90_plus"] as const;

function MonthPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const t = useT();
  return (
    <label className="text-sm"><span className="mb-1 block text-xs font-medium text-slate-600">{t("invoices.month")}</span>
      <input type="month" value={value} onChange={(e) => e.target.value && onChange(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm" />
    </label>
  );
}

const th = "px-3 py-2 text-right";
const td = "px-3 py-2 text-right tabular-nums";

/** Accounts > Invoices > Balances: open invoices both ways, by how long past due. */
export function BalancesTab() {
  const t = useT();
  const q = useQuery({ queryKey: ["billing", "balances"], queryFn: () => call(api.GET("/api/v1/billing/balances")) });
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const block = (title: string, hint: string, rows: typeof q.data.receivables) => (
    <Card title={title}>
      <p className="-mt-2 mb-3 text-xs text-slate-500">{hint}</p>
      <div className="-mx-6 overflow-x-auto">
        <table className="w-full min-w-[760px] text-sm">
          <thead>
            <tr className="border-y border-slate-100 bg-slate-50/60 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <th className="py-2 pl-6 pr-3">{t("billing.col.party")}</th>
              <th className={th}>{t("billing.col.invoices")}</th>
              {BUCKETS.map((b) => <th key={b} className={th}>{t(`billing.bucket.${b}`)}</th>)}
              <th className={th}>{t("billing.col.total")}</th>
              <th className={cx(th, "pr-6")}>{t("billing.col.ledger")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.party_id}-${r.currency}`} className="border-b border-slate-100 last:border-0">
                <td className="py-2 pl-6 pr-3 font-medium text-slate-900">{r.party_name || r.party_id}{r.party_kind === "supplier" && <span className="ml-1 text-xs font-normal text-slate-500">({t("billing.supplier")})</span>}</td>
                <td className={td}>{r.invoices}</td>
                {BUCKETS.map((b) => <td key={b} className={cx(td, b !== "current" && r[b] > 0 && "text-red-700")}>{r[b] ? fmtMoney(r[b], r.currency) : "—"}</td>)}
                <td className={cx(td, "font-semibold text-slate-900")}>{fmtMoney(r.total, r.currency)}</td>
                <td className={cx(td, "pr-6 text-slate-600")}>{fmtMoney(r.ledger_balance, r.currency)}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={9} className="py-8 text-center text-slate-500">{t("billing.nothingOpen")}</td></tr>}
          </tbody>
        </table>
      </div>
    </Card>
  );
  return (
    <div className="space-y-4">
      {block(t("billing.receivables"), t("billing.receivablesHint"), q.data.receivables)}
      {block(t("billing.payables"), t("billing.payablesHint"), q.data.payables)}
    </div>
  );
}

/** Accounts > Invoices > Ledger: this account's own books. */
export function LedgerTab() {
  const t = useT();
  const [party, setParty] = useState("");
  const q = useQuery({ queryKey: ["billing", "ledger", party], queryFn: () => call(api.GET("/api/v1/billing/ledger", { params: { query: { party: party || undefined } } })) });
  const parties = new Map<string, string>();
  for (const r of q.data?.rows ?? []) parties.set(r.party_id, r.party_name || r.party_id);
  return (
    <Card>
      <div className="-mt-1 mb-3 flex flex-wrap items-end justify-between gap-3">
        <p className="text-xs text-slate-500">{t("billing.ledgerHint")}</p>
        {party && <button type="button" className="text-sm font-medium text-brand-ink hover:underline" onClick={() => setParty("")}>{t("billing.allParties")}</button>}
      </div>
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : (
        <div className="-mx-6 overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead>
              <tr className="border-y border-slate-100 bg-slate-50/60 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                <th className="py-2 pl-6 pr-3">{t("billing.col.date")}</th>
                <th className="px-3 py-2">{t("billing.col.party")}</th>
                <th className="px-3 py-2">{t("billing.col.entry")}</th>
                <th className={th}>{t("billing.col.debit")}</th>
                <th className={th}>{t("billing.col.credit")}</th>
                <th className={cx(th, "pr-6")}>{t("billing.col.balance")}</th>
              </tr>
            </thead>
            <tbody>
              {q.data.rows.map((r) => (
                <tr key={r.id} className="border-b border-slate-100 last:border-0">
                  <td className="py-2 pl-6 pr-3 text-slate-600">{fmtD(r.entry_on)}</td>
                  <td className="px-3 py-2"><button type="button" className="text-left font-medium text-slate-900 hover:underline" onClick={() => setParty(r.party_id)}>{parties.get(r.party_id)}</button></td>
                  <td className="px-3 py-2 text-slate-700">{t(`billing.kind.${r.kind}`)}<span className="ml-2 text-xs text-slate-500">{r.memo}</span></td>
                  <td className={td}>{r.debit ? fmtMoney(r.debit, r.currency) : ""}</td>
                  <td className={td}>{r.credit ? fmtMoney(r.credit, r.currency) : ""}</td>
                  <td className={cx(td, "pr-6 font-medium", r.balance < 0 ? "text-red-700" : "text-slate-900")}>{fmtMoney(r.balance, r.currency)}</td>
                </tr>
              ))}
              {q.data.rows.length === 0 && <tr><td colSpan={6} className="py-8 text-center text-slate-500">{t("billing.ledgerEmpty")}</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/** Accounts > Invoices > Margin: what this account billed below less what it was billed above,
 *  on rated usage and fixed charges (the platform also sees every level of the network). */
export function MarginTab() {
  const t = useT();
  const [period, setPeriod] = useState(lastMonth());
  const q = useQuery({ queryKey: ["billing", "margin", period], queryFn: () => call(api.GET("/api/v1/billing/margin", { params: { query: { period } } })) });
  const ex = useQuery({ queryKey: ["billing", "exceptions", period], queryFn: () => call(api.GET("/api/v1/billing/exceptions", { params: { query: { period } } })) });
  const d = q.data;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-2xl text-xs text-slate-500">{t("billing.marginHint")}</p>
        <MonthPicker value={period} onChange={setPeriod} />
      </div>
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : d && (
        <>
          <div className="grid grid-cols-3 gap-3">
            {[["revenue", d.revenue], ["cost", d.cost], ["margin", d.margin]].map(([k, v]) => (
              <div key={k} className="rounded-2xl border border-slate-200 bg-white px-4 py-3">
                <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{t(`billing.${k}`)}</div>
                <div className={cx("mt-1 text-2xl font-semibold tabular-nums", k === "margin" && (v as number) < 0 ? "text-red-700" : "text-slate-900")}>{fmtMoney(v as number, d.currency)}</div>
              </div>
            ))}
          </div>
          <Card title={t("billing.byCharge")}>
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs font-medium uppercase tracking-wide text-slate-500"><th className="py-2 pr-3">{t("invoices.doc.charge")}</th><th className={th}>{t("billing.revenue")}</th><th className={th}>{t("billing.cost")}</th><th className="py-2 pl-3 text-right">{t("billing.margin")}</th></tr></thead>
              <tbody>
                {d.lines.map((l) => (
                  <tr key={l.kind} className="border-t border-slate-100">
                    <td className="py-2 pr-3 text-slate-800">{t(`invoices.kind.${l.kind}`)}</td>
                    <td className={td}>{fmtMoney(l.revenue, d.currency)}</td>
                    <td className={td}>{fmtMoney(l.cost, d.currency)}</td>
                    <td className={cx("py-2 pl-3 text-right tabular-nums", l.margin < 0 ? "text-red-700" : "text-emerald-700")}>{fmtMoney(l.margin, d.currency)}</td>
                  </tr>
                ))}
                {d.lines.length === 0 && <tr><td colSpan={4} className="py-6 text-center text-slate-500">{t("billing.nothingRated")}</td></tr>}
              </tbody>
            </table>
          </Card>
          <div className="grid gap-4 lg:grid-cols-2">
            {d.by_account.length > 0 && (
              <Card title={t("billing.byAccount")}>
                <table className="w-full text-sm"><tbody>
                  {d.by_account.map((a) => <tr key={a.kind} className="border-t border-slate-100 first:border-0"><td className="py-2 pr-3 text-slate-800">{a.kind}</td><td className={td}>{fmtMoney(a.revenue, d.currency)}</td></tr>)}
                </tbody></table>
              </Card>
            )}
            {d.levels.length > 0 && (
              <Card title={t("billing.levels")}>
                <table className="w-full text-sm"><tbody>
                  {d.levels.map((l) => <tr key={l.level} className="border-t border-slate-100 first:border-0"><td className="py-2 pr-3 text-slate-800">{l.level === 0 ? t("billing.level0") : t("billing.levelN", { n: l.level })}</td><td className="px-3 py-2 text-right text-xs text-slate-500">{t("billing.relationships", { count: l.relationships })}</td><td className={td}>{fmtMoney(l.billed, d.currency)}</td></tr>)}
                </tbody></table>
              </Card>
            )}
          </div>
        </>
      )}
      {ex.data && (ex.data.missing_rates.length > 0 || ex.data.unmatched.length > 0 || ex.data.unrated > 0) && (
        <Card title={t("billing.exceptions")}>
          <ul className="space-y-1 text-sm text-slate-700">
            {ex.data.missing_rates.map((m, i) => <li key={i}>{t("billing.missingRow", { count: m.records, kind: t(`invoices.kind.${m.kind}`), country: m.country_iso2 ?? "—", payer: m.payer_name })}</li>)}
            {ex.data.unmatched.map((u) => <li key={u.supplier_id}>{t("billing.unmatchedRow", { count: u.records, supplier: u.supplier_name, mb: u.mb })}</li>)}
            {ex.data.unrated > 0 && <li>{t("billing.unrated", { count: ex.data.unrated })}</li>}
          </ul>
        </Card>
      )}
    </div>
  );
}
