import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, call, type Schemas } from "@/api/client";
import { getLanguage } from "@/i18n";

export type WalletRow = Schemas["WalletOut"];
export type WalletList = Schemas["WalletList"];
export type WalletDetail = Schemas["WalletDetail"];
export type WalletEntry = Schemas["EntryOut"];
export type WalletMe = Schemas["MeOut"];
export type WalletState = WalletRow["state"];

export const walletKeys = {
  all: ["wallets"] as const,
  list: ["wallets", "list"] as const,
  me: ["wallets", "me"] as const,
  one: (tenantId: string) => ["wallets", "one", tenantId] as const,
  entries: (tenantId: string, kind: string, service: string) => ["wallets", "entries", tenantId, kind, service] as const,
};

export const ENTRY_KINDS = ["top_up", "sale", "refund", "adjustment"] as const;

export const SERVICES = ["esim", "mvno"] as const;
export type Service = (typeof SERVICES)[number];

export function useWallets(enabled = true) {
  return useQuery({ queryKey: walletKeys.list, enabled, queryFn: () => call(api.GET("/api/v1/wallets")) });
}

export function useWallet(tenantId: string) {
  return useQuery({
    queryKey: walletKeys.one(tenantId),
    enabled: !!tenantId,
    queryFn: () => call(api.GET("/api/v1/wallets/{tenant_id}", { params: { path: { tenant_id: tenantId } } })),
  });
}

/** The signed-in account's own wallet state, for the notice at the top of every page. */
export function useMyWallet(enabled: boolean) {
  return useQuery({
    queryKey: walletKeys.me,
    enabled,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    queryFn: () => call(api.GET("/api/v1/wallets/me")),
  });
}

export function useWalletSaved(tenantId: string) {
  const qc = useQueryClient();
  return (d: WalletDetail) => {
    qc.setQueryData(walletKeys.one(tenantId), d);
    void qc.invalidateQueries({ queryKey: walletKeys.list });
    void qc.invalidateQueries({ queryKey: walletKeys.me });
    void qc.invalidateQueries({ queryKey: ["wallets", "entries", tenantId] });
  };
}

export function fmtMoney(v: number | null | undefined, currency: string) {
  if (v == null) return "—";
  try {
    return new Intl.NumberFormat(getLanguage(), { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);
  } catch {
    return `${v.toFixed(2)} ${currency}`;
  }
}

export const STATE_TONE: Record<WalletState, { badge: "green" | "amber" | "red"; ring: string; bar: string; soft: string }> = {
  ok: { badge: "green", ring: "ring-emerald-200", bar: "bg-emerald-500", soft: "bg-emerald-50 text-emerald-700" },
  low: { badge: "amber", ring: "ring-amber-200", bar: "bg-amber-500", soft: "bg-amber-50 text-amber-800" },
  paused: { badge: "red", ring: "ring-red-200", bar: "bg-red-500", soft: "bg-red-50 text-red-700" },
};

/** What the wallet's balance means in one or two words: empty hides the shop's plans. */
export const moodOf = (w: WalletRow) => (w.balance <= 0 ? "empty" : w.state);

/** Where one account's wallet is, opened on its orders (or those of one service). */
export function walletLink(w: WalletRow, show: "orders" | Service = "orders") {
  return w.own ? `/wallets?show=${show}` : `/network/${w.tenant_id}?tab=wallet&show=${show}`;
}

/** How full the wallet looks: against twice the alert level, or the last top-up's size. */
export function fillPct(w: WalletRow) {
  if (w.available <= 0) return 0;
  const scale = w.threshold ? w.threshold * 2 : Math.max(w.balance, w.available);
  return Math.max(4, Math.min(100, Math.round((w.available / (scale || 1)) * 100)));
}
