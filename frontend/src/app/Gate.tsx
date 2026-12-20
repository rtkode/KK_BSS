import { useEffect, useRef, type ReactNode } from "react";
import { Navigate, useLocation, useNavigationType } from "react-router-dom";
import { useT } from "@/i18n";
import { useCancelSignIn } from "@/modules/auth/cancelSignIn";
import { FullPageSpinner } from "@/ui";
import { forgetPortal, loginPath, portalFromPath } from "./portal";
import { useMe, useSetupStatus } from "./queries";
import { forgetReturn, peekReturn, rememberReturn, setStepShown, stepShown } from "./returnTo";

const STEP_ROUTES: Record<string, string> = {
  device_check_required: "/login/device",
  password_change_required: "/login/password",
  mfa_enrollment_required: "/login/mfa-setup",
  mfa_required: "/login/mfa",
};

/** Sends the visitor to setup, sign-in or the next sign-in step, whichever applies. */
export function Gate({ children, area }: { children: ReactNode; area: "setup" | "auth" | "app" }) {
  const location = useLocation();
  const navType = useNavigationType();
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
    setStepShown(null);
    const onLoginPage = location.pathname === "/login" || portalFromPath(location.pathname) !== null;
    if (area === "auth" && onLoginPage) return <>{children}</>;
    // A page of the app opened without a session (a pasted link, a bookmark, a session that ran
    // out): sign in first, then carry on to that page.
    if (area === "app") rememberReturn(location.pathname + location.search + location.hash);
    return <Navigate to={loginPath()} replace />;
  }
  const stepRoute = STEP_ROUTES[user.status];
  if (stepRoute) {
    if (location.pathname === stepRoute) {
      setStepShown(stepRoute);
      return <>{children}</>;
    }
    // Back or Forward away from the step (in this page or to one loaded afresh) = cancel the
    // half-finished sign-in and show the sign-in page.
    if (navType === "POP" && stepShown() !== null) return <CancelSignIn />;
    if (area === "app") rememberReturn(location.pathname + location.search + location.hash);
    return <Navigate to={stepRoute} replace />;
  }
  setStepShown(null);
  if (area === "app") {
    forgetPortal();
    forgetReturn();
    return <>{children}</>;
  }
  return <Navigate to={peekReturn() ?? "/"} replace />;
}

function CancelSignIn() {
  const cancel = useCancelSignIn();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    setStepShown(null);
    void cancel();
  }, [cancel]);
  return <FullPageSpinner />;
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
