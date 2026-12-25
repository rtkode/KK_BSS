import type { Me } from "@/api/client";

/** Rights that open the platform's dashboard (GET /dashboard); each card then follows its own. */
const OPENS = ["platform.settings.view", "tenants.view", "suppliers.view", "inventory.view"];

/** True for platform people who get the platform dashboard: the super admin, and anyone whose
 * role covers partners, suppliers or stock. Everyone else opens on their account's own page. */
export const opsDashboard = (me: Me | null | undefined): boolean =>
  me?.tenant_type === "platform" && OPENS.some((p) => me.permissions.includes(p));

/** How the platform dashboard opens for this person: what they picked, else the key view. A
 * colleague of the super admin who had picked a banner before they could choose the view gets the
 * full one, since only that one has the banner. */
export function dashViewOf(me: Me): "key" | "full" {
  const a = me.appearance;
  if (a?.dashboard_view) return a.dashboard_view;
  const pickedBanner = !!(a?.dashboard_style || a?.dashboard_size);
  return pickedBanner && !me.permissions.includes("platform.settings.view") ? "full" : "key";
}
