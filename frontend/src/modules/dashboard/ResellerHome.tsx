import { CardSim } from "lucide-react";
import { useT } from "@/i18n";
import { ResellerStock } from "@/modules/network/ResellerStock";

/** A reseller's dashboard: the SIMs and plans the account above gave it, read only. */
export function ResellerHome({ tenantId }: { tenantId: string }) {
  const t = useT();
  return (
    <section className="mb-8" data-tour="reseller-home">
      <div className="mb-3 flex items-center gap-2">
        <CardSim className="size-5 text-slate-400" />
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900">{t("resellerStock.dashTitle")}</h2>
          <p className="text-sm text-slate-500">{t("resellerStock.dashSubtitle")}</p>
        </div>
      </div>
      <ResellerStock tenantId={tenantId} own />
    </section>
  );
}
