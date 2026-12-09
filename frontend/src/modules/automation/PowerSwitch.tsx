import { useMutation } from "@tanstack/react-query";
import { Power } from "lucide-react";
import { useState } from "react";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Modal, cx } from "@/ui";
import { useAutomationChanged, type Overview } from "./automation";

function usePower() {
  const changed = useAutomationChanged();
  return useMutation({
    mutationFn: (on: boolean) => call(api.PUT("/api/v1/automation/power", { body: { agents_on: on } })),
    onSuccess: () => void changed(),
  });
}

/** The master switch: every agent of the account off (or back on) at once. Switching off asks
 * first, because the open issues are closed and nothing is checked until it is back on. */
export function PowerSwitch({ d }: { d: Overview }) {
  const t = useT();
  const power = usePower();
  const [ask, setAsk] = useState(false);
  const on = d.settings.agents_on;
  if (!d.can_manage) return null;
  return (
    <>
      <label data-tour="automation-power" className={cx("inline-flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm font-medium transition",
        on ? "border-slate-200 bg-white text-slate-700" : "border-amber-300 bg-amber-50 text-amber-800")}>
        <input type="checkbox" role="switch" aria-label={t("automation.power.label")} className="peer sr-only" checked={on} disabled={power.isPending}
          onChange={(e) => { if (e.target.checked) power.mutate(true); else setAsk(true); }} />
        <span className="relative h-5 w-9 rounded-full bg-slate-300 transition after:absolute after:left-0.5 after:top-0.5 after:size-4 after:rounded-full after:bg-white after:transition peer-checked:bg-emerald-500 peer-checked:after:translate-x-4" />
        {on ? t("automation.power.on") : t("automation.power.off")}
      </label>
      {ask && (
        <Modal title={t("automation.power.confirmTitle")} onClose={() => setAsk(false)}>
          <p className="text-sm text-slate-600">{t("automation.power.confirmText")}</p>
          {d.open_issues > 0 && <p className="mt-2 text-sm text-slate-600">{t("automation.power.confirmIssues", { count: d.open_issues })}</p>}
          {power.error && <div className="mt-3"><Alert>{power.error.message}</Alert></div>}
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAsk(false)}>{t("common.cancel")}</Button>
            <Button busy={power.isPending} onClick={() => power.mutate(false, { onSuccess: () => setAsk(false) })}>
              <Power className="size-4" />{t("automation.power.confirm")}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}

/** Shown while every agent is switched off. */
export function PowerOffNotice({ d }: { d: Overview }) {
  const t = useT();
  const power = usePower();
  if (d.settings.agents_on) return null;
  return (
    <div className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <Power className="size-5 shrink-0 text-amber-600" />
      <span className="min-w-0 flex-1"><b className="font-semibold">{t("automation.power.offTitle")}</b> {t("automation.power.offText")}</span>
      {d.can_manage && <Button busy={power.isPending} onClick={() => power.mutate(true)}><Power className="size-4" />{t("automation.power.switchOn")}</Button>}
    </div>
  );
}
