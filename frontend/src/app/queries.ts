import { useQuery } from "@tanstack/react-query";
import { ApiError, api, call, setCsrfToken } from "@/api/client";

export const keys = {
  setup: ["setup-status"] as const,
  me: ["me"] as const,
  publicBranding: ["branding", "public"] as const,
  branding: ["branding"] as const,
  system: ["system-status"] as const,
  audit: (params: object) => ["audit", params] as const,
  currentBranding: ["branding", "current"] as const,
  tenants: ["tenants"] as const,
  tenant: (id: string) => ["tenants", id] as const,
  users: (tenantId?: string) => ["users", tenantId ?? "own"] as const,
  roles: (tenantId?: string) => ["roles", tenantId ?? "own"] as const,
  permissions: ["permissions"] as const,
  menu: ["menu"] as const,
  menuAdmin: ["menu", "admin"] as const,
  credentials: (tenantId?: string) => ["api-credentials", tenantId ?? "own"] as const,
  apiOptions: (tenantId?: string) => ["api-credentials", "options", tenantId ?? "own"] as const,
  apiRequests: (id: string) => ["api-credentials", "requests", id] as const,
};

/** Branding of the signed-in user's own account (partners see their own look). */
export function useCurrentBranding(enabled = true) {
  return useQuery({
    queryKey: keys.currentBranding,
    enabled,
    queryFn: () => call(api.GET("/api/v1/branding/current")),
    staleTime: 5 * 60_000,
  });
}

export function useTenants(enabled = true) {
  return useQuery({ queryKey: keys.tenants, enabled, queryFn: () => call(api.GET("/api/v1/tenants")) });
}

export function useSetupStatus() {
  return useQuery({
    queryKey: keys.setup,
    queryFn: () => call(api.GET("/api/v1/setup/status")),
    staleTime: 60_000,
  });
}

/** The signed-in user, or null when not signed in. */
export function useMe(enabled = true) {
  return useQuery({
    queryKey: keys.me,
    enabled,
    queryFn: async () => {
      try {
        const me = await call(api.GET("/api/v1/auth/me"));
        setCsrfToken(me.csrf_token);
        return me;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          setCsrfToken(null);
          return null;
        }
        throw e;
      }
    },
    staleTime: 30_000,
  });
}

export function usePublicBranding(enabled: boolean) {
  return useQuery({
    queryKey: keys.publicBranding,
    enabled,
    queryFn: () => call(api.GET("/api/v1/branding/public")),
    staleTime: 5 * 60_000,
  });
}
