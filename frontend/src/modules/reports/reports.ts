import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { api, call, type Schemas } from "@/api/client";

export type ReportsMeta = Schemas["ReportsMeta"];
export type Head = Schemas["ReportHead"];
export type Totals = Schemas["ReportTotals"];
export type Period = Schemas["ReportPeriod"];
export type GroupRow = Schemas["ReportGroupRow"];
export type AccountRow = Schemas["ReportAccountRow"];
export type Overview = Schemas["ReportOverview"];
export type SaleRow = Schemas["ReportSaleRow"];
export type Sales = Schemas["ReportSales"];
export type Pnl = Schemas["ReportPnl"];
export type Consolidated = Schemas["ReportConsolidated"];
export type Source = Schemas["ReportSource"];
export type Groups = Schemas["ReportGroups"];
export type Accounts = Schemas["ReportAccounts"];
export type WalletReport = Schemas["ReportWallet"];
export type WalletTotals = Schemas["ReportWalletTotals"];

export type Mode = "live" | "test" | "all";
export type Interval = "day" | "week" | "month";
export type GroupBy = "plan" | "catalogue" | "country" | "supplier" | "account";

/** The filters every report takes. */
export type Filters = {
  start: string;
  end: string;
  mode: Mode;
  currency?: string;
  account?: string;
  interval?: Interval;
};

export const TABS = ["overview", "sales", "pnl", "consolidated", "products", "partners", "wallet"] as const;
export type Tab = (typeof TABS)[number];

function query(f: Filters) {
  return {
    start: f.start,
    end: f.end,
    mode: f.mode,
    ...(f.currency ? { currency: f.currency } : {}),
    ...(f.account ? { account: f.account } : {}),
    ...(f.interval ? { interval: f.interval } : {}),
  };
}

/** The address that downloads a report as CSV (a plain link: the browser saves the file). */
export function csvUrl(path: string, f: Filters, extra: Record<string, string> = {}) {
  const qs = new URLSearchParams({ ...query(f), ...extra, format: "csv" });
  return `/api/v1/reports/${path}?${qs.toString()}`;
}

export function useReportsMeta() {
  return useQuery({ queryKey: ["reports", "meta"], queryFn: () => call(api.GET("/api/v1/reports/meta")) });
}

const opts = { placeholderData: keepPreviousData, staleTime: 30_000 } as const;

export function useOverview(f: Filters) {
  return useQuery({ ...opts, queryKey: ["reports", "overview", f], queryFn: () => call(api.GET("/api/v1/reports/overview", { params: { query: query(f) } })) });
}

export function useSales(f: Filters, q: string) {
  return useQuery({ ...opts, queryKey: ["reports", "sales", f, q], queryFn: () => call(api.GET("/api/v1/reports/sales", { params: { query: { ...query(f), ...(q ? { q } : {}) } } })) });
}

export function usePnl(f: Filters) {
  return useQuery({ ...opts, queryKey: ["reports", "pnl", f], queryFn: () => call(api.GET("/api/v1/reports/pnl", { params: { query: query(f) } })) });
}

export function useConsolidated(f: Filters) {
  return useQuery({ ...opts, queryKey: ["reports", "consolidated", f], queryFn: () => call(api.GET("/api/v1/reports/consolidated", { params: { query: query(f) } })) });
}

export function useProducts(f: Filters, by: GroupBy) {
  return useQuery({ ...opts, queryKey: ["reports", "products", f, by], queryFn: () => call(api.GET("/api/v1/reports/products", { params: { query: { ...query(f), by } } })) });
}

export function useWalletReport(f: Filters, q: string) {
  return useQuery({ ...opts, queryKey: ["reports", "wallet", f, q], queryFn: () => call(api.GET("/api/v1/reports/wallet", { params: { query: { ...query(f), ...(q ? { q } : {}) } } })) });
}

export function usePartners(f: Filters) {
  return useQuery({ ...opts, queryKey: ["reports", "partners", f], queryFn: () => call(api.GET("/api/v1/reports/partners", { params: { query: query(f) } })) });
}

// ---------------------------------------------------------------- dates (UTC)

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (s: string) => new Date(`${s}T00:00:00Z`);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

export const PRESETS = ["today", "7d", "30d", "90d", "thisMonth", "lastMonth", "thisQuarter", "thisYear", "lastYear"] as const;
export type Preset = (typeof PRESETS)[number];

export function presetRange(p: Preset, today: string): { start: string; end: string } {
  const t = utc(today);
  const y = t.getUTCFullYear();
  const m = t.getUTCMonth();
  switch (p) {
    case "today": return { start: today, end: today };
    case "7d": return { start: iso(addDays(t, -6)), end: today };
    case "30d": return { start: iso(addDays(t, -29)), end: today };
    case "90d": return { start: iso(addDays(t, -89)), end: today };
    case "thisMonth": return { start: iso(new Date(Date.UTC(y, m, 1))), end: today };
    case "lastMonth": return { start: iso(new Date(Date.UTC(y, m - 1, 1))), end: iso(new Date(Date.UTC(y, m, 0))) };
    case "thisQuarter": return { start: iso(new Date(Date.UTC(y, m - (m % 3), 1))), end: today };
    case "thisYear": return { start: iso(new Date(Date.UTC(y, 0, 1))), end: today };
    case "lastYear": return { start: iso(new Date(Date.UTC(y - 1, 0, 1))), end: iso(new Date(Date.UTC(y - 1, 11, 31))) };
  }
}

export function matchPreset(start: string, end: string, today: string): Preset | null {
  return PRESETS.find((p) => {
    const r = presetRange(p, today);
    return r.start === start && r.end === end;
  }) ?? null;
}

export function periodLabel(d: string, interval: string, lang: string) {
  const date = utc(d);
  if (interval === "month") return date.toLocaleDateString(lang, { month: "short", year: "numeric", timeZone: "UTC" });
  return date.toLocaleDateString(lang, { day: "numeric", month: "short", timeZone: "UTC" });
}

export function fmtMoney(v: number | null | undefined, currency: string | null | undefined, lang?: string) {
  if (v === null || v === undefined) return "—";
  if (!currency) return v.toFixed(2);
  try {
    return new Intl.NumberFormat(lang, { style: "currency", currency }).format(v);
  } catch {
    return `${v.toFixed(2)} ${currency}`;
  }
}

export function fmtPct(v: number | null | undefined) {
  return v === null || v === undefined ? "—" : `${v.toFixed(1)} %`;
}

/** Change against the period before, in % (null when there was nothing to compare with). */
export function delta(now: number | null | undefined, before: number | null | undefined) {
  if (now === null || now === undefined || !before) return null;
  return ((now - before) / Math.abs(before)) * 100;
}
