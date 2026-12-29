import { Signature } from "@/app/Signature";
import { OwnWallet } from "@/modules/wallets/WalletBand";
import { CountText } from "@/app/CountUp";
import { EsimAlarms } from "@/modules/dashboard/EsimAlarms";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownRight, ArrowRight, ArrowUpRight, Coins, LayoutDashboard, Palette, Receipt, Search, ShoppingBag, TrendingUp, Wallet, X, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Link } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { useI18n, useT } from "@/i18n";
import { cx } from "@/ui";
import { delta, fmtMoney } from "@/modules/reports/reports";
import { useMe } from "../queries";
import { DASHBOARD_IN_SIMPLE, type Hue } from "../simple/simple";
import { cockpitLink, useCockpitModules, type CockpitModule } from "./cockpit";

type Sales = NonNullable<Schemas["CommerceOut"]["sales"]>;
const hueStyle = (hue: string) => ({ "--hue": `var(--hue-${hue})` }) as CSSProperties;

/** How many rows of `rowPx` fit in an element right now (it follows the window's size). */
function useFit(ref: RefObject<HTMLElement | null>, rowPx: number) {
  const [n, setN] = useState(99);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setN(el.clientHeight > 0 ? Math.max(1, Math.floor(el.clientHeight / rowPx)) : 99);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, rowPx]);
  return n;
}

/** The size of an element, followed as the window changes. */
function useSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

function greetingKey(h: number) {
  return h < 12 ? "simple.morning" : h < 18 ? "simple.afternoon" : "simple.evening";
}

/**
 * The cockpit's home page: one screen, no scrolling. A greeting with search, the sales numbers
 * of the last 30 days, then every module the person can open with its pages listed, so any page
 * is one click away, and recent sales with account shortcuts on the right.
 */
