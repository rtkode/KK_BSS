import { Navigate, Route, Routes } from "react-router-dom";
import { ChangePasswordPage } from "@/modules/auth/ChangePasswordPage";
import { LoginPage } from "@/modules/auth/LoginPage";
import { DeviceCheckPage, MfaSetupPage, MfaVerifyPage } from "@/modules/auth/MfaPages";
import { LockAccountPage } from "@/modules/auth/LockAccountPage";
import { BuilderPage } from "@/modules/storefronts/builder/BuilderPage";
import { SetupPage } from "@/modules/setup/SetupPage";
import { AdminLayout } from "./AdminLayout";
import { Gate } from "./Gate";
import { Need } from "./Need";
import { HelpProvider } from "@/modules/help/HelpProvider";
import { ActivatePage } from "@/modules/licenses/ActivatePage";
import { LicenseWindow } from "@/modules/licenses/LicenseWindow";

export function App() {
  return (
    <Routes>
      <Route path="/setup" element={<Gate area="setup"><SetupPage /></Gate>} />
      <Route path="/login" element={<Gate area="auth"><LoginPage /></Gate>} />
      <Route path="/p/:portal" element={<Gate area="auth"><LoginPage /></Gate>} />
      <Route path="/login/password" element={<Gate area="auth"><ChangePasswordPage /></Gate>} />
      <Route path="/login/mfa-setup" element={<Gate area="auth"><MfaSetupPage /></Gate>} />
      <Route path="/login/mfa" element={<Gate area="auth"><MfaVerifyPage /></Gate>} />
      <Route path="/login/device" element={<Gate area="auth"><DeviceCheckPage /></Gate>} />
      {/* Public: "Lock my account" from a sign-in email. */}
      <Route path="/lock-account" element={<LockAccountPage />} />
      <Route path="/login/next" element={<Gate area="auth"><></></Gate>} />
      {/* Public: a partner pastes its one-time license key (it can't sign in before). */}
      <Route path="/activate" element={<ActivatePage />} />
      {/* License Management opens in its own browser window, outside the admin layout. */}
      <Route path="/license-manager" element={<Gate area="app"><LicenseWindow /></Gate>} />
      <Route path="/storefronts/:tenantId/builder" element={<Gate area="app"><Need any={["storefront.view"]}><HelpProvider><BuilderPage /></HelpProvider></Need></Gate>} />
      {/* The layout renders its pages itself (adminRoutes, through app/drafts/DraftStage.tsx). */}
      <Route path="/*" element={<Gate area="app"><AdminLayout /></Gate>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
