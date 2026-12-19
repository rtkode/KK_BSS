import { CountText } from "@/app/CountUp";
import { useQuery } from "@tanstack/react-query";
import {
  Activity, ArrowRight, BadgePercent, BookOpen, Building2, CardSim, Coins, CreditCard, FileText, Handshake, KeyRound, Network, Plus, ReceiptText,
  ShieldCheck, Store, Truck, UserCog, Users, Wallet, type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { useMe } from "@/app/queries";
import { getLanguage, useT } from "@/i18n";
import { fmtBytes } from "@/modules/suppliers/cdr";
import { useAccountUsage } from "@/modules/usage/usage";
import { cx } from "@/ui";
import { type KpiHue, useFmt } from "@/modules/dashboard/widgets";
import type { Partner } from "./partners";

type Hub = Schemas["PartnerHub"];

export const hubKey = (id: string) => ["partners", "hub", id] as const;

export function usePartnerHub(id: string) {
  return useQuery({ queryKey: hubKey(id), enabled: !!id, queryFn: () => call(api.GET("/api/v1/partners/{tenant_id}/hub", { params: { path: { tenant_id: id } } })) });
}

/** The hub's widgets in the order they show, in three labelled rows. */
export const HUB_GROUPS: { key: string; tabs: string[] }[] = [
  { key: "selling", tabs: ["catalogues", "promotions", "storefront", "customers", "payments", "tokens"] },
  { key: "commercial", tabs: ["wallet", "rates", "invoices", "usage", "suppliers", "stock", "resellers"] },
  { key: "account", tabs: ["details", "access", "users", "network", "api"] },
];

const LOOK: Record<string, { icon: LucideIcon; hue: KpiHue }> = {
  catalogues: { icon: BookOpen, hue: "indigo" },
  promotions: { icon: BadgePercent, hue: "rose" },
  storefront: { icon: Store, hue: "violet" },
  customers: { icon: Users, hue: "sky" },
  payments: { icon: CreditCard, hue: "emerald" },
  tokens: { icon: Coins, hue: "amber" },
  wallet: { icon: Wallet, hue: "teal" },
  rates: { icon: ReceiptText, hue: "blue" },
  invoices: { icon: FileText, hue: "emerald" },
  usage: { icon: Activity, hue: "sky" },
  suppliers: { icon: Truck, hue: "orange" },
  stock: { icon: CardSim, hue: "sky" },
  resellers: { icon: Handshake, hue: "amber" },
  details: { icon: Building2, hue: "indigo" },
  access: { icon: ShieldCheck, hue: "violet" },
  users: { icon: UserCog, hue: "blue" },
  network: { icon: Network, hue: "teal" },
  api: { icon: KeyRound, hue: "orange" },
};

type Widget = { value: ReactNode; sub: ReactNode; /** a label, not a count: never rolls */ fixed?: boolean; warn?: boolean; action?: { label: string; to: string; warn?: boolean } };

function money(amount: number, currency: string | null | undefined) {
  if (!currency) return amount.toLocaleString(getLanguage());
  try {
    return new Intl.NumberFormat(getLanguage(), { style: "currency", currency, maximumFractionDigits: amount >= 10000 ? 0 : 2 }).format(amount);
  } catch {
    return `${amount.toLocaleString(getLanguage())} ${currency}`;
  }
}

/**
 * A partner's hub: one action widget per area of its business, each with the number that matters
 * and a way in, so everything about the partner is run from here instead of opening each module
 * and picking the partner there. Widgets follow the partner page's tabs, so an area the caller
 * may not see, or that doesn't apply to this account, has no widget.
 */
export function PartnerHub({ p, tabs, goTab }: { p: Partner; tabs: readonly string[]; goTab: (tab: string) => void }) {
  const t = useT();
  const fmt = useFmt();
  const me = useMe().data;
  const hub = usePartnerHub(p.id).data;
  const usage = useAccountUsage(p.id, undefined, undefined, tabs.includes("usage")).data;
  const can = (perm: string) => !!me?.permissions.includes(perm);

  // Onboarding items still open, by the tab that fixes them (wizard steps belong to Details).
  const todo: Record<string, number> = {};
  for (const i of p.onboarding ?? []) {
    if (i.ok || i.key === "activated") continue;
    const [kind, where] = i.target.split(":") as [string, string];
    const tab = kind === "step" || where === "overview" ? "details" : where;
    todo[tab] = (todo[tab] ?? 0) + 1;
  }

  const sims = p.stock.reduce((a, r) => a + r.total, 0);
  const free = p.stock.reduce((a, r) => a + r.available, 0);
  const assigned = p.suppliers.filter((s) => s.assigned);
  const modulesOn = p.modules.filter((m) => m.level !== "off" && m.available);
  const pr = p.profile;

  const widget = (key: string, h: Hub | undefined): Widget => {
    switch (key) {
      case "catalogues": {
        const c = h?.catalogues;
        return {
          value: c ? fmt.num(c.active) : "—",
          sub: c ? t("partners.hub.catalogues.sub", { total: c.total }) : t("partners.hub.loading"),
          action: can("catalogue.manage") && p.rights.manage ? { label: t("partners.hub.catalogues.add"), to: `/network/${p.id}/catalogues/new` } : undefined,
        };
      }
      case "promotions": {
        const c = h?.promotions;
        return {
          value: c ? fmt.num(c.active) : "—",
          sub: c ? t("partners.hub.promotions.sub", { total: c.total }) : t("partners.hub.loading"),
          action: can("promo.manage") && p.rights.manage ? { label: t("partners.hub.promotions.add"), to: `/network/${p.id}/promotions/new` } : undefined,
        };
      }
      case "storefront": {
        const s = h?.storefront;
        const state = !s ? "—" : !s.exists ? t("partners.hub.storefront.none") : s.enabled ? t("partners.hub.storefront.open") : t("partners.hub.storefront.closed");
        return {
          value: state,
          sub: s ? [s.domain ?? s.template ?? t("partners.hub.storefront.pick"), s.exists ? t(s.chatbot ? "partners.hub.storefront.chatOn" : "partners.hub.storefront.chatOff", { name: s.chatbot ?? "" }) : null].filter(Boolean).join(" · ") : t("partners.hub.loading"),
          warn: !!s && !s.enabled,
          action: can("storefront.view") ? { label: t("partners.hub.storefront.edit"), to: `/network/${p.id}?tab=storefront` } : undefined,
        };
      }
      case "customers": {
        const c = h?.customers;
        return {
          value: c ? fmt.num(c.total) : "—",
          sub: c ? t("partners.hub.customers.sub", { active: c.active_services }) : t("partners.hub.loading"),
          action: c?.kyc_waiting ? { label: t("partners.hub.customers.kyc", { count: c.kyc_waiting }), to: `/network/${p.id}?tab=customers&kyc=submitted`, warn: true } : undefined,
        };
      }
      case "payments": {
        const c = h?.payments;
        const top = c?.sales_30d[0];
        return {
          value: c ? money(top ? Number(top.amount) : 0, top?.currency ?? pr.currency) : "—",
          sub: !c ? t("partners.hub.loading") : c.gateways === 0 ? t("partners.hub.payments.noGateway")
            : t("partners.hub.payments.sub", { count: c.orders_30d, live: c.live }),
          warn: !!c && c.gateways === 0,
        };
      }
      case "tokens": {
        const c = h?.tokens;
        return {
          value: !c ? "—" : c.enabled ? fmt.num(c.holders) : t("partners.hub.tokens.off"),
          sub: !c ? t("partners.hub.loading") : c.enabled
            ? t("partners.hub.tokens.sub", { balance: fmt.num(Number(c.balance)), symbol: c.symbol, name: c.name })
            : t("partners.hub.tokens.offSub"),
        };
      }
      case "wallet": {
        const w = h?.wallet;
        return {
          value: w?.exists ? money(Number(w.balance), w.currency) : "—",
          sub: !w ? t("partners.hub.loading") : !w.exists ? t("partners.hub.wallet.none") : t(`partners.hub.wallet.${w.state}`, { reserved: money(Number(w.reserved), w.currency) }),
          warn: !!w && w.state !== "ok",
        };
      }
      case "rates":
        return p.rate_card
          ? { value: `v${p.rate_card.version}`, fixed: true, sub: t("partners.hub.rates.sub", { lines: p.rate_card.lines, currency: p.rate_card.currency }) }
          : { value: t("partners.hub.rates.none"), sub: t("partners.hub.rates.noneSub"), warn: true };
      case "invoices": {
        const v = h?.invoices;
        return {
          value: !v ? "—" : v.issued ? money(Number(v.due), v.currency) : t("partners.hub.invoices.clear"),
          sub: !v ? t("partners.hub.loading") : v.issued ? t("partners.hub.invoices.due", { count: v.issued }) : v.drafts ? t("partners.hub.invoices.drafts", { count: v.drafts }) : t("partners.hub.invoices.sub"),
          warn: !!v && v.issued > 0,
        };
      }
      case "suppliers":
        return { value: fmt.num(assigned.length), sub: assigned.length ? assigned.slice(0, 2).map((s) => s.name).join(", ") + (assigned.length > 2 ? ` +${assigned.length - 2}` : "") : t("partners.hub.suppliers.none"), warn: !assigned.length };
      case "stock":
        return { value: sims ? `${fmt.num(free)} / ${fmt.num(sims)}` : "0", sub: t("partners.hub.stock.sub") };
      case "details":
        return {
          value: pr.legal_name || p.name,
          sub: [t(`partners.billing.${pr.billing_model}`), pr.currency, (pr.business_types ?? []).map((x) => t(`partners.segment.${x}`)).join(" + ") || null].filter(Boolean).join(" · "),
          action: p.rights.manage && p.status !== "onboarding" ? { label: t("partners.page.edit"), to: `/network/${p.id}/setup?step=basics` } : undefined,
        };
      case "access":
        return { value: `${modulesOn.length} / ${p.modules.filter((m) => m.available).length}`, sub: t("partners.hub.access.sub") };
      case "users":
        return { value: fmt.num(p.user_count), sub: t("partners.hub.users.sub") };
      case "network":
        // Partners below only: resellers have their own widget and tab.
        const kids = p.children.filter((c) => c.type !== "reseller");
        return { value: fmt.num(kids.length), sub: kids.length ? kids.slice(0, 2).map((c) => c.name).join(", ") + (kids.length > 2 ? ` +${kids.length - 2}` : "") : t("partners.hub.network.none") };
      case "api":
        return { value: fmt.num(p.api_key_count), sub: p.live_api_approved ? t("partners.hub.api.live") : t("partners.hub.api.test") };
      case "usage":
        return {
          value: usage ? fmtBytes(usage.usage.bytes_total) : "—",
          sub: usage ? t("usage.hubSub", { n: usage.usage.records }) : t("partners.hub.loading"),
        };
      case "resellers": {
        const r = h?.resellers;
        return {
          value: r ? fmt.num(r.count) : "—",
          sub: !r ? t("partners.hub.loading") : r.count ? t("partners.hub.resellers.sub", { sims: fmt.num(r.sims), free: fmt.num(r.available) }) : t("partners.hub.resellers.none"),
          action: can("tenants.manage") && p.status === "active" ? { label: t("resellers.add"), to: `/resellers?new=1&parent=${p.id}` } : undefined,
        };
      }
      default:
        return { value: "—", sub: "" };
    }
  };

  return (
    <div className="space-y-6" data-tour="partner-hub">
      {HUB_GROUPS.map((g) => {
        const items = g.tabs.filter((x) => (x === "resellers" ? !!hub?.resellers && tabs.includes("resellers") : tabs.includes(x)));
        if (!items.length) return null;
        return (
          <section key={g.key} aria-labelledby={`hub-${g.key}`}>
            <h2 id={`hub-${g.key}`} className="mb-2.5 px-0.5 text-[0.7rem] font-semibold uppercase tracking-[0.14em] text-slate-500">{t(`partners.tabGroups.${g.key}`)}</h2>
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-3 2xl:grid-cols-4">
              {items.map((key) => <HubWidget key={key} tab={key} label={t(`partners.tabs.${key}`)} todo={todo[key] ?? 0} w={widget(key, hub)} open={() => goTab(key)} />)}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function HubWidget({ tab, label, todo, w, open }: { tab: string; label: string; todo: number; w: Widget; open: () => void }) {
  const t = useT();
  const { icon: Icon, hue } = LOOK[tab] ?? LOOK.details!;
  return (
    <article className={cx("kpi-tile shadow-card group flex min-w-0 flex-col rounded-2xl border bg-white transition hover:-translate-y-0.5", `kpi-${hue}`)}>
      <Icon aria-hidden className="kpi-mark" strokeWidth={1.5} />
      <div role="link" tabIndex={0} onClick={open} onKeyDown={(e) => e.key === "Enter" && open()} aria-label={label}
        className="flex-1 cursor-pointer rounded-t-2xl px-3 pb-2 pt-3.5 focus:outline-none sm:px-4 sm:pt-4 focus-visible:ring-2 focus-visible:ring-brand/40">
        <div className="flex items-center justify-between gap-2">
          <p data-hub-label className="min-w-0 truncate text-[0.7rem] font-semibold uppercase leading-tight tracking-[0.12em] text-slate-500">{label}</p>
          <span className="flex items-center gap-2">
            {todo > 0 && (
              <span title={t("partners.hub.todo", { count: todo })} className="whitespace-nowrap rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700 ring-1 ring-amber-200">
                <span className="sm:hidden">{todo}</span><span className="hidden sm:inline">{t("partners.hub.todo", { count: todo })}</span>
              </span>
            )}
            <span className="kpi-chip flex size-7 shrink-0 items-center justify-center rounded-lg sm:size-8"><Icon className="h-4 w-4" /></span>
          </span>
        </div>
        <p className="kpi-value font-display mt-2 truncate text-[1.2rem] sm:text-[1.45rem] leading-tight tabular-nums text-slate-900">{typeof w.value === "string" && !w.fixed ? <CountText text={w.value} /> : w.value}</p>
        <p className={cx("mt-1 truncate text-xs", w.warn ? "font-medium text-amber-700" : "text-slate-500")}>{w.sub}</p>
      </div>
      <div className="flex min-h-[2.25rem] items-center gap-2 px-3 pb-3 pt-1 sm:px-4">
        <button type="button" onClick={open} className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 hover:text-brand">
          {t("partners.hub.open")}<ArrowRight className="size-3.5 transition group-hover:translate-x-0.5" />
        </button>
        {w.action && (
          <Link to={w.action.to}
            className={cx("ml-auto hidden min-w-0 items-center gap-1 truncate rounded-lg px-2 py-1 text-xs font-medium ring-1 sm:inline-flex",
              w.action.warn ? "bg-amber-50 text-amber-800 ring-amber-200 hover:ring-amber-300" : "bg-white/70 text-slate-600 ring-slate-200 hover:text-slate-900 hover:ring-slate-300")}>
            {w.action.to.includes("/new") && <Plus className="size-3.5" />}{w.action.label}
          </Link>
        )}
      </div>
    </article>
  );
}
