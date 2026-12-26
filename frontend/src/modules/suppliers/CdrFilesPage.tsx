import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderSync, HardDriveDownload, RefreshCw, Settings2, Timer } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Card, EmptyRow, Field, Modal, Select, Spinner, cx, fmtDate } from "@/ui";
import { UsageChips } from "@/modules/usage/usage";
import { MissingRatesDialog } from "./MissingRatesDialog";
import { FolderLine, RunLine, SYNC_EVERY, cdrKeys, useSetSchedule, fmtBytes, useEveryLabel, useSyncNow, type CdrStatus } from "./cdr";
import { useSupplierRights } from "./suppliers";

type CdrFile = Schemas["FileOut"];
const PAGE = 50;
const STATUS_TONE: Record<string, "green" | "red" | "amber" | "slate" | "blue"> = { imported: "green", failed: "red", downloaded: "blue", duplicate: "slate" };

/**
 * Suppliers & Inventory > CDR files (/suppliers/cdr?connection=&tab=files|records).
 * Each sFTP connection's sync (local folder, schedule, last result, Sync now), the files fetched
 * with what was read from them, and the usage records.
 */
export function CdrFilesPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const conns = useQuery({ queryKey: cdrKeys.connections, queryFn: () => call(api.GET("/api/v1/supplier-cdr/connections")) });
  const list = conns.data?.connections ?? [];
  const connectionId = params.get("connection") ?? "";
  const tab = params.get("tab") === "records" ? "records" : "files";
  const set = (p: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(p)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const shown = connectionId ? list.filter((c) => c.connection_id === connectionId) : list;

  return (
    <>
      <PageHeader title={t("cdrFiles.title")} subtitle={t("cdrFiles.subtitle")} refresh />
      {conns.error && <Alert>{conns.error.message}</Alert>}
      {conns.isPending ? <Spinner /> : list.length === 0 ? (
        <Card>
          <p className="text-sm text-slate-600">{t("cdrFiles.none")}</p>
          <Link to="/suppliers" className="mt-3 inline-block text-sm font-medium text-brand-ink hover:underline">{t("supplierApi.toSuppliers")}</Link>
        </Card>
      ) : (
        <div className="space-y-6">
          {list.length > 1 && (
            <div className="flex flex-wrap gap-2" role="tablist" aria-label={t("cdrFiles.connections")}>
              <Chip on={!connectionId} onClick={() => set({ connection: "" })}>{t("cdrFiles.all")}</Chip>
              {list.map((c) => (
                <Chip key={c.connection_id} on={c.connection_id === connectionId} onClick={() => set({ connection: c.connection_id })}>
                  {c.supplier_name} · {c.connection_name}
                </Chip>
              ))}
            </div>
          )}
          <div data-tour="cdr-connections" className="grid gap-4 xl:grid-cols-2">
            {shown.map((c) => <ConnectionCard key={c.connection_id} c={c} />)}
          </div>
          <div>
            <div className="mb-3 flex gap-1 border-b border-slate-200" role="tablist">
              {(["files", "records"] as const).map((k) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => set({ tab: k === "files" ? "" : k })}
                  className={cx("-mb-px border-b-2 px-4 py-2 text-sm font-medium", tab === k ? "border-brand text-brand-ink" : "border-transparent text-slate-500 hover:text-slate-800")}>
                  {t(`cdrFiles.tabs.${k}`)}
                </button>
              ))}
            </div>
            {tab === "files" ? <FilesTable connectionId={connectionId} onRecords={(fileId) => set({ tab: "records", file: fileId })} />
              : <RecordsTable supplierId={shown.length === 1 ? shown[0]!.supplier_id : ""} fileId={params.get("file") ?? ""} onClearFile={() => set({ file: "" })} />}
          </div>
        </div>
      )}
    </>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="tab" aria-selected={on} onClick={onClick}
      className={cx("rounded-full px-3 py-1.5 text-sm font-medium ring-1 transition", on ? "bg-brand text-white ring-brand" : "bg-white text-slate-700 ring-slate-200 hover:ring-slate-300")}>
      {children}
    </button>
  );
}

