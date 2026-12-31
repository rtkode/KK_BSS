import { ChevronRight } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { useT } from "@/i18n";
import { usePartner } from "./partners";
import { partnerArea, partnerScopeOf } from "./scope";

const SUB_AREA: Record<string, string> = { catalogues: "catalogues", promotions: "promotions", "promo-esims": "promoEsims", customers: "customers", "rate-cards": "rates", subscribers: "mvnoSubs", setup: "details" };

/** The header's last crumbs inside a partner: the partner's name, then the area open in it,
 *  instead of a bare "Details" that says nothing about whose page this is. */
export function PartnerHeaderCrumb({ pathname }: { pathname: string }) {
  const t = useT();
  const { search } = useLocation();
  const scope = partnerScopeOf(pathname)!;
  const p = usePartner(scope.tenantId).data;
  const sub = pathname.slice(scope.base.length).split("/")[1];
  const area = sub ? SUB_AREA[sub] : new URLSearchParams(search).get("tab");
  const name = p?.name ?? "…";
  if (!area || area === "overview") return <span className="truncate font-medium text-slate-900">{name}</span>;
  return (
    <>
      <Link to={scope.base} className="truncate text-slate-500 hover:text-slate-900">{name}</Link>
      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-300" />
      {sub
        ? <Link to={partnerArea(scope.tenantId, area)} className="truncate font-medium text-slate-900 hover:underline">{t(`partners.tabs.${area}`)}</Link>
        : <span className="truncate font-medium text-slate-900">{t(`partners.tabs.${area}`)}</span>}
    </>
  );
}
