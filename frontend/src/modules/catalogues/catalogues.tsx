import { useQuery } from "@tanstack/react-query";
import {
  Briefcase, Building2, Compass, Earth, Flag as FlagIcon, Globe2, Heart, Map, MapPin, Mountain, Palmtree, Plane, Rocket, Ship, Smartphone,
  Sparkles, Star, Sun, Wifi, Zap, type LucideIcon,
} from "lucide-react";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Badge, cx } from "@/ui";
import { roundTo } from "@/modules/network/rates";

export type CataloguesOut = Schemas["CataloguesOut"];
export type CatalogueSummary = Schemas["CatalogueSummary"];
export type CatalogueDetail = Schemas["CatalogueDetail"];
export type BundleOut = Schemas["BundleOut"];
export type BaseRates = Schemas["BaseRatesOut"];
export type CountryRate = Schemas["CountryRateOut"];
export type AccountRow = Schemas["AccountRow"];
export type Kind = "global" | "regional" | "single" | "custom";
export type Service = "data" | "full";
export type PriceRule = { kind: "pct" | "amount"; value: number; round?: number | null; charm?: boolean };
export type RateKey = "data_per_mb" | "sms" | "voice_mo" | "voice_mt";
export const RATE_KEYS: RateKey[] = ["data_per_mb", "sms", "voice_mo", "voice_mt"];
export const KINDS: Kind[] = ["single", "regional", "global", "custom"];
export const MB_PER_GB = 1024;

export const catKeys = {
  all: ["catalogues"] as const,
  accounts: ["catalogues", "accounts"] as const,
  list: (tenantId: string) => ["catalogues", "list", tenantId] as const,
  one: (id: string) => ["catalogues", "one", id] as const,
  rates: (tenantId: string, supplierId: string) => ["catalogues", "rates", tenantId, supplierId] as const,
};

export function useCatalogueAccounts() {
  return useQuery({ queryKey: catKeys.accounts, queryFn: () => call(api.GET("/api/v1/catalogues/accounts")) });
}

export function useCatalogues(tenantId: string | undefined) {
  return useQuery({
    queryKey: catKeys.list(tenantId ?? ""),
    enabled: !!tenantId,
    queryFn: () => call(api.GET("/api/v1/catalogues", { params: { query: { tenant_id: tenantId! } } })),
  });
}

export function useCatalogue(id: string | undefined) {
  return useQuery({
    queryKey: catKeys.one(id ?? ""),
    enabled: !!id,
    queryFn: () => call(api.GET("/api/v1/catalogues/{catalogue_id}", { params: { path: { catalogue_id: id! } } })),
  });
}

export function useBaseRates(tenantId: string | undefined, supplierId: string | null | undefined) {
  return useQuery({
    queryKey: catKeys.rates(tenantId ?? "", supplierId ?? ""),
    enabled: !!tenantId && supplierId != null,
    queryFn: () => call(api.GET("/api/v1/catalogues/rates", { params: { query: { tenant_id: tenantId!, supplier_id: supplierId! } } })),
    staleTime: 60_000,
  });
}

// ---------------------------------------------------------------- the cost arithmetic
// Same rules as the server (backend/app/services/catalogues.py): per service, the rate is the
// average over the catalogue's countries (countries with no rate for it are left out); a
// bundle costs data rate x MB (1 GB = 1024 MB) plus, for full service, voice out x minutes and
// SMS rate x messages.

export type Avg = { value: number | null; priced: number; lowest: number | null; highest: number | null; missing: string[] };
export type Avgs = Record<RateKey, Avg>;

export function averages(table: Map<string, CountryRate>, countries: string[]): Avgs {
  const out = {} as Avgs;
  for (const r of RATE_KEYS) {
    const vals: number[] = [];
    const missing: string[] = [];
    for (const iso of countries) {
      const v = table.get(iso)?.rates[r];
      if (v == null) missing.push(iso);
      else vals.push(v);
    }
    out[r] = {
      value: vals.length ? roundTo(vals.reduce((a, b) => a + b, 0) / vals.length, 6) : null,
      priced: vals.length,
      lowest: vals.length ? Math.min(...vals) : null,
      highest: vals.length ? Math.max(...vals) : null,
      missing,
    };
  }
  return out;
}

export type BundleShape = { service: Service; data_amount: number; data_unit: "MB" | "GB"; voice_minutes: number | null; sms_count: number | null };

