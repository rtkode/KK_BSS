import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { api, setCsrfToken } from "@/api/client";
import { loginPath } from "@/app/portal";
import { keys } from "@/app/queries";
import { forgetReturn } from "@/app/returnTo";

/** Leave a half-finished sign-in (new password, two-step setup or code): end the session on the
 * server and show the sign-in page again, the partner's own page if the person started there.
 * Nothing half-signed-in is left behind in the browser. */
export function useCancelSignIn() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return useCallback(async () => {
    const to = loginPath();
    try {
      await api.POST("/api/v1/auth/logout");
    } catch { /* already ended or server away: the session is dropped here either way */ }
    setCsrfToken(null);
    forgetReturn();
    qc.setQueryData(keys.me, null);
    navigate(to, { replace: true });
  }, [qc, navigate]);
}
