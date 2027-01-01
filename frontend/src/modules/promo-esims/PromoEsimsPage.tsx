import { useQuery } from "@tanstack/react-query";
import { ArrowRight, CircleAlert, Download, Palette, QrCode, Search } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useCan } from "@/app/access";
import { StatePill, StateLegend, byState, legendOf, stateCard, type CardState } from "@/app/CardState";
import { CountUp } from "@/app/CountUp";
import { useT } from "@/i18n";
import { Alert, Button, EmptyRow, Spinner, cx } from "@/ui";
import { Segmented } from "@/modules/catalogues/CataloguesPage";
import { fmtMoney, fmtNum } from "@/modules/inventory/inventory";
import { PartnerLogo } from "@/modules/network/partners";
import { IssueDialog } from "./IssueDialog";
import { daysLeft, lastDay, usePromoEsimAccounts, usePromoEsimLinks, usePromoEsims, type EsimAccount, type PromoBatch } from "./promoEsims";

/** Promo eSIMs: the partners that give eSIMs to brands. A partner with nobody below it goes
 *  straight to its own. */
export function PromoEsimsPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const q = usePromoEsimAccounts();
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const list = q.data;
  const only = list.length === 1 && list[0]!.own ? list[0]!.id : null;
  const id = params.get("tenant") ?? only;
  const picked = list.find((a) => a.id === id);
  if (id) {
    return (
      <div>
        <PageHeader refresh back={only ? false : { to: "/promo-esims" }} title={only ? t("promoEsims.title") : picked?.name ?? t("promoEsims.title")}
          icon={!only && picked ? <PartnerLogo name={picked.name} url={picked.logo_url} className="size-12 rounded-2xl text-base" /> : undefined}
          subtitle={t("promoEsims.subtitle")} />
        <AccountPromoEsims tenantId={id} />
      </div>
    );
  }
  return (
    <div>
      <PageHeader refresh title={t("promoEsims.title")} subtitle={t("promoEsims.subtitle")} />
      {list.length === 0
        ? <div className="rounded-2xl bg-white px-6 py-12 text-center text-sm text-slate-500 ring-1 ring-slate-200">{t("promoEsims.noAccounts")}</div>
        : <Dashboard list={list} open={(x) => setParams({ tenant: x })} />}
    </div>
  );
}

const accState = (a: EsimAccount): CardState => (a.due ? "part" : a.running ? "live" : "off");

