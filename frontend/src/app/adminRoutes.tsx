import { lazy, Suspense } from "react";
import { Route } from "react-router-dom";
import { PartnerWorkspace } from "@/modules/network/PartnerBar";
import { ApiKeysPage } from "@/modules/api/ApiKeysPanel";
import { AuditPage } from "@/modules/audit/AuditPage";
import { AgentSettingsPage } from "@/modules/automation/AgentSettingsPage";
import { AgentsPage } from "@/modules/automation/AgentsPage";
import { IssuesPage } from "@/modules/automation/IssuesPage";
import { AppearancePage } from "@/modules/branding/AppearancePage";
import { BrandingPage } from "@/modules/branding/BrandingPage";
import { SocialPage } from "@/modules/branding/SocialPage";
import { CatalogueEditor } from "@/modules/catalogues/CatalogueEditor";
import { AllPlansPage } from "@/modules/catalogues/AllPlansPage";
import { CataloguesPage } from "@/modules/catalogues/CataloguesPage";
import { CustomerPage } from "@/modules/customers/CustomerPage";
import { CustomersPage } from "@/modules/customers/CustomersPage";
import { EngagementPage } from "@/modules/engagement/EngagementPage";
import { CampaignEditor } from "@/modules/campaigns/CampaignEditor";
import { CampaignsPage } from "@/modules/campaigns/CampaignsPage";
import { ContactsPage } from "@/modules/campaigns/ContactsPage";
import { MailSettingsPage } from "@/modules/campaigns/MailSettingsPage";
import { TemplateDesigner } from "@/modules/campaigns/TemplateDesigner";
import { TemplatesPage } from "@/modules/campaigns/TemplatesPage";
import { AlertsPage } from "@/modules/service/AlertsPage";
import { AnswersPage } from "@/modules/service/AnswersPage";
import { BotEditor } from "@/modules/service/BotEditor";
import { FlowEditor } from "@/modules/service/FlowEditor";
import { FlowsPage } from "@/modules/service/FlowsPage";
import { BotsPage } from "@/modules/service/BotsPage";
import { ChatSettingsPage } from "@/modules/service/ChatSettingsPage";
import { InboxPage } from "@/modules/service/InboxPage";
import { KnowledgePage } from "@/modules/service/KnowledgePage";
import { ServiceOverviewPage } from "@/modules/service/ServiceOverviewPage";
import { SupportReportsPage } from "@/modules/service/SupportReportsPage";
import { SupportSettingsPage } from "@/modules/service/SupportSettingsPage";
import { TicketsPage } from "@/modules/service/TicketsPage";
import { PromotionEditor } from "@/modules/promotions/PromotionEditor";
import { PromotionsPage } from "@/modules/promotions/PromotionsPage";
import { PromoEsimPage } from "@/modules/promo-esims/PromoEsimPage";
import { PromoEsimsPage } from "@/modules/promo-esims/PromoEsimsPage";
import { GatewaysPage, GatewayWizard } from "@/modules/payments/GatewaysPage";
import { AccountPaymentsPage, PaymentsPage } from "@/modules/payments/PaymentsPage";
import { ReportsPage } from "@/modules/reports/ReportsPage";
import { CurrentRevenuePage } from "@/modules/accounts/CurrentRevenuePage";
import { InvoicesPage } from "@/modules/accounts/InvoicesPage";
import { TransactionsPage } from "@/modules/accounts/TransactionsPage";
import { WalletPage, WalletsPage } from "@/modules/wallets/WalletsPage";
import { MvnoOverviewPage } from "@/modules/mvno/OverviewPage";
import { MvnoPackagesPage } from "@/modules/mvno/PackagesPage";
import { MvnoPlansPage } from "@/modules/mvno/PlansPage";
import { MvnoPortsPage } from "@/modules/mvno/PortsPage";
import { MvnoRateCardPage, MvnoRateCardsPage } from "@/modules/mvno/RateCardsPage";
import { MvnoSimsPage } from "@/modules/mvno/SimsPage";
import { MvnoSubscriberPage } from "@/modules/mvno/SubscriberPage";
import { MvnoSubscribersPage } from "@/modules/mvno/SubscribersPage";
import { AccountTokensPage, TokensPage } from "@/modules/tokens/TokensPage";
import { StorefrontEditor } from "@/modules/storefronts/StorefrontEditor";
import { StorefrontsPage } from "@/modules/storefronts/StorefrontsPage";
import { DashboardPage } from "@/modules/dashboard/DashboardPage";
import { RolesPage, UsersPage } from "@/modules/iam/RolesPage";
import { NetworkPage } from "@/modules/network/NetworkPage";
import { PartnerPage } from "@/modules/network/PartnerPage";
import { PartnerWizard } from "@/modules/network/PartnerWizard";
import { PartnerRateCardPage } from "@/modules/network/PartnerRateCardPage";
import { MyRateCardPage } from "@/modules/network/MyRateCardPage";
import { ResellersPage } from "@/modules/network/ResellersPage";
import { DatabasePage } from "@/modules/system/database/DatabasePage";
import { SecurityPage } from "@/modules/system/SecurityPage";
import { MyDevicesPage } from "@/modules/me/MyDevicesPage";
import { SettingsHomePage } from "@/modules/system/SettingsHomePage";
import { MenuPage } from "@/modules/system/MenuPage";
import { ComingSoonPage } from "@/modules/system/ComingSoonPage";
import { MailPage } from "@/modules/mail/MailPage";
import { ViewAsPage } from "@/modules/viewAs/ViewAs";
import { Need } from "./Need";
import { HomeRoute } from "./simple/SimpleHome";
import { CountriesPage } from "@/modules/geo/CountriesPage";
import { RegionsPage } from "@/modules/geo/RegionsPage";
import { DestinationRatesPage } from "@/modules/geo/DestinationRatesPage";
import { SuppliersPage } from "@/modules/suppliers/SuppliersPage";
import { SupplierPage } from "@/modules/suppliers/SupplierPage";
import { SupplierWizard } from "@/modules/suppliers/SupplierWizard";
import { SupplierRatesPage } from "@/modules/suppliers/SupplierRatesPage";
import { RateCardPage } from "@/modules/suppliers/RateCardPage";
import { ApiConsolePage } from "@/modules/suppliers/ApiConsolePage";
import { CdrFilesPage } from "@/modules/suppliers/CdrFilesPage";
import { InventoryPage } from "@/modules/inventory/InventoryPage";
import { SimPage } from "@/modules/inventory/SimPage";
import { MyAppearancePage } from "@/modules/me/MyAppearancePage";
import { RateComparisonPage } from "@/modules/suppliers/RateComparisonPage";
import { RateCardsPage } from "@/modules/suppliers/RateCardsPage";
import { S2PListPage } from "@/modules/s2p/S2PListPage";
import { S2PPage } from "@/modules/s2p/S2PPage";
import { ProfileEditor } from "@/modules/s2p/ProfileEditor";
import { Spinner } from "@/ui";

