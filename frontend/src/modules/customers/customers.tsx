import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, call, type Schemas } from "@/api/client";

export type CustomerAccount = Schemas["CustomerAccount"];
export type CustomerRow = Schemas["CustomerRow"];
export type CustomerDetail = Schemas["CustomerDetail"];
export type Service = Schemas["ServiceOut"];
export type DataSettings = Schemas["DataSettings"];
export type DataSettingsOut = Schemas["DataSettingsOut"];
export type FieldMode = Schemas["FieldModes"]["data"];

export const SERVICE_STATUSES = ["pending_kyc", "awaiting_stock", "ready", "active", "expired", "suspended", "cancelled"] as const;
export const KYC_STATUSES = ["none", "submitted", "approved", "rejected"] as const;

export const customerKeys = {
  all: ["customers"] as const,
  accounts: ["customers", "accounts"] as const,
  list: (tenant: string, q: string, kyc: string, page: number) => ["customers", "list", tenant, q, kyc, page] as const,
  services: (tenant: string, status: string, q: string, expiring: boolean) => ["customers", "services", tenant, status, q, expiring] as const,
  settings: (tenant: string) => ["customers", "settings", tenant] as const,
  one: (id: string) => ["customers", "one", id] as const,
};

const tenantParam = (tenant: string) => (tenant ? { tenant_id: tenant } : {});

export function useCustomerAccounts() {
  return useQuery({ queryKey: customerKeys.accounts, queryFn: () => call(api.GET("/api/v1/customers/accounts")) });
}

export function useCustomers(tenant: string, q: string, kyc: string, page: number) {
  return useQuery({
    queryKey: customerKeys.list(tenant, q, kyc, page),
    queryFn: () => call(api.GET("/api/v1/customers", { params: { query: { ...tenantParam(tenant), q: q || undefined, kyc: kyc || undefined, page, size: 50 } } })),
  });
}

export function useServices(tenant: string, status: string, q: string, expiring: boolean) {
  return useQuery({
    queryKey: customerKeys.services(tenant, status, q, expiring),
    queryFn: () => call(api.GET("/api/v1/customers/services", { params: { query: { ...tenantParam(tenant), status: status || undefined, q: q || undefined, expiring_days: expiring ? 7 : undefined } } })),
  });
}

export function useDataSettings(tenant: string) {
  return useQuery({
    queryKey: customerKeys.settings(tenant),
    queryFn: () => call(api.GET("/api/v1/customers/settings", { params: { query: tenantParam(tenant) } })),
  });
}

export function useCustomer(id: string) {
  return useQuery({
    queryKey: customerKeys.one(id),
    enabled: !!id,
    queryFn: () => call(api.GET("/api/v1/customers/{customer_id}", { params: { path: { customer_id: id } } })),
  });
}

/** After a change: refresh everything about customers (lists, counts, the open customer). */
export function useCustomersChanged() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: customerKeys.all });
}

export function statusTone(status: string): "slate" | "green" | "red" | "amber" | "blue" {
  switch (status) {
    case "active":
    case "approved":
      return "green";
    case "ready":
      return "blue";
    case "pending_kyc":
    case "awaiting_stock":
    case "submitted":
    case "suspended":
      return "amber";
    case "cancelled":
    case "rejected":
    case "blocked":
      return "red";
    default:
      return "slate";
  }
}

export function fmtData(mb: number | null | undefined) {
  if (mb == null) return "—";
  return mb >= 1024 ? `${+(mb / 1024).toFixed(2)} GB` : `${+mb.toFixed(0)} MB`;
}

export const fmtDay = (s: string | null | undefined) => (s ? new Date(s).toLocaleDateString() : "—");
