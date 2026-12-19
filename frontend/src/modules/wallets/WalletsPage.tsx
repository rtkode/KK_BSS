import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ArrowDownLeft, ArrowRight, ArrowUpRight, BellRing, CircleCheck, Clock, Download, Hourglass, PauseCircle, Plus, RotateCcw, Search, SlidersHorizontal, Wallet, Wrench,
} from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Field, Modal, Spinner, cx, fmtDate } from "@/ui";
import { StatePill, stateCard } from "@/app/CardState";
import { PartnerLogo } from "@/modules/network/partners";
import {
  ENTRY_KINDS, STATE_TONE, fillPct, fmtMoney, useWallet, useWalletSaved, useWallets, walletKeys,
  type WalletDetail, type WalletEntry, type WalletRow,
} from "./wallets";

/** Partners > Wallets: the caller's own prepaid wallet and those of the accounts below it. */
export function WalletsPage() {
  const t = useT();
  const q = useWallets();
  const [search, setSearch] = useState("");
  const [only, setOnly] = useState<"all" | "attention">("all");
  const rows = q.data?.wallets ?? [];
  const own = rows.find((w) => w.own);
  const below = rows.filter((w) => !w.own);
  const shown = useMemo(() => below.filter((w) => (!search || w.name.toLowerCase().includes(search.toLowerCase()))
    && (only === "all" || (w.on_wallet && w.state !== "ok"))), [below, search, only]);
  const byCurrency = useMemo(() => {
    const m = new Map<string, { balance: number; available: number }>();
    for (const w of below.filter((x) => x.on_wallet)) {
      const v = m.get(w.currency) ?? { balance: 0, available: 0 };
      m.set(w.currency, { balance: v.balance + w.balance, available: v.available + w.available });
    }
    return [...m.entries()];
  }, [below]);

  return (
    <div>
      <PageHeader refresh title={t("wallets.title")} subtitle={t("wallets.subtitle")} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : (
        <div className="space-y-8">
          {own && (
            <section>
              <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">{t("wallets.yourWallet")}</h2>
              <WalletPanel tenantId={own.tenant_id} />
            </section>
          )}
          {(below.length > 0 || !own) && (
            <section className="space-y-4">
              {own && <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">{t("wallets.belowTitle")}</h2>}
              {below.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
                  <Wallet className="mx-auto size-8 text-slate-400" />
                  <p className="mt-2 font-medium text-slate-800">{t("wallets.emptyTitle")}</p>
                  <p className="mx-auto mt-1 max-w-lg text-sm text-slate-500">{t("wallets.emptyBody")}</p>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <Kpi icon={<Wallet className="size-4" />} label={t("wallets.kpi.held")}
                      value={byCurrency.length ? byCurrency.map(([c, v]) => fmtMoney(v.balance, c)).join(" · ") : "—"}
                      sub={t("wallets.kpi.heldHint", { count: below.filter((w) => w.on_wallet).length })} />
                    <Kpi icon={<BellRing className="size-4" />} label={t("wallets.kpi.low")} tone={below.some((w) => w.on_wallet && w.state === "low") ? "amber" : undefined}
                      value={String(below.filter((w) => w.on_wallet && w.state === "low").length)} sub={t("wallets.kpi.lowHint")} />
                    <Kpi icon={<PauseCircle className="size-4" />} label={t("wallets.kpi.paused")} tone={below.some((w) => w.on_wallet && w.state === "paused") ? "red" : undefined}
                      value={String(below.filter((w) => w.on_wallet && w.state === "paused").length)}
                      sub={t("wallets.kpi.pausedHint", { count: below.reduce((n, w) => n + (w.on_wallet ? w.refused_sales : 0), 0) })} />
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
                      <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("wallets.search")}
                        className="w-64 rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15" />
                    </div>
                    <div className="inline-flex rounded-xl bg-slate-100 p-1 text-sm">
                      {(["all", "attention"] as const).map((x) => (
                        <button key={x} type="button" onClick={() => setOnly(x)}
                          className={cx("rounded-lg px-3 py-1.5 font-medium", only === x ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
                          {x === "all" ? t("wallets.filterAll") : t("wallets.filterAttention", { count: q.data?.attention ?? 0 })}
                        </button>
                      ))}
                    </div>
                  </div>
                  {shown.length === 0 ? <p className="py-6 text-center text-sm text-slate-500">{t("wallets.noMatch")}</p> : (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                      {shown.map((w) => <WalletCard key={w.tenant_id} w={w} />)}
                    </div>
                  )}
                </>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function Kpi({ icon, label, value, sub, tone }: { icon: ReactNode; label: string; value: string; sub: string; tone?: "amber" | "red" }) {
  return (
    <div className={cx("rounded-2xl bg-white p-4 ring-1", tone === "red" ? "ring-red-200" : tone === "amber" ? "ring-amber-200" : "ring-slate-200/80")}>
      <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
        <span className={cx("flex size-7 items-center justify-center rounded-lg", tone === "red" ? "bg-red-50 text-red-600" : tone === "amber" ? "bg-amber-50 text-amber-700" : "bg-slate-100 text-slate-600")}>{icon}</span>
        {label}
      </div>
      <p className="mt-2 truncate text-xl font-semibold tabular-nums text-slate-900">{value}</p>
      <p className="mt-0.5 truncate text-xs text-slate-500">{sub}</p>
    </div>
  );
}

export function StateBadge({ state }: { state: WalletRow["state"] }) {
  const t = useT();
  return <Badge tone={STATE_TONE[state].badge}>{t(`wallets.state.${state}`)}</Badge>;
}

function WalletCard({ w }: { w: WalletRow }) {
  const t = useT();
  const tone = STATE_TONE[w.state];
  return (
    <Link to={`/wallets/${w.tenant_id}`} className={cx("group flex flex-col rounded-2xl bg-white ring-1 transition hover:shadow-md", w.on_wallet && w.state !== "ok" ? tone.ring : "ring-slate-200/80 hover:ring-slate-300", stateCard(w.on_wallet ? null : "off"))} data-state={w.on_wallet ? undefined : "off"}>
      <div className="flex items-center gap-3 p-4 pb-3">
        <PartnerLogo name={w.name} url={w.logo_url} className="sc-dim size-10 rounded-xl text-sm" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold text-slate-900 group-hover:text-brand">{w.name}</h3>
          <p className="truncate text-xs text-slate-500">{w.parent_name ? t("wallets.heldWith", { name: w.parent_name }) : t(`wallets.type.${w.type}`)}</p>
        </div>
        {w.on_wallet ? <StateBadge state={w.state} /> : <StatePill state="off">{t("wallets.notOnWallet")}</StatePill>}
      </div>
      <div className="px-4">
        <p className="text-xs text-slate-500">{t("wallets.available")}</p>
        <p className={cx("text-2xl font-semibold tabular-nums", w.available <= 0 ? "text-red-600" : "text-slate-900")}>{fmtMoney(w.available, w.currency)}</p>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100"><div className={cx("h-full rounded-full", tone.bar)} style={{ width: `${fillPct(w)}%` }} /></div>
        <p className="mt-1.5 flex justify-between text-[11px] text-slate-500">
          <span>{w.reserved > 0 ? t("wallets.heldNow", { amount: fmtMoney(w.reserved, w.currency) }) : t("wallets.balanceIs", { amount: fmtMoney(w.balance, w.currency) })}</span>
          <span>{w.threshold != null ? t("wallets.alertAt", { amount: fmtMoney(w.threshold, w.currency) }) : t("wallets.noAlert")}</span>
        </p>
      </div>
      <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 px-4 py-2.5 text-xs">
        <span className={cx("truncate", w.refused_sales ? "font-medium text-red-600" : "text-slate-500")}>
          {w.refused_sales ? t("wallets.turnedAway", { count: w.refused_sales }) : w.last_top_up_at ? t("wallets.lastTopUp", { date: new Date(w.last_top_up_at).toLocaleDateString() }) : t("wallets.neverTopped")}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 font-medium text-brand">{w.can_manage ? t("wallets.manage") : t("wallets.open")}<ArrowRight className="size-3.5" /></span>
      </div>
    </Link>
  );
}

/** /wallets/:tenantId */
export function WalletPage() {
  const t = useT();
  const { tenantId = "" } = useParams();
  const q = useWallet(tenantId);
  return (
    <div>
      <PageHeader refresh title={q.data ? q.data.wallet.name : t("wallets.title")} subtitle={t("wallets.oneSubtitle")}
        actions={<Link to="/wallets" className="text-sm font-medium text-slate-600 hover:text-slate-900">{t("wallets.backToList")}</Link>} />
      <WalletPanel tenantId={tenantId} />
    </div>
  );
}

/** One wallet: balance, actions, recent totals and the ledger. Also the Wallet tab on a partner. */
export function WalletPanel({ tenantId }: { tenantId: string }) {
  const t = useT();
  const q = useWallet(tenantId);
  const [dialog, setDialog] = useState<null | "topup" | "adjust" | "settings">(null);
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const d = q.data;
  const w = d.wallet;
  const tone = STATE_TONE[w.state];
  return (
    <div className="space-y-5">
      {!w.on_wallet && <Alert tone="info">{t("wallets.notOnWalletNote")}</Alert>}
      {w.on_wallet && w.state === "paused" && (
        <div role="alert" className="flex gap-3 rounded-2xl border border-red-200 bg-red-50/80 p-4 text-sm text-red-900">
          <PauseCircle className="mt-0.5 size-5 shrink-0 text-red-600" />
          <div>
            <p className="font-semibold">{t("wallets.pausedTitle")}</p>
            <p className="mt-0.5 text-red-800">
              {w.own ? t("wallets.pausedOwn", { name: w.parent_name ?? t("wallets.thePlatform") }) : t("wallets.pausedBelow")}
              {w.refused_sales > 0 && <> {t("wallets.pausedCount", { count: w.refused_sales, date: w.paused_since ? fmtDate(w.paused_since) : "—" })}</>}
            </p>
            <p className="mt-1 text-xs text-red-700">{t("wallets.pausedCustomers")}</p>
          </div>
        </div>
      )}
      {w.on_wallet && w.state !== "paused" && w.last_refusal_reason && w.last_refused_at && !w.own && (!w.last_top_up_at || w.last_refused_at > w.last_top_up_at) && (
        <Alert tone="info">{t("wallets.lastRefusal", { date: fmtDate(w.last_refused_at), reason: w.last_refusal_reason })}</Alert>
      )}

      <div className={cx("overflow-hidden rounded-3xl bg-white ring-1", w.state === "ok" ? "ring-slate-200/80" : tone.ring)}>
        <div className="grid gap-6 p-6 lg:grid-cols-[1.3fr_1fr]">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-slate-500">{t("wallets.available")}</span>
              {w.on_wallet && <StateBadge state={w.state} />}
            </div>
            <p className={cx("mt-1 text-4xl font-semibold tabular-nums tracking-tight", w.available <= 0 ? "text-red-600" : "text-slate-900")}>{fmtMoney(w.available, w.currency)}</p>
            <div className="mt-4 h-2 overflow-hidden rounded-full bg-slate-100"><div className={cx("h-full rounded-full transition-all", tone.bar)} style={{ width: `${fillPct(w)}%` }} /></div>
            <p className="mt-2 text-xs text-slate-500">
              {w.threshold != null ? t("wallets.alertLine", { amount: fmtMoney(w.threshold, w.currency) }) : t("wallets.noAlertLine")}
            </p>
            {w.can_manage && (
              <div className="mt-5 flex flex-wrap gap-2">
                <Button onClick={() => setDialog("topup")}><Plus className="size-4" />{t("wallets.topUp")}</Button>
                <Button variant="secondary" onClick={() => setDialog("adjust")}><Wrench className="size-4" />{t("wallets.correct")}</Button>
                <Button variant="secondary" onClick={() => setDialog("settings")}><SlidersHorizontal className="size-4" />{t("wallets.alertLevel")}</Button>
              </div>
            )}
            {w.own && !w.can_manage && <p className="mt-5 text-sm text-slate-500">{t("wallets.howToTopUp", { name: w.parent_name ?? t("wallets.thePlatform") })}</p>}
          </div>
          <dl className="grid grid-cols-2 gap-3 self-start">
            <Fact label={t("wallets.balance")} value={fmtMoney(w.balance, w.currency)} hint={t("wallets.balanceHint")} />
            <Fact label={t("wallets.held")} value={fmtMoney(w.reserved, w.currency)} hint={t("wallets.heldHint")} />
            <Fact label={t("wallets.lastTopUpLabel")} value={w.last_top_up_at ? new Date(w.last_top_up_at).toLocaleDateString() : "—"} />
            <Fact label={t("wallets.currency")} value={w.currency} />
          </dl>
        </div>
        <div className="grid grid-cols-2 border-t border-slate-100 bg-slate-50/60 sm:grid-cols-4">
          <Period icon={<ArrowDownLeft className="size-4 text-emerald-600" />} label={t("wallets.period.topUps")} value={fmtMoney(d.period.top_ups, w.currency)} />
          <Period icon={<ArrowUpRight className="size-4 text-slate-500" />} label={t("wallets.period.sales", { count: d.period.sale_count })} value={fmtMoney(d.period.sales, w.currency)} />
          <Period icon={<RotateCcw className="size-4 text-sky-600" />} label={t("wallets.period.refunds")} value={fmtMoney(d.period.refunds, w.currency)} />
          <Period icon={<Wrench className="size-4 text-slate-500" />} label={t("wallets.period.adjustments")} value={fmtMoney(d.period.adjustments, w.currency)} />
        </div>
        <p className="border-t border-slate-100 bg-slate-50/60 px-6 py-2 text-[11px] text-slate-500">{t("wallets.period.note", { days: d.period.days })}</p>
      </div>

      {d.holds.length > 0 && (
        <div className="rounded-2xl bg-white p-5 ring-1 ring-slate-200/80">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Hourglass className="size-4 text-slate-400" />{t("wallets.holdsTitle")}</h3>
          <p className="mt-0.5 text-xs text-slate-500">{t("wallets.holdsHint")}</p>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {d.holds.map((h) => (
              <li key={h.order_id} className="flex items-center justify-between py-2">
                <span className="font-mono text-xs text-slate-600">{h.order_number ?? h.order_id.slice(0, 8)}</span>
                <span className="text-xs text-slate-500">{fmtDate(h.created_at)}</span>
                <span className="font-medium tabular-nums text-slate-800">{fmtMoney(h.amount, w.currency)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <Ledger tenantId={tenantId} d={d} />

      {dialog === "topup" && <TopUpDialog d={d} onClose={() => setDialog(null)} />}
      {dialog === "adjust" && <AdjustDialog d={d} onClose={() => setDialog(null)} />}
      {dialog === "settings" && <SettingsDialog d={d} onClose={() => setDialog(null)} />}
    </div>
  );
}

function Fact({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl bg-slate-50 px-3 py-2.5 ring-1 ring-slate-100" title={hint}>
      <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5 truncate text-sm font-semibold tabular-nums text-slate-900">{value}</dd>
    </div>
  );
}

function Period({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return (
    <div className="flex items-center gap-3 px-6 py-3.5">
      <span className="flex size-8 items-center justify-center rounded-lg bg-white ring-1 ring-slate-200">{icon}</span>
      <div className="min-w-0">
        <p className="truncate text-[11px] text-slate-500">{label}</p>
        <p className="truncate text-sm font-semibold tabular-nums text-slate-900">{value}</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- the ledger

function Ledger({ tenantId, d }: { tenantId: string; d: WalletDetail }) {
  const t = useT();
  const [kind, setKind] = useState("");
  const [extra, setExtra] = useState<WalletEntry[]>([]);
  const [done, setDone] = useState(!d.more);
  const filtered = useQuery({
    queryKey: walletKeys.entries(tenantId, kind),
    enabled: !!kind,
    queryFn: () => call(api.GET("/api/v1/wallets/{tenant_id}/entries", { params: { path: { tenant_id: tenantId }, query: { kind, limit: 200 } } })),
  });
  const more = useMutation({
    mutationFn: (before: number) => call(api.GET("/api/v1/wallets/{tenant_id}/entries", { params: { path: { tenant_id: tenantId }, query: { before, limit: 50 } } })),
    onSuccess: (rows) => { setExtra((x) => [...x, ...rows]); if (rows.length < 50) setDone(true); },
  });
  const rows = kind ? (filtered.data ?? []) : [...d.entries, ...extra];
  const showNote = rows.some((e) => e.note);
  return (
    <div className="overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200/80">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">{t("wallets.ledger.title")}</h3>
          <p className="text-xs text-slate-500">{t("wallets.ledger.hint")}</p>
        </div>
        <div className="flex items-center gap-2">
          <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label={t("wallets.ledger.type")}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm outline-none focus:border-brand">
            <option value="">{t("wallets.ledger.allTypes")}</option>
            {ENTRY_KINDS.map((k) => <option key={k} value={k}>{t(`wallets.kind.${k}`)}</option>)}
          </select>
          <a href={`/api/v1/wallets/${tenantId}/entries.csv`} className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50">
            <Download className="size-4" />{t("wallets.ledger.csv")}
          </a>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead className="bg-slate-50/80 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-5 py-2.5">{t("wallets.ledger.date")}</th>
              <th className="px-3 py-2.5">{t("wallets.ledger.type")}</th>
              <th className="px-3 py-2.5">{t("wallets.ledger.details")}</th>
              {showNote && <th className="px-3 py-2.5">{t("wallets.ledger.note")}</th>}
              <th className="px-3 py-2.5 text-right">{t("wallets.ledger.amount")}</th>
              <th className="px-5 py-2.5 text-right">{t("wallets.ledger.balance")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {kind && filtered.isPending ? (
              <tr><td colSpan={6} className="py-6"><Spinner /></td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={6} className="py-10 text-center text-sm text-slate-500">{t("wallets.ledger.empty")}</td></tr>
            ) : rows.map((e) => (
              <tr key={e.id} className="hover:bg-slate-50/60">
                <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">{fmtDate(e.created_at)}</td>
                <td className="px-3 py-3"><KindPill kind={e.kind} /></td>
                <td className="px-3 py-3">
                  <p className="text-slate-800">{e.kind === "sale" || e.kind === "refund" ? <>{e.description}{e.order_number && <span className="ml-1.5 font-mono text-xs text-slate-500">{e.order_number}</span>}</> : t(`wallets.kind.${e.kind}`)}</p>
                  <p className="text-xs text-slate-500">
                    {[e.seller_name && t("wallets.ledger.soldBy", { name: e.seller_name }), e.reference && t("wallets.ledger.ref", { ref: e.reference }), e.created_by && t("wallets.ledger.by", { name: e.created_by })].filter(Boolean).join(" · ")}
                  </p>
                </td>
                {showNote && <td className="max-w-xs px-3 py-3 text-xs text-slate-600">{e.note}</td>}
                <td className={cx("whitespace-nowrap px-3 py-3 text-right font-semibold tabular-nums", e.amount >= 0 ? "text-emerald-700" : "text-slate-900")}>
                  {e.amount >= 0 ? "+" : "−"}{fmtMoney(Math.abs(e.amount), e.currency)}
                </td>
                <td className="whitespace-nowrap px-5 py-3 text-right tabular-nums text-slate-600">{fmtMoney(e.balance_after, e.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!kind && !done && rows.length > 0 && (
        <div className="border-t border-slate-100 p-3 text-center">
          <Button variant="secondary" busy={more.isPending} onClick={() => more.mutate(rows[rows.length - 1]!.id)}>{t("wallets.ledger.more")}</Button>
        </div>
      )}
    </div>
  );
}

function KindPill({ kind }: { kind: string }) {
  const t = useT();
  const style: Record<string, { cls: string; icon: ReactNode }> = {
    top_up: { cls: "bg-emerald-50 text-emerald-700 ring-emerald-200", icon: <ArrowDownLeft className="size-3" /> },
    sale: { cls: "bg-slate-100 text-slate-700 ring-slate-200", icon: <ArrowUpRight className="size-3" /> },
    refund: { cls: "bg-sky-50 text-sky-700 ring-sky-200", icon: <RotateCcw className="size-3" /> },
    adjustment: { cls: "bg-violet-50 text-violet-700 ring-violet-200", icon: <Wrench className="size-3" /> },
  };
  const s = style[kind] ?? style.sale!;
  return <span className={cx("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset", s.cls)}>{s.icon}{t(`wallets.kind.${kind}`)}</span>;
}

// ---------------------------------------------------------------- dialogs

const toNum = (s: string) => Number(s.replace(",", "."));
const validMoney = (s: string) => /^\d{1,10}([.,]\d{1,2})?$/.test(s.trim());

function TopUpDialog({ d, onClose }: { d: WalletDetail; onClose: () => void }) {
  const t = useT();
  const w = d.wallet;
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

function AdjustDialog({ d, onClose }: { d: WalletDetail; onClose: () => void }) {
  const t = useT();
  const w = d.wallet;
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

function SettingsDialog({ d, onClose }: { d: WalletDetail; onClose: () => void }) {
  const t = useT();
  const w = d.wallet;
  const saved = useWalletSaved(w.tenant_id);
  const [threshold, setThreshold] = useState(w.threshold != null ? String(w.threshold) : "");
  const [currency, setCurrency] = useState(w.currency);
  const okThreshold = threshold.trim() === "" || validMoney(threshold);
  const okCurrency = /^[A-Za-z]{3}$/.test(currency);
  const m = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/wallets/{tenant_id}/settings", { params: { path: { tenant_id: w.tenant_id } },
      body: { threshold: threshold.trim() === "" ? null : toNum(threshold), currency: w.can_change_currency ? currency.toUpperCase() : null } })),
    onSuccess: (x) => { saved(x); onClose(); },
  });
  return (
    <Modal title={t("wallets.dlg.settingsTitle")} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (okThreshold && okCurrency) m.mutate(); }} className="space-y-4">
        <Field label={t("wallets.dlg.threshold", { currency: w.currency })} hint={t("wallets.dlg.thresholdHint")} inputMode="decimal" value={threshold} onChange={(e) => setThreshold(e.target.value)} placeholder={t("wallets.dlg.thresholdNone")} />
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

