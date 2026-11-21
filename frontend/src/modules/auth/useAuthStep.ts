import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { setCsrfToken, type AuthState } from "@/api/client";
import { keys } from "@/app/queries";

/** Run an auth call, store the new CSRF token, refresh /me and let the Gate route onward. */
export function useAuthStep<V>(fn: (v: V) => Promise<AuthState>) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: fn,
    onSuccess: async (state) => {
      setCsrfToken(state.csrf_token);
      await qc.invalidateQueries({ queryKey: keys.me });
      navigate(state.status === "ok" ? "/" : "/login/next", { replace: true });
    },
  });
}
