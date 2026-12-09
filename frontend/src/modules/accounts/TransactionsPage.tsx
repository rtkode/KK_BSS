import { useMutation } from "@tanstack/react-query";
import { ArrowDownLeft, ArrowUpRight, Download, Eye, EyeOff, LineChart, Pencil, Plus, Scale, Search, Tags, Trash2 } from "lucide-react";
import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useI18n, useT } from "@/i18n";
import { Segmented } from "@/modules/catalogues/CataloguesPage";
import { PRESETS, fmtMoney, matchPreset, presetRange, type Preset } from "@/modules/reports/reports";
import { Alert, Badge, Button, Field, Modal, Spinner, cx } from "@/ui";
import {
  csvUrl, useTransactions, useTxChanged, useTxMeta,
  type Kind, type Tx, type TxAccount, type TxCategory, type TxFilters, type TxList, type TxMeta,
} from "./accounts";

const input = "rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-brand focus:ring-2 focus:ring-brand/20";

/** Accounts > Transactions: expenses and extra income booked by hand, counted in the P&L. */
export function TransactionsPage() {
  const t = useT();
  const meta = useTxMeta();
  const [sp, setSp] = useSearchParams();
  const [edit, setEdit] = useState<Tx | { kind: Kind } | null>(null);
  const [cats, setCats] = useState(false);
  if (meta.isPending) return <Spinner />;
  if (meta.error) return <Alert>{meta.error.message}</Alert>;
  const m = meta.data;
  const def = presetRange("thisMonth", m.today);
  const f: TxFilters = {
    start: sp.get("start") || def.start,
    end: sp.get("end") || def.end,
    account: sp.get("account") || undefined,
    kind: (["expense", "income"].includes(sp.get("kind") ?? "") ? sp.get("kind") : undefined) as Kind | undefined,
    category: sp.get("category") || undefined,
    q: sp.get("q") || undefined,
  };
  const set = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v); else next.delete(k);
    }
    setSp(next, { replace: true });
  };
  return (
    <div>
      <PageHeader refresh title={t("accounts.title")} subtitle={t("accounts.subtitle")}
        actions={m.can_manage ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setCats(true)}><Tags className="mr-1.5 size-4" />{t("accounts.categories")}</Button>
            <Button variant="secondary" onClick={() => setEdit({ kind: "income" })}><ArrowDownLeft className="mr-1.5 size-4" />{t("accounts.addIncome")}</Button>
            <Button data-tour="tx-add" onClick={() => setEdit({ kind: "expense" })}><Plus className="mr-1.5 size-4" />{t("accounts.addExpense")}</Button>
          </div>
        ) : null} />
      <Filters m={m} f={f} set={set} />
      <Body m={m} f={f} onOpen={m.can_manage ? setEdit : undefined} />
      {edit && <TxDialog m={m} tx={"id" in edit ? edit : null} kind={edit.kind as Kind} account={f.account} onClose={() => setEdit(null)} />}
      {cats && <CategoriesDialog m={m} onClose={() => setCats(false)} />}
    </div>
  );
}

