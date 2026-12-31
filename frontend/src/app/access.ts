import { useLocation } from "react-router-dom";
import { useMe } from "./queries";

/** True when the signed-in person holds any of the permissions (as the server counts them:
 *  a view-only module leaves only its *.view rights). */
export function useCan(...any: string[]): boolean {
  const me = useMe().data;
  return !!me && any.some((p) => me.permissions.includes(p));
}

/** Which rights change things on each area of the app. Longest prefix wins; an area that is
 *  only ever read (reports, audit log) isn't listed. */
const WRITE_RIGHTS: [prefix: string, any: string[]][] = [
  ["/service/tickets/settings", ["tickets.manage"]],
  ["/service/tickets/reports", []],
  ["/service/tickets", ["tickets.work", "tickets.manage"]],
  ["/service/inbox", ["service.agent"]],
  ["/service/alerts", ["service.agent", "service.manage"]],
  ["/service", ["service.manage"]],
  ["/automation/issues", ["automation.issues", "automation.manage"]],
  ["/automation", ["automation.manage"]],
  ["/catalogues", ["catalogue.manage"]],
  ["/promotions", ["promo.manage"]],
  ["/promo-esims", ["promo.manage"]],
  ["/campaigns/contacts", ["campaigns.contacts", "campaigns.manage"]],
  ["/campaigns", ["campaigns.manage"]],
  ["/storefronts", ["storefront.manage", "storefront.customer_data", "storefront.templates"]],
  ["/customers", ["customers.manage"]],
  ["/engagement", ["customers.manage"]],
  ["/payments", ["payments.manage"]],
  ["/wallets", ["wallet.manage"]],
  ["/tokens", ["tokens.manage"]],
  ["/mvno/packages", ["mvno.packages"]],
  ["/mvno/rate-cards", ["mvno.rates"]],
  ["/mvno/sims", ["mvno.stock"]],
  ["/mvno/plans", ["mvno.plans"]],
  ["/mvno/subscribers", ["mvno.subscribers"]],
  ["/mvno/ports", ["mvno.subscribers"]],
  ["/accounts/transactions", ["accounts.manage"]],
  ["/accounts/invoices", ["tenants.rates"]],
  ["/users", ["users.manage"]],
  ["/roles", ["roles.manage"]],
  ["/api-keys", ["api.credentials.manage"]],
  ["/settings/branding", ["branding.manage"]],
  ["/settings/social", ["branding.manage"]],
  ["/settings/appearance", ["branding.manage"]],
  ["/master-data/countries", ["masters.manage"]],
  ["/master-data/regions", ["masters.manage"]],
  // Partners change nothing here except taking stock back from accounts below (tenants.manage).
  ["/inventory", ["inventory.manage", "tenants.manage"]],
  ["/network", ["tenants.manage", "tenants.rates", "modules.manage"]],
];

export function writeRightsFor(path: string): string[] | null {
  let best: [string, string[]] | null = null;
  for (const [prefix, any] of WRITE_RIGHTS) {
    if ((path === prefix || path.startsWith(prefix + "/")) && (!best || prefix.length > best[0].length)) best = [prefix, any];
  }
  return best && best[1].length ? best[1] : null;
}

/** How much the person can do on the page they are on: "full", or "view" with why — the
 *  account's module is set to view only ("account"), or their role only lets them look ("role"). */
export function usePageAccess(): { level: "full" } | { level: "view"; reason: "account" | "role" } {
  const me = useMe().data;
  const path = useLocation().pathname;
  const rights = writeRightsFor(path);
  if (!me || !rights || rights.some((p) => me.permissions.includes(p))) return { level: "full" };
  const account = rights.some((p) => (me.view_only_permissions ?? []).includes(p));
  return { level: "view", reason: account ? "account" : "role" };
}
