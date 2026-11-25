import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useT } from "@/i18n";
import { FullPageSpinner } from "@/ui";
import { forgetPortal, loginPath, portalFromPath } from "./portal";
import { useMe, useSetupStatus } from "./queries";

const STEP_ROUTES: Record<string, string> = {
  password_change_required: "/login/password",
  mfa_enrollment_required: "/login/mfa-setup",
  mfa_required: "/login/mfa",
};

/** Sends the visitor to setup, sign-in or the next sign-in step, whichever applies. */
export function Gate({ children, area }: { children: ReactNode; area: "setup" | "auth" | "app" }) {
  const location = useLocation();
  const setup = useSetupStatus();
  const configured = setup.data?.configured;
  const me = useMe(configured === true);

  if (setup.isPending) return <FullPageSpinner />;
  if (setup.isError) return <ServerDown />;
  if (!configured) return area === "setup" ? <>{children}</> : <Navigate to="/setup" replace />;
  if (area === "setup") return <Navigate to={loginPath()} replace />;

  if (me.isPending) return <FullPageSpinner />;
  if (me.isError) return <ServerDown />;
  const user = me.data;
  if (!user) {
    const onLoginPage = location.pathname === "/login" || portalFromPath(location.pathname) !== null;
    return area === "auth" && onLoginPage ? <>{children}</> : <Navigate to={loginPath()} replace />;
  }
  const stepRoute = STEP_ROUTES[user.status];
  if (stepRoute) {
    return location.pathname === stepRoute ? <>{children}</> : <Navigate to={stepRoute} replace />;
  }
  if (area === "app") {
    forgetPortal();
    return <>{children}</>;
  }
  return <Navigate to="/" replace />;
}

function ServerDown() {
  const t = useT();
  return (
    <div className="flex min-h-screen items-center justify-center p-6 text-center">
      <div>
        <p className="text-lg font-semibold">{t("gate.serverDown")}</p>
        <p className="mt-1 text-sm text-slate-500">{t("gate.serverDownHint")}</p>
      </div>
    </div>
  );
}
