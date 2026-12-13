import { CardSim, FileSpreadsheet, FolderSync, Layers, PlugZap, Scale, Truck, Building2, BarChart3 } from "lucide-react";
import type { Place, Tour } from "../types";
import { ACTIONS, BODY, HEADER, TABLE, btn, card, exampleSupplier, field, group, input, pageTour, twin } from "./kit";

const LIST: Place = { path: "/suppliers" };
const NEW: Place = { path: "/suppliers/new" };
const step = (k: string): Place => ({ path: "/suppliers/:supplierId/setup", query: { step: k } });

/** Add a supplier, from the list to activation: all seven setup steps, including the API connection. */
export const addSupplier: Tour = {
  id: "addSupplier",
  module: "suppliers",
  icon: Truck,
  kind: "process",
  pages: ["/suppliers", "/suppliers/new", "/suppliers/:supplierId/setup"],
  need: ["suppliers.view"],
  platform: true,
  modes: ["do", "show"],
  example: exampleSupplier,
  steps: [
    { id: "intro", at: LIST },
    { id: "list", target: TABLE, at: LIST, optional: true },
    { id: "add", target: btn("suppliers.list.add"), at: LIST, waitFor: { at: NEW } },
    // 1 Company
    ...twin({ id: "rail", target: '[data-tour="wizard-steps"]' }, NEW, step("company")),
    ...twin({ id: "identity", target: group("suppliers.company.identity") }, NEW, step("company")),
    ...twin({ id: "code", target: field("suppliers.company.code") }, NEW, step("company")),
    ...twin({ id: "address", target: group("suppliers.company.address") }, NEW, step("company")),
    ...twin({ id: "createDraft", target: '[data-tour="wizard-footer"]' }, NEW, step("company"), step("contacts")),
    // 2 Contacts
    { id: "contactsMain", target: group("suppliers.contacts.main"), at: step("contacts") },
    { id: "contactsPeople", target: group("suppliers.contacts.people"), at: step("contacts") },
    { id: "contactsSave", target: '[data-tour="wizard-footer"]', at: step("contacts"), waitFor: { at: step("services") } },
    // 3 Services
    { id: "plans", target: group("suppliers.services.what"), at: step("services") },
    { id: "sims", target: group("suppliers.services.sims"), at: step("services") },
    { id: "commercial", target: group("suppliers.services.commercial"), at: step("services") },
    { id: "servicesSave", target: '[data-tour="wizard-footer"]', at: step("services"), waitFor: { at: step("coverage") } },
    // 4 Countries
    { id: "coverage", target: '[data-tour="wizard-form"]', at: step("coverage") },
    { id: "coverageSheet", target: '[data-tour="wizard-import-sheet"]', at: step("coverage"), optional: true },
    { id: "coverageSave", target: '[data-tour="wizard-footer"]', at: step("coverage"), waitFor: { at: step("api") } },
    // 5 API connection
    { id: "apiIntro", target: '[data-tour="wizard-form"] section > header', at: step("api") },
    { id: "apiAdd", target: '[data-tour="api-add"]', at: step("api"), only: "do", waitFor: { click: true } },
    { id: "apiServer", target: '[data-tour="api-connection"] .grid', at: step("api"), optional: true },
    { id: "apiIntegration", target: '[data-tour="api-integration"]', at: step("api"), optional: true },
    { id: "apiAuth", target: '[data-tour="api-auth"]', at: step("api"), optional: true },
    { id: "apiCallbacks", target: '[data-tour="api-callbacks"]', at: step("api"), optional: true },
    { id: "apiTest", target: '[data-tour="api-test"]', at: step("api"), optional: true },
    { id: "apiSave", target: '[data-tour="wizard-footer"]', at: step("api"), waitFor: { at: step("portals") } },
    // 6 Portals
    { id: "portals", target: '[data-tour="wizard-form"]', at: step("portals") },
    { id: "portalsSave", target: '[data-tour="wizard-footer"]', at: step("portals"), waitFor: { at: step("review") } },
    // 7 Review
    { id: "checks", target: '[data-tour="review-checks"]', at: step("review") },
    { id: "activate", target: '[data-tour="wizard-footer"]', at: step("review") },
    { id: "after", at: step("review") },
  ],
};

export const suppliersPage = pageTour({
  id: "suppliersPage", module: "suppliers", icon: Building2, pages: ["/suppliers"], need: ["suppliers.view"], platform: true,
  at: LIST,
  steps: [
    { id: "actions", target: ACTIONS },
    { id: "search", target: input("suppliers.list.search"), optional: true },
    { id: "table", target: TABLE, optional: true },
  ],
});

export const supplierOverview: Tour = {
  ...pageTour({
    id: "supplierOverview", module: "suppliers", icon: Building2, pages: ["/suppliers/:supplierId"], need: ["suppliers.view"], platform: true,
    at: { path: "/suppliers/:supplierId" },
    steps: [
      { id: "actions", target: ACTIONS, optional: true },
      { id: "sections", target: BODY },
      { id: "rates", target: btn("suppliers.rates.open"), optional: true },
    ],
  }),
  example: exampleSupplier,
};