function ConnectionCard({ c }: { c: CdrStatus }) {
  const t = useT();
  const every = useEveryLabel();
  const rights = useSupplierRights();
  const sync = useSyncNow();
  const timer = useSetSchedule();
  const [runs, setRuns] = useState(false);
  return (
    <Card>
      <div className="flex flex-wrap items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-100 text-sky-700"><FolderSync className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-slate-900">{c.supplier_name} · {c.connection_name}</p>
          <p className="truncate text-xs text-slate-500">{c.address}</p>
        </div>
        {!c.is_active && <Badge tone="amber">{t("cdrFiles.inactive")}</Badge>}
        <Link to={`/suppliers/${c.supplier_id}/setup?step=api`} className="text-slate-400 hover:text-slate-700" title={t("cdrFiles.settings")} aria-label={t("cdrFiles.settings")}>
          <Settings2 className="h-4 w-4" />
        </Link>
      </div>
      <div className="mt-4 space-y-2 text-xs">
        <FolderLine st={c} />
        {rights.manage ? (
          <div data-tour="cdr-timer" className="flex flex-wrap items-center gap-2 text-slate-600">
            <Timer className="h-3.5 w-3.5 text-sky-700" />
            <label htmlFor={`timer-${c.connection_id}`}>{t("cdrFiles.timer")}</label>
            <select id={`timer-${c.connection_id}`} value={c.sync_every ? String(c.sync_every) : ""} disabled={timer.isPending}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-800 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
              onChange={(e) => timer.mutate({ supplierId: c.supplier_id, connectionId: c.connection_id, every: e.target.value as (typeof SYNC_EVERY)[number] })}>
              {SYNC_EVERY.map((x) => <option key={x} value={x}>{every(x)}</option>)}
            </select>
            {c.next_sync && <span>· {t("cdrFiles.next", { when: fmtDate(c.next_sync) })}</span>}
            {c.sync_every > 0 && <span className="text-slate-500">· {t("cdrFiles.timerHint")}</span>}
          </div>
        ) : (
          <p className="text-slate-600">
            {t("cdrFiles.schedule", { every: every(c.sync_every) })}
            {c.next_sync && <> · {t("cdrFiles.next", { when: fmtDate(c.next_sync) })}</>}
          </p>
        )}
        {timer.error && <Alert>{timer.error.message}</Alert>}
        <RunLine run={c.last_run} />
      </div>
      <dl className="mt-4 grid grid-cols-4 gap-2 text-center">
        {([["imported", c.files.imported ?? 0], ["failed", c.files.failed ?? 0], ["records", c.records], ["unmatched", c.unmatched]] as const).map(([k, n]) => (
          <div key={k} className={cx("rounded-xl px-2 py-2", k === "failed" && n ? "bg-red-50" : k === "unmatched" && n ? "bg-amber-50" : "bg-slate-50")}>
            <dt className="text-[0.65rem] uppercase tracking-wide text-slate-500">{t(`cdrFiles.count.${k}`)}</dt>
            <dd className="text-lg font-semibold text-slate-900">{n.toLocaleString()}</dd>
          </div>
        ))}
      </dl>
      {sync.error && <div className="mt-3"><Alert>{sync.error.message}</Alert></div>}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {rights.manage && (
          <>
            <Button type="button" busy={sync.isPending && sync.variables?.download !== false} disabled={sync.isPending}
              onClick={() => sync.mutate({ supplierId: c.supplier_id, connectionId: c.connection_id })}>
              <RefreshCw className="h-4 w-4" /> {t("suppliers.cdr.syncNow")}
            </Button>
            <Button type="button" variant="secondary" busy={sync.isPending && sync.variables?.download === false} disabled={sync.isPending}
              title={t("cdrFiles.readLocalHint")} onClick={() => sync.mutate({ supplierId: c.supplier_id, connectionId: c.connection_id, download: false })}>
              <HardDriveDownload className="h-4 w-4" /> {t("cdrFiles.readLocal")}
            </Button>
          </>
        )}
        {c.runs.length > 0 && (
          <button type="button" className="ml-auto text-xs font-medium text-brand-ink hover:underline" onClick={() => setRuns(true)}>{t("cdrFiles.history")}</button>
        )}
      </div>
      {runs && (
        <Modal title={t("cdrFiles.historyTitle", { name: c.connection_name })} onClose={() => setRuns(false)} wide>
          <ul className="divide-y divide-slate-100 text-sm">
            {c.runs.map((r) => (
              <li key={r.id} className="py-2">
                <RunLine run={r} />
                {r.actor_email && <p className="pl-5 text-xs text-slate-400">{r.actor_email}</p>}
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </Card>
  );
}

function FilesTable({ connectionId, onRecords }: { connectionId: string; onRecords: (fileId: string) => void }) {
  const t = useT();
  const rights = useSupplierRights();
  const qc = useQueryClient();
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<CdrFile | null>(null);
  const [gapsOf, setGapsOf] = useState<CdrFile | null>(null);
  const query = { connection_id: connectionId || undefined, status: (status || undefined) as CdrFile["status"] as never, q: q || undefined, offset, limit: PAGE };
  const files = useQuery({
    queryKey: cdrKeys.files(query), placeholderData: keepPreviousData,
    queryFn: () => call(api.GET("/api/v1/supplier-cdr/files", { params: { query } })),
  });
  const again = useMutation({
    mutationFn: (id: string) => call(api.POST("/api/v1/supplier-cdr/files/{file_id}/import", { params: { path: { file_id: id } } })),
    onSuccess: (f) => setOpen(f),
    onSettled: () => void qc.invalidateQueries({ queryKey: cdrKeys.all }),
  });
  const total = files.data?.total ?? 0;
  return (
    <Card>
      <div className="mb-4 grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Field label={t("cdrFiles.search")} value={q} placeholder="CDRTrafficDetail" onChange={(e) => { setQ(e.target.value); setOffset(0); }} />
        <Select label={t("cdrFiles.status")} value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }}
          options={[{ value: "", label: t("cdrFiles.all") }, ...["imported", "failed", "downloaded", "duplicate"].map((x) => ({ value: x, label: t(`cdrFiles.fileStatus.${x}`) }))]} />
      </div>
      <div data-tour="cdr-files" className="-mx-6 overflow-x-auto">
        <table className="w-full min-w-[48rem] text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="px-6 py-2 font-medium">{t("cdrFiles.file")}</th>
              <th className="px-2 py-2 font-medium">{t("cdrFiles.status")}</th>
              <th className="px-2 py-2 text-right font-medium">{t("cdrFiles.records")}</th>
              <th className="px-2 py-2 text-right font-medium">{t("cdrFiles.bad")}</th>
              <th className="px-2 py-2 text-right font-medium">{t("cdrFiles.rated")}</th>
              <th className="px-2 py-2 font-medium">{t("cdrFiles.fetched")}</th>
              <th className="px-6 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {files.isPending ? <EmptyRow cols={7}><Spinner /></EmptyRow> : !files.data?.items.length ? (
              <EmptyRow cols={7}>{t("cdrFiles.noFiles")}</EmptyRow>
            ) : files.data.items.map((f) => (
              <tr key={f.id} className="align-top">
                <td className="px-6 py-2">
                  <button type="button" className="text-left font-medium text-slate-800 hover:text-brand-ink" onClick={() => setOpen(f)}>{f.name}</button>
                  <p className="text-xs text-slate-500">{f.supplier_name} · {fmtBytes(f.size)} · {t(`cdrFiles.source.${f.source}`)}</p>
                  <UsageChips u={f.usage} className="mt-1" onUnpriced={() => setGapsOf(f)} />
                </td>
                <td className="px-2 py-2">
                  <Badge tone={STATUS_TONE[f.status] ?? "slate"}>{t(`cdrFiles.fileStatus.${f.status}`)}</Badge>
                  {f.error && <p className="mt-1 max-w-xs truncate text-xs text-red-700" title={f.error}>{f.error}</p>}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">
                  {f.rows_imported.toLocaleString()}
                  {f.rows_duplicate > 0 && <p className="text-xs text-slate-400">{t("cdrFiles.dupes", { n: f.rows_duplicate })}</p>}
                  {f.rows_unmatched > 0 && <p className="text-xs text-amber-700">{t("cdrFiles.unmatchedN", { n: f.rows_unmatched })}</p>}
                </td>
                <td className={cx("px-2 py-2 text-right tabular-nums", f.rows_bad ? "text-red-700" : "text-slate-400")}>{f.rows_bad}</td>
                <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
                  {f.rated_cost != null ? (
                    <>
                      <p className="text-slate-800" title={t("cdrFiles.ratedCostHint")}>{money(f.rated_cost, f.rated_currency)}</p>
                      <p className="text-xs text-emerald-700" title={t("cdrFiles.ratedBilledHint")}>{t("cdrFiles.ratedBilled", { n: money(f.rated_billed ?? 0, f.rated_currency) })}</p>
                      {f.rated_missing > 0 && (
                        <button type="button" onClick={() => setGapsOf(f)} className="block w-full text-right text-xs font-medium text-amber-700 underline decoration-dotted underline-offset-2 hover:text-amber-900">
                          {t("cdrFiles.ratedMissing", { n: f.rated_missing })}
                        </button>
                      )}
                    </>
                  ) : <span className="text-slate-400">—</span>}
                </td>
                <td className="whitespace-nowrap px-2 py-2 text-slate-600">{fmtDate(f.downloaded_at)}</td>
                <td className="whitespace-nowrap px-6 py-2 text-right">
                  {f.rows_imported > 0 && <button type="button" className="text-xs font-medium text-brand-ink hover:underline" onClick={() => onRecords(f.id)}>{t("cdrFiles.seeRecords")}</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager offset={offset} total={total} onPage={setOffset} />
      {gapsOf && <MissingRatesDialog fileId={gapsOf.id} title={t("cdrFiles.missing.titleFile", { name: gapsOf.name })} onClose={() => setGapsOf(null)} />}
      {open && (
        <Modal title={open.name} onClose={() => setOpen(null)} wide>
          <div className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={STATUS_TONE[open.status] ?? "slate"}>{t(`cdrFiles.fileStatus.${open.status}`)}</Badge>
              <span className="text-slate-600">{t("cdrFiles.summary", { total: open.rows_total, added: open.rows_imported, dupes: open.rows_duplicate, bad: open.rows_bad, unmatched: open.rows_unmatched })}</span>
            </div>
            {open.error && <Alert>{open.error}</Alert>}
            <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[8rem_minmax(0,1fr)]">
              <dt className="text-slate-500">{t("cdrFiles.localPath")}</dt><dd className="break-all font-mono text-slate-800">{open.local_path}</dd>
              {open.remote_path && <><dt className="text-slate-500">{t("cdrFiles.remotePath")}</dt><dd className="break-all font-mono text-slate-800">{open.remote_path}</dd></>}
              <dt className="text-slate-500">{t("cdrFiles.fetched")}</dt><dd>{fmtDate(open.downloaded_at)}</dd>
              <dt className="text-slate-500">{t("cdrFiles.read")}</dt><dd>{fmtDate(open.imported_at)}</dd>
            </dl>
            {open.bad_lines.length > 0 && (
              <div>
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("cdrFiles.badLines")}</p>
                <ul className="max-h-60 overflow-auto rounded-xl bg-red-50 p-3 text-xs text-red-800">
                  {open.bad_lines.map((b, i) => <li key={i}>{t("cdrFiles.line", { n: String(b.line ?? "") })}: {String(b.error ?? "")}</li>)}
                </ul>
              </div>
            )}
            {again.error && <Alert>{again.error.message}</Alert>}
            {rights.manage && open.status !== "imported" && (
              <Button type="button" variant="secondary" busy={again.isPending} onClick={() => again.mutate(open.id)}>{t("cdrFiles.importAgain")}</Button>
            )}
            {open.status !== "imported" && <p className="text-xs text-slate-500">{t("cdrFiles.importAgainHint")}</p>}
          </div>
        </Modal>
      )}
    </Card>
  );
}

function RecordsTable({ supplierId, fileId, onClearFile }: { supplierId: string; fileId: string; onClearFile: () => void }) {
  const t = useT();
  const [match, setMatch] = useState("");
  const [type, setType] = useState("");
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);
  const [from, setFrom] = useState(() => new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10));
  const [to, setTo] = useState("");
  const query = {
    supplier_id: supplierId || undefined, file_id: fileId || undefined, match: (match || undefined) as never,
    day_from: fileId ? undefined : from || undefined, day_to: fileId ? undefined : to || undefined,
    usage_type: (type || undefined) as never, q: q || undefined, offset, limit: PAGE,
  };
  const recs = useQuery({
    queryKey: cdrKeys.records(query), placeholderData: keepPreviousData,
    queryFn: () => call(api.GET("/api/v1/supplier-cdr/records", { params: { query } })),
  });
  return (
    <Card>
      {fileId && (
        <div className="mb-3"><Badge tone="blue">{t("cdrFiles.oneFile")}</Badge>{" "}
          <button type="button" className="text-xs font-medium text-brand-ink hover:underline" onClick={onClearFile}>{t("cdrFiles.allFiles")}</button>
        </div>
      )}
      <div className="mb-4 grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <Field label={t("cdrFiles.searchSim")} value={q} placeholder="8944…" onChange={(e) => { setQ(e.target.value.replace(/\D/g, "")); setOffset(0); }} />
        <Select label={t("cdrFiles.type")} value={type} onChange={(e) => { setType(e.target.value); setOffset(0); }}
          options={[{ value: "", label: t("cdrFiles.all") }, ...["data", "voice", "sms"].map((x) => ({ value: x, label: t(`cdrFiles.usage.${x}`) }))]} />
        <Select label={t("cdrFiles.sim")} value={match} onChange={(e) => { setMatch(e.target.value); setOffset(0); }}
          options={[{ value: "", label: t("cdrFiles.all") }, { value: "matched", label: t("cdrFiles.matched") }, { value: "unmatched", label: t("cdrFiles.unmatched") }]} />
        <Field label={t("cdrFiles.dayFrom")} type="date" value={fileId ? "" : from} disabled={!!fileId} onChange={(e) => { setFrom(e.target.value); setOffset(0); }} />
        <Field label={t("cdrFiles.dayTo")} type="date" value={fileId ? "" : to} disabled={!!fileId} onChange={(e) => { setTo(e.target.value); setOffset(0); }} />
      </div>
      <div data-tour="cdr-records" className="-mx-6 overflow-x-auto">
        <table className="w-full min-w-[64rem] text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="px-6 py-2 font-medium">{t("cdrFiles.when")}</th>
              <th className="px-2 py-2 font-medium">{t("cdrFiles.sim")}</th>
              <th className="px-2 py-2 font-medium">{t("cdrFiles.type")}</th>
              <th className="px-2 py-2 text-right font-medium">{t("cdrFiles.usageCol")}</th>
              <th className="px-2 py-2 font-medium">{t("cdrFiles.where")}</th>
              <th className="px-2 py-2 font-medium">{t("cdrFiles.plan")}</th>
              <th className="px-2 py-2 text-right font-medium">{t("cdrFiles.rated")}</th>
              <th className="px-6 py-2 font-medium">{t("cdrFiles.recordId")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {recs.isPending ? <EmptyRow cols={8}><Spinner /></EmptyRow> : !recs.data?.items.length ? (
              <EmptyRow cols={8}>{t("cdrFiles.noRecords")}</EmptyRow>
            ) : recs.data.items.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap px-6 py-2 text-slate-600">{fmtDate(r.started_at)}</td>
                <td className="px-2 py-2">
                  <span className="font-mono text-xs text-slate-800">{r.iccid ?? r.imsi ?? r.msisdn}</span>
                  {r.match_status === "unmatched" && <span className="ml-2"><Badge tone="amber">{t("cdrFiles.unmatched")}</Badge></span>}
                  {r.match_status === "mvno" && <span className="ml-2"><Badge tone="blue">{t("mvno.title")}</Badge></span>}
                </td>
                <td className="px-2 py-2">{t(`cdrFiles.usage.${r.usage_type}`)}</td>
                <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
                  {r.usage_type === "data" ? fmtBytes(r.bytes_total) : r.usage_type === "voice" ? t("cdrFiles.secs", { n: r.seconds }) : t("cdrFiles.smsN", { n: r.events })}
                  {r.bytes_billable != null && r.bytes_billable !== r.bytes_total && (
                    <p className="text-xs text-slate-500">{t("cdrFiles.billed", { n: fmtBytes(r.bytes_billable) })}</p>
                  )}
                </td>
                <td className="px-2 py-2 text-slate-600">{[r.country_iso2, r.network ?? r.mccmnc].filter(Boolean).join(" · ") || "—"}</td>
                <td className="px-2 py-2">
                  {r.active_addon_id || r.active_addon_name ? (
                    <>
                      <p className="text-slate-700">{r.active_addon_name ?? r.active_addon_id}</p>
                      {r.active_addon_name && r.active_addon_id && <p className="font-mono text-[11px] text-slate-500">{r.active_addon_id}</p>}
                      {r.match_status === "matched" && !r.customer_service_id && <Badge tone="amber">{t("cdrFiles.noPlanLink")}</Badge>}
                    </>
                  ) : "—"}
                </td>
                <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
                  {r.rated_cost != null ? (
                    <>
                      <p className="text-slate-800">{money(r.rated_cost, null, 4)}</p>
                      {!!r.rated_billed && <p className="text-xs text-emerald-700">{t("cdrFiles.ratedBilled", { n: money(r.rated_billed, null, 4) })}</p>}
                      {r.rated_missing > 0 && <Badge tone="amber">{t("cdrFiles.noRate")}</Badge>}
                    </>
                  ) : <span className="text-slate-400">—</span>}
                </td>
                <td className="px-6 py-2 font-mono text-xs text-slate-500">{r.supplier_event_id ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager offset={offset} total={recs.data?.total ?? 0} onPage={setOffset} />
    </Card>
  );
}

function Pager({ offset, total, onPage }: { offset: number; total: number; onPage: (o: number) => void }) {
  const t = useT();
  if (total <= PAGE) return total ? <p className="mt-3 text-xs text-slate-500">{t("cdrFiles.shown", { from: 1, to: total, total })}</p> : null;
  return (
    <div className="mt-3 flex items-center gap-2 text-xs text-slate-500">
      <span>{t("cdrFiles.shown", { from: offset + 1, to: Math.min(offset + PAGE, total), total })}</span>
      <Button type="button" variant="secondary" className="ml-auto" disabled={offset === 0} onClick={() => onPage(Math.max(0, offset - PAGE))}>{t("cdrFiles.prev")}</Button>
      <Button type="button" variant="secondary" disabled={offset + PAGE >= total} onClick={() => onPage(offset + PAGE)}>{t("cdrFiles.next2")}</Button>
    </div>
  );
}

/** An amount with its currency, e.g. "2.4504 USD". */
function money(v: number, currency?: string | null, digits = 2): string {
  const n = v.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 4) });
  return currency ? `${n} ${currency}` : n;
}
