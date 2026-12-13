import { Coins, FileSpreadsheet, FileText, Handshake, KeyRound, LayoutGrid, Lock, Network, Package, Receipt, Store, UserPlus } from "lucide-react";
import type { Place, Tour } from "../types";
import { ACTIONS, BODY, HEADER, TAB_BODY, btn, examplePartner, exampleSetUpPartner, field, group, input, pageTour, partnerTab, twin } from "./kit";

const LIST: Place = { path: "/network" };
const NEW: Place = { path: "/network/new" };
const step = (k: string): Place => ({ path: "/network/:tenantId/setup", query: { step: k } });
const tab = (k: string): Place => ({ path: "/network/:tenantId", query: { tab: k } });
const FOOTER = '[data-tour="wizard-footer"]';

/** Create a partner or reseller: the nine onboarding steps, through to activation. */
export const createPartner: Tour = {
  id: "createPartner",
  module: "partners",
  icon: Handshake,
  kind: "process",
  pages: ["/network", "/network/new", "/network/:tenantId/setup"],
  need: ["tenants.manage"],
  modes: ["do", "show"],
  example: exampleSetUpPartner,
  steps: [
    { id: "intro", at: LIST },
    { id: "add", target: btn("partners.add"), at: LIST, waitFor: { at: NEW } },
    // 1 Basics
    ...twin({ id: "rail", target: '[data-tour="wizard-steps"]' }, NEW, step("basics")),
    ...twin({ id: "place", target: group("partners.basics.place") }, NEW, step("basics")),
    ...twin({ id: "business", target: group("partners.basics.business") }, NEW, step("basics")),
    ...twin({ id: "identity", target: group("partners.basics.identity") }, NEW, step("basics")),
    ...twin({ id: "start", target: FOOTER }, NEW, step("basics"), step("market")),
    // 2 Country and currency
    { id: "home", target: group("partners.market.home"), at: step("market") },
    { id: "markets", target: group("partners.market.markets"), at: step("market") },
    { id: "marketSave", target: FOOTER, at: step("market"), waitFor: { at: step("company") } },
    // 3 Company
    { id: "company", target: group("partners.company.legal"), at: step("company") },
    { id: "companySave", target: FOOTER, at: step("company"), waitFor: { at: step("commercial") } },
    // 4 Commercial
    { id: "billing", target: group("partners.commercial.billing"), at: step("commercial") },
    { id: "deal", target: group("partners.commercial.deal"), at: step("commercial") },
    { id: "commercialSave", target: FOOTER, at: step("commercial"), waitFor: { at: step("contacts") } },
    // 5 People
    { id: "admin", target: group("partners.contacts.admin"), at: step("contacts") },
    { id: "contactsSave", target: FOOTER, at: step("contacts"), waitFor: { at: step("access") } },
    // 6 Access
    { id: "access", target: '[data-tour="wizard-form"]', at: step("access") },
    { id: "accessSave", target: FOOTER, at: step("access"), waitFor: { at: step("suppliers") } },
    // 7 Suppliers
    { id: "suppliers", target: '[data-tour="wizard-form"]', at: step("suppliers") },
    { id: "suppliersSave", target: FOOTER, at: step("suppliers"), waitFor: { at: step("rates") } },
    // 8 Rate card
    { id: "rates", target: ["main section", '[data-tour="wizard-steps"]'], at: step("rates") },
    { id: "build", target: btn("prates.panel.build"), at: step("rates"), optional: true },
    { id: "ratesSave", target: FOOTER, at: step("rates"), waitFor: { at: step("review") } },
    // 9 Check and activate
    { id: "review", target: "main section", at: step("review") },
    { id: "activate", target: FOOTER, at: step("review") },
    { id: "after", at: step("review") },
  ],
};

export const networkPage = pageTour({
  id: "network", module: "partners", icon: Network, pages: ["/network"], need: ["tenants.view"],
  at: LIST,
  steps: [
    { id: "add", target: [btn("partners.add"), ACTIONS], optional: true },
    { id: "filters", target: input("partners.search"), optional: true },
    { id: "view", target: { text: "partners.view.label", attr: "aria-label", sel: "[aria-label]" }, optional: true },
    { id: "list", target: BODY },
  ],
});

/** The partner page: what each group of tabs is for. */
export const partnerPage: Tour = {
  id: "partnerPage",
  module: "partners",
  icon: LayoutGrid,
  kind: "page",
  pages: ["/network/:tenantId"],
  need: ["tenants.view"],
  example: examplePartner,
  steps: [
    { id: "intro", target: HEADER, at: tab("overview") },
    { id: "actions", target: ACTIONS, at: tab("overview"), optional: true },
    { id: "onboarding", target: { text: "partners.onboard.title", sel: "h2, h3, p", closest: "section, div.rounded-2xl" }, at: tab("overview"), optional: true },
    { id: "tabs", target: '[data-tour="partner-hub"]', at: tab("overview"), padding: 4 },
    { id: "groupAccount", target: partnerTab("access"), at: tab("overview"), optional: true },
    { id: "groupCommercial", target: partnerTab("rates"), at: tab("overview"), optional: true },
    { id: "groupSelling", target: partnerTab("catalogues"), at: tab("overview"), optional: true },
    { id: "users", target: partnerTab("users"), at: tab("overview"), optional: true },
  ],
};