/** Unlimited data is priced on a usage allowance: by default this many GB for each day the plan lasts (changeable per bundle). */
export const UNLIMITED_GB_PER_DAY = 1;

export const megabytes = (b: Pick<BundleShape, "data_amount" | "data_unit">) => b.data_amount * (b.data_unit === "GB" ? MB_PER_GB : 1);

export function bundleCost(avg: Avgs | null, b: BundleShape, which: "value" | "highest" = "value"): number | null {
  if (!avg) return null;
  const data = avg.data_per_mb[which];
  if (data == null || !(b.data_amount > 0)) return null;
  let total = data * megabytes(b);
  if (b.service === "full") {
    if (b.voice_minutes) {
      const v = avg.voice_mo[which];
      if (v == null) return null;
      total += v * b.voice_minutes;
    }
    if (b.sms_count) {
      const s = avg.sms[which];
      if (s == null) return null;
      total += s * b.sms_count;
    }
  }
  return roundTo(total, 6);
}

export function priceBy(cost: number | null, rule: PriceRule): number | null {
  if (cost == null) return null;
  let out = rule.kind === "pct" ? cost * (1 + rule.value / 100) : cost + rule.value;
  if (rule.charm) out = Math.max(0, Math.ceil(roundTo(out, 6)) - 0.01);
  else if (rule.round != null) out = roundTo(out, rule.round);
  return Math.max(0, roundTo(out, 6));
}

export const marginOf = (cost: number | null | undefined, price: number | null | undefined) =>
  cost == null || price == null || cost === 0 ? null : ((price - cost) / cost) * 100;

// ---------------------------------------------------------------- display

export const CAT_ICONS: Record<string, LucideIcon> = {
  globe: Globe2, earth: Earth, plane: Plane, map: Map, pin: MapPin, compass: Compass, mountain: Mountain, palm: Palmtree,
  sun: Sun, ship: Ship, city: Building2, business: Briefcase, phone: Smartphone, wifi: Wifi, zap: Zap, rocket: Rocket,
  star: Star, heart: Heart, sparkles: Sparkles, flag: FlagIcon,
};
export const catIcon = (name: string | null | undefined): LucideIcon => CAT_ICONS[name ?? ""] ?? Globe2;

export function money(v: number | null | undefined, currency?: string | null, digits = 2): string {
  if (v == null) return "—";
  const n = v.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return currency ? `${n} ${currency}` : n;
}

/** Per-unit rates need more decimals than money. */
export function rate(v: number | null | undefined): string {
  if (v == null) return "—";
  return v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 });
}

export const fmtMargin = (m: number | null | undefined) => (m == null ? "—" : `${m >= 0 ? "+" : ""}${Math.abs(m) >= 100 ? m.toFixed(0) : m.toFixed(1)}%`);

export function marginTone(m: number | null | undefined): string {
  if (m == null) return "bg-slate-50 text-slate-500 ring-slate-200";
  if (m < 0) return "bg-red-50 text-red-700 ring-red-200";
  if (m < 10) return "bg-amber-50 text-amber-800 ring-amber-200";
  if (m < 25) return "bg-lime-50 text-lime-800 ring-lime-200";
  return "bg-emerald-50 text-emerald-700 ring-emerald-200";
}

export function MarginChip({ m, className }: { m: number | null | undefined; className?: string }) {
  return (
    <span className={cx("inline-flex items-center whitespace-nowrap rounded px-1.5 py-px text-[11px] font-semibold tabular-nums ring-1 ring-inset", marginTone(m), className)}>
      {fmtMargin(m)}
    </span>
  );
}

export function CatalogueStatus({ status }: { status: string }) {
  const t = useT();
  const tone = ({ active: "green", draft: "amber", inactive: "slate", killed: "red" } as const)[status as "active"] ?? "slate";
  return <Badge tone={tone}>{t(`catalogues.status.${status}`)}</Badge>;
}

/** "5 GB", "500 MB", or for unlimited data the `unlimited` word (pass t("catalogues.unlimited")). */
export function sizeLabel(b: Pick<BundleShape, "data_amount" | "data_unit"> & { data_unlimited?: boolean }, unlimited = "Unlimited"): string {
  if (b.data_unlimited) return unlimited;
  return `${Number(b.data_amount.toFixed(3))} ${b.data_unit}`;
}
