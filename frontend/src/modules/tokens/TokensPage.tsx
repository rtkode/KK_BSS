import { useMutation } from "@tanstack/react-query";
import { useAccountLinks } from "@/modules/network/scope";
import {
  ArrowDownLeft, ArrowRight, ArrowUpRight, CircleAlert, CircleCheck, Coins, CreditCard, Download, Gift, Plus, Search, ShoppingBag, Sparkles, Trash2, Upload, Users, Wallet,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Card, Check, Field, Spinner, cx, fmtDate } from "@/ui";
import { NeedBar, StatePill, byState, legendOf, stateCard, StateLegend, type CardState } from "@/app/CardState";
import { PartnerLogo } from "@/modules/network/partners";
import {
  KIND_TONE, TOKEN_ICONS, TokenIcon, fmtMoney, fmtTokens, toTokens, uploadTokenIcon, useTokenAccount, useTokenAccounts, useTokenReport, useTokenWallets, useTokensSaved,
  type AccountTokens, type TokenAccount, type TokenEntry, type TokenSettingsOut,
} from "./tokens";

/** Partners > Tokens: every account's subscriber token, and how its customers use it. */
export function TokensPage() {
  const t = useT();
  const q = useTokenAccounts();
  const [search, setSearch] = useState("");
  const rows = q.data ?? [];
  const [pick, setPick] = useState<CardState | null>(null);
  const shown = useMemo(() => byState(rows.filter((a) => (!search || a.name.toLowerCase().includes(search.toLowerCase())) && (!pick || tokenState(a) === pick)), tokenState, (a) => a.own), [rows, search, pick]);
  const own = rows.length === 1 && rows[0]?.own ? rows[0] : null;
  return (
    <div>
      <PageHeader refresh title={t("tokens.title")} subtitle={t("tokens.subtitle")} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : own ? (
        <TokenPanel tenantId={own.id} />
      ) : rows.length === 0 ? (
        <p className="py-8 text-center text-sm text-slate-500">{t("tokens.noAccounts")}</p>
      ) : (
        <div className="space-y-5">
          <HowItWorks />
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("tokens.search")}
                className="w-64 rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15" />
            </div>
            <StateLegend value={pick} onPick={setPick} items={legendOf(rows, tokenState, { live: t("tokens.st.live"), part: t("tokens.st.part"), off: t("tokens.st.off") })} />
          </div>
          <div data-tour="tokens-accounts" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {shown.map((a) => <AccountCard key={a.id} a={a} />)}
          </div>
        </div>
      )}
    </div>
  );
}

