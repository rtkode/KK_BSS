import { CountUp } from "@/app/CountUp";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, BarChart3, Building2, CalendarClock, FilePen, Layers, Network, Search, Table2, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Button, Spinner, cx } from "@/ui";
import { StatusBadge } from "./suppliers";
import { DownloadMenu, fmtDay, fmtRate, rateKeys, templateUrl } from "./rates";
import { RateMaster } from "./RateMaster";
import { PartnerCards } from "./PartnerCards";
import { useMe } from "@/app/queries";
import { Segments } from "@/modules/mvno/mvno";
import { MvnoMaster, SupplierMvnoStrip, supplierMvnoPath, useSupplierMvno, type SupplierMvno } from "./MvnoRates";

type Item = Schemas["OverviewItem"];
const GROUPS = ["partners", "master", "suppliers", "s2p"] as const;

/**
 * Rate cards. The master (first tab): every country with every supplier's rates in it. Then
 * at a glance: one tile per supplier (S2P profiles in a group of their own, never
 * mixed in), with what's in force, how much of the coverage is priced and what's coming. A tile
 * opens that supplier's full rate card. A supplier in the MVNO market shows its MVNO rate card
 * (monthly packages with a number) on the same tile, and the master has an MVNO side.
 */
export function RateCardsPage() {
  const t = useT();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const me = useMe().data;
  const withPartners = !!me?.permissions.includes("tenants.view");
  const groups = GROUPS.filter((g) => g !== "partners" || withPartners);
  // Partners first: the cards they hold, active ones on top.
  const group = groups.find((g) => g === params.get("group")) ?? groups[0]!;
  const gapsOnly = params.get("gaps") === "1";
  const setGaps = (on: boolean) => setParams((p) => { const n = new URLSearchParams(p); if (on) n.set("gaps", "1"); else n.delete("gaps"); return n; }, { replace: true });
  const [q, setQ] = useState("");
  const data = useQuery({ queryKey: [...rateKeys.all, "overview"], queryFn: () => call(api.GET("/api/v1/suppliers/rates/overview")) });

  const mvno = useSupplierMvno();
  const market = mvno.by.size > 0 && params.get("market") === "mvno" ? "mvno" : "travel";

  const all = data.data ?? [];
  // A supplier of MVNO plans alone is priced by its packages, not by rates per MB.
  const mvnoOnly = (x: Item) => x.supply_types.every((s) => s === "local") && !x.current && !x.drafts && !x.next_change && mvno.by.has(x.id);
  const priced = (x: Item) => !!x.current || !!mvno.by.get(x.id)?.packages.length;
  const gapsOf = (x: Item) => (mvnoOnly(x) ? 0 : x.served_no_rate);
  const inGroup = (x: Item) => (group === "s2p") === (x.kind === "s2p_profile");
  const list = useMemo(() => {
    const n = q.trim().toLowerCase();
    return all.filter(inGroup).filter((x) => !gapsOnly || gapsOf(x) > 0).filter((x) => !n || `${x.name} ${x.code} ${x.parent_name ?? ""}`.toLowerCase().includes(n))
      .sort((a, b) => Number(!priced(a)) - Number(!priced(b)) || a.name.localeCompare(b.name));
  }, [all, group, q, gapsOnly, mvno.by]); // eslint-disable-line react-hooks/exhaustive-deps
  const mine = all.filter(inGroup);
  const s2pCount = all.filter((x) => x.kind === "s2p_profile").length;

  const gapTotal = mine.reduce((a, x) => a + gapsOf(x), 0);
  const kpis: { label: string; value: string; sub: string; icon: typeof BarChart3; tone: string; gaps?: boolean }[] = [
    { label: t("suppliers.rateCards.kpi.withRates"), value: `${mine.filter(priced).length}`, sub: t("suppliers.rateCards.kpi.of", { count: mine.length }), icon: BarChart3, tone: "bg-sky-50 text-sky-700" },
    { label: t("suppliers.rateCards.kpi.priced"), value: `${mine.reduce((a, x) => a + x.countries, 0)}`, sub: t("suppliers.rateCards.kpi.pricedSub", { count: mine.reduce((a, x) => a + x.network_lines, 0) }), icon: Network, tone: "bg-emerald-50 text-emerald-700" },
    { label: t("suppliers.rateCards.kpi.scheduled"), value: `${mine.filter((x) => x.next_change).length}`, sub: t("suppliers.rateCards.kpi.drafts", { count: mine.reduce((a, x) => a + x.drafts, 0) }), icon: CalendarClock, tone: "bg-violet-50 text-violet-700" },
    { label: t("suppliers.rateCards.kpi.gaps"), value: `${gapTotal}`, sub: t("suppliers.rateCards.kpi.gapsSub"), icon: TriangleAlert, tone: "bg-amber-50 text-amber-700", gaps: gapTotal > 0 },
  ];

  return (
    <>
      <PageHeader refresh title={t("suppliers.rateCards.title")} subtitle={t("suppliers.rateCards.subtitle")}
        actions={(
          <>
            <DownloadMenu href={templateUrl} label={t("suppliers.rates.templateButton")} />
            {group !== "s2p" && group !== "partners" && <Button variant="secondary" onClick={() => nav("/suppliers/rates/compare")}><BarChart3 className="h-4 w-4" /> {t("suppliers.rateCards.compare")}</Button>}
          </>
        )} />

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div data-tour="ratecards-tabs" className="flex max-w-full overflow-x-auto rounded-xl bg-slate-100 p-1" role="tablist">
          {groups.map((g) => (
            <button key={g} type="button" role="tab" aria-selected={group === g} onClick={() => setParams(g === groups[0] ? {} : { group: g }, { replace: true })}
              className={cx("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-4 py-1.5 text-sm font-medium transition", group === g ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900")}>
              {g === "s2p" && <Layers className="h-4 w-4 text-violet-600" />}
              {g === "master" && <Table2 className="h-4 w-4 text-brand-ink" />}
              {g === "partners" && <Building2 className="h-4 w-4 text-indigo-600" />}
              {t(`suppliers.rateCards.group.${g}`)}
              {(g === "suppliers" || g === "s2p") && <span className="tabular-nums text-slate-400">{g === "s2p" ? s2pCount : all.length - s2pCount}</span>}
            </button>
          ))}
        </div>
        {(group === "suppliers" || group === "s2p") && <label className="relative ml-auto w-full max-w-xs">
          <span className="sr-only">{t("suppliers.rateCards.search")}</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("suppliers.rateCards.search")}
            className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
        </label>}
      </div>

      {group === "master" && mvno.by.size > 0 && (
        <div className="mb-4"><Segments value={market} label={t("supply.label")} options={[{ value: "travel", label: t("supply.types.travel") }, { value: "mvno", label: t("suppliers.rateCards.mvno.title") }]}
          onChange={(v) => setParams((p) => { const n = new URLSearchParams(p); if (v === "mvno") n.set("market", v); else n.delete("market"); return n; }, { replace: true })} /></div>
      )}
      {group === "master" && (market === "mvno" ? <MvnoMaster /> : <RateMaster />)}
      {group === "partners" && <PartnerCards />}
      {(group === "suppliers" || group === "s2p") && (data.isPending || mvno.isPending) && <Spinner />}
      {(group === "suppliers" || group === "s2p") && data.error && <Alert>{data.error.message}</Alert>}
      {group === "suppliers" && mvno.error && <Alert>{mvno.error.message}</Alert>}
      {(group === "suppliers" || group === "s2p") && data.data && !mvno.isPending && (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {kpis.map((k) => {
              const Box = k.gaps ? "button" : "div";
              return (
              <Box key={k.label} {...(k.gaps ? { type: "button" as const, "aria-pressed": gapsOnly, title: gapsOnly ? undefined : t("suppliers.rateCards.kpiFilter"), onClick: () => setGaps(!gapsOnly) } : {})}
                className={cx("flex items-center gap-3 rounded-2xl border bg-white px-4 py-3 text-left", k.gaps ? "transition hover:border-amber-400 hover:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/40" : "",
                  k.gaps && gapsOnly ? "border-amber-300 bg-amber-50 ring-2 ring-amber-300" : "border-slate-200")}>
                <span className={cx("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl", k.tone)}><k.icon className="h-5 w-5" /></span>
                <span className="min-w-0">
                  <span className="block text-2xl font-semibold tabular-nums text-slate-900">{k.value}</span>
                  <span className="block truncate text-xs font-medium uppercase tracking-wide text-slate-500">{k.label}</span>
                  <span className="block truncate text-xs text-slate-500">{k.sub}</span>
                </span>
              </Box>
              );
            })}
          </div>
          {gapsOnly && (
            <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <span>{t("suppliers.rateCards.gapsOnly")}</span>
              <button type="button" onClick={() => setGaps(false)} className="ml-auto font-medium text-brand-ink hover:underline">{t("suppliers.rateCards.showAll")}</button>
            </div>
          )}

          {list.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 py-14 text-center text-sm text-slate-500">
              {mine.length ? t("suppliers.rateCards.noMatch") : t(`suppliers.rateCards.empty.${group === "s2p" ? "s2p" : "suppliers"}`)}
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {list.map((x) => <Tile key={x.id} item={x} mvno={mvno.by.get(x.id)} mvnoOnly={mvnoOnly(x)} onOpen={() => nav(mvnoOnly(x) ? supplierMvnoPath(x.id) : `/suppliers/${x.id}/rates`)} />)}
            </div>
          )}
        </>
      )}
    </>
  );
}