function Filters({ m, f, set }: { m: TxMeta; f: TxFilters; set: (c: Record<string, string | undefined>) => void }) {
  const t = useT();
  const preset = matchPreset(f.start, f.end, m.today);
  const [q, setQ] = useState(f.q ?? "");
  const cats = m.categories.filter((c) => !f.kind || c.kind === f.kind);
  return (
    <div data-tour="tx-filters" className="mb-5 flex flex-wrap items-end gap-2 rounded-2xl bg-white p-3 ring-1 ring-slate-200/80">
      <label className="flex flex-col gap-1">
        <span className="text-[0.68rem] font-semibold uppercase tracking-wide text-slate-500">{t("reports.f.period")}</span>
        <select aria-label={t("reports.f.period")} className={input} value={preset ?? "custom"}
          onChange={(e) => { if (e.target.value !== "custom") { const r = presetRange(e.target.value as Preset, m.today); set({ start: r.start, end: r.end }); } }}>
          {PRESETS.map((p) => <option key={p} value={p}>{t(`reports.preset.${p}`)}</option>)}
          <option value="custom">{t("reports.preset.custom")}</option>
        </select>
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-[0.68rem] font-semibold uppercase tracking-wide text-slate-500">{t("reports.f.from")}</span>
        <input type="date" className={input} value={f.start} max={f.end} onChange={(e) => e.target.value && set({ start: e.target.value })} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-[0.68rem] font-semibold uppercase tracking-wide text-slate-500">{t("reports.f.to")}</span>
        <input type="date" className={input} value={f.end} min={f.start} onChange={(e) => e.target.value && set({ end: e.target.value })} />
      </label>
      {m.accounts.length > 1 && (
        <label className="flex flex-col gap-1">
          <span className="text-[0.68rem] font-semibold uppercase tracking-wide text-slate-500">{t("reports.f.account")}</span>
          <select aria-label={t("reports.f.account")} className={input} value={f.account ?? ""} onChange={(e) => set({ account: e.target.value || undefined })}>
            <option value="">{t("accounts.allAccounts")}</option>
            {m.accounts.map((a) => <option key={a.id} value={a.id}>{"  ".repeat(a.depth)}{a.id === m.viewer_id ? t("accounts.yourAccount", { name: a.name }) : a.name}</option>)}
          </select>
        </label>
      )}
      <div className="flex flex-col gap-1">
        <span className="text-[0.68rem] font-semibold uppercase tracking-wide text-slate-500">{t("accounts.type")}</span>
        <Segmented<string> size="sm" value={f.kind ?? ""} onChange={(v) => set({ kind: v || undefined, category: undefined })}
          options={[["", t("accounts.all")], ["expense", t("accounts.expenses")], ["income", t("accounts.income")]]} />
      </div>
      <label className="flex flex-col gap-1">
        <span className="text-[0.68rem] font-semibold uppercase tracking-wide text-slate-500">{t("accounts.category")}</span>
        <select aria-label={t("accounts.category")} className={input} value={f.category ?? ""} onChange={(e) => set({ category: e.target.value || undefined })}>
          <option value="">{t("accounts.anyCategory")}</option>
          {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          <option value="none">{t("accounts.uncategorised")}</option>
        </select>
      </label>
      <form className="relative w-full sm:ml-auto sm:w-auto" onSubmit={(e) => { e.preventDefault(); set({ q: q.trim() || undefined }); }}>
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-slate-400" />
        <input value={q} onChange={(e) => setQ(e.target.value)} onBlur={() => set({ q: q.trim() || undefined })} placeholder={t("accounts.search")}
          className={cx(input, "w-full py-2 pl-8 sm:w-56")} />
      </form>
      <a href={csvUrl(f)} className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50 hover:text-slate-900">
        <Download className="size-3.5" />CSV
      </a>
    </div>
  );
}

function Body({ m, f, onOpen }: { m: TxMeta; f: TxFilters; onOpen?: (tx: Tx) => void }) {
  const t = useT();
  const q = useTransactions(f);
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const d = q.data;
  return (
    <div className="space-y-5">
      <Summary d={d} />
      {d.by_category.length > 0 && <Breakdown d={d} />}
      <Table m={m} d={d} onOpen={onOpen} />
      <p className="flex items-start gap-1.5 text-xs leading-relaxed text-slate-500">
        <LineChart className="mt-0.5 size-3.5 shrink-0" />
        <span>{t("accounts.howItCounts")} <Link to={`/reports?tab=pnl&start=${f.start}&end=${f.end}`} className="font-medium text-brand hover:underline">{t("accounts.openPnl")}</Link></span>
      </p>
    </div>
  );
}

function Summary({ d }: { d: TxList }) {
  const t = useT();
  const { lang } = useI18n();
  const main = d.totals[0];
  const cur = main?.currency ?? null;
  const money = (v: number | undefined) => fmtMoney(v ?? 0, cur, lang);
  return (
    <div data-tour="tx-summary">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Tile icon={<ArrowDownLeft className="size-4" />} tone="bg-emerald-50 text-emerald-700" label={t("accounts.k.income")} value={money(main?.income)} sub={t("accounts.k.incomeHint")} />
        <Tile icon={<ArrowUpRight className="size-4" />} tone="bg-rose-50 text-rose-700" label={t("accounts.k.expenses")} value={money(main?.expenses)} sub={t("accounts.k.expensesHint")} />
        <Tile icon={<Scale className="size-4" />} tone="bg-brand/10 text-brand" strong label={t("accounts.k.net")} value={money(main?.net)}
          valueTone={(main?.net ?? 0) < 0 ? "text-rose-600" : undefined} sub={t("accounts.k.count", { count: main?.count ?? 0 })} />
      </div>
      {d.totals.length > 1 && (
        <p className="mt-2 flex flex-wrap gap-2 text-xs text-slate-500">
          {t("accounts.k.otherCurrencies")}
          {d.totals.slice(1).map((x) => (
            <span key={x.currency} className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-600">
              {x.currency}: +{fmtMoney(x.income, x.currency, lang)} / −{fmtMoney(x.expenses, x.currency, lang)}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

function Tile({ icon, tone, label, value, sub, strong, valueTone }: { icon: ReactNode; tone: string; label: string; value: string; sub: string; strong?: boolean; valueTone?: string }) {
  return (
    <div className={cx("shadow-card rounded-2xl border bg-white p-4", strong ? "border-brand/40 ring-1 ring-brand/15" : "border-slate-200/80")}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-[0.7rem] font-semibold uppercase tracking-[0.12em] text-slate-500">{label}</p>
        <span className={cx("flex size-8 items-center justify-center rounded-lg", tone)}>{icon}</span>
      </div>
      <p className={cx("mt-2 text-2xl font-semibold tabular-nums tracking-tight text-slate-900", valueTone)}>{value}</p>
      <p className="mt-1 text-xs text-slate-500">{sub}</p>
    </div>
  );
}

function Breakdown({ d }: { d: TxList }) {
  const t = useT();
  const { lang } = useI18n();
  const cur = d.totals[0]?.currency;
  const rows = d.by_category.filter((r) => r.currency === cur);
  const groups: [Kind, string, string][] = [["expense", t("accounts.k.expensesBy"), "bg-rose-400"], ["income", t("accounts.k.incomeBy"), "bg-emerald-400"]];
  return (
    <div data-tour="tx-breakdown" className="grid gap-5 lg:grid-cols-2">
      {groups.map(([kind, title, bar]) => {
        const list = rows.filter((r) => r.kind === kind);
        const top = Math.max(...list.map((r) => r.amount), 1);
        return (
          <div key={kind} className="rounded-2xl bg-white p-4 ring-1 ring-slate-200/80">
            <h3 className="mb-3 text-sm font-semibold text-slate-900">{title}</h3>
            {list.length === 0 ? <p className="py-3 text-sm text-slate-400">{t("accounts.k.none")}</p> : (
              <ul className="space-y-2.5">
                {list.map((r) => (
                  <li key={r.name}>
                    <div className="flex items-baseline justify-between gap-3 text-sm">
                      <span className="min-w-0 truncate text-slate-700">{r.name} <span className="text-xs text-slate-400">· {r.count}</span></span>
                      <span className="shrink-0 font-medium tabular-nums text-slate-900">{fmtMoney(r.amount, r.currency, lang)}</span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100"><div className={cx("h-full rounded-full", bar)} style={{ width: `${Math.max(3, (r.amount / top) * 100)}%` }} /></div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Table({ m, d, onOpen }: { m: TxMeta; d: TxList; onOpen?: (tx: Tx) => void }) {
  const t = useT();
  const { lang } = useI18n();
  const many = m.accounts.length > 1;
  const th = "px-3 py-2.5 text-left text-[0.7rem] font-semibold uppercase tracking-wide text-slate-500";
  return (
    <div data-tour="tx-table" className="overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200/80">
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead className="bg-slate-50/70"><tr>
            <th className={th}>{t("accounts.col.date")}</th>
            {many && <th className={th}>{t("accounts.col.account")}</th>}
            <th className={th}>{t("accounts.col.category")}</th>
            <th className={th}>{t("accounts.col.description")}</th>
            <th className={cx(th, "text-right")}>{t("accounts.col.amount")}</th>
            <th className={th}>{t("accounts.col.by")}</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {d.rows.length === 0 ? (
              <tr><td colSpan={many ? 6 : 5} className="px-3 py-12 text-center text-sm text-slate-500">{t("accounts.empty")}</td></tr>
            ) : d.rows.map((r) => (
              <tr key={r.id} onClick={onOpen ? () => onOpen(r) : undefined} className={cx(onOpen && "cursor-pointer hover:bg-slate-50")}>
                <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-slate-600">{new Date(`${r.booked_on}T00:00:00Z`).toLocaleDateString(lang, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}</td>
                {many && <td className="whitespace-nowrap px-3 py-2.5 text-slate-700">{r.account_name}</td>}
                <td className="px-3 py-2.5"><Badge tone={r.kind === "income" ? "green" : "slate"}>{r.category_name}</Badge></td>
                <td className="px-3 py-2.5">
                  <p className="font-medium text-slate-900">{r.description}</p>
                  {(r.counterparty || r.reference) && <p className="text-xs text-slate-500">{[r.counterparty, r.reference && `#${r.reference}`].filter(Boolean).join(" · ")}</p>}
                </td>
                <td className={cx("whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums", r.kind === "income" ? "text-emerald-700" : "text-rose-600")}>
                  {r.kind === "income" ? "+" : "−"}{fmtMoney(r.amount, r.currency, lang)}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-xs text-slate-500">
                  {r.entered_above ? (r.entered_by ?? t("accounts.byAbove")) : (r.updated_by ?? r.created_by ?? "—")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {d.total_rows > d.rows.length && <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">{t("accounts.more", { shown: d.rows.length, count: d.total_rows })}</p>}
    </div>
  );
}

function categoriesOf(m: TxMeta, accountId: string, kind: Kind, keep?: string | null) {
  return m.categories.filter((c) => c.kind === kind && (c.shared || c.tenant_id === accountId) && (c.is_active || c.id === keep));
}

function TxDialog({ m, tx, kind: startKind, account, onClose }: { m: TxMeta; tx: Tx | null; kind: Kind; account?: string; onClose: () => void }) {
  const t = useT();
  const changed = useTxChanged();
  const first: TxAccount = m.accounts.find((a) => a.id === (tx?.tenant_id ?? account)) ?? m.accounts[0]!;
  const [accountId, setAccountId] = useState(first.id);
  const [kind, setKind] = useState<Kind>(tx?.kind ?? startKind);
  const [date, setDate] = useState(tx?.booked_on ?? m.today);
  const [amount, setAmount] = useState(tx ? tx.amount.toFixed(2) : "");
  const [currency, setCurrency] = useState(tx?.currency ?? first.currency);
  const [categoryId, setCategoryId] = useState<string>(tx?.category_id ?? "");
  const [description, setDescription] = useState(tx?.description ?? "");
  const [counterparty, setCounterparty] = useState(tx?.counterparty ?? "");
  const [reference, setReference] = useState(tx?.reference ?? "");
  const [note, setNote] = useState(tx?.note ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const cats = useMemo(() => categoriesOf(m, accountId, kind, tx?.category_id), [m, accountId, kind, tx]);
  const num = Number(amount.replace(",", "."));
  const ok = /^\d+([.,]\d{1,2})?$/.test(amount.trim()) && num > 0 && description.trim().length > 0 && /^[A-Za-z]{3}$/.test(currency) && !!date;
  const body = {
    tenant_id: accountId, kind, category_id: categoryId || null, booked_on: date, amount: num, currency: currency.toUpperCase(),
    description: description.trim(), counterparty: counterparty.trim() || null, reference: reference.trim() || null, note: note.trim() || null,
  };
  const save = useMutation({
    mutationFn: () => tx
      ? call(api.PUT("/api/v1/accounts/transactions/{tx_id}", { params: { path: { tx_id: tx.id } }, body }))
      : call(api.POST("/api/v1/accounts/transactions", { body })),
    onSuccess: () => { changed(); onClose(); },
  });
  const del = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/accounts/transactions/{tx_id}", { params: { path: { tx_id: tx!.id } } })),
    onSuccess: () => { changed(); onClose(); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (ok) save.mutate(); };
  const title = tx ? t("accounts.dlg.editTitle") : kind === "income" ? t("accounts.dlg.newIncome") : t("accounts.dlg.newExpense");
  return (
    <Modal title={title} onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-xl bg-slate-100 p-1 text-sm" role="radiogroup">
            {(["expense", "income"] as const).map((k) => (
              <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => { setKind(k); setCategoryId(""); }}
                className={cx("inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium", kind === k ? (k === "expense" ? "bg-white text-rose-700 shadow-sm" : "bg-white text-emerald-700 shadow-sm") : "text-slate-500 hover:text-slate-800")}>
                {k === "expense" ? <ArrowUpRight className="size-4" /> : <ArrowDownLeft className="size-4" />}
                {k === "expense" ? t("accounts.dlg.expense") : t("accounts.dlg.income")}
              </button>
            ))}
          </div>
          <p className="text-xs text-slate-500">{kind === "expense" ? t("accounts.dlg.expenseHint") : t("accounts.dlg.incomeHint")}</p>
        </div>
        {m.accounts.length > 1 && (
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("accounts.dlg.account")}</span>
            <select value={accountId} disabled={!!tx} onChange={(e) => { setAccountId(e.target.value); setCategoryId(""); setCurrency(m.accounts.find((a) => a.id === e.target.value)?.currency ?? currency); }}
              className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15 disabled:bg-slate-50">
              {m.accounts.map((a) => <option key={a.id} value={a.id}>{"  ".repeat(a.depth)}{a.id === m.viewer_id ? t("accounts.yourAccount", { name: a.name }) : a.name}</option>)}
            </select>
            {accountId !== m.viewer_id && <span className="mt-1 block text-xs text-slate-500">{t("accounts.dlg.forBelow")}</span>}
          </label>
        )}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t("accounts.dlg.date")} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          <Field label={t("accounts.dlg.amount")} inputMode="decimal" autoFocus={!tx} value={amount} placeholder="0.00" onChange={(e) => setAmount(e.target.value)} />
          <Field label={t("accounts.dlg.currency")} value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
        </div>
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("accounts.dlg.category")}</span>
          <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}
            className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15">
            <option value="">{t("accounts.uncategorised")}</option>
            {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <Field label={t("accounts.dlg.description")} value={description} maxLength={200} placeholder={kind === "expense" ? t("accounts.dlg.descExpense") : t("accounts.dlg.descIncome")} onChange={(e) => setDescription(e.target.value)} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={kind === "expense" ? t("accounts.dlg.paidTo") : t("accounts.dlg.receivedFrom")} value={counterparty} maxLength={120} onChange={(e) => setCounterparty(e.target.value)} />
          <Field label={t("accounts.dlg.reference")} hint={t("accounts.dlg.referenceHint")} value={reference} maxLength={100} onChange={(e) => setReference(e.target.value)} />
        </div>
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("accounts.dlg.note")}</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000}
            className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15" />
        </label>
        {tx && (tx.created_by || tx.entered_above) && (
          <p className="text-xs text-slate-500">{tx.entered_above ? t("accounts.dlg.bookedAbove", { name: tx.entered_by ?? t("accounts.byAbove") }) : t("accounts.dlg.bookedBy", { name: tx.created_by ?? "" })}</p>
        )}
        {(save.error || del.error) && <Alert>{(save.error ?? del.error)!.message}</Alert>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            {tx && (confirmDelete ? (
              <span className="flex items-center gap-2 text-sm">
                {t("accounts.dlg.sure")}
                <Button type="button" variant="danger" busy={del.isPending} onClick={() => del.mutate()}>{t("accounts.dlg.delete")}</Button>
                <Button type="button" variant="secondary" onClick={() => setConfirmDelete(false)}>{t("common.cancel")}</Button>
              </span>
            ) : (
              <button type="button" onClick={() => setConfirmDelete(true)} className="inline-flex items-center gap-1.5 text-sm font-medium text-rose-600 hover:text-rose-700"><Trash2 className="size-4" />{t("accounts.dlg.delete")}</button>
            ))}
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={!ok} busy={save.isPending}>{tx ? t("accounts.dlg.save") : t("accounts.dlg.book")}</Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

function CategoriesDialog({ m, onClose }: { m: TxMeta; onClose: () => void }) {
  const t = useT();
  const changed = useTxChanged();
  const [kind, setKind] = useState<Kind>("expense");
  const [name, setName] = useState("");
  const add = useMutation({
    mutationFn: () => call(api.POST("/api/v1/accounts/categories", { body: { kind, name: name.trim() } })),
    onSuccess: () => { setName(""); changed(); },
  });
  const list = m.categories.filter((c) => c.kind === kind && (c.shared || c.tenant_id === m.viewer_id));
  return (
    <Modal title={t("accounts.cat.title")} onClose={onClose} wide>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">{m.is_platform ? t("accounts.cat.introPlatform") : t("accounts.cat.introPartner")}</p>
        <Segmented<Kind> value={kind} onChange={setKind} options={[["expense", t("accounts.expenses")], ["income", t("accounts.income")]]} />
        <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
          {list.map((c) => <CategoryRow key={c.id} c={c} />)}
        </ul>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add.mutate(); }}>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={kind === "expense" ? t("accounts.cat.newExpense") : t("accounts.cat.newIncome")}
            className="block flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15" />
          <Button type="submit" disabled={!name.trim()} busy={add.isPending}><Plus className="mr-1 size-4" />{t("accounts.cat.add")}</Button>
        </form>
        {add.error && <Alert>{add.error.message}</Alert>}
      </div>
    </Modal>
  );
}

function CategoryRow({ c }: { c: TxCategory }) {
  const t = useT();
  const changed = useTxChanged();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(c.name);
  const upd = useMutation({
    mutationFn: (body: { name?: string; is_active?: boolean }) => call(api.PUT("/api/v1/accounts/categories/{cat_id}", { params: { path: { cat_id: c.id } }, body })),
    onSuccess: () => { setEditing(false); changed(); },
  });
  const del = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/accounts/categories/{cat_id}", { params: { path: { cat_id: c.id } } })),
    onSuccess: () => changed(),
  });
  const err = upd.error ?? del.error;
  return (
    <li className={cx("px-3 py-2", !c.is_active && "opacity-60")}>
      <div className="flex items-center gap-2">
        {editing ? (
          <form className="flex flex-1 gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) upd.mutate({ name: name.trim() }); }}>
            <input value={name} autoFocus maxLength={80} onChange={(e) => setName(e.target.value)} className="flex-1 rounded-lg border border-slate-300 px-2 py-1 text-sm outline-none focus:border-brand" />
            <Button type="submit" busy={upd.isPending}>{t("accounts.dlg.save")}</Button>
          </form>
        ) : (
          <span className="flex-1 text-sm text-slate-800">{c.name}</span>
        )}
        {c.shared && <Badge tone="blue">{t("accounts.cat.shared")}</Badge>}
        {!c.is_active && <Badge tone="amber">{t("accounts.cat.hidden")}</Badge>}
        <span className="w-20 text-right text-xs text-slate-400">{t("accounts.cat.used", { count: c.used })}</span>
        {c.can_edit && !editing && (
          <span className="flex items-center gap-1">
            <button type="button" title={t("accounts.cat.rename")} aria-label={t("accounts.cat.rename")} onClick={() => setEditing(true)} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><Pencil className="size-3.5" /></button>
            <button type="button" title={c.is_active ? t("accounts.cat.hide") : t("accounts.cat.show")} aria-label={c.is_active ? t("accounts.cat.hide") : t("accounts.cat.show")} onClick={() => upd.mutate({ is_active: !c.is_active })} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">{c.is_active ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}</button>
            {c.used === 0 && <button type="button" title={t("accounts.cat.delete")} aria-label={t("accounts.cat.delete")} onClick={() => del.mutate()} className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"><Trash2 className="size-3.5" /></button>}
          </span>
        )}
      </div>
      {err && <p className="mt-1 text-xs text-rose-600">{err.message}</p>}
    </li>
  );
}
