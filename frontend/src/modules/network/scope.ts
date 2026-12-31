import { matchPath, useLocation } from "react-router-dom";

/**
 * The partner workspace: once a partner is opened, everything of that partner (its catalogues,
 * promotions, shop, customers, rate cards) opens under /network/<partner>/..., so the partner bar
 * stays on screen, the menu keeps "Partner network" lit, and every back button leads up one level
 * inside the partner (item -> area -> partner home -> partner list) instead of into the
 * stand-alone modules.
 *
 * Shared pages (catalogue list, editors, customer list...) call `useAccountLinks()` for their
 * links: inside a partner they get the partner's addresses, anywhere else the usual module ones.
 */
export type PartnerScope = { tenantId: string; base: string };

const NOT_A_PARTNER = new Set(["new"]);

/** The partner whose workspace the page on screen belongs to, if any. */
export function partnerScopeOf(pathname: string): PartnerScope | null {
  const m = matchPath("/network/:tenantId/*", pathname) ?? matchPath("/network/:tenantId", pathname);
  const id = m?.params.tenantId;
  if (!id || NOT_A_PARTNER.has(id)) return null;
  return { tenantId: id, base: `/network/${id}` };
}

export function usePartnerScope(): PartnerScope | null {
  return partnerScopeOf(useLocation().pathname);
}

/** The address of one area (a tab) of a partner's page; "overview" is the partner's home. */
export const partnerArea = (tenantId: string, area: string, extra?: Record<string, string>) => {
  const q = new URLSearchParams(area === "overview" ? extra : { tab: area, ...extra }).toString();
  return `/network/${tenantId}${q ? `?${q}` : ""}`;
};

/** Links to an account's catalogues, promotions, shop and customers, kept inside the partner
 *  workspace when the page is in one. */
export function useAccountLinks() {
  const scope = usePartnerScope();
  const b = scope?.base;
  return {
    scope,
    catalogues: (tenantId: string) => b ? `${b}?tab=catalogues` : `/catalogues?tenant=${tenantId}`,
    catalogue: (id: string, step?: number) => `${b ? `${b}/catalogues/${id}` : `/catalogues/${id}`}${step !== undefined ? `?step=${step}` : ""}`,
    newCatalogue: (tenantId: string) => b ? `${b}/catalogues/new` : `/catalogues/new?tenant=${tenantId}`,
    plans: (tenantId: string) => b ? `${b}/catalogues/plans` : `/catalogues/plans?tenant=${tenantId}`,
    promotions: (tenantId: string) => b ? `${b}?tab=promotions` : `/promotions?tenant=${tenantId}`,
    promotion: (id: string, step?: number) => `${b ? `${b}/promotions/${id}` : `/promotions/${id}`}${step !== undefined ? `?step=${step}` : ""}`,
    newPromotion: (tenantId: string) => b ? `${b}/promotions/new` : `/promotions/new?tenant=${tenantId}`,
    storefront: (tenantId: string, section?: string) => b
      ? `${b}?tab=storefront${section ? `&section=${section}` : ""}`
      : `/storefronts/${tenantId}${section ? `?section=${section}` : ""}`,
    builder: (tenantId: string) => `/storefronts/${tenantId}/builder${b ? "?from=partner" : ""}`,
    customers: (tenantId: string) => b ? `${b}?tab=customers` : `/customers?account=${tenantId}`,
    engagement: (tenantId: string) => b ? `${b}?tab=engagement` : `/engagement?account=${tenantId}`,
    customer: (id: string) => b ? `${b}/customers/${id}` : `/customers/${id}`,
  };
}
