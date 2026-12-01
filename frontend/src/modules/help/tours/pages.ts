import {
  Brush, Compass, CreditCard, Database, Eye, Globe, KeyRound, LayoutDashboard, ListTree, Mail, Map, Package, Palette, Percent, Receipt,
  ScrollText, Settings, ShieldCheck, Store, UserCog, Users, Wallet,
} from "lucide-react";
import type { Tour } from "../types";
import { ACTIONS, BODY, HEADER, TABLE, btn, card, input, pageTour } from "./kit";

/** The first guide: how the app is laid out and where help lives. */
export const gettingStarted: Tour = {
  id: "gettingStarted",
  module: "start",
  icon: Compass,
  kind: "page",
  pages: ["/"],
  steps: [
    { id: "welcome" },
    { id: "menu", target: ['[data-tour="main-nav"]', '[data-tour="menu-button"]'] },
    { id: "search", target: '[data-tour="search"]' },
    { id: "help", target: '[data-tour="help-button"]' },
    { id: "account", target: '[data-tour="account-menu"]' },
    { id: "done" },
  ],
};

export const dashboard: Tour = {
  id: "dashboard",
  module: "start",
  icon: LayoutDashboard,
  kind: "page",
  pages: ["/"],
  steps: [
    { id: "intro", at: { path: "/" } },
    { id: "hero", target: ["main > div > section:first-of-type", "main > div > div:first-of-type"], at: { path: "/" } },
    { id: "actions", target: { text: "dashboard.ops.chain", sel: "p, span, h2, div", closest: "section, div.rounded-3xl" }, at: { path: "/" }, optional: true },
    { id: "tiles", target: "main .grid", at: { path: "/" }, optional: true },
    { id: "sales", target: { text: "dashboard.sales.title", sel: "h2, h3, p", closest: "section" }, at: { path: "/" }, optional: true },
  ],
};

/* ── Partners module ── */

export const catalogues = pageTour({
  id: "catalogues", module: "partners", icon: Package, pages: ["/catalogues"], need: ["catalogue.view"],
  at: { path: "/catalogues" },
  steps: [
    { id: "new", target: [btn("catalogues.new"), ACTIONS], optional: true },
    { id: "search", target: [input("catalogues.search"), input("catalogues.dash.search")], optional: true },
    { id: "list", target: BODY },
  ],
});

export const catalogueEditor = pageTour({
  id: "catalogueEditor", module: "partners", icon: Package, pages: ["/catalogues/new", "/catalogues/:catalogueId"], need: ["catalogue.manage"], contextOnly: true,
  at: null,
  steps: [
    { id: "steps", target: ["main nav", "main ol"], optional: true },
    { id: "form", target: BODY },
  ],
});

export const promotions = pageTour({
  id: "promotions", module: "partners", icon: Percent, pages: ["/promotions"], need: ["promo.view"],
  at: { path: "/promotions" },
  steps: [
    { id: "new", target: [btn("promos.new"), ACTIONS], optional: true },
    { id: "search", target: [input("promos.search"), input("catalogues.dash.search")], optional: true },
    { id: "list", target: BODY },
  ],
});

export const promotionEditor = pageTour({
  id: "promotionEditor", module: "partners", icon: Percent, pages: ["/promotions/new", "/promotions/:promotionId"], need: ["promo.manage"], contextOnly: true,
  at: null,
  steps: [
    { id: "steps", target: ["main nav", "main ol"], optional: true },
    { id: "form", target: BODY },
  ],
});

export const storefronts = pageTour({
  id: "storefronts", module: "partners", icon: Store, pages: ["/storefronts", "/storefronts/:tenantId"], need: ["storefront.view"],
  at: { path: "/storefronts" },
  steps: [
    { id: "upload", target: btn("storefronts.upload"), optional: true },
    { id: "list", target: BODY },
  ],
});

export const customers = pageTour({
  id: "customers", module: "partners", icon: Users, pages: ["/customers", "/customers/:customerId"], need: ["customers.view"],
  at: { path: "/customers" },
  steps: [
    { id: "search", target: input("customers.search"), optional: true },
    { id: "list", target: BODY },
    { id: "settings", target: card("customers.set.fieldsTitle"), optional: true },
  ],
});

export const payments = pageTour({
  id: "payments", module: "partners", icon: CreditCard, pages: ["/payments", "/payments/:tenantId"], need: ["payments.view", "payments.gateways"],
  at: { path: "/payments" },
  steps: [
    { id: "list", target: BODY },
    { id: "orders", target: card("payments.orders.title"), optional: true },
  ],
});

export const wallets = pageTour({
  id: "wallets", module: "partners", icon: Wallet, pages: ["/wallets", "/wallets/:tenantId"], need: ["wallet.view"],
  at: { path: "/wallets" },
  steps: [
    { id: "search", target: input("wallets.search"), optional: true },
    { id: "list", target: BODY },
    { id: "topUp", target: btn("wallets.topUp"), optional: true },
  ],
});

/* ── Master data ── */

export const countries = pageTour({
  id: "countries", module: "masters", icon: Globe, pages: ["/master-data/countries"], need: ["masters.view"],
  at: { path: "/master-data/countries" },
  steps: [
    { id: "actions", target: ACTIONS, optional: true },
    { id: "search", target: input("geo.countries.search"), optional: true },
    { id: "list", target: [TABLE, ...BODY] },
  ],
});

