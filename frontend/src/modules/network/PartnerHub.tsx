import { CountText } from "@/app/CountUp";
import { useQuery } from "@tanstack/react-query";
import {
  Activity, BadgePercent, BookOpen, Building2, CardSim, ChevronRight, Coins, CreditCard, FileText, Handshake, Heart, KeyRound, Network, Pencil, Phone, Plus, QrCode,
  ReceiptText, ShieldCheck, Smartphone, Store, Truck, UserCog, Users, Wallet, type LucideIcon,
} from "lucide-react";
import { useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { useMe } from "@/app/queries";
import { getLanguage, useT } from "@/i18n";
import { fmtBytes } from "@/modules/suppliers/cdr";
import { useAccountUsage } from "@/modules/usage/usage";
import { cx } from "@/ui";
import { type KpiHue, useFmt } from "@/modules/dashboard/widgets";
import { useOverview } from "@/modules/mvno/mvno";
import { useSignIn } from "./SignInPanel";
import { partnerArea } from "./scope";
import type { Partner } from "./partners";

type Hub = Schemas["PartnerHub"];

export const hubKey = (id: string) => ["partners", "hub", id] as const;

export function usePartnerHub(id: string) {
  return useQuery({ queryKey: hubKey(id), enabled: !!id, queryFn: () => call(api.GET("/api/v1/partners/{tenant_id}/hub", { params: { path: { tenant_id: id } } })) });
}

/**
 * Every area of a partner, in the four places people look for it: what it can sell from (supply),
 * what it sells, who buys and what is owed, and the account itself. The hub shows one column per
 * group and the bar inside an area uses the same groups, so an area is always in the same place.
 * The "mvno*" entries are the partner's MVNO side, shown for partners that sell mobile plans.
 */
export const HUB_GROUPS: { key: string; hue: KpiHue; icon: LucideIcon; tabs: string[] }[] = [
  { key: "supply", hue: "orange", icon: Truck, tabs: ["suppliers", "rates", "mvnoCard", "stock", "usage"] },
  { key: "selling", hue: "indigo", icon: Store, tabs: ["catalogues", "mvnoPlans", "promotions", "promoEsims", "storefront", "resellers"] },
  { key: "money", hue: "emerald", icon: Users, tabs: ["customers", "engagement", "mvnoSubs", "payments", "wallet", "tokens", "invoices"] },
  { key: "account", hue: "violet", icon: Building2, tabs: ["details", "users", "access", "network", "api"] },
];

const ICON: Record<string, LucideIcon> = {
  catalogues: BookOpen, promotions: BadgePercent, promoEsims: QrCode, storefront: Store, customers: Users, engagement: Heart, payments: CreditCard, tokens: Coins,
  wallet: Wallet, rates: ReceiptText, invoices: FileText, usage: Activity, suppliers: Truck, stock: CardSim, resellers: Handshake,
  details: Building2, access: ShieldCheck, users: UserCog, network: Network, api: KeyRound,
  mvnoCard: ReceiptText, mvnoPlans: Smartphone, mvnoSubs: Phone,
};

/** on = in use, todo = needs someone, off = nothing there yet. */
type State = "on" | "todo" | "off";
type Widget = {
  /** the figure; null when there is nothing yet, so the line under the name is words only */ value: ReactNode;
  /** reads on from the figure: "4" + "of 5 on sale" */ sub: string; state: State;
  /** the value is a word ("Closed"), not a figure */ word?: boolean;
  /** a figure that never rolls (a version) */ fixed?: boolean;
  /** where the row leads, when it isn't the partner's own tab */ to?: string;
  /** the one thing to add or fix from here */ action?: { label: string; to: string; icon?: "add" | "edit" };
  /** something waiting inside the area, shown instead of the second line */ waiting?: { label: string; to: string };
};

function money(amount: number, currency: string | null | undefined) {
  if (!currency) return amount.toLocaleString(getLanguage());
  try {
    return new Intl.NumberFormat(getLanguage(), { style: "currency", currency, maximumFractionDigits: amount >= 10000 ? 0 : 2 }).format(amount);
  } catch {
    return `${amount.toLocaleString(getLanguage())} ${currency}`;
  }
}

/**
 * A partner's home: every area of its business on one screen, in the four columns of HUB_GROUPS.
 * Each row names the area, says the figure that matters in words and opens it. A row's look says how the
 * area stands: plain = in use, amber = needs someone, dashed icon = nothing there yet. On a large
 * window the rows share the height, so the page never scrolls; on a phone one column shows at a
 * time. Rows follow the partner page's tabs, so an area the caller may not see, or that doesn't
 * apply to this account, has no row.
 */
export function PartnerHub({ p, tabs, fit }: { p: Partner; tabs: readonly string[]; fit: boolean }) {
  const t = useT();
  const fmt = useFmt();
  const me = useMe().data;
  const hub = usePartnerHub(p.id).data;
  const usage = useAccountUsage(p.id, undefined, undefined, tabs.includes("usage")).data;
  const signIn = useSignIn(p).data;
  const can = (perm: string) => !!me?.permissions.includes(perm);
  const mobile = useOverview(p.id, tabs.includes("mvnoPlans")).data?.accounts.find((x) => x.id === p.id);
  const [open, setOpen] = useState<string>("supply");

  // Onboarding items still open, by the area that fixes them (wizard steps belong to Details).
  // Before activation, what can only follow it (users, first sign-in) isn't waiting on anyone.
  const afterLive = new Set(p.status === "onboarding" ? ["activated", "users", "signed_in"] : ["activated"]);
  const todo: Record<string, { key: string; required: boolean }[]> = {};
  for (const i of p.onboarding ?? []) {
    if (i.ok || afterLive.has(i.key)) continue;
    const [kind, where] = i.target.split(":") as [string, string];
    const tab = kind === "step" || where === "overview" ? "details" : where;
    (todo[tab] ??= []).push(i);
  }
  for (const rows of Object.values(todo)) rows.sort((a, b) => Number(b.required) - Number(a.required));

  const sims = p.stock.reduce((a, r) => a + r.total, 0);
  const free = p.stock.reduce((a, r) => a + r.available, 0);
  const assigned = p.suppliers.filter((s) => s.assigned);
  const pr = p.profile;
  const names = (rows: { name: string }[]) => rows.slice(0, 2).map((x) => x.name).join(", ") + (rows.length > 2 ? ` +${rows.length - 2}` : "");
  const loading: Widget = { value: null, sub: t("partners.hub.loading"), state: "on" };
  const none = (sub = t("partners.hub.noneYet")): Widget => ({ value: null, sub, state: "off" });
  const some = (n: number): State => (n > 0 ? "on" : "off");

  const widget = (key: string, h: Hub | undefined): Widget => {
    switch (key) {
      case "suppliers":
        return assigned.length
          ? { value: fmt.num(assigned.length), sub: names(assigned), state: "on" }
          : { value: null, sub: t("partners.hub.suppliers.none"), state: "todo" };
      case "rates":
        return p.rate_card
          ? { value: `v${p.rate_card.version}`, fixed: true, sub: t("partners.hub.rates.sub", { lines: p.rate_card.lines, currency: p.rate_card.currency }), state: "on" }
          : { value: null, sub: t("partners.hub.rates.noneSub"), state: "todo" };
      case "stock":
        return sims ? { value: fmt.num(free), sub: t("partners.hub.stock.sub", { total: fmt.num(sims) }), state: "on" } : none();
      case "usage":
        if (!usage) return loading;
        return usage.usage.records ? { value: fmtBytes(usage.usage.bytes_total), sub: t("partners.hub.usage.sub"), state: "on" } : none();
      case "catalogues": {
        const c = h?.catalogues;
        if (!c) return loading;
        return {
          ...(c.total ? { value: fmt.num(c.active), sub: t("partners.hub.catalogues.sub", { total: fmt.num(c.total) }), state: some(c.active) } : none()),
          action: can("catalogue.manage") && p.rights.manage ? { label: t("partners.hub.catalogues.add"), to: `/network/${p.id}/catalogues/new` } : undefined,
        };
      }
      case "promotions": {
        const c = h?.promotions;
        if (!c) return loading;
        return {
          ...(c.total ? { value: fmt.num(c.active), sub: t("partners.hub.promotions.sub", { total: fmt.num(c.total) }), state: some(c.active) } : none()),
          action: can("promo.manage") && p.rights.manage ? { label: t("partners.hub.promotions.add"), to: `/network/${p.id}/promotions/new` } : undefined,
        };
      }
      case "promoEsims": {
        const c = h?.promo_esims;
        if (!c) return loading;
        const any = c.running + c.activated + c.due > 0;
        return {
          ...(any ? { value: fmt.num(c.running), sub: t("partners.hub.promoEsims.sub", { used: fmt.num(c.activated) }), state: c.due ? "todo" as const : some(c.running) } : none()),
          waiting: c.due ? { label: t("promoEsims.dueCount", { count: c.due }), to: partnerArea(p.id, "promoEsims") } : undefined,
        };
      }
      case "storefront": {
        const s = h?.storefront;
        if (!s) return loading;
        if (!s.exists) return none(t("partners.hub.storefront.none"));
        return {
          value: t(`partners.hub.storefront.${s.enabled ? "open" : "closed"}`), word: true,
          sub: s.domain ?? [s.template, s.chatbot ? t("partners.hub.storefront.chatOn", { name: s.chatbot }) : null].filter(Boolean).join(" · "),
          state: s.enabled ? "on" : "off",
        };
      }
      case "resellers": {
        const r = h?.resellers;
        if (!r) return loading;
        return {
          ...(r.count ? { value: fmt.num(r.count), sub: t("partners.hub.resellers.sub", { sims: fmt.num(r.sims) }), state: "on" as const } : none()),
          action: can("tenants.manage") && p.status === "active" ? { label: t("resellers.add"), to: `/resellers?new=1&parent=${p.id}` } : undefined,
        };
      }
      case "customers": {
        const c = h?.customers;
        if (!c) return loading;
        if (!c.total) return none();
        return {
          value: fmt.num(c.total), sub: t("partners.hub.customers.sub", { active: fmt.num(c.active_services) }), state: c.kyc_waiting ? "todo" : some(c.total),
          waiting: c.kyc_waiting ? { label: t("partners.hub.customers.kyc", { count: c.kyc_waiting }), to: partnerArea(p.id, "customers", { kyc: "submitted" }) } : undefined,
        };
      }
      case "engagement": {
        const c = h?.engagement;
        if (!c) return loading;
        if (c.paused) return { value: t("partners.hub.engagement.paused"), word: true, sub: "", state: "todo" };
        return { value: fmt.num(c.on), sub: t("partners.hub.engagement.sub", { total: c.total, sent: fmt.num(c.sent_30d) }), state: some(c.on) };
      }
      case "payments": {
        const c = h?.payments;
        if (!c) return loading;
        const top = c.sales_30d[0];
        if (c.gateways === 0 && !top) return none(t("partners.hub.payments.noGateway"));
        return { value: money(top ? Number(top.amount) : 0, top?.currency ?? pr.currency), sub: t("partners.hub.payments.sub"), state: some(c.gateways) };
      }
      case "tokens": {
        const c = h?.tokens;
        if (!c) return loading;
        return c.enabled
          ? { value: fmt.num(c.holders), sub: t("partners.hub.tokens.sub", { balance: fmt.num(Number(c.balance)), symbol: c.symbol, name: c.name }), state: "on" }
          : none(t("partners.hub.tokens.offSub"));
      }
      case "wallet": {
        const w = h?.wallet;
        if (!w) return loading;
        return w.exists
          ? { value: money(Number(w.balance), w.currency), sub: t(`partners.hub.wallet.${w.state === "ok" && Number(w.reserved) > 0 ? "held" : w.state}`, { reserved: money(Number(w.reserved), w.currency) }), state: w.state === "ok" ? "on" : "todo" }
          : none(t("partners.hub.wallet.none"));
      }
      case "invoices": {
        const v = h?.invoices;
        if (!v) return loading;
        return v.issued
          ? { value: money(Number(v.due), v.currency), sub: t("partners.hub.invoices.due", { count: v.issued }), state: "todo" }
          : { value: t("partners.hub.invoices.clear"), word: true, sub: v.drafts ? t("partners.hub.invoices.drafts", { count: v.drafts }) : "", state: "on" };
      }
      case "details":
        return {
          value: null, sub: [pr.code, t(`partners.billing.${pr.billing_model}`)].filter(Boolean).join(" · "), state: "on",
          action: p.rights.manage && p.status !== "onboarding" && p.type !== "reseller" ? { label: t("partners.page.edit"), to: `/network/${p.id}/setup?step=basics`, icon: "edit" } : undefined,
        };
      case "users": {
        // What stops its people signing in, if anything; the Users area has the fixes.
        const block = p.status === "onboarding" ? undefined : signIn?.problems[0];
        return {
          value: p.user_count ? fmt.num(p.user_count) : null, state: block ? "todo" : some(p.user_count),
          sub: p.status === "onboarding" && !p.user_count ? t("partners.hub.users.later")
            : block ? t(`partners.signin.problem.${block}`, { by: signIn?.blocked_by ? `(${signIn.blocked_by})` : "" }) : t(p.user_count ? "partners.hub.users.sub" : "partners.hub.noneYet"),
        };
      }
      case "access": {
        const offered = p.modules.filter((m) => m.available);
        const on = offered.filter((m) => m.level !== "off").length;
        return { value: fmt.num(on), sub: t("partners.hub.access.sub", { total: offered.length }), state: "on" };
      }
      case "network": {
        // Partners below only: resellers have their own row.
        const kids = p.children.filter((c) => c.type !== "reseller");
        return kids.length ? { value: fmt.num(kids.length), sub: names(kids), state: "on" } : none();
      }
      case "api":
        return p.api_key_count
          ? { value: fmt.num(p.api_key_count), sub: t(p.live_api_approved ? "partners.hub.api.live" : "partners.hub.api.test"), state: "on" }
          : none(t(p.live_api_approved ? "partners.hub.api.noneLive" : "partners.hub.api.none"));
      case "mvnoCard":
      case "mvnoPlans": {
        const s = key === "mvnoCard" ? mobile?.rate_card : mobile?.plans;
        // A rate card in use is "active", plans on sale are "live".
        const inUse = s === (key === "mvnoCard" ? "active" : "live");
        return {
          ...(s ? { value: t(`partners.hub.mvno.${inUse ? "ready" : "draft"}`), word: true, sub: t(`partners.hub.mvno.${key === "mvnoCard" ? "cardSub" : "plansSub"}`), state: inUse ? "on" as const : "off" as const } : none()),
        };
      }
      case "mvnoSubs":
        return {
          ...(mobile?.subscribers ? { value: fmt.num(mobile.active), sub: t("partners.hub.mvno.subs", { total: fmt.num(mobile.subscribers) }), state: "on" as const } : none()),
        };
      default:
        return { value: null, sub: "", state: "on" };
    }
  };

  const shows = (x: string) => {
    if (x === "resellers") return !!hub?.resellers && tabs.includes(x);
    return tabs.includes(x);
  };
  const groups = HUB_GROUPS.map((g) => ({
    ...g,
    rows: g.tabs.filter(shows).map((key) => {
      const w = widget(key, hub);
      const items = todo[key] ?? [];
      return { key, items, w: items.some((i) => i.required) ? { ...w, state: "todo" as const } : w };
    }),
  })).filter((g) => g.rows.length);
  const deepest = Math.max(...groups.map((g) => g.rows.length));
  const current = groups.find((g) => g.key === open) ?? groups[0];

  return (
    <div data-tour="partner-hub" className="flex min-h-0 flex-1 flex-col gap-3">
      <div role="tablist" aria-label={t("partners.tabGroups.label")} className="grid gap-1 rounded-xl bg-slate-100 p-1 md:hidden" style={{ gridTemplateColumns: `repeat(${groups.length}, minmax(0, 1fr))` }}>
        {groups.map((g) => {
          const waiting = g.rows.filter((r) => r.w.state === "todo").length;
          return (
            <button key={g.key} type="button" role="tab" aria-selected={current?.key === g.key} onClick={() => setOpen(g.key)}
              className={cx("relative flex min-w-0 flex-col items-center gap-1 rounded-lg px-1 py-2 text-center text-[0.68rem] font-medium leading-tight", current?.key === g.key ? "bg-white text-slate-900 shadow-sm" : "text-slate-500")}>
              <g.icon className="size-4" aria-hidden />{t(`partners.tabGroups.${g.key}`)}
              {waiting > 0 && <span aria-label={t("partners.hub.groupTodo", { count: waiting })} className="absolute right-1.5 top-1.5 grid size-4 place-items-center rounded-full bg-amber-500 text-[0.6rem] font-bold text-black">{waiting}</span>}
            </button>
          );
        })}
      </div>
      <div className={cx("pmap min-h-0 flex-1", fit && "pmap-fit")} style={{ "--cols": groups.length, "--rows": deepest } as CSSProperties}>
        {groups.map((g) => {
          const waiting = g.rows.filter((r) => r.w.state === "todo").length;
          return (
            <section key={g.key} aria-labelledby={`hub-${g.key}`} className={cx("pmap-col shadow-card", `kpi-${g.hue}`, current?.key === g.key && "pmap-current")}>
              <header className="flex shrink-0 items-center gap-2 px-3.5 pb-2 pt-3">
                <div className="min-w-0 flex-1">
                  <h2 id={`hub-${g.key}`} className="truncate text-[0.95rem] font-semibold leading-tight text-slate-900">{t(`partners.tabGroups.${g.key}`)}</h2>
                  <p className="truncate text-xs text-slate-500">{t(`partners.hub.groupHint.${g.key}`)}</p>
                </div>
                {waiting > 0 && <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[0.7rem] font-semibold text-amber-900">{t("partners.hub.groupTodo", { count: waiting })}</span>}
              </header>
              <div className="pmap-rows">
                {g.rows.map((r) => <HubRow key={r.key} tab={r.key} partnerId={p.id} items={r.items} w={r.w} />)}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

/**
 * One area: its name on a line of its own, and under it the figure with the words that explain it
 * ("1,990 of 1,996 free"). The figure never shares the name's line, so a long one can't hide it
 * (only a very low window puts the two side by side, without the words).
 */
function HubRow({ tab, partnerId, items, w }: { tab: string; partnerId: string; items: { key: string; required: boolean }[]; w: Widget }) {
  const t = useT();
  const Icon = ICON[tab] ?? Building2;
  const label = t(`partners.tabs.${tab}`);
  const step = items[0] && `${t("partners.hub.todoItem", { item: t(`partners.onboard.item.${items[0].key}.title`) })}${items.length > 1 ? ` ${t("partners.hub.todoMore", { count: items.length - 1 })}` : ""}`;
  // A step takes the words' place when it is required, when the area is still empty, or when the
  // rate card has old costs. Any other optional step is left to the onboarding line above.
  const inline = !!step && (!!items[0]?.required || items[0]?.key === "rates_current" || (w.value == null && w.state === "off"));
  const sub = inline ? step : w.sub;
  const ActionIcon = w.action?.icon === "edit" ? Pencil : Plus;
  const said = [typeof w.value === "string" ? w.value : "", sub].filter(Boolean).join(" ");
  return (
    <article className={cx("pmap-row group", `pmap-${w.state}`)}>
      <div className="pmap-in">
        <span className="pmap-icon"><Icon aria-hidden /></span>
        <div className="pmap-text">
          <h3 className="pmap-label font-medium text-slate-900">
            <Link to={w.to ?? partnerArea(partnerId, tab)} title={`${label}: ${said}`} data-hub-label
              className="outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-brand/50">{label}</Link>
          </h3>
          <p className="pmap-line">
            {w.value != null && (
              <span className={cx("shrink-0", w.word ? "pmap-word" : "pmap-value font-display")}>
                {typeof w.value === "string" && !w.fixed && !w.word ? <CountText text={w.value} /> : w.value}
              </span>
            )}
            <span className={cx("pmap-sub text-xs", w.state === "todo" ? "font-medium text-amber-800" : "text-slate-500")}>
              {w.waiting && !inline ? <Link to={w.waiting.to} className="relative z-[1] underline underline-offset-2">{w.waiting.label}</Link> : sub}
            </span>
          </p>
        </div>
        {w.action && (
          <Link to={w.action.to} title={w.action.label} aria-label={w.action.label}
            className="pmap-act relative z-[1] grid size-7 shrink-0 place-items-center rounded-lg text-slate-500 ring-1 ring-slate-200 transition hover:bg-white hover:text-slate-900 hover:ring-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50">
            <ActionIcon className="size-3.5" />
          </Link>
        )}
        <ChevronRight aria-hidden className="pmap-go size-4 shrink-0 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-slate-600" />
      </div>
    </article>
  );
}
