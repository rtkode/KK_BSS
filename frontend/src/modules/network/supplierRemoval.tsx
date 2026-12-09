import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api, call } from "@/api/client";
import { OfflineConfirm, isOfflineConflict, type OfflineImpact } from "@/modules/suppliers/OfflineConfirm";
import type { Partner } from "./partners";

/**
 * Saving a partner's suppliers. Leaving one out takes the catalogues on sale on it offline (for
 * the partner and the accounts below it), so that is shown first and has to be confirmed; with
 * nothing on sale it saves straight away.
 */
export function useSupplierSave(p: Partner, value: Set<string>, onSaved: (p: Partner) => void) {
  const [impact, setImpact] = useState<OfflineImpact | null>(null);
  const ids = () => [...value];
  const save = useMutation({
    mutationFn: (confirm: boolean) => call(api.PUT("/api/v1/partners/{tenant_id}/suppliers", { params: { path: { tenant_id: p.id } }, body: { supplier_ids: ids(), confirm_live: confirm } })),
    onSuccess: (saved) => { setImpact(null); onSaved(saved); },
    // Something went on sale since the check (another tab): show what goes offline now.
    onError: (e) => { if (isOfflineConflict(e)) check.mutate(); },
  });
  const check = useMutation({
    mutationFn: () => call(api.POST("/api/v1/partners/{tenant_id}/suppliers/impact", { params: { path: { tenant_id: p.id } }, body: { supplier_ids: ids(), confirm_live: false } })),
    onSuccess: (found) => {
      if (found.catalogues.length) { save.reset(); setImpact(found); } else save.mutate(false);
    },
  });
  const removing = p.suppliers.some((s) => s.assigned && !value.has(s.id));
  const start = () => (removing ? check.mutate() : save.mutate(false));
  const shownError = save.error && !isOfflineConflict(save.error) ? save.error : check.error;
  const dialog = impact && (
    <OfflineConfirm action="remove" name={p.name} impact={impact} busy={save.isPending}
      error={save.error && !isOfflineConflict(save.error) ? save.error.message : null}
      onConfirm={() => save.mutate(true)} onClose={() => { setImpact(null); save.reset(); }} />
  );
  return { start, busy: save.isPending || check.isPending, error: impact ? null : shownError, dialog };
}
