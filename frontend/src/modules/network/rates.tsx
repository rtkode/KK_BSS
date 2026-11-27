import { useQuery } from "@tanstack/react-query";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Badge, cx } from "@/ui";
import { RATE_FIELDS, type RateField } from "@/modules/suppliers/rates";

export type PartnerCard = Schemas["CardSummary"];
export type PartnerCardDetail = Schemas["CardDetail"];
export type PartnerLine = Schemas["LineOut"];
export type PartnerRates = Schemas["RateCardsOut"];
export type Rule = { kind: "pct" | "amount"; value: number; round?: number | null };
export type Values = Record<RateField, number | null>;
export { RATE_FIELDS, type RateField };

export const prKeys = {
  all: ["partner-rates"] as const,
  list: (tenantId: string) => ["partner-rates", tenantId, "list"] as const,
  card: (tenantId: string, cardId: string) => ["partner-rates", tenantId, "card", cardId] as const,
};

export function usePartnerRates(tenantId: string | undefined) {
  return useQuery({
    queryKey: prKeys.list(tenantId ?? ""),
    enabled: !!tenantId,
    queryFn: () => call(api.GET("/api/v1/partners/{tenant_id}/rate-cards", { params: { path: { tenant_id: tenantId! } } })),
  });
}

export function usePartnerCard(tenantId: string | undefined, cardId: string | undefined) {
  return useQuery({
    queryKey: prKeys.card(tenantId ?? "", cardId ?? ""),
    enabled: !!tenantId && !!cardId,
    queryFn: () => call(api.GET("/api/v1/partners/{tenant_id}/rate-cards/{card_id}", { params: { path: { tenant_id: tenantId!, card_id: cardId! } } })),
  });
}

export const cardFileUrl = (tenantId: string, cardId: string) => (format: "csv" | "xlsx") =>
  `/api/v1/partners/${tenantId}/rate-cards/${cardId}/export?format=${format}`;

// ---------------------------------------------------------------- margin arithmetic
// The same rules the server uses (app/services/partner_rates.py): a percentage is a markup on
// the cost, an amount is added to the cost, rounding is half up, a price never goes below 0.

/** Round half up to `places` decimals without binary float noise (0.00096 -> 0.0010). */
export function roundTo(v: number, places = 6): number {
  const f = 10 ** places;
  const scaled = Number((v * f).toPrecision(15));
  return Number((Math.sign(scaled) * Math.round(Math.abs(scaled)) / f).toFixed(places));
}

export function priceOf(cost: number | null | undefined, rule: Rule): number | null {
  if (cost == null) return null;
  const raw = rule.kind === "pct" ? cost * (1 + rule.value / 100) : cost + rule.value;
  return Math.max(0, roundTo(raw, rule.round ?? 6));
}

/** Margin as a percentage of the cost; null when there's no cost (or it is 0). */
export function markupOf(cost: number | null | undefined, sell: number | null | undefined): number | null {
  if (cost == null || sell == null || cost === 0) return null;
  return ((sell - cost) / cost) * 100;
}

export type Band = "below" | "zero" | "low" | "mid" | "good" | "high" | "nocost";
export const BANDS: Band[] = ["below", "zero", "low", "mid", "good", "high", "nocost"];

/** Which margin band a price falls in: under cost, at cost, under 10 %, 10-20 %, 20-35 %, 35 %+. */
export function bandOf(cost: number | null | undefined, sell: number | null | undefined): Band | null {
  if (sell == null) return null;
  if (cost == null) return "nocost";
  if (sell < cost - 1e-12) return "below";
  if (Math.abs(sell - cost) < 1e-12) return "zero";
  const m = markupOf(cost, sell);
  if (m == null) return "high"; // free cost, any price is margin
  return m < 10 ? "low" : m < 20 ? "mid" : m < 35 ? "good" : "high";
}

export const BAND_STYLE: Record<Band, { chip: string; bar: string }> = {
  below: { chip: "bg-red-50 text-red-700 ring-red-200", bar: "bg-red-500" },
  zero: { chip: "bg-orange-50 text-orange-700 ring-orange-200", bar: "bg-orange-400" },
  low: { chip: "bg-amber-50 text-amber-800 ring-amber-200", bar: "bg-amber-400" },
  mid: { chip: "bg-lime-50 text-lime-800 ring-lime-200", bar: "bg-lime-500" },
  good: { chip: "bg-emerald-50 text-emerald-700 ring-emerald-200", bar: "bg-emerald-500" },
  high: { chip: "bg-teal-50 text-teal-700 ring-teal-200", bar: "bg-teal-600" },
  nocost: { chip: "bg-slate-100 text-slate-600 ring-slate-200", bar: "bg-slate-300" },
};

export const fmtMarkup = (m: number | null | undefined) =>
  m == null ? "—" : `${m > 0 ? "+" : ""}${Math.abs(m) < 10 ? m.toFixed(1) : m.toFixed(0)}%`;

/** A short number for a rate, with up to 6 decimals and no currency sign (tables). */
export function fmtNum(v: number | null | undefined) {
  if (v == null) return "";
  return String(roundTo(v, 6));
}

/** What a typed cell means: "20%" a markup, "+0.002" / "-0.001" an amount on cost, "0.0045" a
 * price, "" not sold. Returns null when it can't be read. */
export function readCell(text: string): { kind: "pct" | "amount" | "price" | "none"; value: number } | null {
  const s = text.trim().replace(",", ".");
  if (s === "" || s === "-" || s === "—") return { kind: "none", value: 0 };
  let m = s.match(/^([+-]?\d*\.?\d+)\s*%$/);
  if (m) return { kind: "pct", value: Number(m[1]) };
  m = s.match(/^([+-])\s*(\d*\.?\d+)$/);
  if (m) return { kind: "amount", value: Number(m[2]) * (m[1] === "-" ? -1 : 1) };
  m = s.match(/^\d*\.?\d+$/);
  if (m) return { kind: "price", value: Number(s) };
  return null;
}

export function CardStatus({ status }: { status: string }) {
  const t = useT();
  const tone = ({ active: "green", draft: "amber", inactive: "slate" } as const)[status as "active"] ?? "slate";
  return <Badge tone={tone}>{t(`prates.status.${status}`)}</Badge>;
}

export function MarkupChip({ cost, sell, className }: { cost: number | null | undefined; sell: number | null | undefined; className?: string }) {
  const t = useT();
  const band = bandOf(cost, sell);
  if (!band) return null;
  const text = band === "nocost" ? t("prates.noCostShort") : fmtMarkup(markupOf(cost, sell)) === "—" ? t("prates.freeCost") : fmtMarkup(markupOf(cost, sell));
  return (
    <span className={cx("inline-flex items-center whitespace-nowrap rounded px-1 py-px text-[10.5px] font-semibold tabular-nums ring-1 ring-inset", BAND_STYLE[band].chip, className)}>
      {text}
    </span>
  );
}
