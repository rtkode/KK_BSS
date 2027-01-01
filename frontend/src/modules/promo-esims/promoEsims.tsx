import { useQuery, useQueryClient } from "@tanstack/react-query";
import { QrCode } from "lucide-react";
import { Link } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { useCan } from "@/app/access";
import { useT } from "@/i18n";
import { cx } from "@/ui";
import { usePartnerScope } from "@/modules/network/scope";
import { fmtDay } from "@/modules/suppliers/rates";

export type PromoBatch = Schemas["PromoEsimBatchOut"];
export type PromoRow = Schemas["PromoEsimRow"];
export type PromoPlan = Schemas["PromoEsimPlan"];
export type EsimAccount = Schemas["PromoEsimAccount"];
/** Where one eSIM given to a brand stands. */
export type EsimState = PromoRow["state"];
export const ESIM_STATES: EsimState[] = ["issued", "opened", "activated", "expired", "returned"];

export const promoEsimKeys = {
  all: ["promo-esims"] as const,
  accounts: ["promo-esims", "accounts"] as const,
  list: (id: string) => ["promo-esims", id] as const,
};

export const usePromoEsimAccounts = () =>
  useQuery({ queryKey: promoEsimKeys.accounts, queryFn: () => call(api.GET("/api/v1/promo-esims")) });

export const usePromoEsims = (tenantId: string) =>
  useQuery({ queryKey: promoEsimKeys.list(tenantId), queryFn: () => call(api.GET("/api/v1/promo-esims/{tenant_id}", { params: { path: { tenant_id: tenantId } } })) });

/** After eSIMs were issued, activated or taken back: stock, the partner's page and reports move too. */
export function usePromoEsimsChanged() {
  const qc = useQueryClient();
  return () => { for (const k of ["promo-esims", "inventory", "partners", "reports", "wallets"]) void qc.invalidateQueries({ queryKey: [k] }); };
}

/** Addresses, kept inside the partner's workspace when the page is in one. */
export function usePromoEsimLinks() {
  const scope = usePartnerScope();
  return {
    list: (tenantId: string) => scope ? `${scope.base}?tab=promoEsims` : `/promo-esims?tenant=${tenantId}`,
    issue: (tenantId: string, id: string) => scope ? `${scope.base}/promo-esims/${id}` : `/promo-esims/${tenantId}/${id}`,
    /** The voucher studio, for an issue or (without one) for the partner's designs. */
    vouchers: (tenantId: string, id?: string) => `${scope ? `${scope.base}/promo-esims` : `/promo-esims/${tenantId}`}${id ? `/${id}` : ""}/vouchers`,
  };
}

/** The last day of an issue: it ends with that day in UTC. */
export const lastDay = (iso: string) => fmtDay(iso.slice(0, 10));
export const daysLeft = (iso: string) => Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);

const LOOK: Record<EsimState, { chip: string; dot: string }> = {
  issued: { chip: "bg-sky-50 text-sky-800 ring-sky-600/20", dot: "bg-sky-500" },
  opened: { chip: "bg-indigo-50 text-indigo-800 ring-indigo-600/20", dot: "bg-indigo-500" },
  activated: { chip: "bg-emerald-50 text-emerald-800 ring-emerald-600/20", dot: "bg-emerald-500" },
  expired: { chip: "bg-amber-50 text-amber-800 ring-amber-600/20", dot: "bg-amber-500" },
  returned: { chip: "bg-slate-100 text-slate-600 ring-slate-500/20", dot: "bg-slate-400" },
};
export const stateDot = (s: EsimState) => LOOK[s].dot;

export function EsimStateBadge({ state }: { state: EsimState }) {
  const t = useT();
  return (
    <span className={cx("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset", LOOK[state].chip)}>
      <span className={cx("size-1.5 rounded-full", LOOK[state].dot)} />{t(`promoEsims.state.${state}`)}
    </span>
  );
}

const MARK: Record<string, string> = {
  activated: "bg-emerald-100 text-emerald-700", expired: "bg-amber-100 text-amber-800",
};

/** The small QR code beside an ICCID given to a brand. Its colour follows the eSIM: pink while the
 *  brand has it, green once activated, amber when its time is up. Opens the issue. */
export function PromoMark({ promo }: { promo: Schemas["SimPromo"] }) {
  const t = useT();
  const open = useCan("promo.view");
  const label = t("promoEsims.mark", { brand: promo.brand_name, number: promo.number, state: t(`promoEsims.state.${promo.state}`) });
  const look = cx("inline-flex size-[1.15rem] shrink-0 items-center justify-center rounded", MARK[promo.state] ?? "bg-pink-100 text-pink-700");
  if (!open) return <span title={label} aria-label={label} className={look}><QrCode className="size-3.5" /></span>;
  return (
    <Link to={`/promo-esims/${promo.tenant_id}/${promo.batch_id}`} title={label} aria-label={label} onClick={(e) => e.stopPropagation()}
      className={cx(look, "hover:ring-2 hover:ring-brand/40")}><QrCode className="size-3.5" /></Link>
  );
}
