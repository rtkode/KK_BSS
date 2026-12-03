import type { Tour } from "../types";
import * as P from "./pages";
import * as M from "./marketing";
import * as N from "./partners";
import * as S from "./suppliers";
import * as CS from "./service";

/**
 * Every guide. To add one: define it (pageTour() for a tour of a screen, or a Tour with steps
 * for a task), list it here, and add its text under help.tours.<id> in every locale file.
 */
export const TOURS: Tour[] = [
  P.gettingStarted, P.dashboard,
  N.createPartner, N.networkPage, N.partnerPage, N.partnerAccess, N.partnerSuppliers, N.partnerRates, N.partnerCatalogues,
  N.partnerUsers, N.partnerApi, N.partnerSelling,
  P.catalogues, P.catalogueEditor, P.promotions, P.promotionEditor, P.storefronts, P.customers, P.payments, P.wallets,
  S.reportsPage,
  M.campaigns, M.campaignEditor, M.contacts, M.templates, M.designer,
  CS.serviceOverview, CS.serviceInbox, CS.serviceBots, CS.serviceBotEditor, CS.serviceKnowledge, CS.serviceAnswers, CS.serviceAlerts, CS.serviceSettings,
  P.countries, P.regions, P.gateways,
  S.addSupplier, S.suppliersPage, S.supplierOverview, S.supplierRates, S.rateCardsPage, S.comparePage, S.apiConsole, S.s2pPage,
  S.inventoryPage,
  P.apiKeys, P.audit, P.viewAs,
  P.settingsHome, P.users, P.roles, P.appearance, P.branding, P.mail, P.security, P.database, P.menu, P.myAppearance,
];

/** The order of modules in the Help centre (help.modules.<key>). */
export const MODULE_ORDER = ["start", "partners", "reports", "marketing", "service", "masters", "suppliers", "inventory", "developers", "settings"];
