import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { ApiError, api, call, setCsrfToken } from "@/api/client";
import { activePortal } from "./portal";

export const keys = {
  setup: ["setup-status"] as const,
  me: ["me"] as const,
  publicBranding: ["branding", "public"] as const,
  publicBrandingFor: (portal: string | null) => ["branding", "public", portal ?? ""] as const,
  branding: ["branding"] as const,
  system: ["system-status"] as const,
  audit: (params: object) => ["audit", params] as const,
  currentBranding: ["branding", "current"] as const,
  tenants: ["tenants"] as const,
  tenant: (id: string) => ["tenants", id] as const,
  users: (tenantId?: string) => ["users", tenantId ?? "own"] as const,
  roles: (tenantId?: string) => ["roles", tenantId ?? "own"] as const,
  permissions: ["permissions"] as const,
  accessMap: ["access-map"] as const,
  menu: ["menu"] as const,
  menuAdmin: ["menu", "admin"] as const,
  credentials: (which: string, tenantId?: string) => ["api-credentials", which, tenantId ?? "own"] as const,
  apiOptions: (which: string, tenantId?: string) => ["api-credentials", "options", which, tenantId ?? "own"] as const,
  b2cSetup: (tenantId?: string) => ["api-credentials", "b2c-setup", tenantId ?? "own"] as const,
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
    // Rights can change while a page is open (a module set to view only): check again when
    // the person comes back to the tab.
    refetchOnWindowFocus: true,
  });
}

/** The sign-in page's branding: the platform's, or the partner's whose page this is (by the
 * address: /p/<portal>, the partner's own domain or sub-domain). */
export function usePublicBranding(enabled: boolean) {
  const { pathname } = useLocation();
  const portal = activePortal(pathname);
  return useQuery({
    queryKey: keys.publicBrandingFor(portal),
    enabled,
    queryFn: () => call(api.GET("/api/v1/branding/public", { params: { query: portal ? { portal } : {} } })),
    staleTime: 5 * 60_000,
    retry: (count, e) => !(e instanceof ApiError && e.status === 404) && count < 1,
  });
}
