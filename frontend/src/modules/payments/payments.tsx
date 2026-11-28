import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, call, type Schemas } from "@/api/client";

export type Provider = Schemas["ProviderOut"];
export type Gateway = Schemas["GatewayOut"];
export type GatewayUpdate = Schemas["GatewayUpdateIn"];
export type PayAccount = Schemas["PayAccount"];
export type AccountPayments = Schemas["AccountPaymentsOut"];
export type AccountGateway = Schemas["AccountGatewayOut"];
export type FieldValue = Schemas["FieldValueOut"];
export type Order = Schemas["OrderOut"];

export const payKeys = {
  all: ["payments"] as const,
  providers: ["payments", "providers"] as const,
  gateways: ["payments", "gateways"] as const,
  gateway: (id: string) => ["payments", "gateway", id] as const,
  gatewayAccounts: (id: string) => ["payments", "gateway", id, "accounts"] as const,
  accounts: ["payments", "accounts"] as const,
  account: (tenantId: string) => ["payments", "account", tenantId] as const,
};

/** The set-up steps of a gateway in Master data, in order. */
export const GATEWAY_STEPS = ["provider", "requirements", "options", "review"] as const;
export type GatewayStep = (typeof GATEWAY_STEPS)[number];

export function useProviders() {
  return useQuery({ queryKey: payKeys.providers, queryFn: () => call(api.GET("/api/v1/payments/providers")) });
}

export function useGateways() {
  return useQuery({ queryKey: payKeys.gateways, queryFn: () => call(api.GET("/api/v1/payments/gateways")) });
}

export function useGateway(id: string | undefined) {
  return useQuery({
    queryKey: payKeys.gateway(id ?? ""),
    enabled: !!id,
    queryFn: () => call(api.GET("/api/v1/payments/gateways/{gateway_id}", { params: { path: { gateway_id: id! } } })),
  });
}

export function useGatewayAccounts(id: string | undefined) {
  return useQuery({
    queryKey: payKeys.gatewayAccounts(id ?? ""),
    enabled: !!id,
    queryFn: () => call(api.GET("/api/v1/payments/gateways/{gateway_id}/accounts", { params: { path: { gateway_id: id! } } })),
  });
}

export function usePayAccounts() {
  return useQuery({ queryKey: payKeys.accounts, queryFn: () => call(api.GET("/api/v1/payments/accounts")) });
}

export function useAccountPayments(tenantId: string) {
  return useQuery({
    queryKey: payKeys.account(tenantId),
    enabled: !!tenantId,
    queryFn: () => call(api.GET("/api/v1/payments/accounts/{tenant_id}", { params: { path: { tenant_id: tenantId } } })),
  });
}

/** Keeps the gateway list and this gateway in step after a change. */
export function useGatewaySaved() {
  const qc = useQueryClient();
  return (g: Gateway) => {
    qc.setQueryData(payKeys.gateway(g.id), g);
    void qc.invalidateQueries({ queryKey: payKeys.gateways });
  };
}

/** After a change to an account's payment settings: refresh it and the lists. */
export function useAccountSaved(tenantId: string) {
  const qc = useQueryClient();
  return (data?: AccountPayments) => {
    if (data) qc.setQueryData(payKeys.account(tenantId), data);
    else void qc.invalidateQueries({ queryKey: payKeys.account(tenantId) });
    void qc.invalidateQueries({ queryKey: payKeys.accounts });
    void qc.invalidateQueries({ queryKey: payKeys.gateways });
  };
}

export function money(amount: string | number, currency: string) {
  const n = typeof amount === "string" ? Number(amount) : amount;
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(n);
  } catch {
    return `${n.toFixed(2)} ${currency}`;
  }
}
