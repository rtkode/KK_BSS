import { Navigate, Route, Routes } from "react-router-dom";
import { ApiKeysPage } from "@/modules/api/ApiKeysPanel";
import { AuditPage } from "@/modules/audit/AuditPage";
import { ChangePasswordPage } from "@/modules/auth/ChangePasswordPage";
import { LoginPage } from "@/modules/auth/LoginPage";
import { MfaSetupPage, MfaVerifyPage } from "@/modules/auth/MfaPages";
import { AppearancePage } from "@/modules/branding/AppearancePage";
import { BrandingPage } from "@/modules/branding/BrandingPage";
import { CatalogueEditor } from "@/modules/catalogues/CatalogueEditor";
import { CataloguesPage } from "@/modules/catalogues/CataloguesPage";
import { PromotionEditor } from "@/modules/promotions/PromotionEditor";
import { PromotionsPage } from "@/modules/promotions/PromotionsPage";
import { GatewaysPage, GatewayWizard } from "@/modules/payments/GatewaysPage";
import { AccountPaymentsPage, PaymentsPage } from "@/modules/payments/PaymentsPage";
import { ReportsPage } from "@/modules/reports/ReportsPage";
import { StorefrontEditor } from "@/modules/storefronts/StorefrontEditor";
import { StorefrontsPage } from "@/modules/storefronts/StorefrontsPage";
import { DashboardPage } from "@/modules/dashboard/DashboardPage";
import { RolesPage, UsersPage } from "@/modules/iam/RolesPage";
import { NetworkPage } from "@/modules/network/NetworkPage";
import { PartnerPage } from "@/modules/network/PartnerPage";
import { PartnerWizard } from "@/modules/network/PartnerWizard";
import { PartnerRateCardPage } from "@/modules/network/PartnerRateCardPage";
import { SetupPage } from "@/modules/setup/SetupPage";
import { DatabasePage } from "@/modules/system/database/DatabasePage";
import { SecurityPage } from "@/modules/system/SecurityPage";
import { SettingsHomePage } from "@/modules/system/SettingsHomePage";
import { MenuPage } from "@/modules/system/MenuPage";
import { ComingSoonPage } from "@/modules/system/ComingSoonPage";
import { MailPage } from "@/modules/mail/MailPage";
import { AdminLayout } from "./AdminLayout";
import { Gate } from "./Gate";
import { CountriesPage } from "@/modules/geo/CountriesPage";
import { RegionsPage } from "@/modules/geo/RegionsPage";
import { SuppliersPage } from "@/modules/suppliers/SuppliersPage";
import { SupplierPage } from "@/modules/suppliers/SupplierPage";
import { SupplierWizard } from "@/modules/suppliers/SupplierWizard";
import { SupplierRatesPage } from "@/modules/suppliers/SupplierRatesPage";
import { RateCardPage } from "@/modules/suppliers/RateCardPage";
import { InventoryPage } from "@/modules/inventory/InventoryPage";
import { SimPage } from "@/modules/inventory/SimPage";
import { MyAppearancePage } from "@/modules/me/MyAppearancePage";
import { RateComparisonPage } from "@/modules/suppliers/RateComparisonPage";
import { RateCardsPage } from "@/modules/suppliers/RateCardsPage";
import { S2PListPage } from "@/modules/s2p/S2PListPage";
import { S2PPage } from "@/modules/s2p/S2PPage";
import { ProfileEditor } from "@/modules/s2p/ProfileEditor";

export function App() {
  return (
    <Routes>
      <Route path="/setup" element={<Gate area="setup"><SetupPage /></Gate>} />
      <Route path="/login" element={<Gate area="auth"><LoginPage /></Gate>} />
      <Route path="/p/:portal" element={<Gate area="auth"><LoginPage /></Gate>} />
      <Route path="/login/password" element={<Gate area="auth"><ChangePasswordPage /></Gate>} />
      <Route path="/login/mfa-setup" element={<Gate area="auth"><MfaSetupPage /></Gate>} />
      <Route path="/login/mfa" element={<Gate area="auth"><MfaVerifyPage /></Gate>} />
      <Route path="/login/next" element={<Gate area="auth"><></></Gate>} />
      <Route element={<Gate area="app"><AdminLayout /></Gate>}>
        <Route index element={<DashboardPage />} />
        <Route path="settings" element={<SettingsHomePage />} />
        <Route path="settings/appearance" element={<AppearancePage />} />
        <Route path="settings/branding" element={<BrandingPage />} />
        <Route path="me/appearance" element={<MyAppearancePage />} />
        <Route path="audit" element={<AuditPage />} />
        <Route path="network" element={<NetworkPage />} />
        <Route path="network/new" element={<PartnerWizard />} />
        <Route path="network/:tenantId" element={<PartnerPage />} />
        <Route path="network/:tenantId/setup" element={<PartnerWizard />} />
        <Route path="network/:tenantId/rate-cards/:cardId" element={<PartnerRateCardPage />} />
        <Route path="catalogues" element={<CataloguesPage />} />
        <Route path="catalogues/new" element={<CatalogueEditor />} />
        <Route path="catalogues/:catalogueId" element={<CatalogueEditor />} />
        <Route path="promotions" element={<PromotionsPage />} />
        <Route path="promotions/new" element={<PromotionEditor />} />
        <Route path="promotions/:promotionId" element={<PromotionEditor />} />
        <Route path="storefronts" element={<StorefrontsPage />} />
        <Route path="storefronts/:tenantId" element={<StorefrontEditor />} />
        <Route path="payments" element={<PaymentsPage />} />
        <Route path="payments/:tenantId" element={<AccountPaymentsPage />} />
        <Route path="reports" element={<ReportsPage />} />
        <Route path="users" element={<UsersPage />} />
        <Route path="roles" element={<RolesPage />} />
        <Route path="api-keys" element={<ApiKeysPage />} />
        <Route path="settings/database" element={<DatabasePage />} />
        <Route path="settings/security" element={<SecurityPage />} />
        <Route path="settings/mail" element={<MailPage />} />
        <Route path="settings/menu" element={<MenuPage />} />
        <Route path="master-data/countries" element={<CountriesPage />} />
        <Route path="master-data/regions" element={<RegionsPage />} />
        <Route path="master-data/payment-gateways" element={<GatewaysPage />} />
        <Route path="master-data/payment-gateways/new" element={<GatewayWizard />} />
        <Route path="master-data/payment-gateways/:gatewayId" element={<GatewayWizard />} />
        <Route path="suppliers" element={<SuppliersPage />} />
        <Route path="suppliers/new" element={<SupplierWizard />} />
        <Route path="suppliers/:supplierId" element={<SupplierPage />} />
        <Route path="suppliers/:supplierId/setup" element={<SupplierWizard />} />
        <Route path="suppliers/rates" element={<RateCardsPage />} />
        <Route path="suppliers/rates/compare" element={<RateComparisonPage />} />
        <Route path="suppliers/:supplierId/rates" element={<SupplierRatesPage />} />
        <Route path="suppliers/:supplierId/rates/:cardId" element={<RateCardPage />} />
        <Route path="s2p" element={<S2PListPage />} />
        <Route path="s2p/:s2pId" element={<S2PPage />} />
        <Route path="s2p/:s2pId/profiles/:profileId" element={<ProfileEditor />} />
        <Route path="inventory" element={<InventoryPage />} />
        <Route path="inventory/sims/:simId" element={<SimPage />} />
        <Route path="*" element={<ComingSoonPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
