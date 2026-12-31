import { CountUp } from "@/app/CountUp";
import { AlertTriangle, ArrowRight, CalendarClock, ChevronDown, ChevronUp, DatabaseZap, Gauge, Layers, PackageCheck, Pencil, QrCode, Plus, Upload } from "lucide-react";
import { useCan } from "@/app/access";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Button, Card, Spinner, cx, fmtDate } from "@/ui";
import { DownloadMenu } from "@/modules/suppliers/rates";
import { ImportSimsDialog } from "./ImportSimsDialog";
import { LoadsTab } from "./LoadsTab";
import { AddSimDialog, LegacyDialog, LevelDialog } from "./SimDialogs";
import { AddS2PSimDialog } from "./S2PSimDialog";
import { SimsTab } from "./SimsTab";
import { StockMap } from "./StockMap";
import { WithdrawTab } from "./WithdrawTab";
import {
  FormChip, STATUSES, fmtMoney, fmtNum, statusColor, templateUrl, useInventoryRights, useServiceName, useSummary,
  type StockRow, type StockSummary,
} from "./inventory";

const TABS = ["overview", "sims", "loads", "withdraw"] as const;
type Tab = (typeof TABS)[number];

/** Suppliers & Inventory > SIM inventory: stock levels, every SIM, and the files loaded. */
export function InventoryPage() {
  const t = useT();
  const rights = useInventoryRights();
  const [params, setParams] = useSearchParams();
  // A partner sees its own allocated stock: no supplier files, loads or templates.
  const tabs = TABS.filter((k) => !(rights.partner && k === "loads") && (k !== "withdraw" || rights.withdrawals));
  const tab = (tabs.includes(params.get("tab") as Tab) ? params.get("tab") : "overview") as Tab;
  // ?import=1&supplier_id=... (from an S2P profile) opens the upload for that supplier.
  const [dialog, setDialog] = useState<"import" | "add" | "s2p" | "legacy" | null>(() => (params.get("import") ? "import" : null));
  const importFor = params.get("import") ? params.get("supplier_id") ?? undefined : undefined;
  const summary = useSummary();
  const go = (next: Tab, extra: Record<string, string> = {}) => setParams({ tab: next, ...extra });

  return (
    <>
      <PageHeader refresh
        title={t("inventory.title")}
        subtitle={t(rights.partner ? "inventory.partnerSubtitle" : "inventory.subtitle")}
        actions={
          <>
            {!rights.partner && <DownloadMenu href={templateUrl(undefined, "esim")} label={t("inventory.template")} />}
            {rights.manage && (
              <>
                <Button variant="secondary" onClick={() => setDialog("legacy")}><DatabaseZap className="h-4 w-4" /> {t("inventory.legacy.button")}</Button>
                <Button variant="secondary" onClick={() => setDialog("add")}><Plus className="h-4 w-4" /> {t("inventory.add.button")}</Button>
                <Button variant="secondary" onClick={() => setDialog("s2p")}><Layers className="h-4 w-4 text-violet-600" /> {t("inventory.s2pAdd.button")}</Button>
                <Button onClick={() => setDialog("import")}><Upload className="h-4 w-4" /> {t("inventory.import.button")}</Button>
              </>
            )}
          </>
        }
      />

      <div className="mb-5 flex gap-1 border-b border-slate-200" role="tablist">
        {tabs.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => go(k)}
            className={cx("-mb-px border-b-2 px-4 py-2.5 text-sm font-medium transition",
              tab === k ? "border-brand text-slate-900" : "border-transparent text-slate-500 hover:text-slate-800")}>
            {t(`inventory.tabs.${k}`)}
            {k === "overview" && !!summary.data?.alerts.length && (
              <span className="ml-2 rounded-full bg-rose-100 px-1.5 py-0.5 text-[0.65rem] font-semibold text-rose-700">{summary.data.alerts.length}</span>
            )}
          </button>
        ))}
      </div>

      {tab === "overview" && (
        summary.isPending ? <Spinner /> : summary.error ? <Alert>{summary.error.message}</Alert> :
        <Overview data={summary.data!} onImport={() => setDialog("import")} go={go} />
      )}
      {tab === "sims" && <SimsTab />}
      {tab === "loads" && <LoadsTab />}
      {tab === "withdraw" && <WithdrawTab />}

      {dialog === "import" && <ImportSimsDialog supplierId={importFor} onClose={() => setDialog(null)} onLoaded={(b) => go("sims", { batch_id: b.id })} />}
      {dialog === "add" && <AddSimDialog onClose={() => setDialog(null)} />}
      {dialog === "s2p" && <AddS2PSimDialog onClose={() => setDialog(null)} />}
      {dialog === "legacy" && <LegacyDialog onClose={() => setDialog(null)} />}
    </>
  );
}

