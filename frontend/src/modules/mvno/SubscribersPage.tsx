import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, ChevronLeft, ChevronRight, CreditCard, Search } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Badge, Button, EmptyRow, Spinner, cx } from "@/ui";
import { day, money, statusTone, termLabel, useMvnoLinks } from "./mvno";

const TILES = ["active", "past_due", "suspended", "awaiting_sim", "shipping", "pending_kyc"] as const;

/** /mvno/subscribers: everyone with a permanent number. */
export function MvnoSubscribersPage() {
  const t = useT();
  return <><PageHeader refresh title={t("mvno.subs.title")} subtitle={t("mvno.subs.subtitle")} /><MvnoSubscribersPanel /></>;
}

/** The list itself: all accounts, or one partner's inside its own page. */
export function MvnoSubscribersPanel({ tenant }: { tenant?: string }) {
  const t = useT();
  const links = useMvnoLinks();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const g = (k: string) => params.get(k) ?? "";
  const set = (x: Record<string, string>) => setParams((old) => { const n = new URLSearchParams(old); if (!("page" in x)) n.delete("page"); for (const [k, v] of Object.entries(x)) if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const [text, setText] = useState(g("q"));
  const account = tenant ?? g("tenant");
  const page = Number(g("page")) || 1;
  const q = useQuery({
    queryKey: ["mvno", "subscribers", g("q"), g("state"), account, page],
    queryFn: () => call(api.GET("/api/v1/mvno/subscribers", { params: { query: { q: g("q") || undefined, state: g("state") || undefined, tenant_id: account || undefined, page } } })),
    placeholderData: (old) => old,
  });
  const d = q.data;
  const pages = d ? Math.max(1, Math.ceil(d.total / 50)) : 1;
  return (
    <div>
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : d && (
        <div className="space-y-5">
          <div data-tour="mvno-sub-states" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {TILES.map((s) => (
              <button key={s} type="button" aria-pressed={g("state") === s} onClick={() => set({ state: g("state") === s ? "" : s })}
                className={cx("rounded-2xl bg-white px-4 py-3 text-left ring-1 transition hover:shadow-sm", g("state") === s ? "ring-2 ring-brand" : s !== "active" && d.counts[s] ? "ring-amber-300" : "ring-slate-200/80")}>
                <span className={cx("block text-3xl font-semibold tabular-nums", d.counts[s] ? "text-slate-900" : "text-slate-300")}>{d.counts[s] ?? 0}</span>
                <span className="text-xs text-slate-500">{t(`mvno.status.${s}`)}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <form className="relative" onSubmit={(e) => { e.preventDefault(); set({ q: text.trim() }); }}>
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
              <input value={text} onChange={(e) => setText(e.target.value)} onBlur={() => set({ q: text.trim() })} placeholder={t("mvno.subs.search")} className="w-72 rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-brand" />
            </form>
            {!tenant && d.accounts.length > 1 && (
              <select aria-label={t("mvno.account.label")} value={g("tenant")} onChange={(e) => set({ tenant: e.target.value })} className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand">
                <option value="">{t("mvno.allAccounts")}</option>{d.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            )}
          </div>
          <div data-tour="mvno-sub-list" className="overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200/80">
            <table className="w-full min-w-[56rem] text-sm">
              <thead className="border-b border-slate-100 text-left text-xs uppercase tracking-wide text-slate-500"><tr>{["number", "customer", "plan", "statusHead", "renews", "payment"].map((k) => <th key={k} className="px-4 py-3">{t(`mvno.${k}`)}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100">
                {d.items.length === 0 ? <EmptyRow cols={6}>{t("mvno.subs.none")}</EmptyRow> : d.items.map((s) => (
                  <tr key={s.id} className="cursor-pointer hover:bg-slate-50/70" onClick={() => nav(links.subscriber(s.id))}>
                    <td className="px-4 py-3"><Link to={links.subscriber(s.id)} onClick={(e) => e.stopPropagation()} className="font-semibold tabular-nums text-slate-900">{s.msisdn ?? s.number}</Link><span className="block text-xs text-slate-400">{t(`mvno.form.${s.form}`)}{s.mode === "test" && ` · ${t("mvno.test")}`}</span></td>
                    <td className="px-4 py-3"><span className="block text-slate-800">{s.customer_name}</span><span className="text-xs text-slate-400">{d.accounts.length > 1 ? s.account_name : s.customer_email}</span></td>
                    <td className="px-4 py-3"><span className="block">{s.plan_name}</span><span className="text-xs text-slate-400">{termLabel(t, s.term)} · {money(s.price, s.currency)}</span></td>
                    <td className="px-4 py-3"><Badge tone={statusTone(s.status)}>{t(`mvno.status.${s.status}`)}</Badge>{s.port && <ArrowLeftRight className="ml-2 inline size-4 text-blue-500" aria-label={t(`mvno.port.${s.port}`)} />}</td>
                    <td className="px-4 py-3">{day(s.period_end)}{s.cancel_at_end && <span className="block text-xs text-amber-700">{t("mvno.ends")}</span>}</td>
                    <td className="px-4 py-3 text-xs">{s.auto_debit ? <span className="inline-flex items-center gap-1 text-emerald-700"><CreditCard className="size-4" />{s.card ?? t("mvno.autoDebit")}</span> : <span className="text-slate-500">{t("mvno.byHand")}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 text-sm text-slate-600">
              <Button variant="secondary" aria-label={t("mvno.prev")} disabled={page <= 1} onClick={() => set({ page: String(page - 1) })}><ChevronLeft className="size-4" /></Button>{t("mvno.pageOf", { page, pages })}
              <Button variant="secondary" aria-label={t("mvno.next")} disabled={page >= pages} onClick={() => set({ page: String(page + 1) })}><ChevronRight className="size-4" /></Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
