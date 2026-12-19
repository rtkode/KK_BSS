import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { setCsrfToken, type AuthState } from "@/api/client";
import { keys } from "@/app/queries";
import { peekReturn } from "@/app/returnTo";

const isSignInPage = (path: string) => path === "/login" || /^\/p\/[^/]+\/?$/.test(path);

/** Run an auth call, store the new CSRF token, refresh /me and let the Gate route onward. */
export function useAuthStep<V>(fn: (v: V) => Promise<AuthState>) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (state) => {
      setCsrfToken(state.csrf_token);
      const back = peekReturn(); // read first: the Gate forgets it once an app page shows
      const from = window.location.pathname;
      await qc.invalidateQueries({ queryKey: keys.me });
      // Fully signed in: on to the page they asked for before signing in, if any. A further
      // step (new password, two-step) is added after the sign-in page, so Back returns to it
      // (and cancels the half-finished sign-in).
      if (state.status === "ok") navigate(back ?? "/", { replace: true });
      else navigate("/login/next", { replace: !isSignInPage(from) });
    },
  });
}
