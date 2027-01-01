import {
  ArrowRightLeft, Brush, Coins, Compass, Layers, Route, Wand2, CreditCard, Database, Eye, FileText, Globe, KeyRound, LayoutDashboard, ListTree, Mail, Map, Package, Palette, Percent, QrCode, Receipt,
  ScrollText, Settings, ShieldCheck, Store, TrendingUp, UserCog, Users, Heart, Wallet,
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
    { id: "automation", target: '[data-tour="automation-button"]', optional: true },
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
    { id: "allPlans", target: btn("catalogues.plans.title"), optional: true },
  ],
});

const tg = (name: string) => `[data-tour="${name}"]`;

export const allPlans = pageTour({
  id: "allPlans", module: "partners", icon: Layers, pages: ["/catalogues/plans", "/network/:tenantId/catalogues/plans"], need: ["catalogue.view"],
  at: { path: "/catalogues/plans" },
  steps: [
    { id: "account", target: ACTIONS, optional: true },
    { id: "kpis", target: tg("plans-kpis"), optional: true },
    { id: "defaults", target: tg("plans-defaults"), optional: true },
    { id: "filters", target: tg("plans-filters"), optional: true },
    { id: "list", target: [tg("plans-list"), ...BODY] },
  ],
});

export const catalogueEditor = pageTour({
  id: "catalogueEditor", module: "partners", icon: Package, pages: ["/catalogues/new", "/catalogues/:catalogueId", "/network/:tenantId/catalogues/new", "/network/:tenantId/catalogues/:catalogueId"], need: ["catalogue.manage"], contextOnly: true,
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

export const promoEsims = pageTour({
  id: "promoEsims", module: "partners", icon: QrCode, pages: ["/promo-esims"], need: ["promo.view"],
  at: { path: "/promo-esims" },
  steps: [
    { id: "issue", target: btn("promoEsims.issue.button"), optional: true },
    { id: "list", target: BODY },
    { id: "report", target: { text: "promoEsims.view.report" }, optional: true },
  ],
});

export const promoEsim = pageTour({
  id: "promoEsim", module: "partners", icon: QrCode, pages: ["/promo-esims/:tenantId/:batchId", "/network/:tenantId/promo-esims/:batchId"], need: ["promo.view"], contextOnly: true,
  at: null,
  steps: [
    { id: "codes", target: ACTIONS, optional: true },
    { id: "states", target: BODY },
    { id: "check", target: btn("promoEsims.page.check"), optional: true },
  ],
});

export const voucherStudio = pageTour({
  id: "voucherStudio", module: "partners", icon: QrCode, need: ["promo.view"], contextOnly: true,
  at: null,
  pages: ["/promo-esims/:tenantId/vouchers", "/promo-esims/:tenantId/:batchId/vouchers", "/network/:tenantId/promo-esims/vouchers", "/network/:tenantId/promo-esims/:batchId/vouchers"],
  steps: [
    { id: "intro", target: '[data-tour="voucher-studio"]' },
    { id: "panels", target: '[data-tour="voucher-panels"]', optional: true },
    { id: "save", target: btn("promoEsims.studio.save"), optional: true },
    { id: "pdf", target: [btn("promoEsims.studio.pdf"), btn("promoEsims.studio.testPdf")], optional: true },
  ],
});

export const promotionEditor = pageTour({
  id: "promotionEditor", module: "partners", icon: Percent, pages: ["/promotions/new", "/promotions/:promotionId", "/network/:tenantId/promotions/new", "/network/:tenantId/promotions/:promotionId"], need: ["promo.manage"], contextOnly: true,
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
    { id: "customerData", target: btn("storefronts.defaults"), optional: true },
  ],
});

export const customers = pageTour({
  id: "customers", module: "partners", icon: Users, pages: ["/customers", "/customers/:customerId", "/network/:tenantId/customers/:customerId"], need: ["customers.view"],
  at: { path: "/customers" },
  steps: [
    { id: "search", target: input("customers.search"), optional: true },
    { id: "list", target: BODY },
  ],
});

export const engagement = pageTour({
  id: "engagement", module: "partners", icon: Heart, pages: ["/engagement"], need: ["customers.view"],
  at: { path: "/engagement" },
  steps: [
    { id: "figures", target: '[data-tour="engage-figures"]', optional: true },
    { id: "emails", target: '[data-tour="engage-emails"]', optional: true },
    { id: "tabs", target: '[data-tour="engage-tabs"]', optional: true },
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

export const tokens = pageTour({
  id: "tokens", module: "partners", icon: Coins, pages: ["/tokens", "/tokens/:tenantId"], need: ["tokens.view"],
  at: null,
  steps: [
    { id: "how", target: tg("tokens-how"), optional: true },
    { id: "accounts", target: tg("tokens-accounts"), optional: true },
    { id: "form", target: tg("tokens-form"), optional: true },
    { id: "coin", target: tg("tokens-coin"), optional: true },
    { id: "ready", target: card("tokens.ready.title"), optional: true },
    { id: "prices", target: card("tokens.prices.title"), optional: true },
    { id: "kpis", target: tg("tokens-kpis"), optional: true },
    { id: "views", target: tg("tokens-views"), optional: true },
  ],
});

/** The drag-and-drop shop designer (templates that have a builder, such as Studio). It has its own top bar. */
export const storefrontStudio: Tour = {
  id: "storefrontStudio", module: "partners", icon: Wand2, kind: "page", pages: ["/storefronts/:tenantId/builder"], need: ["storefront.view"], contextOnly: true,
  steps: [
    { id: "intro" },
    { id: "bar", target: tg("builder-bar") },
    { id: "page", target: tg("builder-page"), optional: true },
    { id: "left", target: tg("builder-left") },
    { id: "canvas", target: tg("builder-canvas") },
    { id: "right", target: tg("builder-right") },
    { id: "device", target: tg("builder-device"), optional: true },
    { id: "history", target: { text: "builder.history", attr: "title", sel: "button" }, optional: true },
    { id: "publish", target: tg("builder-publish"), optional: true },
  ],
};

/* ── Accounts ── */

export const currentRevenue = pageTour({
  id: "currentRevenue", module: "accounts", icon: TrendingUp, pages: ["/accounts/current-revenue"], need: ["accounts.view"],
  at: { path: "/accounts/current-revenue" },
  steps: [
    { id: "month", target: tg("rev-month"), optional: true },
    { id: "mode", target: tg("rev-mode"), optional: true },
    { id: "total", target: tg("rev-total") },
    { id: "partners", target: [tg("rev-partners"), ...BODY] },
    { id: "apart", target: tg("rev-apart"), optional: true },
  ],
});

export const transactions = pageTour({
  id: "transactions", module: "accounts", icon: ArrowRightLeft, pages: ["/accounts/transactions"], need: ["accounts.view"],
  at: { path: "/accounts/transactions" },
  steps: [
    { id: "add", target: [tg("tx-add"), ACTIONS], optional: true },
    { id: "filters", target: tg("tx-filters"), optional: true },
    { id: "summary", target: tg("tx-summary"), optional: true },
    { id: "breakdown", target: tg("tx-breakdown"), optional: true },
    { id: "table", target: [tg("tx-table"), ...BODY] },
  ],
});

export const invoices = pageTour({
  id: "invoices", module: "accounts", icon: FileText, pages: ["/accounts/invoices"], need: ["tenants.view"],
  at: { path: "/accounts/invoices" },
  steps: [
    { id: "tabs", target: tg("inv-tabs"), optional: true },
    { id: "list", target: [tg("inv-list"), ...BODY] },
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

export const destinationRates = pageTour({
  id: "destinationRates", module: "masters", icon: Route, pages: ["/master-data/destination-rates"], need: ["suppliers.view"], platform: true,
  at: { path: "/master-data/destination-rates" },
  steps: [
    { id: "tiles", target: tg("dest-tiles"), optional: true },
    { id: "filters", target: tg("dest-filters"), optional: true },
    { id: "list", target: [tg("dest-list"), ...BODY] },
  ],
});

export const gateways = pageTour({
  id: "gateways", module: "masters", icon: Receipt, pages: ["/master-data/payment-gateways", "/master-data/payment-gateways/new", "/master-data/payment-gateways/:gatewayId"], need: ["payments.gateways"], platform: true,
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
    { id: "dev", target: ['[data-tour="api-sandbox"]', ...BODY] },
    { id: "live", target: ['[data-tour="api-live"]', ...BODY] },
    { id: "keys", target: [card("api.keys"), ...BODY] },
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

export const social = pageTour({
  id: "social", module: "settings", icon: Globe, pages: ["/settings/social"], need: ["branding.view"],
  at: { path: "/settings/social" },
  steps: [{ id: "cards", target: '[data-tour="social-cards"]', optional: true }],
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
  steps: [
    { id: "twoFactor", target: [card("security.twoFactor"), ...BODY] },
    { id: "protection", target: card("signinSec.title"), optional: true },
    { id: "failed", target: card("failedSignIns.title"), optional: true },
  ],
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

export const myDevices = pageTour({
  id: "myDevices", module: "settings", icon: ShieldCheck, pages: ["/me/devices"],
  at: { path: "/me/devices" },
  steps: [{ id: "list", target: card("devices.title"), optional: true }],
});

export { HEADER };