function Dashboard({ list, open }: { list: EsimAccount[]; open: (id: string) => void }) {
  const t = useT();
  const [search, setSearch] = useState("");
  const [pick, setPick] = useState<CardState | null>(null);
  const shown = list.filter((a) => !search || `${a.name} ${a.parent_name ?? ""}`.toLowerCase().includes(search.toLowerCase()));
  const sum = (k: "waiting" | "opened" | "activated" | "expired") => list.reduce((n, a) => n + a.figures[k], 0);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label={t("promoEsims.kpi.out")} value={sum("waiting") + sum("opened")} on={pick === "live"} onClick={() => setPick(pick === "live" ? null : "live")} />
        <Tile label={t("promoEsims.kpi.activated")} value={sum("activated")} />
        <Tile label={t("promoEsims.kpi.due")} value={sum("expired")} warn on={pick === "part"} onClick={() => setPick(pick === "part" ? null : "part")} />
        <Tile label={t("promoEsims.kpi.partners")} value={list.filter((a) => a.issues > 0).length} />
      </div>
      <SearchBox value={search} onChange={setSearch} placeholder={t("catalogues.dash.search")} />
      <StateLegend value={pick} onPick={setPick} items={legendOf(shown, accState, { live: t("promoEsims.acc.live"), part: t("promoEsims.acc.part"), off: t("promoEsims.acc.off") })} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {byState(shown.filter((a) => !pick || accState(a) === pick), accState, (a) => a.own).map((a) => {
          const st = accState(a);
          return (
            <button key={a.id} type="button" data-state={st} onClick={() => open(a.id)} className={cx("group flex flex-col rounded-2xl bg-white text-left ring-1 ring-slate-200/80 transition hover:shadow-md hover:ring-slate-300", stateCard(st))}>
              <span className="flex w-full items-center gap-3 p-3.5">
                <PartnerLogo name={a.name} url={a.logo_url} className="sc-dim size-10 rounded-xl text-sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-slate-900 group-hover:text-brand">{a.own ? t("catalogues.yours", { name: a.name }) : a.name}</span>
                  <span className="block truncate text-xs text-slate-500">{a.issues ? t("promoEsims.acc.line", { out: fmtNum(a.figures.waiting + a.figures.opened), used: fmtNum(a.figures.activated) }) : t("promoEsims.acc.none")}</span>
                </span>
              </span>
              <span className="mt-auto flex w-full items-center justify-between border-t border-slate-100 px-3.5 py-2">
                <StatePill state={st}>{st === "part" ? t("promoEsims.dueCount", { count: a.figures.expired }) : t(`promoEsims.acc.pill.${st}`)}</StatePill>
                <span className="inline-flex items-center gap-1 text-xs font-medium text-brand">{t("promoEsims.acc.view")}<ArrowRight className="size-3.5" /></span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

type Show = "all" | "running" | "due" | "closed";

/** One partner's promotional eSIMs (also the Promo eSIMs tab on its page). */
export function AccountPromoEsims({ tenantId }: { tenantId: string }) {
  const t = useT();
  const nav = useNavigate();
  const links = usePromoEsimLinks();
  const manage = useCan("promo.manage");
  const q = usePromoEsims(tenantId);
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "report" ? "report" : "list";
  const setView = (v: "list" | "report") => setParams((p) => { const n = new URLSearchParams(p); if (v === "report") n.set("view", v); else n.delete("view"); return n; }, { replace: true });
  const [show, setShow] = useState<Show>("all");
  const [search, setSearch] = useState("");
  const [issuing, setIssuing] = useState(false);
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const d = q.data;
  const f = d.totals;
  const canIssue = manage && d.can_issue;
  const due = d.items.filter((b) => b.state === "due");
  const rows = d.items.filter((b) => (show === "all" || b.state === show) && (!search || `${b.number} ${b.name} ${b.brand_name} ${b.plan_name}`.toLowerCase().includes(search.toLowerCase())));
  const issueBtn = canIssue && <Button disabled={!d.free} title={d.free ? undefined : t("promoEsims.noFree")} onClick={() => setIssuing(true)}><QrCode className="size-4" />{t("promoEsims.issue.button")}</Button>;
  const toggle = (s: Show) => { setView("list"); setShow(show === s ? "all" : s); };
  return (
    <div className="space-y-5" data-tour="promo-esims">
      {due.length > 0 && (
        <div role="alert" className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <p className="flex items-center gap-2 font-semibold"><CircleAlert className="size-4 shrink-0" />{t("promoEsims.due.title", { count: f.expired })}</p>
          <ul className="mt-1.5 flex flex-wrap gap-2">
            {due.map((b) => <li key={b.id}><Link to={links.issue(tenantId, b.id)} className="inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 text-xs font-medium ring-1 ring-amber-200 hover:ring-amber-400">
              {b.brand_name} · {t("promoEsims.esims", { count: b.figures.expired })}<ArrowRight className="size-3" /></Link></li>)}
          </ul>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Tile label={t("promoEsims.kpi.free")} value={d.free} sub={t("promoEsims.kpi.freeSub")} />
        <Tile label={t("promoEsims.kpi.out")} value={f.waiting + f.opened} sub={t("promoEsims.kpi.openedSub", { count: f.opened })} on={show === "running"} onClick={() => toggle("running")} />
        <Tile label={t("promoEsims.kpi.activated")} value={f.activated} sub={f.issued ? t("promoEsims.kpi.ofIssued", { pct: Math.round((100 * f.activated) / f.issued) }) : undefined} />
        <Tile label={t("promoEsims.kpi.due")} value={f.expired} warn on={show === "due"} onClick={() => toggle("due")} />
        <Tile label={t("promoEsims.kpi.cost")} text={fmtMoney(Number(f.cost), d.currency ?? "USD")} sub={t("promoEsims.kpi.noRevenue")} onClick={() => setView(view === "report" ? "list" : "report")} on={view === "report"} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Segmented value={view} onChange={setView} options={[["list", t("promoEsims.view.list")], ["report", t("promoEsims.view.report")]]} />
        {view === "list" && <>
          <SearchBox value={search} onChange={setSearch} placeholder={t("promoEsims.search")} />
          <Segmented size="sm" value={show} onChange={setShow} options={(["all", "running", "due", "closed"] as const).map((x) => [x, t(`promoEsims.show.${x}`)])} />
        </>}
        <span className="ml-auto flex flex-wrap items-center gap-2"><Button variant="secondary" onClick={() => nav(links.vouchers(tenantId))}><Palette className="size-4" />{t("promoEsims.studio.designsLink")}</Button>{issueBtn}</span>
      </div>
      {view === "report" ? <Report tenantId={tenantId} /> : d.items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white/60 px-6 py-14 text-center">
          <QrCode className="mx-auto size-8 text-slate-300" />
          <p className="mt-3 text-sm font-medium text-slate-700">{t("promoEsims.empty.title")}</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">{t(d.free ? "promoEsims.empty.body" : "promoEsims.noFree")}</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl bg-white ring-1 ring-slate-200/80">
          <table className="w-full min-w-[56rem] text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-slate-500"><tr>
              <th className="px-4 py-2.5">{t("promoEsims.col.brand")}</th><th className="px-3 py-2.5">{t("promoEsims.col.plan")}</th>
              <th className="w-[26%] px-3 py-2.5">{t("promoEsims.col.progress")}</th><th className="px-3 py-2.5">{t("promoEsims.col.until")}</th>
              <th className="px-3 py-2.5 text-right">{t("promoEsims.col.cost")}</th><th className="px-4 py-2.5">{t("promoEsims.col.state")}</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.length === 0 && <EmptyRow cols={6}>{t("catalogues.noMatch")}</EmptyRow>}
              {rows.map((b) => (
                <tr key={b.id} className="cursor-pointer hover:bg-slate-50" onClick={() => nav(links.issue(tenantId, b.id))}>
                  <td className="px-4 py-3"><Link to={links.issue(tenantId, b.id)} onClick={(e) => e.stopPropagation()} className="font-medium text-slate-900 hover:underline">{b.brand_name}</Link>
                    <span className="block text-xs text-slate-500">{b.name !== b.brand_name && `${b.name} · `}<span className="font-mono">{b.number}</span></span></td>
                  <td className="px-3 py-3 text-slate-700">{b.plan_name}</td>
                  <td className="px-3 py-3"><Progress b={b} /></td>
                  <td className="whitespace-nowrap px-3 py-3 text-slate-700">{lastDay(b.expires_at)}{b.state === "running" && <span className="block text-xs text-slate-500">{t("promoEsims.left", { count: daysLeft(b.expires_at) })}</span>}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-slate-900">{fmtMoney(Number(b.figures.cost), b.currency)}</td>
                  <td className="px-4 py-3"><BatchState b={b} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {issuing && <IssueDialog tenantId={tenantId} onClose={() => setIssuing(false)} onIssued={(b) => nav(links.issue(tenantId, b.id))} />}
    </div>
  );
}

export function BatchState({ b }: { b: PromoBatch }) {
  const t = useT();
  return <StatePill state={b.state === "running" ? "live" : b.state === "due" ? "part" : "off"}>{t(`promoEsims.show.${b.state}`)}</StatePill>;
}

/** Of all eSIMs of an issue: activated, seen, waiting, to take back, taken back. */
export function Progress({ b }: { b: PromoBatch }) {
  const t = useT();
  const f = b.figures;
  const parts = [["activated", f.activated, "bg-emerald-500"], ["opened", f.opened, "bg-indigo-400"], ["expired", f.expired, "bg-amber-400"], ["issued", f.waiting, "bg-sky-300"], ["returned", f.returned, "bg-slate-300"]] as const;
  const title = parts.filter((x) => x[1]).map(([k, n]) => `${t(`promoEsims.state.${k}`)}: ${fmtNum(n)}`).join(" · ");
  return (
    <div title={title} aria-label={title}>
      <div className="flex h-1.5 overflow-hidden rounded-full bg-slate-100">{parts.map(([k, n, c]) => n > 0 && <span key={k} className={c} style={{ width: `${(100 * n) / Math.max(1, f.issued)}%` }} />)}</div>
      <p className="mt-1 text-xs text-slate-500">{t("promoEsims.used", { used: fmtNum(f.activated), total: fmtNum(f.issued) })}</p>
    </div>
  );
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

function Report({ tenantId }: { tenantId: string }) {
  const t = useT();
  const [by, setBy] = useState<"brand" | "issue" | "plan" | "month">("brand");
  const [start, setStart] = useState(iso(new Date(Date.now() - 89 * 86_400_000)));
  const [end, setEnd] = useState(iso(new Date()));
  const q = useQuery({
    queryKey: ["promo-esims", tenantId, "report", by, start, end], enabled: !!start && !!end, placeholderData: (p) => p,
    queryFn: () => call(api.GET("/api/v1/promo-esims/{tenant_id}/report", { params: { path: { tenant_id: tenantId }, query: { by, start, end } } })),
  });
  const date = "rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30";
  const th = "px-3 py-2.5 text-right";
  const td = "px-3 py-2.5 text-right tabular-nums";
  return (
    <section className="rounded-2xl bg-white ring-1 ring-slate-200/80">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3">
        <Segmented size="sm" value={by} onChange={setBy} options={(["brand", "issue", "plan", "month"] as const).map((x) => [x, t(`promoEsims.report.by.${x}`)])} />
        <input type="date" aria-label={t("promoEsims.report.from")} value={start} max={end} onChange={(e) => setStart(e.target.value)} className={date} />
        <span className="text-slate-400">–</span>
        <input type="date" aria-label={t("promoEsims.report.to")} value={end} min={start} onChange={(e) => setEnd(e.target.value)} className={date} />
        <a className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-slate-700 ring-1 ring-slate-200 hover:ring-slate-300"
          href={`/api/v1/promo-esims/${tenantId}/report?${new URLSearchParams({ by, start, end, format: "csv" })}`}><Download className="size-4" />CSV</a>
      </div>
      {q.isPending ? <div className="p-4"><Spinner /></div> : q.error ? <div className="p-4"><Alert>{q.error.message}</Alert></div> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[56rem] text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-slate-500"><tr>
              <th className="px-4 py-2.5">{t(`promoEsims.report.by.${by}`)}</th>
              {(["issued", "activated", "returned", "planCost", "fees", "cost", "revenue", "net", "retail"] as const).map((k) => <th key={k} className={th}>{t(`promoEsims.report.${k}`)}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {q.data.rows.length === 0 && <EmptyRow cols={10}>{t("promoEsims.report.none")}</EmptyRow>}
              {[...q.data.rows.map((r) => ({ r, total: false })), ...(q.data.rows.length ? q.data.totals.map((r) => ({ r, total: true })) : [])].map(({ r, total }) => {
                const m = (v: string | number) => fmtMoney(Number(v), r.currency);
                return (
                  <tr key={`${total}${r.key}${r.currency}`} className={cx(total && "bg-slate-50 font-semibold")}>
                    <td className="px-4 py-2.5 text-slate-900">{total ? t("reports.total") : r.label}</td>
                    <td className={td}>{fmtNum(r.issued)}</td><td className={td}>{fmtNum(r.activated)}</td><td className={td}>{fmtNum(r.returned)}</td>
                    <td className={td}>{m(r.plan_cost)}</td><td className={td}>{m(r.fees)}</td><td className={cx(td, "font-semibold text-slate-900")}>{m(r.cost)}</td>
                    <td className={cx(td, "text-slate-400")}>{m(r.revenue)}</td>
                    <td className={cx(td, Number(r.cost) > 0 && "text-rose-600")}>{m(-Number(r.cost))}</td><td className={cx(td, "text-slate-500")}>{m(r.retail)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="border-t border-slate-100 px-4 py-2.5 text-xs text-slate-500">{t("promoEsims.report.hint")}</p>
    </section>
  );
}

export function Tile({ label, value, text, sub, warn, on, onClick, dot }: { label: string; value?: number; text?: string; sub?: string; warn?: boolean; on?: boolean; onClick?: () => void; dot?: string }) {
  const body = <>
    <span className="flex items-center gap-1.5 text-xs text-slate-500">{dot && <span className={cx("size-2 rounded-full", dot)} />}{label}</span>
    <span className={cx("mt-1 block text-2xl font-semibold tabular-nums", warn && value ? "text-amber-700" : "text-slate-900")}>{text ?? <CountUp value={value ?? 0} format={fmtNum} />}</span>
    {sub && <span className="block text-xs text-slate-500">{sub}</span>}
  </>;
  const cls = cx("rounded-2xl bg-white px-4 py-3 text-left", on ? "ring-2 ring-brand" : warn && value ? "ring-1 ring-amber-300" : "ring-1 ring-slate-200/80");
  return onClick ? <button type="button" aria-pressed={!!on} onClick={onClick} className={cx(cls, "transition hover:shadow-sm", !on && "hover:ring-slate-300")}>{body}</button> : <div className={cls}>{body}</div>;
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <label className="relative block min-w-[220px] flex-1">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder}
        className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
    </label>
  );
}
