import { Handshake, Network, Truck, type LucideIcon } from "lucide-react";

export type FlowKey = "supplier" | "partner" | "reseller";

/**
 * The workflows an account can watch. Suppliers are run by the platform only (partners never see
 * them in the app), and a reseller has none of a partner's modules.
 */
export function flowsFor(tenantType: string | undefined): { key: FlowKey; icon: LucideIcon }[] {
  if (tenantType === "platform") return [{ key: "supplier", icon: Truck }, { key: "partner", icon: Network }];
  if (tenantType === "reseller") return [{ key: "reseller", icon: Handshake }];
  return tenantType ? [{ key: "partner", icon: Network }] : [];
}
