import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CircleCheck, FolderSync, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { UsageChips } from "@/modules/usage/usage";
import { MissingRatesDialog } from "./MissingRatesDialog";
import { Alert, Badge, Button, Field, Select, cx, fmtDate } from "@/ui";

export type CdrStatus = Schemas["CdrStatus"];
export type CdrRun = Schemas["RunOut"];

export const cdrKeys = {
  all: ["supplier-cdr"] as const,
  connections: ["supplier-cdr", "connections"] as const,
  status: (connectionId: string) => ["supplier-cdr", "status", connectionId] as const,
  files: (params: object) => ["supplier-cdr", "files", params] as const,
  records: (params: object) => ["supplier-cdr", "records", params] as const,
};

/** sFTP settings shown in their own box (not among the integration's other settings). */
export const CDR_SETTINGS = new Set(["local_folder", "sync_every", "move_to"]);
export const SYNC_EVERY = ["", "15", "60", "360", "720", "1440"] as const;

export function useCdrStatus(supplierId: string, connectionId: string | null | undefined) {
  return useQuery({
    queryKey: cdrKeys.status(connectionId ?? ""),
    enabled: !!connectionId,
    queryFn: () => call(api.GET("/api/v1/supplier-cdr/suppliers/{supplier_id}/connections/{connection_id}", { params: { path: { supplier_id: supplierId, connection_id: connectionId! } } })),
  });
}

export function useSyncNow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ supplierId, connectionId, download = true }: { supplierId: string; connectionId: string; download?: boolean }) =>
      call(api.POST("/api/v1/supplier-cdr/suppliers/{supplier_id}/connections/{connection_id}/sync", {
        params: { path: { supplier_id: supplierId, connection_id: connectionId } }, body: { download },
      })),
    onSettled: () => void qc.invalidateQueries({ queryKey: cdrKeys.all }),
  });
}

/** Set a connection's sync timer (each sync downloads new files, then reads them in). */
export function useSetSchedule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ supplierId, connectionId, every }: { supplierId: string; connectionId: string; every: (typeof SYNC_EVERY)[number] }) =>
      call(api.PUT("/api/v1/supplier-cdr/suppliers/{supplier_id}/connections/{connection_id}/schedule", {
        params: { path: { supplier_id: supplierId, connection_id: connectionId } }, body: { sync_every: every },
      })),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: cdrKeys.all });
      void qc.invalidateQueries({ queryKey: ["suppliers"] });
    },
  });
}

/** "Every hour", "Off"... */
export function useEveryLabel() {
  const t = useT();
  return (m: string | number) => {
    const n = Number(m || 0);
    if (!n) return t("suppliers.cdr.every.off");
    if (n === 1440) return t("suppliers.cdr.every.day");
    if (n === 60) return t("suppliers.cdr.every.hour");
    if (n % 60 === 0) return t("suppliers.cdr.every.hours", { n: n / 60 });
    return t("suppliers.cdr.every.minutes", { n });
  };
}

/** Local folder + schedule of an sFTP connection, with its sync status once it is saved. */
export function CdrBox({ supplierId, connectionId, settings, onSetting, canSync }: {
  supplierId: string; connectionId: string | null; settings: Record<string, string | boolean>;
  onSetting: (key: string, value: string) => void; canSync: boolean;
}) {
  const t = useT();
  const every = useEveryLabel();
  return (
    <div data-tour="api-cdr" className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/50 p-4">
      <div className="flex items-center gap-2">
        <FolderSync className="h-4 w-4 text-sky-700" />
        <p className="text-sm font-semibold text-slate-800">{t("suppliers.cdr.title")}</p>
      </div>
      <p className="text-xs text-slate-600">{t("suppliers.cdr.intro")}</p>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Field label={t("suppliers.cdr.localFolder")} value={String(settings.local_folder ?? "")} placeholder="/var/kkbss/cdr/supplier"
          spellCheck={false} hint={t("suppliers.cdr.localFolderHint")} onChange={(e) => onSetting("local_folder", e.target.value)} />
        <Select label={t("suppliers.cdr.syncEvery")} value={String(settings.sync_every ?? "")} onChange={(e) => onSetting("sync_every", e.target.value)}
          options={SYNC_EVERY.map((x) => ({ value: x, label: every(x) }))} />
        <Field label={t("suppliers.cdr.moveTo")} value={String(settings.move_to ?? "")} placeholder="CDR/processed"
          spellCheck={false} hint={t("suppliers.cdr.moveToHint")} onChange={(e) => onSetting("move_to", e.target.value)} />
      </div>
      {connectionId ? <CdrStatusLine supplierId={supplierId} connectionId={connectionId} canSync={canSync} /> : (
        <p className="text-xs text-slate-500">{t("suppliers.cdr.saveFirst")}</p>
      )}
    </div>
  );
}