function HowItWorks() {
  const t = useT();
  const steps: [ReactNode, string, string][] = [
    [<Coins key="a" className="size-4" />, t("tokens.how.value"), t("tokens.how.valueText")],
    [<CreditCard key="b" className="size-4" />, t("tokens.how.topUp"), t("tokens.how.topUpText")],
    [<ShoppingBag key="c" className="size-4" />, t("tokens.how.spend"), t("tokens.how.spendText")],
  ];
  return (
    <div data-tour="tokens-how" className="grid gap-3 rounded-2xl bg-gradient-to-br from-amber-50 via-white to-white p-4 ring-1 ring-amber-200/70 sm:grid-cols-3">
      {steps.map(([icon, title, text], i) => (
        <div key={title} className="flex gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-800">{icon}</span>
          <div>
            <p className="text-sm font-semibold text-slate-900">{i + 1}. {title}</p>
            <p className="text-xs text-slate-600">{text}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Tokens on and working = live; on but needs attention = half way; not set up = off. */
function tokenState(a: Pick<TokenAccount, "enabled" | "working">): CardState {
  return !a.enabled ? "off" : a.working ? "live" : "part";
}

function AccountCard({ a }: { a: TokenAccount }) {
  const t = useT();
  const st = tokenState(a);
  return (
    <Link to={`/tokens/${a.id}`} data-state={st} className={cx("group flex flex-col rounded-2xl bg-white ring-1 ring-slate-200/80 transition hover:shadow-md hover:ring-slate-300", stateCard(st))}>
      <div className="flex items-center gap-3 p-3.5">
        <PartnerLogo name={a.name} url={a.logo_url} className="sc-dim size-10 rounded-xl text-sm" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold text-slate-900 group-hover:text-brand">{a.own ? t("catalogues.yours", { name: a.name }) : a.name}</h3>
          <p className="truncate text-xs text-slate-500">
            {a.enabled && a.value != null ? t("tokens.rateLine", { symbol: a.symbol ?? "", price: fmtMoney(a.value, a.currency) }) : a.parent_name ? t("wallets.heldWith", { name: a.parent_name }) : t("tokens.notSetUp")}
          </p>
        </div>
        {a.enabled && <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-800"><TokenIcon icon={a.icon} url={a.icon_url} className="size-4" /></span>}
        <StatePill state={st}>{t(st === "off" ? "tokens.status.off" : st === "live" ? "tokens.status.on" : "tokens.status.attention")}</StatePill>
      </div>
      {st === "off" ? <NeedBar className="mt-auto" action={<>{t("tokens.st.setUp")}<ArrowRight className="size-3.5" /></>}>{t("tokens.st.need")}</NeedBar> :
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-slate-100 px-3.5 py-2 text-xs">
        <span className="truncate text-slate-500">{t("tokens.walletsHeld", { count: a.wallets, tokens: fmtTokens(a.outstanding, a.symbol) })}</span>
        <span className="inline-flex shrink-0 items-center gap-1 font-medium text-brand">{t("payments.acc.open")}<ArrowRight className="size-3.5" /></span>
      </div>}
    </Link>
  );
}

/** /tokens/:tenantId */
export function AccountTokensPage() {
  const t = useT();
  const { tenantId = "" } = useParams();
  const q = useTokenAccount(tenantId);
  return (
    <div>
      <PageHeader refresh title={q.data ? q.data.account.name : t("tokens.title")} subtitle={t("tokens.oneSubtitle")}
        actions={<Link to="/tokens" className="text-sm font-medium text-slate-600 hover:text-slate-900">{t("tokens.backToList")}</Link>} />
      <TokenPanel tenantId={tenantId} />
    </div>
  );
}

type View = "wallets" | "activity" | "report";

/** One account's tokens; also the Tokens tab on a partner. */
export function TokenPanel({ tenantId }: { tenantId: string }) {
  const t = useT();
  const q = useTokenAccount(tenantId);
  const [view, setView] = useState<View>("wallets");
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const d = q.data;
  const s = d.settings;
  const p = d.period;
  return (
    <div className="space-y-5">
      {!d.part_on && <Alert tone="info">{t("tokens.partOff")}</Alert>}
      {d.problems.map((x) => <Alert key={x} tone="info">{x}</Alert>)}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <SettingsForm key={`${s.updated_at ?? "new"}`} tenantId={tenantId} d={d} />
        <div className="space-y-5">
          <div data-tour="tokens-coin"><CoinCard s={s} working={d.account.working} /></div>
          <Readiness d={d} />
          <PricesCard d={d} />
        </div>
      </div>

      {s.saved && (
        <>
          <div data-tour="tokens-kpis" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi icon={<Wallet className="size-4" />} label={t("tokens.kpi.outstanding")} value={fmtTokens(p.outstanding, s.symbol)}
              sub={t("tokens.kpi.outstandingHint", { value: fmtMoney(p.outstanding_value, s.currency) })} />
            <Kpi icon={<ArrowDownLeft className="size-4" />} label={t("tokens.kpi.bought")} value={fmtTokens(p.topped_up_tokens, s.symbol)}
              sub={t("tokens.kpi.boughtHint", { money: fmtMoney(p.top_up_money, s.currency), count: p.top_ups })} />
            <Kpi icon={<ArrowUpRight className="size-4" />} label={t("tokens.kpi.spent")} value={fmtTokens(p.spent_tokens, s.symbol)}
              sub={t("tokens.kpi.spentHint", { count: p.purchases, money: fmtMoney(p.spent_money, s.currency) })} />
            <Kpi icon={<Users className="size-4" />} label={t("tokens.kpi.wallets")} value={String(p.wallets)}
              sub={t("tokens.kpi.walletsHint", { count: p.with_balance })} />
          </div>
          <p className="-mt-2 text-xs text-slate-500">{t("tokens.kpi.note")}</p>

          <div data-tour="tokens-views" className="inline-flex rounded-xl bg-slate-100 p-1 text-sm">
            {(["wallets", "activity", "report"] as const).map((v) => (
              <button key={v} type="button" onClick={() => setView(v)}
                className={cx("rounded-lg px-4 py-1.5 font-medium", view === v ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
                {t(`tokens.view.${v}`)}
              </button>
            ))}
          </div>
          {view === "wallets" && <WalletsCard tenantId={tenantId} s={s} />}
          {view === "activity" && <ActivityCard tenantId={tenantId} d={d} />}
          {view === "report" && <ReportCard tenantId={tenantId} s={s} />}
        </>
      )}
    </div>
  );
}

function Kpi({ icon, label, value, sub }: { icon: ReactNode; label: string; value: string; sub: string }) {
  return (
    <div className="rounded-2xl bg-white p-4 ring-1 ring-slate-200/80">
      <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
        <span className="flex size-7 items-center justify-center rounded-lg bg-amber-50 text-amber-700">{icon}</span>
        {label}
      </div>
      <p className="mt-2 truncate text-xl font-semibold tabular-nums text-slate-900">{value}</p>
      <p className="mt-0.5 truncate text-xs text-slate-500">{sub}</p>
    </div>
  );
}

/** The token as a coin: its name, symbol and what one is worth. */
function CoinCard({ s, working, icon }: { s: TokenSettingsOut; working: boolean; icon?: string }) {
  const t = useT();
  return (
    <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-amber-100 via-amber-50 to-white p-5 ring-1 ring-amber-200">
      <div className="flex items-center gap-4">
        <span className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-full bg-gradient-to-br from-amber-300 to-amber-500 text-lg font-bold text-amber-950 shadow-[inset_0_-3px_0_rgba(0,0,0,0.15),0_4px_14px_rgba(217,119,6,0.35)] ring-4 ring-amber-200">
          {(icon ?? s.icon) === "coin" ? s.symbol.slice(0, 3) : <TokenIcon icon={icon ?? s.icon} url={s.icon_url} className="size-8" />}
        </span>
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-amber-800">{s.name}</p>
          <p className="text-2xl font-semibold tabular-nums text-slate-900">1 {s.symbol} = {fmtMoney(Number(s.value), s.currency)}</p>
          <p className="text-xs text-slate-600">{working ? t("tokens.coin.live") : s.enabled ? t("tokens.coin.notWorking") : t("tokens.coin.off")}</p>
        </div>
      </div>
    </div>
  );
}

function Readiness({ d }: { d: AccountTokens }) {
  const t = useT();
  const items: [boolean, string][] = [
    [d.part_on, t("tokens.ready.part")],
    [d.account.currency != null, d.account.currency ? t("tokens.ready.currency", { currency: d.account.currency }) : t("tokens.ready.noCurrency")],
    [d.accounts_on, t("tokens.ready.accounts")],
    [d.payments_on, t("tokens.ready.payments")],
  ];
  return (
    <Card title={t("tokens.ready.title")}>
      <ul className="space-y-2">
        {items.map(([ok, label]) => (
          <li key={label} className="flex gap-2 text-sm text-slate-700">
            {ok ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />}
            {label}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function PricesCard({ d }: { d: AccountTokens }) {
  const t = useT();
  const s = d.settings;
  return (
    <Card title={t("tokens.prices.title")}>
      {d.prices.length === 0 ? <p className="text-sm text-slate-500">{t("tokens.prices.none")}</p> : (
        <ul className="-my-1 divide-y divide-slate-100">
          {d.prices.map((p) => (
            <li key={`${p.catalogue}-${p.plan}-${p.price}`} className="flex items-center justify-between gap-3 py-1.5 text-sm">
              <span className="min-w-0 truncate text-slate-700">{p.plan} <span className="text-xs text-slate-400">· {p.catalogue}</span></span>
              <span className="shrink-0 text-right">
                <span className="block font-medium tabular-nums text-slate-900">{fmtMoney(p.price, s.currency)}</span>
                <span className="block text-xs font-medium tabular-nums text-amber-700">{fmtTokens(p.tokens, s.symbol)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-slate-500">{s.decimals === 0 ? t("tokens.prices.roundWhole") : t("tokens.prices.roundCent")}</p>
    </Card>
  );
}

// ---------------------------------------------------------------- settings

type Pack = { tokens: string; bonus: string };

function SettingsForm({ tenantId, d }: { tenantId: string; d: AccountTokens }) {
  const t = useT();
  const saved = useTokensSaved(tenantId);
  const s = d.settings;
  const can = d.can_manage;
  const [f, setF] = useState({
    enabled: s.enabled, name: s.name, symbol: s.symbol, icon: s.icon, value: String(Number(s.value)), decimals: s.decimals,
    pay_with_tokens: s.pay_with_tokens, show_prices: s.show_prices, custom_amount: s.custom_amount,
    min_top_up: String(Number(s.min_top_up)), max_top_up: String(Number(s.max_top_up)),
    max_balance: s.max_balance != null ? String(Number(s.max_balance)) : "",
  });
  const [packs, setPacks] = useState<Pack[]>(() => s.packs.map((p) => ({ tokens: String(p.tokens), bonus: p.bonus ? String(p.bonus) : "" })));
  const [ok, setOk] = useState(false);
  useEffect(() => setOk(false), [f, packs]);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const value = Number(f.value) || 0;
  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/tokens/accounts/{tenant_id}/settings", {
      params: { path: { tenant_id: tenantId } },
      body: {
        enabled: f.enabled, name: f.name, symbol: f.symbol, icon: f.icon, value: f.value, decimals: f.decimals,
        pay_with_tokens: f.pay_with_tokens, show_prices: f.show_prices, custom_amount: f.custom_amount,
        min_top_up: f.min_top_up, max_top_up: f.max_top_up, max_balance: f.max_balance.trim() || null,
        packs: packs.filter((p) => p.tokens.trim()).map((p) => ({ tokens: Number(p.tokens), bonus: Number(p.bonus || 0) })),
      },
    })),
    onSuccess: (x) => { saved(x); setOk(true); },
  });
  return (
    <Card>
      <form data-tour="tokens-form" className="space-y-6" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 className="font-semibold text-slate-900">{t("tokens.form.title")}</h3>
            <p className="text-sm text-slate-500">{t("tokens.form.hint")}</p>
          </div>
          <Toggle on={f.enabled} disabled={!can} onChange={(v) => set({ enabled: v })} label={f.enabled ? t("tokens.form.on") : t("tokens.form.off")} />
        </div>

        <section className="grid gap-4 sm:grid-cols-3">
          <Field label={t("tokens.form.name")} value={f.name} maxLength={30} disabled={!can} onChange={(e) => set({ name: e.target.value })} hint={t("tokens.form.nameHint")} />
          <Field label={t("tokens.form.symbol")} value={f.symbol} maxLength={6} disabled={!can} onChange={(e) => set({ symbol: e.target.value })} hint={t("tokens.form.symbolHint")} />
          <Field label={t("tokens.form.value", { currency: s.currency })} inputMode="decimal" value={f.value} disabled={!can}
            onChange={(e) => set({ value: e.target.value.replace(/[^\d.]/g, "") })}
            hint={value > 0 ? t("tokens.form.valueHint", { symbol: f.symbol || "TK", price: fmtMoney(value, s.currency), per: fmtTokens(Math.round((1 / value) * 100) / 100, f.symbol) , one: fmtMoney(1, s.currency) }) : undefined} />
        </section>

        <IconPicker tenantId={tenantId} s={s} value={f.icon} can={can} onChange={(icon) => set({ icon })} />

        <section className="space-y-3">
          <h4 className="text-sm font-semibold text-slate-800">{t("tokens.form.inShop")}</h4>
          <div className="grid gap-3 sm:grid-cols-2">
            <Check label={t("tokens.form.pay")} hint={t("tokens.form.payHint")} checked={f.pay_with_tokens} disabled={!can} onChange={(v) => set({ pay_with_tokens: v })} />
            <Check label={t("tokens.form.show")} hint={t("tokens.form.showHint")} checked={f.show_prices} disabled={!can} onChange={(v) => set({ show_prices: v })} />
          </div>
          <div>
            <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("tokens.form.rounding")}</span>
            <div className="inline-flex rounded-xl bg-slate-100 p-1 text-sm">
              {[2, 0].map((n) => (
                <button key={n} type="button" disabled={!can} onClick={() => set({ decimals: n })}
                  className={cx("rounded-lg px-3 py-1.5 font-medium", f.decimals === n ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
                  {n === 2 ? t("tokens.form.roundCent") : t("tokens.form.roundWhole")}
                </button>
              ))}
            </div>
            <p className="mt-1 text-xs text-slate-500">{t("tokens.form.roundingHint", { example: fmtTokens(toTokens(4.99, { value: value || 1, decimals: f.decimals }), f.symbol), price: fmtMoney(4.99, s.currency) })}</p>
          </div>
        </section>

        <section className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h4 className="text-sm font-semibold text-slate-800">{t("tokens.form.packs")}</h4>
            <span className="text-xs text-slate-500">{t("tokens.form.packsHint")}</span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {packs.map((p, i) => {
              const n = Number(p.tokens) || 0;
              const b = Number(p.bonus) || 0;
              return (
                <div key={i} className="flex items-center gap-2 rounded-xl bg-slate-50 p-2.5 ring-1 ring-slate-200/70">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-800"><Coins className="size-4" /></span>
                  <label className="w-20">
                    <span className="sr-only">{t("tokens.form.packTokens")}</span>
                    <input inputMode="decimal" value={p.tokens} disabled={!can} placeholder="50" aria-label={t("tokens.form.packTokens")}
                      onChange={(e) => setPacks((xs) => xs.map((x, j) => (j === i ? { ...x, tokens: e.target.value.replace(/[^\d.]/g, "") } : x)))}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm tabular-nums outline-none focus:border-brand" />
                  </label>
                  <label className="flex w-24 items-center gap-1 text-xs text-slate-500">
                    <Gift className="size-3.5 shrink-0" />
                    <input inputMode="decimal" value={p.bonus} disabled={!can} placeholder={t("tokens.form.bonus")} aria-label={t("tokens.form.bonus")}
                      onChange={(e) => setPacks((xs) => xs.map((x, j) => (j === i ? { ...x, bonus: e.target.value.replace(/[^\d.]/g, "") } : x)))}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm tabular-nums outline-none focus:border-brand" />
                  </label>
                  <span className="min-w-0 flex-1 text-right text-xs">
                    <span className="block font-medium tabular-nums text-slate-900">{fmtMoney(n * value, s.currency)}</span>
                    {b > 0 && <span className="block text-amber-700">{t("tokens.form.youGet", { tokens: fmtTokens(n + b, f.symbol) })}</span>}
                  </span>
                  {can && <button type="button" onClick={() => setPacks((xs) => xs.filter((_, j) => j !== i))} className="text-slate-400 hover:text-red-600" aria-label={t("tokens.form.removePack")}><Trash2 className="size-4" /></button>}
                </div>
              );
            })}
            {can && packs.length < 6 && (
              <button type="button" onClick={() => setPacks((xs) => [...xs, { tokens: "", bonus: "" }])}
                className="flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-300 p-2.5 text-sm font-medium text-slate-600 hover:border-brand hover:text-brand">
                <Plus className="size-4" />{t("tokens.form.addPack")}
              </button>
            )}
          </div>
        </section>

        <section className="space-y-3">
          <Check label={t("tokens.form.custom")} hint={t("tokens.form.customHint")} checked={f.custom_amount} disabled={!can} onChange={(v) => set({ custom_amount: v })} />
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label={t("tokens.form.min", { symbol: f.symbol })} inputMode="decimal" value={f.min_top_up} disabled={!can || !f.custom_amount} onChange={(e) => set({ min_top_up: e.target.value.replace(/[^\d.]/g, "") })} />
            <Field label={t("tokens.form.max", { symbol: f.symbol })} inputMode="decimal" value={f.max_top_up} disabled={!can || !f.custom_amount} onChange={(e) => set({ max_top_up: e.target.value.replace(/[^\d.]/g, "") })} />
            <Field label={t("tokens.form.maxBalance", { symbol: f.symbol })} inputMode="decimal" value={f.max_balance} placeholder={t("tokens.form.noLimit")} disabled={!can}
              onChange={(e) => set({ max_balance: e.target.value.replace(/[^\d.]/g, "") })} />
          </div>
        </section>

        {can && (
          <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
            <Button type="submit" busy={save.isPending}>{t("tokens.form.save")}</Button>
            {ok && !save.isPending && <span className="text-sm text-emerald-700">{t("tokens.form.saved")}</span>}
            {s.updated_by && <span className="ml-auto text-xs text-slate-400">{t("tokens.form.lastChange", { who: s.updated_by, when: fmtDate(s.updated_at) })}</span>}
          </div>
        )}
        {save.error && <Alert>{save.error.message}</Alert>}
      </form>
    </Card>
  );
}

/** The token's icon: one of the built-in ones, or the partner's own picture. */
function IconPicker({ tenantId, s, value, can, onChange }: {
  tenantId: string; s: TokenSettingsOut; value: string; can: boolean; onChange: (icon: TokenSettingsOut["icon"]) => void;
}) {
  const t = useT();
  const saved = useTokensSaved(tenantId);
  const file = useRef<HTMLInputElement>(null);
  const upload = useMutation({ mutationFn: (f: File) => uploadTokenIcon(tenantId, f), onSuccess: (d) => { saved(d); onChange("image"); } });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/tokens/accounts/{tenant_id}/icon", { params: { path: { tenant_id: tenantId } } })),
    onSuccess: (d) => { saved(d); if (value === "image") onChange("coin"); },
  });
  const tile = (on: boolean) => cx("flex size-10 items-center justify-center rounded-xl ring-1 transition disabled:opacity-60",
    on ? "bg-amber-100 text-amber-800 ring-2 ring-amber-500" : "bg-white text-slate-600 ring-slate-200 hover:ring-slate-300");
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-sm font-semibold text-slate-800">{t("tokens.form.icon")}</h4>
        <span className="text-xs text-slate-500">{t("tokens.form.iconHint")}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label={t("tokens.form.icon")}>
        {TOKEN_ICONS.map(([k, Icon]) => (
          <button key={k} type="button" role="radio" aria-checked={value === k} aria-label={t(`tokens.icons.${k}`)} title={t(`tokens.icons.${k}`)}
            disabled={!can} onClick={() => onChange(k as TokenSettingsOut["icon"])} className={tile(value === k)}>
            <Icon className="size-5" />
          </button>
        ))}
        {s.icon_url && (
          <button type="button" role="radio" aria-checked={value === "image"} aria-label={t("tokens.form.ownIcon")} title={t("tokens.form.ownIcon")}
            disabled={!can} onClick={() => onChange("image")} className={cx(tile(value === "image"), "overflow-hidden p-1")}>
            <img src={s.icon_url} alt="" className="size-full rounded-lg object-cover" />
          </button>
        )}
        {can && (
          <>
            <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ""; }} />
            <Button type="button" variant="secondary" busy={upload.isPending} onClick={() => file.current?.click()}>
              <Upload className="size-4" />{s.icon_url ? t("tokens.form.replaceIcon") : t("tokens.form.uploadIcon")}
            </Button>
            {s.icon_url && (
              <button type="button" onClick={() => remove.mutate()} className="text-sm font-medium text-slate-500 hover:text-red-600">{t("tokens.form.removeIcon")}</button>
            )}
          </>
        )}
      </div>
      {(upload.error || remove.error) && <Alert>{(upload.error ?? remove.error)?.message}</Alert>}
    </section>
  );
}

function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}
      className={cx("inline-flex items-center gap-2 rounded-full px-1 py-1 pr-3 text-sm font-medium ring-1 transition disabled:opacity-60",
        on ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : "bg-slate-100 text-slate-600 ring-slate-200")}>
      <span className={cx("flex h-5 w-9 items-center rounded-full p-0.5 transition", on ? "bg-emerald-500" : "bg-slate-300")}>
        <span className={cx("size-4 rounded-full bg-white shadow transition", on && "translate-x-4")} />
      </span>
      {label}
    </button>
  );
}

// ---------------------------------------------------------------- wallets, activity, report

function WalletsCard({ tenantId, s }: { tenantId: string; s: TokenSettingsOut }) {
  const t = useT();
  const links = useAccountLinks();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const q = useTokenWallets(tenantId, search, page);
  const rows = q.data?.rows ?? [];
  const pages = Math.max(1, Math.ceil((q.data?.total ?? 0) / 25));
  return (
    <Card title={t("tokens.wallets.title")} actions={
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
        <input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder={t("tokens.wallets.search")}
          className="w-56 rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-sm outline-none focus:border-brand" />
      </div>
    }>
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : rows.length === 0 ? (
        <p className="text-sm text-slate-500">{search ? t("tokens.wallets.noMatch") : t("tokens.wallets.none")}</p>
      ) : (
        <div className="-mx-6 -my-2 overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <thead className="border-b border-slate-100 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-6 py-2 font-medium">{t("tokens.wallets.customer")}</th>
                <th className="px-3 py-2 text-right font-medium">{t("tokens.wallets.balance")}</th>
                <th className="px-3 py-2 text-right font-medium">{t("tokens.wallets.bought")}</th>
                <th className="px-3 py-2 text-right font-medium">{t("tokens.wallets.spent")}</th>
                <th className="px-6 py-2 font-medium">{t("tokens.wallets.last")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((w) => (
                <tr key={w.customer_id}>
                  <td className="px-6 py-2.5">
                    <Link to={links.customer(w.customer_id)} className="font-medium text-slate-900 hover:text-brand">{w.name}</Link>
                    <div className="text-xs text-slate-500">{w.email}{w.frozen && <span className="ml-1.5 rounded bg-red-50 px-1 py-0.5 text-[10px] font-medium text-red-700">{t("tokens.wallets.frozen")}</span>}</div>
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <span className="font-semibold tabular-nums text-slate-900">{fmtTokens(w.balance, s.symbol)}</span>
                    <span className="block text-xs tabular-nums text-slate-400">{fmtMoney(w.value, s.currency)}</span>
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{fmtTokens(w.topped_up)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{fmtTokens(w.spent)}</td>
                  <td className="px-6 py-2.5 text-xs text-slate-500">{fmtDate(w.last_activity_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <div className="mt-4 flex items-center justify-end gap-2 text-sm">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>‹</Button>
          <span className="text-slate-500">{page} / {pages}</span>
          <Button variant="secondary" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>›</Button>
        </div>
      )}
    </Card>
  );
}

export function KindChip({ kind }: { kind: string }) {
  const t = useT();
  return <span className={cx("inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ring-1", KIND_TONE[kind] ?? KIND_TONE.adjustment)}>{t(`tokens.kind.${kind}`)}</span>;
}

export function EntryTokens({ e, symbol }: { e: Pick<TokenEntry, "tokens">; symbol: string }) {
  return (
    <span className={cx("font-semibold tabular-nums", e.tokens >= 0 ? "text-emerald-700" : "text-slate-900")}>
      {e.tokens > 0 ? "+" : ""}{fmtTokens(e.tokens, symbol)}
    </span>
  );
}

function ActivityCard({ tenantId, d }: { tenantId: string; d: AccountTokens }) {
  const t = useT();
  const links = useAccountLinks();
  const s = d.settings;
  return (
    <div className="space-y-5">
      <Card title={t("tokens.activity.title")} actions={
        <a href={`/api/v1/tokens/accounts/${tenantId}/entries.csv`} className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50">
          <Download className="size-4" />{t("tokens.activity.csv")}
        </a>
      }>
        {d.entries.length === 0 ? <p className="text-sm text-slate-500">{t("tokens.activity.none")}</p> : (
          <div className="-mx-6 -my-2 overflow-x-auto">
            <table className="w-full min-w-[44rem] text-left text-sm">
              <thead className="border-b border-slate-100 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-6 py-2 font-medium">{t("tokens.activity.when")}</th>
                  <th className="px-3 py-2 font-medium">{t("tokens.wallets.customer")}</th>
                  <th className="px-3 py-2 font-medium">{t("tokens.activity.what")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("tokens.activity.tokens")}</th>
                  <th className="px-6 py-2 text-right font-medium">{t("tokens.activity.money")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {d.entries.map((e) => (
                  <tr key={e.id}>
                    <td className="px-6 py-2.5 text-xs text-slate-500">{fmtDate(e.created_at)}</td>
                    <td className="px-3 py-2.5"><Link to={links.customer(e.customer_id)} className="text-slate-800 hover:text-brand">{e.customer_email}</Link></td>
                    <td className="px-3 py-2.5">
                      <KindChip kind={e.kind} />
                      <span className="ml-2 text-slate-700">{e.description}</span>
                      {e.reference && <span className="ml-1 font-mono text-xs text-slate-400">{e.reference}</span>}
                      {e.mode === "test" && <span className="ml-1.5 rounded bg-blue-50 px-1 py-0.5 text-[10px] font-medium text-blue-700">{t("payments.mode.test")}</span>}
                    </td>
                    <td className="px-3 py-2.5 text-right"><EntryTokens e={e} symbol={s.symbol} /></td>
                    <td className="px-6 py-2.5 text-right tabular-nums text-slate-500">{e.amount != null ? fmtMoney(e.amount, e.currency) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card title={t("tokens.topUps.title")}>
        {d.top_ups.length === 0 ? <p className="text-sm text-slate-500">{t("tokens.topUps.none")}</p> : (
          <ul className="-my-1 divide-y divide-slate-100">
            {d.top_ups.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-mono text-xs text-slate-500">{x.number}</span>
                  <span className="ml-2 text-slate-800">{x.customer_email}</span>
                  {x.mode === "test" && <span className="ml-1.5 rounded bg-blue-50 px-1 py-0.5 text-[10px] font-medium text-blue-700">{t("payments.mode.test")}</span>}
                </span>
                <span className="flex items-center gap-3">
                  <span className="tabular-nums text-slate-900">{fmtTokens(x.tokens, s.symbol)}{x.bonus > 0 && <span className="text-amber-700"> +{fmtTokens(x.bonus)}</span>}</span>
                  <span className="tabular-nums text-slate-500">{fmtMoney(x.amount, x.currency)}</span>
                  <Badge tone={x.status === "paid" ? "green" : x.status === "pending" ? "amber" : x.status === "refunded" ? "blue" : "slate"}>{t(`tokens.topUps.st.${x.status}`)}</Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

function ReportCard({ tenantId, s }: { tenantId: string; s: TokenSettingsOut }) {
  const t = useT();
  const today = new Date();
  const [start, setStart] = useState(iso(new Date(today.getFullYear(), today.getMonth() - 5, 1)));
  const [end, setEnd] = useState(iso(today));
  const [mode, setMode] = useState<"live" | "test" | "all">("live");
  const q = useTokenReport(tenantId, start, end, mode);
  const r = q.data;
  const qs = new URLSearchParams({ start, end, mode }).toString();
  return (
    <Card title={t("tokens.report.title")} actions={
      <a href={`/api/v1/tokens/accounts/${tenantId}/report.csv?${qs}`} className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-sm font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50">
        <Download className="size-4" />{t("tokens.activity.csv")}
      </a>
    }>
      <div className="mb-5 flex flex-wrap items-end gap-3">
        <Field label={t("tokens.report.from")} type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        <Field label={t("tokens.report.to")} type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
        <div className="inline-flex rounded-xl bg-slate-100 p-1 text-sm">
          {(["live", "test", "all"] as const).map((m) => (
            <button key={m} type="button" onClick={() => setMode(m)}
              className={cx("rounded-lg px-3 py-1.5 font-medium", mode === m ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
              {t(`tokens.report.mode.${m}`)}
            </button>
          ))}
        </div>
      </div>
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : r && (
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Fig label={t("tokens.report.inflow")} value={fmtMoney(r.period.top_up_money, s.currency)} sub={t("tokens.report.inflowHint", { tokens: fmtTokens(r.period.topped_up_tokens, s.symbol), bonus: fmtTokens(r.period.bonus_tokens) })} />
            <Fig label={t("tokens.report.used")} value={fmtMoney(r.period.spent_money, s.currency)} sub={t("tokens.report.usedHint", { tokens: fmtTokens(r.period.spent_tokens, s.symbol), count: r.period.purchases })} />
            <Fig label={t("tokens.report.back")} value={fmtTokens(r.period.refunded_tokens + r.period.adjusted_tokens - r.period.reversed_tokens, s.symbol)} sub={t("tokens.report.backHint", { refunded: fmtTokens(r.period.refunded_tokens), adjusted: fmtTokens(r.period.adjusted_tokens), reversed: r.period.reversed_tokens > 0 ? `−${fmtTokens(r.period.reversed_tokens)}` : "0" })} />
            <Fig label={t("tokens.report.owed")} value={fmtMoney(r.period.outstanding_value, s.currency)} sub={t("tokens.report.owedHint", { tokens: fmtTokens(r.period.outstanding, s.symbol) })} strong />
          </div>
          <MonthBars rows={r.months} symbol={s.symbol} />
          <div className="-mx-6 overflow-x-auto">
            <table className="w-full min-w-[44rem] text-left text-sm">
              <thead className="border-y border-slate-100 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-6 py-2 font-medium">{t("tokens.report.month")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("tokens.report.colBought")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("tokens.report.colPaid")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("tokens.report.colBonus")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("tokens.report.colSpent")}</th>
                  <th className="px-6 py-2 text-right font-medium">{t("tokens.report.colPlans")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {r.months.length === 0 ? <tr><td colSpan={6} className="px-6 py-4 text-center text-slate-500">{t("tokens.report.none")}</td></tr> : r.months.map((m) => (
                  <tr key={m.month}>
                    <td className="px-6 py-2 font-medium text-slate-800">{m.month}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtTokens(m.top_up_tokens)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtMoney(m.top_up_money, s.currency)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-amber-700">{fmtTokens(m.bonus_tokens)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtTokens(m.spent_tokens)}</td>
                    <td className="px-6 py-2 text-right tabular-nums">{fmtMoney(m.spent_money, s.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-500">{t("tokens.report.note")}</p>
        </div>
      )}
    </Card>
  );
}

function Fig({ label, value, sub, strong }: { label: string; value: string; sub: string; strong?: boolean }) {
  return (
    <div className={cx("rounded-xl p-3 ring-1", strong ? "bg-amber-50 ring-amber-200" : "bg-slate-50 ring-slate-200/70")}>
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums text-slate-900">{value}</p>
      <p className="mt-0.5 text-xs text-slate-500">{sub}</p>
    </div>
  );
}

/** Tokens bought against tokens spent, month by month. */
function MonthBars({ rows, symbol }: { rows: { month: string; top_up_tokens: number; bonus_tokens: number; spent_tokens: number }[]; symbol: string }) {
  const t = useT();
  if (rows.length === 0) return null;
  const max = Math.max(1, ...rows.map((r) => Math.max(r.top_up_tokens + r.bonus_tokens, r.spent_tokens)));
  return (
    <div>
      <div className="flex h-36 items-end gap-3 rounded-xl bg-slate-50 px-4 pb-2 pt-4 ring-1 ring-slate-200/70">
        {rows.map((r) => (
          <div key={r.month} className="flex flex-1 flex-col items-center gap-1">
            <div className="flex h-24 w-full items-end justify-center gap-1">
              <div className="w-3 rounded-t bg-emerald-500 sm:w-4" style={{ height: `${((r.top_up_tokens + r.bonus_tokens) / max) * 100}%` }}
                title={`${t("tokens.report.colBought")}: ${fmtTokens(r.top_up_tokens + r.bonus_tokens, symbol)}`} />
              <div className="w-3 rounded-t bg-sky-500 sm:w-4" style={{ height: `${(r.spent_tokens / max) * 100}%` }}
                title={`${t("tokens.report.colSpent")}: ${fmtTokens(r.spent_tokens, symbol)}`} />
            </div>
            <span className="text-[10px] tabular-nums text-slate-500">{r.month.slice(2)}</span>
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-4 text-xs text-slate-500">
        <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-emerald-500" />{t("tokens.report.legendIn")}</span>
        <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-sky-500" />{t("tokens.report.legendOut")}</span>
        <span className="inline-flex items-center gap-1.5"><Sparkles className="size-3 text-amber-600" />{t("tokens.report.legendBonus")}</span>
      </div>
    </div>
  );
}
