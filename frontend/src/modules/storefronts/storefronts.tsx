import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, call, type Schemas } from "@/api/client";

export type ShopAccount = Schemas["ShopAccount"];
export type Template = Schemas["ShopTemplateOut"];
export type TemplateVersion = Schemas["TemplateVersionOut"];
export type Storefront = Schemas["StorefrontOut"];
export type StorefrontIn = Schemas["StorefrontIn"];
export type SettingField = Schemas["SettingFieldOut"];
export type ShopCheck = Schemas["ShopCheckOut"];

export const shopKeys = {
  all: ["storefronts"] as const,
  accounts: ["storefronts", "accounts"] as const,
  templates: ["storefronts", "templates"] as const,
  one: (tenantId: string) => ["storefronts", "one", tenantId] as const,
};

export function useShopAccounts() {
  return useQuery({ queryKey: shopKeys.accounts, queryFn: () => call(api.GET("/api/v1/storefronts/accounts")) });
}

export function useTemplates() {
  return useQuery({ queryKey: shopKeys.templates, queryFn: () => call(api.GET("/api/v1/storefronts/templates")) });
}

export function useStorefront(tenantId: string) {
  return useQuery({
    queryKey: shopKeys.one(tenantId),
    enabled: !!tenantId,
    queryFn: () => call(api.GET("/api/v1/storefronts/{tenant_id}", { params: { path: { tenant_id: tenantId } } })),
  });
}

/** Keeps the shop list and this shop in step after a change. */
export function useShopSaved(tenantId: string) {
  const qc = useQueryClient();
  return (s: Storefront) => {
    qc.setQueryData(shopKeys.one(tenantId), s);
    void qc.invalidateQueries({ queryKey: shopKeys.accounts });
    void qc.invalidateQueries({ queryKey: shopKeys.templates });
  };
}

export function useUploadTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ file, notes }: { file: File; notes: string }) => {
      const body = new FormData();
      body.append("file", file);
      if (notes.trim()) body.append("notes", notes.trim());
      return call(api.POST("/api/v1/storefronts/templates", { body: body as never, bodySerializer: (b) => b as unknown as FormData }));
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: shopKeys.all }),
  });
}

/** A template setting's value as the form shows it: what the shop saved, else the default. */
export function initialValue(f: SettingField, saved: Record<string, unknown>): unknown {
  if (Object.prototype.hasOwnProperty.call(saved, f.key) && saved[f.key] !== null) return saved[f.key];
  if (f.default !== undefined && f.default !== null) return f.default;
  if (f.type === "boolean") return false;
  if (f.type === "list") return [];
  return "";
}

/** Fields grouped as the template lists them ("Home", "Contact", ...), in order of first use. */
export function groupFields(fields: SettingField[], other: string): [string, SettingField[]][] {
  const groups = new Map<string, SettingField[]>();
  for (const f of fields) {
    const g = f.group || other;
    groups.set(g, [...(groups.get(g) ?? []), f]);
  }
  return [...groups.entries()];
}

export function kb(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