// Loaded when opened: it brings its own fonts and PDF tools.
const Studio = lazy(() => import("@/modules/promo-esims/studio/StudioPage").then((m) => ({ default: m.StudioPage })));
const VoucherStudio = () => <Suspense fallback={<Spinner />}><Studio /></Suspense>;

/** Every page inside the admin layout. App.tsx matches them; the layout renders them itself
 * (app/drafts/DraftStage.tsx), so a page left unfinished can stay alive as a minimised draft. */
export const adminRoutes = (
  <>
    <Route index element={<HomeRoute dashboard={<DashboardPage />} />} />
    <Route path="settings" element={<SettingsHomePage />} />
    <Route path="settings/appearance" element={<Need any={["branding.view"]}><AppearancePage /></Need>} />
    <Route path="settings/branding" element={<Need any={["branding.view"]}><BrandingPage /></Need>} />
    <Route path="settings/social" element={<Need any={["branding.view"]}><SocialPage /></Need>} />
    <Route path="me/appearance" element={<MyAppearancePage />} />
    <Route path="me/devices" element={<MyDevicesPage />} />
    <Route path="view-as" element={<Need any={["tenants.view_as"]}><ViewAsPage /></Need>} />
    <Route path="audit" element={<Need any={["audit.view"]}><AuditPage /></Need>} />
    <Route path="network" element={<Need any={["tenants.view"]}><NetworkPage /></Need>} />
    <Route path="resellers" element={<Need any={["tenants.view"]}><ResellersPage /></Need>} />
    <Route path="network/new" element={<Need any={["tenants.manage"]}><PartnerWizard /></Need>} />
    <Route path="network/:tenantId" element={<Need any={["tenants.view"]}><PartnerPage /></Need>} />
    <Route path="network/:tenantId/setup" element={<Need any={["tenants.manage"]}><PartnerWizard /></Need>} />
    <Route path="my-rate-card" element={<Need any={["tenants.view", "tenants.rates", "catalogue.view"]}><MyRateCardPage /></Need>} />
    <Route path="network/:tenantId/rate-cards/:cardId" element={<Need any={["tenants.view"]}><PartnerWorkspace area="rates"><PartnerRateCardPage /></PartnerWorkspace></Need>} />
    {/* A partner's own work opens inside the partner (modules/network/scope.ts), with its area bar on top. */}
    <Route path="network/:tenantId/catalogues/plans" element={<Need any={["catalogue.view"]}><PartnerWorkspace area="catalogues"><AllPlansPage /></PartnerWorkspace></Need>} />
    <Route path="network/:tenantId/catalogues/new" element={<Need any={["catalogue.manage"]}><PartnerWorkspace area="catalogues"><CatalogueEditor /></PartnerWorkspace></Need>} />
    <Route path="network/:tenantId/catalogues/:catalogueId" element={<Need any={["catalogue.view"]}><PartnerWorkspace area="catalogues"><CatalogueEditor /></PartnerWorkspace></Need>} />
    <Route path="network/:tenantId/promotions/new" element={<Need any={["promo.manage"]}><PartnerWorkspace area="promotions"><PromotionEditor /></PartnerWorkspace></Need>} />
    <Route path="network/:tenantId/promotions/:promotionId" element={<Need any={["promo.view"]}><PartnerWorkspace area="promotions"><PromotionEditor /></PartnerWorkspace></Need>} />
    <Route path="network/:tenantId/promo-esims/vouchers" element={<Need any={["promo.view"]}><PartnerWorkspace area="promoEsims"><VoucherStudio /></PartnerWorkspace></Need>} />
    <Route path="network/:tenantId/promo-esims/:batchId/vouchers" element={<Need any={["promo.view"]}><PartnerWorkspace area="promoEsims"><VoucherStudio /></PartnerWorkspace></Need>} />
    <Route path="network/:tenantId/promo-esims/:batchId" element={<Need any={["promo.view"]}><PartnerWorkspace area="promoEsims"><PromoEsimPage /></PartnerWorkspace></Need>} />
    <Route path="network/:tenantId/subscribers/:id" element={<Need any={["mvno.view"]}><PartnerWorkspace area="mvnoSubs"><MvnoSubscriberPage /></PartnerWorkspace></Need>} />
    <Route path="network/:tenantId/customers/:customerId" element={<Need any={["customers.view"]}><PartnerWorkspace area="customers"><CustomerPage /></PartnerWorkspace></Need>} />
    <Route path="catalogues" element={<Need any={["catalogue.view"]}><CataloguesPage /></Need>} />
    <Route path="catalogues/plans" element={<Need any={["catalogue.view"]}><AllPlansPage /></Need>} />
    <Route path="catalogues/new" element={<Need any={["catalogue.manage"]}><CatalogueEditor /></Need>} />
    <Route path="catalogues/:catalogueId" element={<Need any={["catalogue.view"]}><CatalogueEditor /></Need>} />
    <Route path="promo-esims" element={<Need any={["promo.view"]}><PromoEsimsPage /></Need>} />
    <Route path="promo-esims/:tenantId/vouchers" element={<Need any={["promo.view"]}><VoucherStudio /></Need>} />
    <Route path="promo-esims/:tenantId/:batchId/vouchers" element={<Need any={["promo.view"]}><VoucherStudio /></Need>} />
    <Route path="promo-esims/:tenantId/:batchId" element={<Need any={["promo.view"]}><PromoEsimPage /></Need>} />
    <Route path="promotions" element={<Need any={["promo.view"]}><PromotionsPage /></Need>} />
    <Route path="promotions/new" element={<Need any={["promo.manage"]}><PromotionEditor /></Need>} />
    <Route path="promotions/:promotionId" element={<Need any={["promo.view"]}><PromotionEditor /></Need>} />
    <Route path="campaigns" element={<Need any={["campaigns.view"]}><CampaignsPage /></Need>} />
    <Route path="campaigns/contacts" element={<Need any={["campaigns.view"]}><ContactsPage /></Need>} />
    <Route path="campaigns/mail-settings" element={<Need any={["campaigns.view"]}><MailSettingsPage /></Need>} />
    <Route path="campaigns/templates" element={<Need any={["campaigns.view"]}><TemplatesPage /></Need>} />
    <Route path="campaigns/templates/:templateId" element={<Need any={["campaigns.view"]}><TemplateDesigner /></Need>} />
    <Route path="campaigns/new" element={<Need any={["campaigns.manage"]}><CampaignEditor /></Need>} />
    <Route path="campaigns/:campaignId" element={<Need any={["campaigns.view"]}><CampaignEditor /></Need>} />
    <Route path="service" element={<Need any={["service.view"]}><ServiceOverviewPage /></Need>} />
    <Route path="service/tickets" element={<Need any={["tickets.view"]}><TicketsPage /></Need>} />
    <Route path="service/tickets/reports" element={<Need any={["tickets.manage"]}><SupportReportsPage /></Need>} />
    <Route path="service/tickets/settings" element={<Need any={["tickets.manage"]}><SupportSettingsPage /></Need>} />
    <Route path="service/inbox" element={<Need any={["service.view"]}><InboxPage /></Need>} />
    <Route path="service/bots" element={<Need any={["service.view"]}><BotsPage /></Need>} />
    <Route path="service/bots/:botId" element={<Need any={["service.view"]}><BotEditor /></Need>} />
    <Route path="service/knowledge" element={<Need any={["service.view"]}><KnowledgePage /></Need>} />
    <Route path="service/answers" element={<Need any={["service.view"]}><AnswersPage /></Need>} />
    <Route path="service/flows" element={<Need any={["service.view"]}><FlowsPage /></Need>} />
    <Route path="service/flows/:flowId" element={<Need any={["service.view"]}><FlowEditor /></Need>} />
    <Route path="service/alerts" element={<Need any={["service.view"]}><AlertsPage /></Need>} />
    <Route path="service/settings" element={<Need any={["service.view"]}><ChatSettingsPage /></Need>} />
    <Route path="automation" element={<Need any={["automation.view"]}><AgentsPage /></Need>} />
    <Route path="automation/issues" element={<Need any={["automation.view"]}><IssuesPage /></Need>} />
    <Route path="automation/settings" element={<Need any={["automation.view"]}><AgentSettingsPage /></Need>} />
    <Route path="storefronts" element={<Need any={["storefront.view"]}><StorefrontsPage /></Need>} />
    <Route path="storefronts/:tenantId" element={<Need any={["storefront.view"]}><StorefrontEditor /></Need>} />
    <Route path="engagement" element={<Need any={["customers.view"]}><EngagementPage /></Need>} />
    <Route path="customers" element={<Need any={["customers.view"]}><CustomersPage /></Need>} />
    <Route path="customers/:customerId" element={<Need any={["customers.view"]}><CustomerPage /></Need>} />
    <Route path="payments" element={<Need any={["payments.view", "payments.gateways"]}><PaymentsPage /></Need>} />
    <Route path="payments/:tenantId" element={<Need any={["payments.view"]}><AccountPaymentsPage /></Need>} />
    <Route path="wallets" element={<Need any={["wallet.view"]}><WalletsPage /></Need>} />
    <Route path="wallets/:tenantId" element={<Need any={["wallet.view"]}><WalletPage /></Need>} />
    <Route path="tokens" element={<Need any={["tokens.view"]}><TokensPage /></Need>} />
    <Route path="tokens/:tenantId" element={<Need any={["tokens.view"]}><AccountTokensPage /></Need>} />
    <Route path="mvno" element={<Need any={["mvno.view"]}><MvnoOverviewPage /></Need>} />
    <Route path="mvno/packages" element={<Need any={["mvno.packages"]}><MvnoPackagesPage /></Need>} />
    <Route path="mvno/rate-cards" element={<Need any={["mvno.rates"]}><MvnoRateCardsPage /></Need>} />
    <Route path="mvno/rate-cards/:tenantId" element={<Need any={["mvno.view"]}><MvnoRateCardPage /></Need>} />
    <Route path="mvno/sims" element={<Need any={["mvno.view", "mvno.stock"]}><MvnoSimsPage /></Need>} />
    <Route path="mvno/plans" element={<Need any={["mvno.view"]}><MvnoPlansPage /></Need>} />
    <Route path="mvno/subscribers" element={<Need any={["mvno.view"]}><MvnoSubscribersPage /></Need>} />
    <Route path="mvno/subscribers/:id" element={<Need any={["mvno.view"]}><MvnoSubscriberPage /></Need>} />
    <Route path="mvno/ports" element={<Need any={["mvno.view"]}><MvnoPortsPage /></Need>} />
    <Route path="reports" element={<Need any={["reports.view"]}><ReportsPage /></Need>} />
    <Route path="accounts/current-revenue" element={<Need any={["accounts.view"]}><CurrentRevenuePage /></Need>} />
    <Route path="accounts/transactions" element={<Need any={["accounts.view"]}><TransactionsPage /></Need>} />
    <Route path="accounts/invoices" element={<Need any={["tenants.view"]}><InvoicesPage /></Need>} />
    <Route path="users" element={<Need any={["users.view"]}><UsersPage /></Need>} />
    <Route path="roles" element={<Need any={["users.view"]}><RolesPage /></Need>} />
    <Route path="api-keys" element={<Need any={["api.credentials.view", "b2c.view"]}><ApiKeysPage /></Need>} />
    <Route path="settings/database" element={<Need any={["platform.settings.manage"]} platform><DatabasePage /></Need>} />
    <Route path="settings/security" element={<Need any={["platform.settings.manage"]} platform><SecurityPage /></Need>} />
    <Route path="settings/mail" element={<Need any={["mail.manage"]}><MailPage /></Need>} />
    <Route path="settings/menu" element={<Need any={["platform.settings.manage"]} platform><MenuPage /></Need>} />
    <Route path="master-data/countries" element={<Need any={["masters.view"]}><CountriesPage /></Need>} />
    <Route path="master-data/regions" element={<Need any={["masters.view"]}><RegionsPage /></Need>} />
    <Route path="master-data/destination-rates" element={<Need any={["suppliers.view"]} platform><DestinationRatesPage /></Need>} />
    <Route path="master-data/payment-gateways" element={<Need any={["payments.gateways"]} platform><GatewaysPage /></Need>} />
    <Route path="master-data/payment-gateways/new" element={<Need any={["payments.gateways"]} platform><GatewayWizard /></Need>} />
    <Route path="master-data/payment-gateways/:gatewayId" element={<Need any={["payments.gateways"]} platform><GatewayWizard /></Need>} />
    <Route path="suppliers" element={<Need any={["suppliers.view"]} platform><SuppliersPage /></Need>} />
    <Route path="suppliers/new" element={<Need any={["suppliers.view"]} platform><SupplierWizard /></Need>} />
    <Route path="suppliers/:supplierId" element={<Need any={["suppliers.view"]} platform><SupplierPage /></Need>} />
    <Route path="suppliers/:supplierId/setup" element={<Need any={["suppliers.view"]} platform><SupplierWizard /></Need>} />
    <Route path="suppliers/rates" element={<Need any={["suppliers.view"]} platform><RateCardsPage /></Need>} />
    <Route path="suppliers/api-console" element={<Need any={["suppliers.api"]} platform><ApiConsolePage /></Need>} />
    <Route path="suppliers/cdr" element={<Need any={["suppliers.view"]} platform><CdrFilesPage /></Need>} />
    <Route path="suppliers/rates/compare" element={<Need any={["suppliers.view"]} platform><RateComparisonPage /></Need>} />
    <Route path="suppliers/:supplierId/rates" element={<Need any={["suppliers.view"]} platform><SupplierRatesPage /></Need>} />
    <Route path="suppliers/:supplierId/rates/:cardId" element={<Need any={["suppliers.view"]} platform><RateCardPage /></Need>} />
    <Route path="s2p" element={<Need any={["suppliers.view"]} platform><S2PListPage /></Need>} />
    <Route path="s2p/:s2pId" element={<Need any={["suppliers.view"]} platform><S2PPage /></Need>} />
    <Route path="s2p/:s2pId/profiles/:profileId" element={<Need any={["suppliers.view"]} platform><ProfileEditor /></Need>} />
    <Route path="inventory" element={<Need any={["inventory.view"]}><InventoryPage /></Need>} />
    <Route path="inventory/sims/:simId" element={<Need any={["inventory.view"]}><SimPage /></Need>} />
    <Route path="*" element={<ComingSoonPage />} />
  </>
);
