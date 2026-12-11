import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Undo2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Card, Modal, Spinner, fmtDate } from "@/ui";
import { FormChip, fmtNum, invKeys, useImports, useInventoryRights, useServiceName, type Batch } from "./inventory";
import { SupplyBadge } from "@/modules/suppliers/suppliers";

/** Every file (and manual or old-system load) that brought SIMs in, with undo. */
export function LoadsTab() {
  const t = useT();
  const rights = useInventoryRights();
  const serviceName = useServiceName();
  const list = useImports();
  const [undo, setUndo] = useState<Batch | null>(null);

  return (
    <Card>
      {list.isPending && <Spinner />}
      {list.error && <Alert>{list.error.message}</Alert>}
      {list.data && (
        <div className="-mx-2 overflow-x-auto">
          <table className="w-full min-w-[56rem] text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-2 py-2">{t("inventory.loads.when")}</th>
                <th className="px-2 py-2">{t("inventory.loads.supplier")}</th>
                <th className="px-2 py-2">{t("inventory.loads.file")}</th>
                <th className="px-2 py-2 text-right">{t("inventory.loads.rows")}</th>
                <th className="px-2 py-2 text-right">{t("inventory.loads.loaded")}</th>
                <th className="px-2 py-2 text-right">{t("inventory.loads.inStock")}</th>
                <th className="px-2 py-2">{t("inventory.loads.status")}</th>
                <th className="px-2 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.map((b) => (
                <tr key={b.id} className="align-top">
                  <td className="whitespace-nowrap px-2 py-2.5 text-xs text-slate-600">{fmtDate(b.created_at)}<div className="text-slate-400">{b.created_by}</div></td>
                  <td className="px-2 py-2.5"><div className="font-medium text-slate-900">{b.supplier_name}</div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500"><FormChip form={b.form_factor} />{b.service_type && serviceName(b.service_type)}<SupplyBadge type={b.supply_type} show={b.supply_type !== "travel"} /></div></td>
                  <td className="max-w-[16rem] px-2 py-2.5">
                    <div className="truncate text-slate-800">{b.filename ?? t(`inventory.source.${b.source}`)}</div>
                    {b.reference && <div className="font-mono text-xs text-slate-500">{b.reference}</div>}
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums text-slate-600">{fmtNum(b.rows)}</td>
                  <td className="px-2 py-2.5 text-right tabular-nums">
                    <Link to={`/inventory?tab=sims&batch_id=${b.id}`} className="font-semibold text-slate-900 hover:underline">{fmtNum(b.loaded)}</Link>
                    {(b.updated > 0 || b.skipped > 0) && <div className="text-[0.7rem] text-slate-500">{[b.updated && t("inventory.loads.updatedN", { count: b.updated }), b.skipped && t("inventory.loads.skippedN", { count: b.skipped })].filter(Boolean).join(" · ")}</div>}
                  </td>
                  <td className="px-2 py-2.5 text-right tabular-nums text-slate-700">{fmtNum(b.in_stock)}</td>
                  <td className="px-2 py-2.5">
                    <Badge tone={b.status === "loaded" ? "green" : b.status === "undone" ? "slate" : "amber"}>{t(`inventory.loads.state.${b.status}`)}</Badge>
                    {b.undone_at && <div className="mt-1 text-[0.7rem] text-slate-500">{fmtDate(b.undone_at)}</div>}
                  </td>
                  <td className="px-2 py-2.5 text-right">
                    {rights.manage && b.status !== "undone" && b.source !== "legacy" && (
                      <button type="button" onClick={() => setUndo(b)} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100">
                        <Undo2 className="h-3.5 w-3.5" /> {t("inventory.loads.undo")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {list.data.length === 0 && <tr><td colSpan={8} className="py-12 text-center text-slate-500">{t("inventory.recent.none")}</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {undo && <UndoDialog batch={undo} onClose={() => setUndo(null)} />}
    </Card>
  );
}

function UndoDialog({ batch, onClose }: { batch: Batch; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const run = useMutation({
    mutationFn: () => call(api.POST("/api/v1/inventory/imports/{batch_id}/undo", { params: { path: { batch_id: batch.id } } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: invKeys.all }),
  });
  return (
    <Modal title={t("inventory.loads.undoTitle")} onClose={onClose}>
      {run.data ? (
        <div className="space-y-4">
          <Alert tone="success">{t("inventory.loads.undone", { removed: fmtNum(run.data.removed), kept: fmtNum(run.data.kept) })}</Alert>
          <div className="flex justify-end"><Button onClick={onClose}>{t("common.close")}</Button></div>
        </div>
      ) : (
        <div className="space-y-4 text-sm text-slate-700">
          <p>{t("inventory.loads.undoText", { file: batch.filename ?? batch.supplier_name, count: fmtNum(batch.in_stock) })}</p>
          {run.error && <Alert>{run.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
            <Button busy={run.isPending} onClick={() => run.mutate()}><Undo2 className="h-4 w-4" /> {t("inventory.loads.undo")}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