export function CockpitHome() {
  const t = useT();
  const { lang } = useI18n();
  const { data: me } = useMe();
  const { modules, account } = useCockpitModules();
  const [q, setQ] = useState("");
  const commerce = useQuery({ queryKey: ["dashboard", "commerce"], queryFn: () => call(api.GET("/api/v1/dashboard/commerce")), refetchInterval: 120_000 });
  const sales = commerce.data?.sales ?? null;
  const now = new Date();
  const first = (me?.full_name ?? "").trim().split(/\s+/)[0] ?? "";
  const pages = modules.reduce((n, m) => n + m.items.length, 0);

  return (
    <div data-cockpit-home className="cockpit-home flex flex-col gap-4 lg:h-[calc(100cqh-2.5rem)]">
      <header className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="min-w-0">
          <p className="cockpit-date">{now.toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long" })}</p>
          <h1 className="font-display mt-1.5 truncate text-[1.6rem] leading-tight text-slate-900 xl:text-[1.85rem]"><Signature>{t(greetingKey(now.getHours()), { name: first })}</Signature></h1>
        </div>
        <label className="cockpit-find order-last w-full sm:order-none sm:ml-auto sm:w-auto sm:min-w-[18rem] sm:flex-1 lg:max-w-md">
          <Search className="h-[18px] w-[18px] shrink-0 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("cockpit.findPlaceholder")} aria-label={t("cockpit.find")}
            className="min-w-0 flex-1 bg-transparent text-[0.95rem] text-slate-900 outline-none placeholder:text-slate-400" />
          {q && <button type="button" onClick={() => setQ("")} aria-label={t("simple.clear")} className="rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="h-4 w-4" /></button>}
        </label>
        <Link to={DASHBOARD_IN_SIMPLE} className="cockpit-ghost"><LayoutDashboard className="h-4 w-4" />{t("cockpit.fullDashboard")}</Link>
      </header>

      {me?.permissions.includes("customers.view") && <EsimAlarms onlyWhenOpen className="shrink-0" />}
      <OwnWallet className="shrink-0" />
      {sales && <Numbers s={sales} />}

      <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,1fr)_19rem] 2xl:grid-cols-[minmax(0,1fr)_22rem]">
        <section className="cockpit-card flex min-h-0 flex-col" aria-labelledby="cockpit-modules">
          <div className="flex items-baseline gap-2 px-4 pb-2 pt-3.5">
            <h2 id="cockpit-modules" className="text-sm font-semibold text-slate-800">{q.trim() ? t("cockpit.found") : t("cockpit.everything")}</h2>
            <span className="text-xs text-slate-400">{t("cockpit.counts", { modules: modules.length, pages })}</span>
          </div>
          <div className="min-h-0 flex-1 px-3 pb-3">
            {q.trim() ? <Found q={q.trim()} modules={modules} /> : <ModuleMap modules={modules} />}
          </div>
        </section>
        <aside className="grid min-h-0 gap-4 lg:grid-rows-[minmax(0,1fr)_auto]">
          {sales ? <RecentSales s={sales} /> : <StartHere modules={modules} />}
          <section className="cockpit-card p-4" aria-labelledby="cockpit-account">
            <h2 id="cockpit-account" className="mb-3 text-sm font-semibold text-slate-800">{t("simple.accountAndSettings")}</h2>
            <div className="flex flex-wrap gap-2">
              {account.flatMap((g) => g.items.slice(0, 1).map((i) => (
                <Link key={i.id} to={i.to} className="cockpit-chip"><g.icon className="h-4 w-4 text-slate-500" />{g.items.length > 1 ? g.label : i.label}</Link>
              )))}
              {!me?.hidden_screens?.includes("/me/appearance") && <Link to="/me/appearance" className="cockpit-chip"><Palette className="h-4 w-4 text-slate-500" />{t("layout.myAppearance")}</Link>}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

/* ───────────── Numbers ───────────── */

function Numbers({ s }: { s: Sales }) {
  const t = useT();
  const { lang } = useI18n();
  const money = (v: number | null | undefined) => fmtMoney(v, s.currency, lang);
  return (
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <Num icon={Wallet} hue="blue" to="/reports" label={s.is_platform ? t("dashboard.sales.billed") : t("dashboard.sales.yourSales")} value={money(s.revenue)}
        change={delta(s.revenue, s.prev_revenue)} spark={s.series.map((d) => d.revenue ?? 0)} />
      <Num icon={TrendingUp} hue="emerald" to="/reports?tab=pnl" label={t("reports.k.profit")} value={money(s.profit)}
        change={delta(s.profit, s.prev_profit)} spark={s.series.map((d) => d.profit ?? 0)} />
      <Num icon={Receipt} hue="orange" to="/reports?tab=sales" label={t("dashboard.sales.orders")} value={String(s.orders)}
        change={delta(s.orders, s.prev_orders)} spark={s.series.map((d) => d.orders)} />
      <Num icon={Coins} hue="violet" to="/reports?tab=sales" label={t("cockpit.today")} value={money(s.today_revenue)}
        note={t("cockpit.todayOrders", { count: s.today_orders })} />
    </div>
  );
}

function Num({ icon: Icon, hue, to, label, value, change, spark, note }: {
  icon: LucideIcon; hue: Hue; to: string; label: string; value: string; change?: number | null; spark?: number[]; note?: string;
}) {
  const t = useT();
  const up = change != null && change >= 0;
  return (
    <Link to={to} data-cockpit-num className="cockpit-num group" style={hueStyle(hue)}>
      <span className="cockpit-badge h-10 w-10 shrink-0 rounded-xl"><Icon className="h-5 w-5" /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-medium text-slate-500">{label}<span className="text-slate-400"> · {t("cockpit.days30")}</span></span>
        <span className="font-display block truncate text-[1.35rem] leading-tight tabular-nums text-slate-900"><CountText text={value} /></span>
        {change != null ? (
          <span className={cx("inline-flex items-center text-xs font-semibold tabular-nums", up ? "text-emerald-600" : "text-rose-600")}>
            {up ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}{Math.abs(change).toFixed(0)} %
          </span>
        ) : note ? <span className="block truncate text-xs text-slate-500">{note}</span> : null}
      </span>
      {spark && spark.length > 1 && <Spark points={spark} />}
    </Link>
  );
}

function Spark({ points }: { points: number[] }) {
  const max = Math.max(...points, 1);
  const min = Math.min(...points, 0);
  const W = 84, H = 34;
  const xy = points.map((v, i) => `${((i / (points.length - 1)) * W).toFixed(1)},${(H - 2 - ((v - min) / (max - min || 1)) * (H - 4)).toFixed(1)}`);
  return (
    <svg aria-hidden viewBox={`0 0 ${W} ${H}`} className="cockpit-spark hidden h-9 w-[5.25rem] shrink-0 sm:block">
      <polyline points={`0,${H} ${xy.join(" ")} ${W},${H}`} className="cockpit-spark-fill" />
      <polyline points={xy.join(" ")} className="cockpit-spark-line" />
    </svg>
  );
}

/* ───────────── Every module with its pages ───────────── */

/** Columns that keep every module card readable and the whole set inside the panel. */
function columnsFor(n: number, w: number, h: number) {
  if (!w) return Math.min(n, 4);
  const maxCols = Math.max(1, Math.floor(w / 196));
  const maxRows = Math.max(1, Math.floor(h / 128));
  const wanted = n <= 4 ? n : n <= 6 ? 3 : n <= 12 ? 4 : 5;
  // The fewest empty cells in the last row, then the count closest to what reads best.
  let best = Math.min(maxCols, wanted), score = Infinity;
  for (let c = 1; c <= Math.min(maxCols, n); c += 1) {
    const rows = Math.ceil(n / c);
    const s = (rows > maxRows ? 100 : 0) + (rows * c - n) * 2 + Math.abs(c - wanted);
    if (s < score) { best = c; score = s; }
  }
  return best;
}

function ModuleMap({ modules }: { modules: CockpitModule[] }) {
  const box = useRef<HTMLDivElement>(null);
  const { w, h } = useSize(box);
  const [more, setMore] = useState<string | null>(null);
  const wide = typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches;
  const cols = columnsFor(modules.length, w, h);
  const rows = Math.ceil(modules.length / cols);
  const opened = modules.find((m) => m.id === more);
  useEffect(() => {
    if (!more) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMore(null); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [more]);
  return (
    <div ref={box} className="relative h-full">
      <ul role="list" data-cockpit-map className="cockpit-map grid h-full gap-2.5"
        style={wide ? { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` } : undefined}>
        {modules.map((m, n) => <li key={m.id} className="min-h-0" style={{ "--i": n } as CSSProperties}><ModuleCard m={m} onMore={() => setMore(m.id)} /></li>)}
      </ul>
      {opened && <AllPages m={opened} onClose={() => setMore(null)} />}
    </div>
  );
}

const ROW = 28;

function ModuleCard({ m, onMore }: { m: CockpitModule; onMore: () => void }) {
  const t = useT();
  const list = useRef<HTMLUListElement>(null);
  const fit = useFit(list, ROW);
  const over = m.items.length > fit;
  const shown = over ? m.items.slice(0, Math.max(0, fit - 1)) : m.items;
  return (
    <div data-cockpit-module={m.id} className="cockpit-mod" style={hueStyle(m.hue)}>
      <div className="flex items-center gap-2.5">
        {m.to ? (
          <Link to={cockpitLink(m.to)} className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="cockpit-badge h-9 w-9 shrink-0 rounded-[0.8rem]"><m.icon className="h-[18px] w-[18px]" /></span>
            <span className="truncate font-semibold text-slate-900">{m.label}</span>
          </Link>
        ) : (
          <>
            <span className="cockpit-badge h-9 w-9 shrink-0 rounded-[0.8rem]"><m.icon className="h-[18px] w-[18px]" /></span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold leading-tight text-slate-900">{m.label}</span>
              <span className="block text-[0.7rem] text-slate-400">{t("cockpit.pages", { count: m.items.length })}</span>
            </span>
          </>
        )}
      </div>
      {m.to ? (
        <div className="mt-2 flex min-h-0 flex-1 flex-col">
          {m.items[0]?.hint && <p className="line-clamp-2 text-xs leading-snug text-slate-500">{m.items[0].hint}</p>}
          <Link to={cockpitLink(m.to)} className="cockpit-open mt-auto">{t("simple.open")}<ArrowRight className="h-3.5 w-3.5" /></Link>
        </div>
      ) : (
        <ul ref={list} className="mt-1.5 min-h-0 flex-1 overflow-hidden">
          {shown.map((i) => (
            <li key={i.to}>
              <Link to={cockpitLink(i.to)} title={i.hint || undefined} className="cockpit-page-link"><span className="cockpit-dot" /><span className="truncate">{i.label}</span></Link>
            </li>
          ))}
          {over && (
            <li>
              <button type="button" onClick={onMore} className="cockpit-page-link cockpit-more"><span className="truncate">{t("cockpit.more", { count: m.items.length - shown.length })}</span><ArrowRight className="h-3 w-3" /></button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/** Every page of a module over the module map (it never needs a scroll bar: pages flow into columns). */
function AllPages({ m, onClose }: { m: CockpitModule; onClose: () => void }) {
  const t = useT();
  return (
    <div role="dialog" aria-label={m.label} data-cockpit-all className="cockpit-all" style={hueStyle(m.hue)}>
      <div className="flex items-center gap-3">
        <span className="cockpit-badge h-10 w-10 rounded-xl"><m.icon className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-semibold text-slate-900">{m.label}</p>
          <p className="text-xs text-slate-500">{t("cockpit.pages", { count: m.items.length })}</p>
        </div>
        <button type="button" onClick={onClose} className="cockpit-ghost"><X className="h-4 w-4" />{t("common.close")}</button>
      </div>
      <ul className="mt-4 grid min-h-0 flex-1 auto-rows-min gap-1.5 overflow-hidden sm:grid-cols-2 xl:grid-cols-3">
        {m.items.map((i) => (
          <li key={i.to}>
            <Link to={cockpitLink(i.to)} className="cockpit-fly-row group">
              <span className="cockpit-fly-icon"><i.icon className="h-4 w-4" /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-slate-900">{i.label}</span>
                {i.hint && <span className="block truncate text-xs text-slate-500">{i.hint}</span>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Search results: matching pages from every module, as many as fit. */
function Found({ q, modules }: { q: string; modules: CockpitModule[] }) {
  const t = useT();
  const { account } = useCockpitModules();
  const needle = q.toLowerCase();
  const all = useMemo(() => [
    ...modules.flatMap((m) => m.items.map((i) => ({ i, where: m.items.length > 1 ? m.label : "", hue: m.hue as string }))),
    ...account.flatMap((g) => g.items.map((i) => ({ i, where: g.label, hue: "slate" }))),
  ].filter((x) => `${x.i.label} ${x.i.hint} ${x.where}`.toLowerCase().includes(needle)), [modules, account, needle]);
  if (!all.length) return <p className="px-1 pt-6 text-center text-sm text-slate-500">{t("simple.nothingFound", { q })}</p>;
  return (
    <ul role="list" className="grid h-full auto-rows-min gap-1.5 overflow-hidden sm:grid-cols-2 xl:grid-cols-3">
      {all.map(({ i, where, hue }) => (
        <li key={i.to} style={hueStyle(hue)}>
          <Link to={cockpitLink(i.to)} className="cockpit-fly-row group">
            <span className="cockpit-fly-icon"><i.icon className="h-4 w-4" /></span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-slate-900">{i.label}</span>
              <span className="block truncate text-xs text-slate-500">{where || i.hint}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/* ───────────── Right column ───────────── */

function RecentSales({ s }: { s: Sales }) {
  const t = useT();
  const { lang } = useI18n();
  const list = useRef<HTMLUListElement>(null);
  const fit = useFit(list, 52);
  const rows = s.recent.slice(0, fit);
  return (
    <section className="cockpit-card flex min-h-0 flex-col" aria-labelledby="cockpit-recent">
      <div className="flex items-center gap-2 px-4 pb-1 pt-3.5">
        <ShoppingBag className="h-4 w-4 text-slate-400" />
        <h2 id="cockpit-recent" className="text-sm font-semibold text-slate-800">{t("dashboard.sales.recent")}</h2>
        <Link to="/reports?tab=sales" className="ml-auto inline-flex items-center gap-0.5 text-xs font-medium text-brand-ink opacity-80 hover:opacity-100">{t("cockpit.all")}<ArrowUpRight className="h-3.5 w-3.5" /></Link>
      </div>
      <ul ref={list} className="min-h-0 flex-1 overflow-hidden px-2 pb-2 max-lg:max-h-80">
        {s.recent.length === 0 && <li className="px-2 py-6 text-center text-sm text-slate-500">{t("dashboard.sales.none")}</li>}
        {rows.map((r) => (
          <li key={r.number} className="flex h-[52px] items-center gap-3 rounded-lg px-2 hover:bg-slate-50">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-slate-900">{r.plan_name}</span>
              <span className="block truncate text-xs text-slate-500">{r.own ? t("cockpit.ownShop") : r.sold_to} · {new Date(r.paid_at).toLocaleString(lang, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
            </span>
            <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-900">{fmtMoney(r.amount, s.currency, lang)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Without sales numbers: the first page of the most used modules, one click each. */
function StartHere({ modules }: { modules: CockpitModule[] }) {
  const t = useT();
  const list = useRef<HTMLUListElement>(null);
  const fit = useFit(list, 52);
  const picks = modules.slice(0, fit);
  return (
    <section className="cockpit-card flex min-h-0 flex-col" aria-labelledby="cockpit-start">
      <h2 id="cockpit-start" className="px-4 pb-1 pt-3.5 text-sm font-semibold text-slate-800">{t("cockpit.startHere")}</h2>
      <ul ref={list} className="min-h-0 flex-1 overflow-hidden px-2 pb-2 max-lg:max-h-80">
        {picks.map((m) => (
          <li key={m.id} style={hueStyle(m.hue)}>
            <Link to={cockpitLink(m.items[0]!.to)} className="cockpit-fly-row group h-[52px]">
              <span className="cockpit-fly-icon"><m.icon className="h-4 w-4" /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-slate-900">{m.items.length > 1 ? m.items[0]!.label : m.label}</span>
                <span className="block truncate text-xs text-slate-500">{m.items.length > 1 ? m.label : m.items[0]!.hint}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