function Tile({ item: x, mvno, mvnoOnly, onOpen }: { item: Item; mvno?: SupplierMvno; mvnoOnly: boolean; onOpen: () => void }) {
  const t = useT();
  const ccy = x.currencies[0] ?? x.current?.currency ?? "USD";
  const served = Math.max(x.served, x.countries);
  const pct = served ? Math.round((100 * Math.min(x.countries, served - x.served_no_rate)) / served) : 0;
  const range = (r: string) => {
    const v = x.ranges[r];
    if (!v || v.low == null) return "—";
    return v.low === v.high ? fmtRate(v.low, ccy) : `${fmtRate(v.low, ccy)} – ${fmtRate(v.high, ccy)}`;
  };
  const s2p = x.kind === "s2p_profile";
  return (
    <div className="flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white transition hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-md">
    <button type="button" onClick={onOpen}
      className="group flex flex-1 flex-col p-4 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/40">
      <div className="flex items-start gap-3">
        <span className={cx("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl font-mono text-[0.62rem] font-semibold",
          s2p ? "bg-violet-100 text-violet-700" : "bg-slate-900 text-white")}>{s2p ? <Layers className="h-5 w-5" /> : x.code.slice(0, 4)}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold text-slate-900">{s2p ? x.name.replace(`${x.parent_name} · `, "") : x.name}</span>
          <span className="block truncate text-xs text-slate-500">{s2p ? x.parent_name : x.code}</span>
        </span>
        <StatusBadge status={x.status} />
      </div>

      {x.current ? (
        <>
          <div className="mt-4 flex items-end justify-between gap-3">
            <div>
              <div className="font-display text-[3.2rem] tabular-nums leading-none text-slate-900"><CountUp value={x.countries} /></div>
              <div className="mt-1 text-xs text-slate-500">{t("suppliers.rateCards.countries", { count: x.countries })}{x.network_lines > 0 && ` · ${t("suppliers.rateCards.networks", { count: x.network_lines })}`}</div>
            </div>
            <div className="text-right">
              <div className="inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-600/20">v{x.current.version}</div>
              <div className="mt-1 text-xs text-slate-500">{t("suppliers.rateCards.since", { date: fmtDay(x.current.effective_from) })}</div>
            </div>
          </div>
          {served > 0 && (
            <div className="mt-3">
              <div className="h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} /></div>
              <div className="mt-1 flex justify-between text-[0.7rem] text-slate-500">
                <span>{t("suppliers.rateCards.coverage", { pct })}</span>
                {x.served_no_rate > 0 && <span className="font-medium text-amber-700">{t("suppliers.rateCards.gaps", { count: x.served_no_rate })}</span>}
              </div>
            </div>
          )}
          <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl bg-slate-50 px-3 py-2 text-xs">
            {(["data_per_mb", "sms", "voice_mo", "voice_mt"] as const).map((r) => (
              <div key={r} className="min-w-0">
                <dt className="text-slate-500">{t(`suppliers.rates.field.${r}`)}</dt>
                <dd className="truncate font-medium tabular-nums text-slate-800">{range(r)}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : mvnoOnly ? (
        <div className="mt-4">
          <div className="font-display text-[3.2rem] tabular-nums leading-none text-slate-900"><CountUp value={mvno?.packages.length ?? 0} /></div>
          <div className="mt-1 text-xs text-slate-500">{t("suppliers.rateCards.mvno.onSale", { count: mvno?.packages.length ?? 0 })}</div>
        </div>
      ) : (
        <div className="mt-4 rounded-xl border border-dashed border-slate-300 px-3 py-5 text-center text-sm text-slate-500">{t("suppliers.rateCards.noCard")}</div>
      )}

      {!mvnoOnly && <div className="mt-auto pt-3"><div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3 text-xs">
        {x.next_change ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 font-medium text-violet-700"><CalendarClock className="h-3 w-3" /> {t("suppliers.rateCards.next", { version: x.next_change.version, date: fmtDay(x.next_change.effective_from) })}</span>
        ) : <span className="text-slate-400">{t("suppliers.rateCards.noNext")}</span>}
        {x.drafts > 0 && <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-700"><FilePen className="h-3 w-3" /> {t("suppliers.rateCards.draftsN", { count: x.drafts })}</span>}
        <span className="ml-auto inline-flex items-center gap-1 font-medium text-brand-ink opacity-70 transition group-hover:opacity-100">{t("suppliers.rateCards.open")} <ArrowRight className="h-3.5 w-3.5" /></span>
      </div></div>}
    </button>
    {mvno && <SupplierMvnoStrip id={x.id} name={x.name} m={mvno} />}
    </div>
  );
}