const partnerTabTour = (id: string, icon: Tour["icon"], tabKey: string, need: string[], steps: Tour["steps"], modes?: Tour["modes"]): Tour => ({
  id, module: "partners", icon, kind: "process", pages: ["/network/:tenantId"], need, modes, example: examplePartner,
  steps: [
    { id: "intro", target: partnerTab(tabKey), at: tab("overview") },
    ...steps.map((s) => ({ at: tab(tabKey), ...s })),
  ],
});

export const partnerAccess = partnerTabTour("partnerAccess", Lock, "access", ["tenants.manage"], [
  { id: "presets", target: { text: "partners.access.presets", sel: "span, p, div", closest: "div" }, optional: true },
  { id: "core", target: { text: "partners.access.core", sel: "h4", exact: true, closest: "div:has(> ul)" }, optional: true },
  { id: "business", target: { text: "partners.access.business", sel: "h4", exact: true, closest: "div:has(> ul)" }, optional: true },
  { id: "save", target: [`${TAB_BODY} button[type=submit]`, TAB_BODY] },
], ["show", "do"]);

export const partnerSuppliers = partnerTabTour("partnerSuppliers", Store, "suppliers", ["tenants.manage"], [
  { id: "pick", target: TAB_BODY },
], ["show", "do"]);

export const partnerRates = partnerTabTour("partnerRates", Coins, "rates", ["tenants.view"], [
  { id: "panel", target: TAB_BODY },
  { id: "build", target: btn("prates.panel.build"), optional: true },
  { id: "import", target: btn("prates.panel.import"), optional: true },
  { id: "update", target: btn("prates.panel.update"), optional: true },
  { id: "rules", target: { text: "prates.panel.rules", sel: "p", exact: false }, optional: true },
], ["show", "do"]);

export const partnerInvoices = partnerTabTour("partnerInvoices", FileText, "invoices", ["tenants.view"], [
  { id: "list", target: TAB_BODY },
  { id: "make", target: btn("invoices.make"), optional: true },
], ["show", "do"]);

export const partnerCatalogues = partnerTabTour("partnerCatalogues", Package, "catalogues", ["catalogue.view"], [
  { id: "list", target: TAB_BODY },
  { id: "new", target: btn("catalogues.new"), optional: true },
], ["show", "do"]);

export const partnerUsers = partnerTabTour("partnerUsers", UserPlus, "users", ["users.view"], [
  { id: "list", target: TAB_BODY },
  { id: "add", target: btn("users.add"), optional: true, waitFor: { click: true } },
  { id: "form", target: '[role="dialog"]', optional: true, only: "do" },
], ["show", "do"]);

export const partnerApi = partnerTabTour("partnerApi", KeyRound, "api", ["api.credentials.view"], [
  { id: "keys", target: TAB_BODY },
  { id: "create", target: btn("api.createKey"), optional: true },
], ["show", "do"]);

export const partnerSelling = partnerTabTour("partnerSelling", Store, "storefront", ["storefront.view"], [
  { id: "shop", target: TAB_BODY },
  { id: "payments", target: partnerTab("payments"), optional: true },
  { id: "promotions", target: partnerTab("promotions"), optional: true },
]);

export { field };

const pc = (name: string) => `[data-tour="prc-${name}"]`;

/** One partner rate card, line by line: margins, bulk changes, costs that moved. */
export const partnerRateCard = pageTour({
  id: "partnerRateCard", module: "partners", icon: FileSpreadsheet, pages: ["/network/:tenantId/rate-cards/:cardId"], need: ["tenants.view"], contextOnly: true,
  at: null,
  steps: [
    { id: "actions", target: ACTIONS, optional: true },
    { id: "status", target: pc("status"), optional: true },
    { id: "costs", target: pc("costs"), optional: true },
    { id: "margins", target: pc("margins"), optional: true },
    { id: "charges", target: pc("charges"), optional: true },
    { id: "bulk", target: pc("bulk"), optional: true },
    { id: "lines", target: [pc("lines"), ...BODY] },
  ],
});

/** The account's own rate card, set by the account above: view only. */
export const myRateCard = pageTour({
  id: "myRateCard", module: "partners", icon: Receipt, pages: ["/my-rate-card"], need: ["tenants.view", "tenants.rates", "catalogue.view"],
  at: { path: "/my-rate-card" },
  steps: [
    { id: "facts", target: '[data-tour="my-rates-facts"]', optional: true },
    { id: "list", target: ['[data-tour="my-rates-list"]', ...BODY] },
  ],
});

/** Resellers: the accounts that sell this account's stock on commission. */
export const resellers = pageTour({
  id: "resellers", module: "partners", icon: Handshake, pages: ["/resellers"], need: ["tenants.view"],
  at: { path: "/resellers" },
  steps: [
    { id: "kpis", target: '[data-tour="resellers-kpis"]', optional: true },
    { id: "list", target: ['[data-tour="resellers-list"]', ...BODY] },
    { id: "add", target: btn("resellers.add"), optional: true },
  ],
});
