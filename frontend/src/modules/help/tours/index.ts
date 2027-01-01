import type { Tour } from "../types";
import * as P from "./pages";
import * as M from "./marketing";
import * as N from "./partners";
import * as S from "./suppliers";
import * as CS from "./service";
import * as A from "./automation";
import * as V from "./mvno";

/**
 * Every guide. To add one: define it (pageTour() for a tour of a screen, or a Tour with steps
 * for a task), list it here, and add its text under help.tours.<id> in every locale file.
 */
export const TOURS: Tour[] = [
  P.gettingStarted, P.dashboard,
  N.createPartner, N.networkPage, N.partnerPage, N.partnerAccess, N.partnerSuppliers, N.partnerRates, N.partnerCatalogues,
  N.partnerUsers, N.partnerApi, N.partnerSelling, N.partnerRateCard, N.myRateCard, N.partnerInvoices, N.resellers,
  P.catalogues, P.allPlans, P.catalogueEditor, P.promotions, P.promotionEditor, P.promoEsims, P.promoEsim, P.voucherStudio, P.storefronts, P.storefrontStudio, P.customers, P.engagement, P.payments, P.wallets, P.tokens,
  V.mvnoOverview, V.mvnoPackages, V.mvnoRateCards, V.mvnoSims, V.mvnoPlans, V.mvnoSubscribers, V.mvnoPorts,
  S.reportsPage,
  P.currentRevenue, P.transactions, P.invoices,
  M.campaigns, M.campaignEditor, M.contacts, M.templates, M.designer, M.marketingMail,
  CS.serviceOverview, CS.serviceInbox, CS.serviceBots, CS.serviceBotEditor, CS.serviceKnowledge, CS.serviceAnswers, CS.serviceAlerts, CS.serviceSettings,
  CS.serviceFlows, CS.serviceFlowEditor, CS.tickets, CS.supportReports, CS.supportSettings,
  A.automationAgents, A.automationIssues, A.automationSettings,
  P.countries, P.regions, P.destinationRates, P.gateways,
  S.addSupplier, S.suppliersPage, S.supplierOverview, S.supplierRates, S.rateCardsPage, S.comparePage, S.apiConsole, S.cdrFiles, S.s2pPage,
  S.inventoryPage,
  P.apiKeys, P.audit, P.viewAs,
  P.settingsHome, P.users, P.roles, P.appearance, P.branding, P.social, P.mail, P.security, P.database, P.menu, P.myAppearance, P.myDevices,
];

/** The order of modules in the Help centre (help.modules.<key>). */
export const MODULE_ORDER = ["start", "partners", "mvno", "reports", "accounts", "marketing", "service", "automation", "masters", "suppliers", "inventory", "developers", "settings"];
