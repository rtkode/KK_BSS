import { LayoutGrid } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { useOverview } from "@/modules/mvno/mvno";
import { Alert, Spinner, cx } from "@/ui";
import { HUB_GROUPS, usePartnerHub } from "./PartnerHub";
import { PartnerLogo, tierOf, usePartner, type Partner } from "./partners";
import { partnerArea, usePartnerScope } from "./scope";

// A reseller sells its parent's plans: no suppliers, rate card, catalogues, shop, payments or billing.
// Resellers below an account are listed on its Resellers tab, never with its partners (rajivt
// 2026-12-17); a reseller only ever has resellers below it, so it has no "network" tab.
const RESELLER_TABS = new Set<string>(["overview", "details", "access", "usage", "stock", "resellers", "users"]);
export const TABS = ["overview", "details", "access", "suppliers", "rates", "mvnoCard", "invoices", "usage", "catalogues", "mvnoPlans", "promotions", "promoEsims", "storefront", "customers", "engagement", "mvnoSubs", "payments", "wallet", "tokens", "stock", "resellers", "network", "users", "api"] as const;
export type Tab = (typeof TABS)[number];

/** The areas of a partner the caller may open, in the page's order. The three MVNO areas show once
 *  the partner works with MVNO: a rate card in use, plans on sale or subscribers (rajivt
 *  2026-12-25). Before that only the one that is `current` shows, so the first rate card can be
 *  made from the MVNO menu or an onboarding step. */
export function usePartnerTabs(p: Partner | undefined, current?: string | null): Tab[] {
  const me = useMe().data;
  const hubData = usePartnerHub(p?.id ?? "").data;
  const has = (perm: string) => !!me?.permissions.includes(perm);
  const notPlatform = !!p && p.type !== "platform";
  const types = p?.profile?.business_types ?? [];
  const sellsMobile = notPlatform && types.includes("mvno") && has("mvno.view");
  const mvno = useOverview(p?.id ?? "", sellsMobile).data?.accounts.find((x) => x.id === p?.id);
  if (!p) return [];
  const inUse = !!mvno && (mvno.rate_card === "active" || mvno.plans === "live" || mvno.subscribers > 0);
  const mobile = (x: Tab) => sellsMobile && (inUse || current === x);
  // Mobile plans only: the travel rate card and catalogues don't apply, unless there is one.
  const mobileOnly = types.includes("mvno") && !types.includes("travel") && !p.rate_card;
  return TABS.filter((x) => {
    if (p.type === "reseller" && !RESELLER_TABS.has(x)) return false;
    switch (x) {
      case "stock": return p.type === "reseller" || p.rights.allocate || p.stock.length > 0 || (hubData?.resellers?.count ?? 0) > 0;
      case "access": case "suppliers": return notPlatform;
      case "resellers": return notPlatform;
      case "rates": return notPlatform && p.depth > 0 && !mobileOnly;
      case "mvnoCard": return mobile(x) && p.depth > 0;
      case "mvnoPlans": case "mvnoSubs": return mobile(x);
      case "invoices": return p.depth > 0 && notPlatform;
      case "usage": return notPlatform;
      case "catalogues": return notPlatform && !mobileOnly && has("catalogue.view");
      case "promotions": return notPlatform && has("promo.view");
      case "promoEsims": return notPlatform && has("promo.view");
      case "storefront": return notPlatform && has("storefront.view");
      case "customers": case "engagement": return notPlatform && has("customers.view");
      case "payments": return notPlatform && has("payments.view");
      case "wallet": return notPlatform && p.profile?.billing_model === "wallet" && has("wallet.view");
      case "tokens": return notPlatform && has("tokens.view");
      default: return true;
    }
  });
}

/** Where "up" leads from a partner's home: the partner above it, or the partner list. */
export function partnerParent(p: Partner, ownId: string | undefined): { to: string; label?: string } {
  const above = p.path.length > 1 ? p.path[p.path.length - 2] : undefined;
  if (above && above.id !== ownId) return { to: `/network/${above.id}`, label: above.name };
  return { to: p.type === "reseller" ? "/resellers" : "/network" };
}