function CdrStatusLine({ supplierId, connectionId, canSync }: { supplierId: string; connectionId: string; canSync: boolean }) {
  const t = useT();
  const q = useCdrStatus(supplierId, connectionId);
  const sync = useSyncNow();
  const st = q.data;
  if (!st) return null;
  return (
    <div className="space-y-2 border-t border-sky-100 pt-3 text-xs">
      <FolderLine st={st} />
      <RunLine run={st.last_run} />
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-slate-600">{t("suppliers.cdr.counts", { files: st.files.imported ?? 0, records: st.records, unmatched: st.unmatched })}</span>
        {(st.files.failed ?? 0) > 0 && <Badge tone="red">{t("suppliers.cdr.failedFiles", { n: st.files.failed ?? 0 })}</Badge>}
        <Link to={`/suppliers/cdr?connection=${connectionId}`} className="font-medium text-brand-ink hover:underline">{t("suppliers.cdr.open")}</Link>
        {canSync && (
          <Button type="button" variant="secondary" className="ml-auto" busy={sync.isPending} onClick={() => sync.mutate({ supplierId, connectionId })}>
            <RefreshCw className="h-4 w-4" /> {t("suppliers.cdr.syncNow")}
          </Button>
        )}
      </div>
      {sync.error && <Alert>{sync.error.message}</Alert>}
    </div>
  );
}

export function FolderLine({ st }: { st: CdrStatus }) {
  const t = useT();
  const f = st.folder;
  if (f.error) return <p className="flex items-center gap-1 text-red-700"><AlertTriangle className="h-3.5 w-3.5" /> {f.error}</p>;
  return (
    <p className="flex flex-wrap items-center gap-1 text-slate-600">
      <span>{t(f.default ? "suppliers.cdr.folderDefault" : "suppliers.cdr.folder")}</span>
      <code className="rounded bg-white px-1.5 py-0.5 font-mono text-slate-800 ring-1 ring-slate-200">{f.path}</code>
      {!f.exists ? <span className="text-amber-700">{t("suppliers.cdr.folderMade")}</span>
        : !f.writable ? <span className="text-red-700">{t("suppliers.cdr.folderReadOnly")}</span> : null}
    </p>
  );
}

export function RunLine({ run }: { run: CdrRun | null | undefined }) {
  const t = useT();
  const [gaps, setGaps] = useState(false);
  if (!run) return <p className="text-slate-500">{t("suppliers.cdr.never")}</p>;
  return (
    <p className={cx("flex items-start gap-1", run.ok ? "text-emerald-700" : "text-red-700")}>
      {run.ok ? <CircleCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
      <span>
        {t(run.trigger === "schedule" ? "suppliers.cdr.lastScheduled" : "suppliers.cdr.lastManual", { when: fmtDate(run.started_at) })}{" "}
        <span className="text-slate-600">{run.message}</span>
        {run.usage && <UsageChips u={run.usage} className="mt-0.5 flex" onUnpriced={() => setGaps(true)} />}
      </span>
      {gaps && <MissingRatesDialog runId={run.id} title={t("cdrFiles.missing.titleRun", { when: fmtDate(run.started_at) })} onClose={() => setGaps(false)} />}
    </p>
  );
}

export const fmtBytes = (n: number) => {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toLocaleString(undefined, { maximumFractionDigits: i ? 2 : 0 })} ${u[i]}`;
};