function Overview({ data, onImport, go }: { data: StockSummary; onImport: () => void; go: (t: Tab, extra?: Record<string, string>) => void }) {
  const t = useT();
  const rights = useInventoryRights();
  const serviceName = useServiceName();
  const [level, setLevel] = useState<{ supplier_id: string; form_factor: string; service_type: string } | null>(null);
  const [params, setParams] = useSearchParams();
  const values = Object.entries(data.in_stock_value);

  if (!data.total && !data.rows.length) {
    return (
      <Card>
        <div className="flex flex-col items-center py-12 text-center">
          <span className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100"><PackageCheck className="h-7 w-7 text-slate-400" /></span>
          <h2 className="text-lg font-semibold text-slate-900">{t("inventory.empty.title")}</h2>
          <p className="mt-1 max-w-md text-sm text-slate-500">{t(rights.partner ? "inventory.empty.partnerText" : "inventory.empty.text")}</p>
          {rights.manage && <Button className="mt-5" onClick={onImport}><Upload className="h-4 w-4" /> {t("inventory.import.button")}</Button>}
        </div>
      </Card>
    );
  }


  const src = (k: string) => data.by_source?.[k] ?? {};
  const split = (["direct", "s2p"] as const).map((k) => ({ key: k, total: sum(src(k)), available: src(k).available ?? 0 }));
  const both = split.every((x) => x.total > 0);

  const details = params.get("details") === "1";
  const toggleDetails = () => setParams((p) => { const n = new URLSearchParams(p); if (details) n.delete("details"); else n.set("details", "1"); return n; }, { replace: true });

  return (
    <div className="space-y-6">
      <PromoDueAlert rows={data.promo_due} />
      <StockHero data={data} go={go} />
      <SupplierStock rows={data.rows} go={go} onLevel={rights.manage ? (r) => setLevel({ supplier_id: r.supplier_id, form_factor: r.form_factor, service_type: "" }) : undefined} />
      <div className="flex justify-center">
        <button type="button" onClick={toggleDetails} aria-expanded={details}
          className="inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 transition hover:bg-white hover:text-slate-900">
          {details ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}{t(details ? "inventory.key.hideDetails" : "inventory.key.showDetails")}
        </button>
      </div>
      {details && <>
      {split[1]!.total > 0 && (
        <div className="grid gap-3 sm:grid-cols-2">
          {split.map((x) => (
            <button key={x.key} type="button" onClick={() => go("sims", { source: x.key })}
              className={cx("flex items-center gap-4 rounded-2xl border bg-white px-4 py-3 text-left transition hover:shadow-sm",
                x.key === "s2p" ? "border-violet-200 hover:border-violet-300" : "border-slate-200 hover:border-slate-300")}>
              <span className={cx("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl", x.key === "s2p" ? "bg-violet-100 text-violet-700" : "bg-slate-100 text-slate-600")}>
                {x.key === "s2p" ? <Layers className="h-5 w-5" /> : <PackageCheck className="h-5 w-5" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-medium uppercase tracking-wide text-slate-500">{t(`inventory.s2p.sources.${x.key}`)}</span>
                <span className="block text-2xl font-semibold tabular-nums text-slate-900">{fmtNum(x.total)}</span>
                <span className="block text-xs text-slate-500">{t("inventory.s2p.availableOf", { n: fmtNum(x.available) })}{both && data.total ? ` · ${Math.round((100 * x.total) / data.total)}%` : ""}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      <StockMap data={data} partnerView={rights.partner} go={go} />

      {data.alerts.length > 0 && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50/60 p-4">
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-rose-900"><AlertTriangle className="h-4 w-4" /> {t("inventory.alerts.title")}</div>
          <ul className="grid gap-2 sm:grid-cols-2">
            {data.alerts.map((a) => (
              <li key={`${a.supplier_id}${a.form_factor}${a.service_type}`} className="flex items-center justify-between gap-3 rounded-xl bg-white px-3 py-2 text-sm ring-1 ring-rose-100">
                <span className="min-w-0">
                  <span className="font-medium text-slate-900">{a.supplier_name}</span>{" "}
                  <FormChip form={a.form_factor} />{a.service_type && <span className="ml-1 text-xs text-slate-500">{serviceName(a.service_type)}</span>}
                </span>
                <span className={cx("whitespace-nowrap text-xs font-semibold", a.state === "out" ? "text-rose-700" : "text-amber-700")}>
                  {a.state === "out" ? t("inventory.alerts.out") : t("inventory.alerts.low", { have: fmtNum(a.available), min: fmtNum(a.min_available) })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <Card title={t("inventory.stock.title")} actions={<span className="text-xs text-slate-500">{t("inventory.stock.window")}</span>}>
        <div className="-mx-2 overflow-x-auto">
          <table className="w-full min-w-[52rem] text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-2 py-2">{t("inventory.stock.supplier")}</th>
                <th className="w-[30%] px-2 py-2">{t("inventory.stock.split")}</th>
                <th className="px-2 py-2 text-right">{t("inventory.stock.available")}</th>
                <th className="px-2 py-2 text-right">{t("inventory.stock.perDay")}</th>
                <th className="px-2 py-2 text-right">{t("inventory.stock.daysLeft")}</th>
                <th className="px-2 py-2 text-right">{t("inventory.stock.level")}</th>
                <th className="px-2 py-2">{t("inventory.stock.state")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.rows.map((r) => (
                <tr key={`${r.supplier_id}${r.form_factor}`} className="align-middle">
                  <td className="px-2 py-3">
                    <button type="button" className="text-left" onClick={() => go("sims", { supplier_id: r.supplier_id, form_factor: r.form_factor })}>
                      <div className="font-medium text-slate-900 hover:underline">{r.supplier_name}</div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500"><FormChip form={r.form_factor} /><span className="font-mono">{r.supplier_code}</span>
                        {r.supplier_status !== "active" && <span>· {t(`suppliers.status.${r.supplier_status}`)}</span>}</div>
                    </button>
                  </td>
                  <td className="px-2 py-3"><StatusBar row={r} /></td>
                  <td className="px-2 py-3 text-right">
                    <div className="font-semibold tabular-nums text-slate-900">{fmtNum(r.by_status.available ?? 0)}</div>
                    <div className="text-[0.7rem] text-slate-500">{Object.entries(r.by_service).map(([k, v]) => `${k} ${fmtNum(v)}`).join(" · ") || "—"}</div>
                  </td>
                  <td className="px-2 py-3 text-right tabular-nums text-slate-700">{r.per_day ? r.per_day.toLocaleString(undefined, { maximumFractionDigits: 1 }) : "—"}</td>
                  <td className="px-2 py-3 text-right">
                    <span className={cx("tabular-nums", r.days_left != null && r.days_left < 14 ? "font-semibold text-rose-700" : r.days_left != null && r.days_left < 30 ? "font-semibold text-amber-700" : "text-slate-700")}>
                      {r.days_left == null ? "—" : t("inventory.stock.days", { count: Math.floor(r.days_left) })}
                    </span>
                    {r.expiring > 0 && <div className="flex items-center justify-end gap-1 text-[0.7rem] text-amber-700"><CalendarClock className="h-3 w-3" />{t("inventory.stock.expiring", { count: r.expiring })}</div>}
                  </td>
                  <td className="px-2 py-3 text-right">
                    <button type="button" disabled={!rights.manage} onClick={() => setLevel({ supplier_id: r.supplier_id, form_factor: r.form_factor, service_type: "" })}
                      className={cx("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 tabular-nums", rights.manage && "hover:bg-slate-100")}>
                      {r.min_available != null ? fmtNum(r.min_available) : <span className="text-slate-400">{t("inventory.stock.noLevel")}</span>}
                      {rights.manage && <Pencil className="h-3 w-3 text-slate-400" />}
                    </button>
                  </td>
                  <td className="px-2 py-3"><StockState state={r.state} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-100 pt-3 text-xs text-slate-500">
          {STATUSES.map((st) => <span key={st} className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm" style={{ background: statusColor(st) }} />{t(`inventory.status.${st}`)}</span>)}
        </div>
      </Card>

      <div className={cx("grid gap-6", !rights.partner && "lg:grid-cols-[1.6fr_1fr]")}>
        <Card title={t("inventory.trend.title")} actions={<span className="flex items-center gap-3 text-xs text-slate-500">
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-emerald-500" />{t("inventory.trend.added")}</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-indigo-500" />{t("inventory.trend.out")}</span></span>}>
          <Trend points={data.trend} />
        </Card>
        {!rights.partner && <Card title={t("inventory.recent.title")} actions={<button type="button" className="inline-flex items-center gap-1 text-xs font-medium text-brand-ink hover:underline" onClick={() => go("loads")}>{t("inventory.recent.all")} <ArrowRight className="h-3 w-3" /></button>}>
          {data.recent.length === 0 ? <p className="text-sm text-slate-500">{t("inventory.recent.none")}</p> : (
            <ul className="divide-y divide-slate-100">
              {data.recent.map((b) => (
                <li key={b.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-slate-900">{b.supplier_name} <FormChip form={b.form_factor} /></div>
                    <div className="truncate text-xs text-slate-500">{b.filename ?? t(`inventory.source.${b.source}`)} · {fmtDate(b.created_at)}</div>
                  </div>
                  <Link to={`/inventory?tab=sims&batch_id=${b.id}`} className="whitespace-nowrap text-xs font-semibold tabular-nums text-slate-700 hover:underline">
                    +{fmtNum(b.loaded)}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {values.length > 0 && (
            <div className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">
              <Gauge className="mr-1 inline h-3.5 w-3.5" />{t("inventory.value")}: <span className="font-semibold text-slate-900">{values.map(([c, v]) => fmtMoney(v, c === "—" ? "USD" : c)).join(" + ")}</span>
            </div>
          )}
        </Card>}
      </div>
      </>}
      {level && <LevelDialog start={level} levels={data.levels} onClose={() => setLevel(null)} />}
    </div>
  );
}

/** eSIMs given to brands whose time is up unused: each leads to its issue, where they are taken back. */
function PromoDueAlert({ rows }: { rows: StockSummary["promo_due"] }) {
  const t = useT();
  const open = useCan("promo.view");
  if (!rows.length) return null;
  const total = rows.reduce((n, r) => n + r.expired, 0);
  return (
    <div role="alert" className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
      <p className="flex items-center gap-2 font-semibold"><QrCode className="h-4 w-4" />{t("promoEsims.due.title", { count: total })}</p>
      <p className="mt-0.5 text-xs">{t("promoEsims.due.text")}</p>
      <ul className="mt-2 flex flex-wrap gap-2">
        {rows.map((r) => {
          const label = <>{r.brand_name} · {r.tenant_name} · {t("promoEsims.esims", { count: r.expired })}</>;
          const cls = "inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 text-xs font-medium ring-1 ring-amber-200";
          return <li key={r.batch_id}>{open ? <Link to={`/promo-esims/${r.tenant_id}/${r.batch_id}`} className={cx(cls, "hover:ring-amber-400")}>{label}<ArrowRight className="h-3 w-3" /></Link> : <span className={cls}>{label}</span>}</li>;
        })}
      </ul>
    </div>
  );
}

/** Current stock at a glance: what is available now, in big figures, and how fast it goes. */
function StockHero({ data, go }: { data: StockSummary; go: (t: Tab, extra?: Record<string, string>) => void }) {
  const t = useT();
  const s = data.by_status;
  const available = s.available ?? 0;
  const inUse = (s.assigned ?? 0) + (s.active ?? 0) + (s.suspended ?? 0);
  const perDay = data.rows.reduce((a, r) => a + r.per_day, 0);
  const daysLeft = perDay > 0 ? Math.floor(available / perDay) : null;
  const out = data.alerts.filter((a) => a.state === "out").length;
  const figs = [
    { key: "esim", label: "eSIM", value: data.by_form.esim?.available ?? 0, click: () => go("sims", { status: "available", form_factor: "esim" }) },
    { key: "psim", label: "pSIM", value: data.by_form.psim?.available ?? 0, click: () => go("sims", { status: "available", form_factor: "psim" }) },
    { key: "use", label: t("inventory.tiles.inUse"), value: inUse, click: () => go("sims", { status: "active" }) },
    { key: "reserved", label: t("inventory.status.reserved"), value: s.reserved ?? 0, click: () => go("sims", { status: "reserved" }) },
  ];
  return (
    <section className="shadow-card relative overflow-hidden rounded-3xl border border-slate-200/80 bg-white">
      <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-emerald-400/10 blur-3xl" />
      <div className="relative grid gap-6 p-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,2fr)] lg:p-8">
        <button type="button" onClick={() => go("sims", { status: "available" })} className="text-left">
          <p className="text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-slate-400">{t("inventory.key.availableNow")}</p>
          <p className="font-display mt-1 text-[5rem] leading-none tabular-nums text-emerald-700 xl:text-[6.5rem]"><CountUp value={available} format={fmtNum} /></p>
          <p className="mt-3 text-sm text-slate-500">{t("inventory.key.ofTotal", { total: fmtNum(data.total) })}</p>
          <div className="mt-3 flex flex-wrap gap-2 text-xs font-medium">
            {daysLeft != null && <span className={cx("rounded-full px-2.5 py-1 ring-1", daysLeft < 14 ? "bg-rose-50 text-rose-700 ring-rose-200" : daysLeft < 30 ? "bg-amber-50 text-amber-700 ring-amber-200" : "bg-slate-50 text-slate-600 ring-slate-200")}>
              {t("inventory.key.daysLeft", { count: daysLeft, perDay: perDay.toLocaleString(undefined, { maximumFractionDigits: 1 }) })}</span>}
            {data.alerts.length > 0 && <span className={cx("inline-flex items-center gap-1 rounded-full px-2.5 py-1 ring-1", out ? "bg-rose-50 text-rose-700 ring-rose-200" : "bg-amber-50 text-amber-700 ring-amber-200")}>
              <AlertTriangle className="h-3 w-3" />{t("inventory.key.alerts", { count: data.alerts.length })}</span>}
            {data.expiring > 0 && <button type="button" onClick={(e) => { e.stopPropagation(); go("sims", { expiring: "1" }); }} className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-amber-700 ring-1 ring-amber-200">
              <CalendarClock className="h-3 w-3" />{t("inventory.key.expiring", { count: data.expiring })}</button>}
          </div>
        </button>
        <div className="grid grid-cols-2 gap-px self-center overflow-hidden rounded-2xl bg-slate-100 ring-1 ring-slate-100 sm:grid-cols-4">
          {figs.map((f) => (
            <button key={f.key} type="button" onClick={f.click} className="bg-white px-4 py-5 text-left transition hover:bg-slate-50">
              <p className="text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-slate-400">{f.label}</p>
              <p className="font-display mt-1 text-[2.6rem] leading-none tabular-nums text-slate-900"><CountUp value={f.value} format={fmtNum} /></p>
              {(f.key === "esim" || f.key === "psim") && <p className="mt-1.5 text-xs text-slate-500">{t("inventory.key.availableOf", { total: fmtNum(sum(data.by_form[f.key])) })}</p>}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

/** One card per supplier and SIM kind: available stock in big figures, days left, state. */
function SupplierStock({ rows, go, onLevel }: { rows: StockRow[]; go: (t: Tab, extra?: Record<string, string>) => void; onLevel?: (r: StockRow) => void }) {
  const t = useT();
  if (!rows.length) return null;
  const ring = { ok: "before:bg-emerald-500", low: "before:bg-amber-500", out: "before:bg-rose-500", none: "before:bg-slate-300" } as Record<string, string>;
  return (
    <section>
      <h2 className="mb-3 text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-slate-400">{t("inventory.key.bySupplier")}</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {rows.map((r) => {
          const avail = r.by_status.available ?? 0;
          return (
            <div key={`${r.supplier_id}${r.form_factor}`} className={cx("shadow-card relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-4 before:absolute before:inset-x-0 before:top-0 before:h-1", ring[r.state] ?? ring.none)}>
              <div className="flex items-start justify-between gap-2">
                <button type="button" onClick={() => go("sims", { supplier_id: r.supplier_id, form_factor: r.form_factor })} className="min-w-0 text-left">
                  <p className="truncate font-medium text-slate-900 hover:underline">{r.supplier_name}</p>
                  <p className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500"><FormChip form={r.form_factor} /><span className="font-mono">{r.supplier_code}</span></p>
                </button>
                <StockState state={r.state} />
              </div>
              <button type="button" onClick={() => go("sims", { supplier_id: r.supplier_id, form_factor: r.form_factor, status: "available" })} className="mt-3 block text-left">
                <span className="font-display block text-[3.2rem] leading-none tabular-nums text-slate-900"><CountUp value={avail} format={fmtNum} /></span>
                <span className="mt-1 block text-xs text-slate-500">{t("inventory.key.availableOf", { total: fmtNum(r.total) })}</span>
              </button>
              <div className="mt-3"><StatusBar row={r} bare /></div>
              <div className="mt-2 flex items-center justify-between text-xs">
                <span className={cx("tabular-nums", r.days_left != null && r.days_left < 14 ? "font-semibold text-rose-700" : r.days_left != null && r.days_left < 30 ? "font-semibold text-amber-700" : "text-slate-500")}>
                  {r.days_left == null ? t("inventory.key.noUse") : t("inventory.stock.days", { count: Math.floor(r.days_left) })}
                </span>
                {onLevel ? (
                  <button type="button" onClick={() => onLevel(r)} className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-slate-500 hover:bg-slate-100">
                    {r.min_available != null ? t("inventory.key.min", { n: fmtNum(r.min_available) }) : t("inventory.stock.noLevel")}<Pencil className="h-3 w-3" />
                  </button>
                ) : r.min_available != null && <span className="text-slate-500">{t("inventory.key.min", { n: fmtNum(r.min_available) })}</span>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

const sum = (o: Record<string, number> | undefined) => Object.values(o ?? {}).reduce((a, b) => a + b, 0);

function StatusBar({ row, bare }: { row: StockRow; bare?: boolean }) {
  const t = useT();
  const total = row.total || 1;
  return (
    <div>
      <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-100" role="img"
        aria-label={STATUSES.filter((s) => row.by_status[s]).map((s) => `${t(`inventory.status.${s}`)} ${row.by_status[s]}`).join(", ")}>
        {STATUSES.filter((s) => row.by_status[s]).map((s) => (
          <span key={s} style={{ width: `${(100 * row.by_status[s]!) / total}%`, background: statusColor(s) }} title={`${t(`inventory.status.${s}`)}: ${fmtNum(row.by_status[s]!)}`} />
        ))}
      </div>
      {!bare && <div className="mt-1 text-[0.7rem] text-slate-500">{t("inventory.stock.total", { count: fmtNum(row.total) })}{row.out_30d ? ` · ${t("inventory.stock.out30", { count: fmtNum(row.out_30d) })}` : ""}</div>}
    </div>
  );
}

function StockState({ state }: { state: string }) {
  const t = useT();
  const style = { ok: "bg-emerald-50 text-emerald-800 ring-emerald-600/20", low: "bg-amber-50 text-amber-800 ring-amber-600/20",
    out: "bg-rose-50 text-rose-800 ring-rose-600/20", none: "bg-slate-50 text-slate-600 ring-slate-500/20" }[state] ?? "";
  return <span className={cx("inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset", style)}>{t(`inventory.state.${state}`)}</span>;
}

/** 30 days of SIMs added and SIMs going out, as paired bars. */
function Trend({ points }: { points: StockSummary["trend"] }) {
  const t = useT();
  const max = Math.max(1, ...points.flatMap((p) => [p.added, p.out]));
  const w = 600, h = 150, gap = w / points.length;
  const bar = Math.max(2, gap / 2 - 2);
  if (points.every((p) => !p.added && !p.out)) return <p className="py-10 text-center text-sm text-slate-500">{t("inventory.trend.none")}</p>;
  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h + 18}`} className="h-44 w-full" role="img" aria-label={t("inventory.trend.title")}>
        {[0.25, 0.5, 0.75, 1].map((f) => <line key={f} x1={0} x2={w} y1={h - f * h} y2={h - f * h} className="stroke-slate-100" />)}
        {points.map((p, i) => {
          const x = i * gap + 1;
          const ah = (p.added / max) * (h - 4), oh = (p.out / max) * (h - 4);
          return (
            <g key={p.day}>
              <title>{`${p.day}: +${p.added} / −${p.out}`}</title>
              <rect x={x} y={h - ah} width={bar} height={ah} rx={1.5} className="fill-emerald-500" />
              <rect x={x + bar + 1} y={h - oh} width={bar} height={oh} rx={1.5} className="fill-indigo-500" />
              {i % 7 === 0 && <text x={x} y={h + 14} className="fill-slate-400 text-[10px]">{p.day.slice(5)}</text>}
            </g>
          );
        })}
      </svg>
      <div className="mt-1 text-right text-[0.7rem] text-slate-400">{t("inventory.trend.max", { count: fmtNum(max) })}</div>
    </div>
  );
}