export const supplierRates: Tour = {
  ...pageTour({
    id: "supplierRates", module: "suppliers", icon: FileSpreadsheet, pages: ["/suppliers/:supplierId/rates", "/suppliers/:supplierId/rates/:cardId"], need: ["suppliers.view"], platform: true,
    at: { path: "/suppliers/:supplierId/rates" },
    steps: [
      { id: "actions", target: ACTIONS, optional: true },
      { id: "newVersion", target: btn("suppliers.rates.newVersion"), optional: true },
      { id: "import", target: btn("suppliers.rates.import"), optional: true },
      { id: "charges", target: '[data-tour="sr-charges"]', optional: true },
      { id: "cards", target: BODY },
    ],
  }),
  example: exampleSupplier,
};

export const rateCardsPage = pageTour({
  id: "rateCards", module: "suppliers", icon: FileSpreadsheet, pages: ["/suppliers/rates"], need: ["suppliers.view"], platform: true,
  at: { path: "/suppliers/rates" },
  steps: [
    { id: "tabs", target: '[data-tour="ratecards-tabs"]', optional: true },
    { id: "master", target: '[data-tour="master-tiles"]', optional: true },
    { id: "masterList", target: '[data-tour="master-list"]', optional: true },
    { id: "compare", target: btn("suppliers.rateCards.compare"), optional: true },
    { id: "search", target: input("suppliers.rateCards.search"), at: { path: "/suppliers/rates", query: { group: "suppliers" } }, optional: true },
    { id: "list", target: BODY, at: { path: "/suppliers/rates", query: { group: "suppliers" } } },
  ],
});

export const comparePage = pageTour({
  id: "rateCompare", module: "suppliers", icon: Scale, pages: ["/suppliers/rates/compare"], need: ["suppliers.view"], platform: true,
  at: { path: "/suppliers/rates/compare" },
  steps: [
    { id: "filters", target: input("suppliers.rates.search"), optional: true },
    { id: "grid", target: BODY },
  ],
});

export const apiConsole = pageTour({
  id: "apiConsole", module: "suppliers", icon: PlugZap, pages: ["/suppliers/api-console"], need: ["suppliers.api"], platform: true,
  at: { path: "/suppliers/api-console" },
  steps: [
    { id: "connection", target: "main form, main section" },
    { id: "test", target: btn("supplierApi.test"), optional: true },
    { id: "operations", target: card("supplierApi.operations"), optional: true },
    { id: "run", target: btn("supplierApi.run"), optional: true },
    { id: "history", target: card("supplierApi.history"), optional: true },
  ],
});

export const cdrFiles = pageTour({
  id: "cdrFiles", module: "suppliers", icon: FolderSync, pages: ["/suppliers/cdr"], need: ["suppliers.view"], platform: true,
  at: { path: "/suppliers/cdr" },
  steps: [
    { id: "connections", target: '[data-tour="cdr-connections"]', optional: true },
    { id: "timer", target: '[data-tour="cdr-timer"]', optional: true },
    { id: "files", target: '[data-tour="cdr-files"]', optional: true },
    { id: "records", target: '[data-tour="cdr-records"]', optional: true },
  ],
});

export const s2pPage = pageTour({
  id: "s2p", module: "suppliers", icon: Layers, pages: ["/s2p", "/s2p/:s2pId", "/s2p/:s2pId/profiles/:profileId"], need: ["suppliers.view"], platform: true,
  at: { path: "/s2p" },
  steps: [
    { id: "add", target: btn("s2p.list.add") },
    { id: "list", target: BODY },
  ],
});

export const inventoryPage = pageTour({
  id: "inventory", module: "inventory", icon: CardSim, pages: ["/inventory", "/inventory/sims/:simId"], need: ["inventory.view"],
  at: { path: "/inventory" },
  steps: [
    { id: "actions", target: ACTIONS, optional: true },
    { id: "import", target: btn("inventory.import.button"), optional: true },
    { id: "add", target: btn("inventory.add.button"), optional: true },
    { id: "tabs", target: [btn("inventory.tabs.sims"), "main nav"], optional: true },
    { id: "map", target: '[data-tour="inventory-map"]', optional: true },
    { id: "withdraw", target: btn("inventory.tabs.withdraw"), optional: true },
    { id: "stock", target: [card("inventory.stock.title"), ...BODY] },
  ],
});

export const reportsPage = pageTour({
  id: "reports", module: "reports", icon: BarChart3, pages: ["/reports"], need: ["reports.view"],
  at: { path: "/reports" },
  steps: [
    { id: "tabs", target: ["main [role=tablist]", "main nav", ACTIONS], optional: true },
    { id: "body", target: BODY },
    { id: "how", target: card("reports.how.title"), optional: true },
  ],
});

export { HEADER };
