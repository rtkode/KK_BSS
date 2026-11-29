import { useQuery } from "@tanstack/react-query";
import { CalendarClock, Gift, Infinity as Forever, Percent, Sparkles, Store, Tag, Ticket, Wifi, Zap, type LucideIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { getLanguage, useT } from "@/i18n";
import { cx } from "@/ui";
import { money } from "@/modules/catalogues/catalogues";

export type PromotionsOut = Schemas["PromotionsOut"];
export type PromoSummary = Schemas["PromotionSummary"];
export type PromoDetail = Schemas["PromotionDetail"];
export type PromoAccount = Schemas["PromoAccount"];
export type ShelfCatalogue = Schemas["ShelfCatalogue"];
export type PromoItem = Schemas["ItemOut"];
export type PromoTotals = Schemas["Totals"];
export type PromoIn = Schemas["PromotionIn"];
export type Mode = "code" | "unique" | "auto";
export type Offer = "percent" | "amount" | "price" | "bonus_data";
export type PromoState = PromoSummary["state"];

export const MODES: Mode[] = ["code", "unique", "auto"];
export const OFFERS: Offer[] = ["percent", "amount", "price", "bonus_data"];
export const OFFER_ICON: Record<Offer, LucideIcon> = { percent: Percent, amount: Tag, price: Zap, bonus_data: Wifi };
export const MODE_ICON: Record<Mode, LucideIcon> = { code: Ticket, unique: Sparkles, auto: Gift };
/** Card accents a promotion can take. */
export const COLORS = ["#4f46e5", "#0ea5e9", "#0d9488", "#16a34a", "#d97706", "#e11d48", "#9333ea", "#334155"];
export const DEFAULT_COLOR: string = "#4f46e5";

export const promoKeys = {
  all: ["promotions"] as const,
  accounts: ["promotions", "accounts"] as const,
  list: (tenantId: string) => ["promotions", "list", tenantId] as const,
  one: (id: string) => ["promotions", "one", id] as const,
};

export function usePromoAccounts() {
  return useQuery({ queryKey: promoKeys.accounts, queryFn: () => call(api.GET("/api/v1/promotions/accounts")) });
}

export function usePromotions(tenantId: string | undefined) {
  return useQuery({
    queryKey: promoKeys.list(tenantId ?? ""),
    enabled: !!tenantId,
    queryFn: () => call(api.GET("/api/v1/promotions", { params: { query: { tenant_id: tenantId! } } })),
  });
}

export function usePromotion(id: string | undefined) {
  return useQuery({
    queryKey: promoKeys.one(id ?? ""),
    enabled: !!id,
    queryFn: () => call(api.GET("/api/v1/promotions/{promotion_id}", { params: { path: { promotion_id: id! } } })),
  });
}

/** "20% off", "5.00 USD off", "Now 9.99 USD", "+50% data". */
export function useOfferText() {
  const t = useT();
  return (p: { offer: Offer; value: number; max_discount?: number | null }, currency?: string | null, short = false) => {
    const v = p.value;
    const n = Number.isInteger(v) ? String(v) : String(Number(v.toFixed(2)));
    if (p.offer === "percent") {
      const base = t(short ? "promos.offerShort.percent" : "promos.offerText.percent", { value: n });
      return !short && p.max_discount ? `${base} ${t("promos.offerText.cap", { amount: money(p.max_discount, currency) })}` : base;
    }
    if (p.offer === "amount") return t(short ? "promos.offerShort.amount" : "promos.offerText.amount", { amount: short ? money(v, null, v % 1 ? 2 : 0) : money(v, currency) });
    if (p.offer === "price") return t(short ? "promos.offerShort.price" : "promos.offerText.price", { amount: short ? money(v, null, v % 1 ? 2 : 0) : money(v, currency) });
    return t(short ? "promos.offerShort.bonus_data" : "promos.offerText.bonus_data", { value: n });
  };
}

const STATE_TONE: Record<PromoState, string> = {
  live: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  scheduled: "bg-sky-50 text-sky-700 ring-sky-200",
  draft: "bg-amber-50 text-amber-800 ring-amber-200",
  paused: "bg-slate-100 text-slate-600 ring-slate-200",
  expired: "bg-slate-50 text-slate-500 ring-slate-200",
  used_up: "bg-violet-50 text-violet-700 ring-violet-200",
  archived: "bg-slate-50 text-slate-400 ring-slate-200",
};

export function PromoStateBadge({ state }: { state: PromoState }) {
  const t = useT();
  return (
    <span className={cx("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1", STATE_TONE[state])}>
      {state === "live" && <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />}
      {t(`promos.state.${state}`)}
    </span>
  );
}

export const fmtDay = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleDateString(getLanguage(), { day: "numeric", month: "short", year: "numeric" }) : "";

/** "12 Dec – 31 Dec 2026", "From 12 Dec 2026". */
export function useWhenText() {
  const t = useT();
  return (p: { starts_at: string; ends_at?: string | null }) =>
    p.ends_at ? `${fmtDay(p.starts_at)} – ${fmtDay(p.ends_at)}` : t("promos.from", { date: fmtDay(p.starts_at) });
}

/** The ticket-shaped card a promotion shows as in lists and on the review step. */
export function PromoTicket({ p, currency, to, className }: { p: PromoTicketData; currency?: string | null; to?: string; className?: string }) {
  const t = useT();
  const offer = useOfferText();
  const when = useWhenText();
  const color = p.color || DEFAULT_COLOR;
  const ModeIcon = MODE_ICON[p.mode];
  const used = p.usage_limit ? Math.min(100, (p.usage_count / p.usage_limit) * 100) : null;
  const body = (
    <div className={cx("group relative flex overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200/80 transition", to && "hover:-translate-y-0.5 hover:shadow-lg hover:ring-slate-300", className)}>
      <div className="relative flex w-[104px] shrink-0 flex-col items-center justify-center px-2 py-4 text-center text-white" style={{ background: `linear-gradient(160deg, ${color}, color-mix(in srgb, ${color} 70%, #000))` }}>
        <span className="text-[1.6rem] font-bold leading-none tracking-tight">{offer(p, currency, true)}</span>
        <span className="mt-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] opacity-80">{t(`promos.offerUnit.${p.offer}`)}</span>
        {/* perforation */}
        <span className="absolute -right-2 -top-2 size-4 rounded-full bg-paper ring-1 ring-slate-200/80" />
        <span className="absolute -bottom-2 -right-2 size-4 rounded-full bg-paper ring-1 ring-slate-200/80" />
        <span className="absolute inset-y-3 right-0 border-r-2 border-dashed border-white/40" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2 p-3.5 pl-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className={cx("truncate font-semibold text-slate-900", to && "group-hover:text-brand")}>{p.name || t("promos.untitled")}</h3>
            <p className="truncate text-xs text-slate-500">{p.badge ? `${p.badge} · ` : ""}{scopeText(t, p)}</p>
          </div>
          <PromoStateBadge state={p.state} />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {p.mode === "code" && p.code && (
            <span className="rounded-md border border-dashed px-2 py-0.5 font-mono text-xs font-semibold tracking-wider" style={{ borderColor: color, color }}>{p.code}</span>
          )}
          {p.mode !== "code" && (
            <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
              <ModeIcon className="size-3" />{p.mode === "unique" ? t("promos.codesN", { count: p.codes_total }) : t("promos.mode.auto")}
            </span>
          )}
          {p.in_shop && <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700"><Store className="size-3" />{t("promos.inShop")}</span>}
          {p.new_customers && <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{t("promos.firstOnly")}</span>}
          {p.totals.below_cost > 0 && <span className="rounded-md bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">{t("promos.belowN", { count: p.totals.below_cost })}</span>}
        </div>
        <div className="mt-auto flex items-center justify-between gap-3 text-xs text-slate-500">
          <span className="inline-flex min-w-0 items-center gap-1 truncate"><CalendarClock className="size-3.5 shrink-0" />{when(p)}</span>
          <span className="inline-flex shrink-0 items-center gap-1 tabular-nums">
            {p.usage_limit ? `${p.usage_count} / ${p.usage_limit}` : <>{p.usage_count} <Forever className="size-3" /></>}
          </span>
        </div>
        {used != null && (
          <div className="h-1 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full" style={{ width: `${used}%`, background: color }} /></div>
        )}
      </div>
    </div>
  );
  return to ? <Link to={to} className="block rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/40">{body}</Link> : body;
}

export type PromoTicketData = Pick<PromoSummary,
  "name" | "badge" | "color" | "mode" | "code" | "codes_total" | "offer" | "value" | "max_discount" | "scope" | "catalogue_ids" | "bundle_ids" |
  "starts_at" | "ends_at" | "usage_limit" | "usage_count" | "new_customers" | "in_shop" | "state" | "totals">;

function scopeText(t: ReturnType<typeof useT>, p: PromoTicketData) {
  if (p.scope === "all") return t("promos.scope.allShort");
  const parts = [];
  if (p.catalogue_ids.length) parts.push(t("promos.scope.catalogues", { count: p.catalogue_ids.length }));
  if (p.bundle_ids.length) parts.push(t("promos.scope.bundles", { count: p.bundle_ids.length }));
  return parts.join(" + ");
}
