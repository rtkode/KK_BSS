import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Coins, Crown, Flame, Gem, Gift, Heart, Leaf, Rocket, Star, Zap, type LucideIcon } from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";
import { api, call, type Schemas } from "@/api/client";
import { getLanguage } from "@/i18n";
import { cx } from "@/ui";

export type TokenAccount = Schemas["TokenAccount"];
export type AccountTokens = Schemas["AccountTokensOut"];
export type TokenSettingsOut = Schemas["TokenSettingsOut"];
export type TokenEntry = Schemas["TokenEntryOut"];
export type TokenReport = Schemas["TokenReportOut"];
export type CustomerTokenWallet = Schemas["CustomerTokenWalletOut"];
export type TokenRate = Schemas["TokenRateOut"];

export const ENTRY_KINDS = ["top_up", "bonus", "purchase", "refund", "reversal", "adjustment"] as const;

export const tokenKeys = {
  all: ["tokens"] as const,
  list: ["tokens", "list"] as const,
  one: (tenantId: string) => ["tokens", "one", tenantId] as const,
  wallets: (tenantId: string, search: string, page: number) => ["tokens", "wallets", tenantId, search, page] as const,
  report: (tenantId: string, start: string, end: string, mode: string) => ["tokens", "report", tenantId, start, end, mode] as const,
  customer: (customerId: string) => ["tokens", "customer", customerId] as const,
};

export function useTokenAccounts() {
  return useQuery({ queryKey: tokenKeys.list, queryFn: () => call(api.GET("/api/v1/tokens/accounts")) });
}

export function useTokenAccount(tenantId: string) {
  return useQuery({
    queryKey: tokenKeys.one(tenantId),
    enabled: !!tenantId,
    queryFn: () => call(api.GET("/api/v1/tokens/accounts/{tenant_id}", { params: { path: { tenant_id: tenantId } } })),
  });
}

export function useTokenWallets(tenantId: string, search: string, page: number) {
  return useQuery({
    queryKey: tokenKeys.wallets(tenantId, search, page),
    placeholderData: (prev) => prev,
    queryFn: () => call(api.GET("/api/v1/tokens/accounts/{tenant_id}/wallets", {
      params: { path: { tenant_id: tenantId }, query: { search: search || undefined, page, size: 25 } },
    })),
  });
}

export function useTokenReport(tenantId: string, start: string, end: string, mode: "live" | "test" | "all") {
  return useQuery({
    queryKey: tokenKeys.report(tenantId, start, end, mode),
    placeholderData: (prev) => prev,
    queryFn: () => call(api.GET("/api/v1/tokens/accounts/{tenant_id}/report", {
      params: { path: { tenant_id: tenantId }, query: { start: start || undefined, end: end || undefined, mode } },
    })),
  });
}

export function useCustomerTokens(customerId: string, enabled = true) {
  return useQuery({
    queryKey: tokenKeys.customer(customerId),
    enabled: enabled && !!customerId,
    retry: false,
    queryFn: () => call(api.GET("/api/v1/tokens/customers/{customer_id}", { params: { path: { customer_id: customerId } } })),
  });
}

export function useTokensSaved(tenantId: string) {
  const qc = useQueryClient();
  return (d: AccountTokens) => {
    qc.setQueryData(tokenKeys.one(tenantId), d);
    void qc.invalidateQueries({ queryKey: tokenKeys.list });
    void qc.invalidateQueries({ queryKey: ["tokens", "report", tenantId] });
    void qc.invalidateQueries({ queryKey: ["catalogues"] });
  };
}

/** 1,234.5 tokens: whole numbers without decimals, else two. */
export function fmtTokens(v: number | null | undefined, symbol?: string | null) {
  if (v == null) return "—";
  const whole = Math.abs(v - Math.round(v)) < 1e-9;
  const n = new Intl.NumberFormat(getLanguage(), { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }).format(v);
  return symbol ? `${n} ${symbol}` : n;
}

export function fmtMoney(v: number | null | undefined, currency: string | null | undefined) {
  if (v == null) return "—";
  try {
    return new Intl.NumberFormat(getLanguage(), { style: "currency", currency: currency || "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);
  } catch {
    return `${v.toFixed(2)} ${currency ?? ""}`.trim();
  }
}

/** A money price in tokens, rounded up like the server does (to whole tokens or to 0.01). */
export function toTokens(price: number | null | undefined, rate: Pick<TokenRate, "value" | "decimals"> | null | undefined) {
  if (price == null || !rate || rate.value <= 0) return null;
  const step = rate.decimals === 0 ? 1 : 100;
  // Round the division first so 4.99 / 0.01 doesn't come out as 499.00000001 and round up.
  const raw = Math.round((price / rate.value) * 1e6) / 1e6;
  return Math.ceil(raw * step - 1e-9) / step;
}

const RateContext = createContext<TokenRate | null>(null);

/** Prices inside show their token price too (the catalogue editor). */
export function TokenRateProvider({ rate, children }: { rate: TokenRate | null | undefined; children: ReactNode }) {
  return <RateContext.Provider value={rate ?? null}>{children}</RateContext.Provider>;
}

export const useTokenRate = () => useContext(RateContext);

/** The built-in token icons (the same keys as the server's and the shop kit's). */
export const TOKEN_ICONS: [string, LucideIcon][] = [
  ["coin", Coins], ["star", Star], ["gem", Gem], ["bolt", Zap], ["crown", Crown],
  ["heart", Heart], ["leaf", Leaf], ["flame", Flame], ["rocket", Rocket], ["gift", Gift],
];

/** The token's picture: a built-in icon, or the partner's uploaded image. */
export function TokenIcon({ icon, url, className }: { icon?: string | null; url?: string | null; className?: string }) {
  if (icon === "image" && url) return <img src={url} alt="" className={cx("shrink-0 rounded-full object-cover", className)} />;
  const Icon = TOKEN_ICONS.find(([k]) => k === icon)?.[1] ?? Coins;
  return <Icon className={className} />;
}

export function uploadTokenIcon(tenantId: string, f: File) {
  const body = new FormData();
  body.append("file", f);
  return call(api.POST("/api/v1/tokens/accounts/{tenant_id}/icon", {
    params: { path: { tenant_id: tenantId } }, body: body as never, bodySerializer: (b) => b as unknown as FormData,
  }));
}

/** "≈ 12 KC" under a price, when the account's tokens are on. */
export function TokenPrice({ price, className }: { price: number | null | undefined; className?: string }) {
  const rate = useTokenRate();
  const v = toTokens(price, rate);
  if (!rate || v == null) return null;
  return (
    <span className={cx("inline-flex items-center gap-0.5 whitespace-nowrap text-[11px] font-medium tabular-nums text-amber-700", className)} title={rate.name}>
      <TokenIcon icon={rate.icon} url={rate.icon_url} className="size-3" />{fmtTokens(v, rate.symbol)}
    </span>
  );
}

export const KIND_TONE: Record<string, string> = {
  top_up: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  bonus: "bg-amber-50 text-amber-800 ring-amber-200",
  purchase: "bg-sky-50 text-sky-700 ring-sky-200",
  refund: "bg-violet-50 text-violet-700 ring-violet-200",
  reversal: "bg-red-50 text-red-700 ring-red-200",
  adjustment: "bg-slate-100 text-slate-700 ring-slate-200",
};