/** Partners / parents / this partner (/ the area, on a page inside it). */
export function PartnerCrumbs({ p, area, item }: { p: Partner; area?: string; item?: string }) {
  const t = useT();
  const link = "hover:text-slate-800";
  return (
    <nav aria-label={t("partners.workspace.crumbs")} className="mb-2 flex min-w-0 flex-wrap items-center gap-x-1 text-sm text-slate-500">
      {p.type === "reseller"
        ? <Link to="/resellers" className={link}>{t("resellers.title")}</Link>
        : <Link to="/network" className={link}>{t("partners.title")}</Link>}
      {p.path.slice(0, -1).map((c) => <span key={c.id}>/ <Link to={`/network/${c.id}`} className={link}>{c.name}</Link></span>)}
      {area && <span>/ <Link to={`/network/${p.id}`} className={link}>{p.name}</Link></span>}
      {area && <span>/ <Link to={partnerArea(p.id, area)} className={link}>{t(`partners.tabs.${area}`)}</Link></span>}
      {item && <span className="min-w-0 truncate">/ <span className="text-slate-700">{item}</span></span>}
    </nav>
  );
}

/**
 * The partner's areas in their three groups, with the way home at the front. On the partner's own
 * page the home button says "Overview"; on a page inside the partner (a catalogue, a promotion,
 * a customer, a rate card) it carries the partner's logo and name, so it is always clear whose
 * work is on screen and one click gets back to any of its areas.
 */
export function PartnerAreaNav({ p, tabs, current, inside }: { p: Partner; tabs: readonly string[]; current: string; inside?: boolean }) {
  const t = useT();
  const { pathname } = useLocation();
  const onPage = pathname === `/network/${p.id}`;
  const tier = tierOf(p.type, null);
  useEffect(() => {
    // On a phone the bar scrolls sideways: keep the open area in view.
    document.querySelector('[data-tour="partner-tabs"] [aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [current]);
  return (
    <nav data-tour="partner-tabs" aria-label={t("partners.tabGroups.label")}
      className="mb-6 flex items-center gap-x-5 gap-y-2 overflow-x-auto rounded-2xl border border-slate-200/80 bg-white/70 p-2 shadow-[0_1px_2px_rgba(0,0,0,0.03)] sm:flex-wrap">
      <Link to={`/network/${p.id}`} data-testid="partner-home"
        className="sticky left-0 z-10 inline-flex max-w-[16rem] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-slate-800">
        {inside
          ? <><PartnerLogo name={p.name} url={p.logo_url} tier={tier} className="size-5 rounded-md text-[0.6rem]" /><span className="truncate">{p.name}</span></>
          : <><LayoutGrid className="size-4" />{t(p.type === "reseller" ? "partners.tabs.resellerOverview" : "partners.tabs.overview")}</>}
      </Link>
      {HUB_GROUPS.map((g) => {
        const items = g.tabs.filter((x) => tabs.includes(x));
        if (!items.length) return null;
        return (
          <div key={g.key} className="flex shrink-0 items-center gap-0.5 sm:min-w-0 sm:shrink sm:flex-wrap">
            <span className="mr-1 whitespace-nowrap px-1 text-[0.62rem] font-semibold uppercase tracking-[0.14em] text-slate-400">{t(`partners.tabGroups.${g.key}`)}</span>
            {items.map((name) => (
              <Link key={name} to={partnerArea(p.id, name)} replace={onPage} aria-current={current === name ? "page" : undefined}
                className={cx("whitespace-nowrap rounded-lg px-2 py-1 text-[0.84rem] font-medium transition",
                  current === name ? "brand-tile text-white shadow-sm" : "text-slate-600 hover:bg-slate-900/[0.05] hover:text-slate-900")}>
                {t(`partners.tabs.${name}`)}
              </Link>
            ))}
          </div>
        );
      })}
    </nav>
  );
}

/**
 * Frame for a page inside a partner (/network/<partner>/...): crumbs, then the partner's area bar
 * with this page's area lit, then the page. Shared pages use it only when opened inside a partner.
 */
export function PartnerWorkspace({ area, item, children }: { area: Tab; item?: string; children: ReactNode }) {
  const scope = usePartnerScope();
  const q = usePartner(scope?.tenantId ?? "");
  const tabs = usePartnerTabs(q.data, area);
  if (!scope) return <>{children}</>;
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const p = q.data;
  return (
    <>
      <PartnerCrumbs p={p} area={area} item={item} />
      <PartnerAreaNav p={p} tabs={tabs} current={area} inside />
      {children}
    </>
  );
}
