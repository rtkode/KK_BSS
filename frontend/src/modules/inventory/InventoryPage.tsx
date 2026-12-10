import { AlertTriangle, ArrowRight, CalendarClock, DatabaseZap, Gauge, Layers, PackageCheck, Pencil, Plus, Upload } from "lucide-react";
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
  const s = data.by_status;
  const inUse = (s.assigned ?? 0) + (s.active ?? 0) + (s.suspended ?? 0);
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

  const tiles = [
    { label: t("inventory.tiles.total"), value: fmtNum(data.total), hint: t("inventory.tiles.kinds", { esim: fmtNum(sum(data.by_form.esim)), psim: fmtNum(sum(data.by_form.psim)) }) },
    { label: t("inventory.tiles.available"), value: fmtNum(s.available ?? 0), hint: s.reserved ? t("inventory.tiles.reserved", { count: fmtNum(s.reserved) }) : t("inventory.tiles.readyToUse"), tone: "text-emerald-700", click: () => go("sims", { status: "available" }) },
    { label: t("inventory.tiles.inUse"), value: fmtNum(inUse), hint: t("inventory.tiles.inUseHint", { active: fmtNum(s.active ?? 0), assigned: fmtNum(s.assigned ?? 0) }), click: () => go("sims", { status: "active" }) },
    { label: t("inventory.tiles.alerts"), value: fmtNum(data.alerts.length), hint: data.alerts.length ? t("inventory.tiles.alertsHint") : t("inventory.tiles.allGood"), tone: data.alerts.length ? "text-rose-700" : undefined },
    { label: t("inventory.tiles.expiring"), value: fmtNum(data.expiring), hint: t("inventory.tiles.expiringHint"), tone: data.expiring ? "text-amber-700" : undefined, click: data.expiring ? () => go("sims", { expiring: "1" }) : undefined },
  ];

  const src = (k: string) => data.by_source?.[k] ?? {};
  const split = (["direct", "s2p"] as const).map((k) => ({ key: k, total: sum(src(k)), available: src(k).available ?? 0 }));
  const both = split.every((x) => x.total > 0);

  return (
    <div className="space-y-6">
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
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {tiles.map((x) => (
          <button key={x.label} type="button" disabled={!x.click} onClick={x.click}
            className={cx("rounded-2xl border border-slate-200 bg-white px-4 py-3 text-left transition", x.click && "hover:border-slate-300 hover:shadow-sm")}>
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{x.label}</div>
            <div className={cx("mt-1 text-2xl font-semibold tabular-nums text-slate-900", x.tone)}>{x.value}</div>
            <div className="mt-0.5 truncate text-xs text-slate-500">{x.hint}</div>
          </button>
        ))}
      </div>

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
      {level && <LevelDialog start={level} levels={data.levels} onClose={() => setLevel(null)} />}
    </div>
  );
}

const sum = (o: Record<string, number> | undefined) => Object.values(o ?? {}).reduce((a, b) => a + b, 0);

function StatusBar({ row }: { row: StockRow }) {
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
      <div className="mt-1 text-[0.7rem] text-slate-500">{t("inventory.stock.total", { count: fmtNum(row.total) })}{row.out_30d ? ` · ${t("inventory.stock.out30", { count: fmtNum(row.out_30d) })}` : ""}</div>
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