export const regions = pageTour({
  id: "regions", module: "masters", icon: Map, pages: ["/master-data/regions"], need: ["masters.view"],
  at: { path: "/master-data/regions" },
  steps: [
    { id: "add", target: [btn("geo.regionsPage.add"), ACTIONS], optional: true },
    { id: "list", target: BODY },
  ],
});

export const gateways = pageTour({
  id: "gateways", module: "masters", icon: Receipt, pages: ["/master-data/payment-gateways", "/master-data/payment-gateways/:gatewayId"], need: ["payments.gateways"], platform: true,
  at: { path: "/master-data/payment-gateways" },
  steps: [
    { id: "new", target: [btn("payments.gw.new"), ACTIONS], optional: true },
    { id: "list", target: BODY },
  ],
});

/* ── Developers ── */

export const apiKeys = pageTour({
  id: "apiKeys", module: "developers", icon: KeyRound, pages: ["/api-keys"], need: ["api.credentials.view"],
  at: { path: "/api-keys" },
  steps: [
    { id: "keys", target: [card("api.keys"), ...BODY] },
    { id: "create", target: btn("api.createKey"), optional: true },
    { id: "try", target: card("api.tryIt"), optional: true },
  ],
});

export const audit = pageTour({
  id: "audit", module: "developers", icon: ScrollText, pages: ["/audit"], need: ["audit.view"],
  at: { path: "/audit" },
  steps: [
    { id: "filter", target: input("audit.filterEmail"), optional: true },
    { id: "list", target: [TABLE, ...BODY] },
  ],
});

export const viewAs = pageTour({
  id: "viewAs", module: "developers", icon: Eye, pages: ["/view-as"], need: ["tenants.view_as"],
  at: { path: "/view-as" },
  steps: [
    { id: "search", target: input("viewAs.page.search"), optional: true },
    { id: "list", target: BODY },
  ],
});

/* ── Settings ── */

export const settingsHome = pageTour({
  id: "settingsHome", module: "settings", icon: Settings, pages: ["/settings"],
  at: { path: "/settings" },
  steps: [{ id: "grid", target: BODY.concat("main .grid") }],
});

export const users = pageTour({
  id: "users", module: "settings", icon: Users, pages: ["/users"], need: ["users.view"],
  at: { path: "/users" },
  steps: [
    { id: "add", target: btn("users.add"), optional: true },
    { id: "list", target: [TABLE, ...BODY] },
  ],
});

export const roles = pageTour({
  id: "roles", module: "settings", icon: UserCog, pages: ["/roles"], need: ["users.view"],
  at: { path: "/roles" },
  steps: [
    { id: "actions", target: ACTIONS, optional: true },
    { id: "list", target: BODY },
  ],
});

export const appearance = pageTour({
  id: "appearance", module: "settings", icon: Palette, pages: ["/settings/appearance"], need: ["branding.view"],
  at: { path: "/settings/appearance" },
  steps: [
    { id: "theme", target: card("appearance.theme"), optional: true },
    { id: "fonts", target: card("appearance.fonts"), optional: true },
    { id: "signIn", target: card("appearance.signInPage"), optional: true },
  ],
});

export const branding = pageTour({
  id: "branding", module: "settings", icon: Brush, pages: ["/settings/branding"], need: ["branding.view"],
  at: { path: "/settings/branding" },
  steps: [
    { id: "details", target: card("branding.details"), optional: true },
    { id: "login", target: card("branding.loginPage"), optional: true },
    { id: "preview", target: card("common.preview"), optional: true },
  ],
});

export const mail = pageTour({
  id: "mail", module: "settings", icon: Mail, pages: ["/settings/mail"], need: ["mail.manage"],
  at: { path: "/settings/mail" },
  steps: [
    { id: "tabs", target: ["main [role=tablist]", "main nav"], optional: true },
    { id: "server", target: [card("mail.server"), ...BODY] },
    { id: "recent", target: card("mail.recent"), optional: true },
  ],
});

export const security = pageTour({
  id: "security", module: "settings", icon: ShieldCheck, pages: ["/settings/security"], need: ["platform.settings.manage"], platform: true,
  at: { path: "/settings/security" },
  steps: [{ id: "twoFactor", target: [card("security.twoFactor"), ...BODY] }],
});

export const database = pageTour({
  id: "database", module: "settings", icon: Database, pages: ["/settings/database"], need: ["platform.settings.manage"], platform: true,
  at: { path: "/settings/database" },
  steps: [
    { id: "tabs", target: '[data-tour="page-header"] + div', optional: true },
    { id: "health", target: '[data-tour="page-header"] + div + *' },
  ],
});

export const menu = pageTour({
  id: "menu", module: "settings", icon: ListTree, pages: ["/settings/menu"], need: ["platform.settings.manage"], platform: true,
  at: { path: "/settings/menu" },
  steps: [
    { id: "add", target: btn("menuEditor.addModule"), optional: true },
    { id: "tree", target: BODY },
  ],
});

export const myAppearance = pageTour({
  id: "myAppearance", module: "settings", icon: Palette, pages: ["/me/appearance"],
  at: { path: "/me/appearance" },
  steps: [
    { id: "theme", target: card("appearance.theme"), optional: true },
    { id: "banner", target: card("myAppearance.banner"), optional: true },
    { id: "fonts", target: card("appearance.fonts"), optional: true },
  ],
});

export { HEADER };
