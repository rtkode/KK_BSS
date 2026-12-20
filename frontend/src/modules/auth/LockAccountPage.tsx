import { useMutation, useQuery } from "@tanstack/react-query";
import { Lock, ShieldCheck } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { Alert, Button, Spinner } from "@/ui";
import { useT } from "@/i18n";
import { AuthShell } from "./AuthShell";

/** Opened from "Lock my account" in a sign-in email. Asks first: mail scanners open links. */
export function LockAccountPage() {
  const t = useT();
  const [params] = useSearchParams();
  const token = params.get("t") ?? "";
  const check = useQuery({
    queryKey: ["lock-check", token],
    queryFn: () => call(api.POST("/api/v1/auth/lock/check", { body: { token } })),
    enabled: token.length >= 10,
    retry: false,
  });
  const lock = useMutation({ mutationFn: () => call(api.POST("/api/v1/auth/lock", { body: { token } })) });
  const locked = lock.data?.locked ?? check.data?.locked;

  return (
    <AuthShell title={t(locked ? "lockAccount.done" : "lockAccount.title")}>
      {token.length < 10 || check.error ? (
        <Alert>{check.error?.message ?? t("errors.lock_link_invalid")}</Alert>
      ) : check.isPending ? (
        <Spinner />
      ) : locked ? (
        <div className="space-y-3 text-center">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600"><ShieldCheck className="h-7 w-7" /></span>
          <p className="text-sm text-slate-600">{lock.data ? t("lockAccount.doneText") : t("lockAccount.already")}</p>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="flex items-start gap-3 rounded-xl bg-red-50 p-4">
            <Lock className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
            <div>
              <p className="font-medium text-slate-900">{t("lockAccount.intro", { email: check.data.email })}</p>
              <p className="mt-1 text-sm text-slate-600">{t("lockAccount.explain")}</p>
            </div>
          </div>
          {lock.error && <Alert>{lock.error.message}</Alert>}
          <Button variant="danger" className="h-11 w-full" busy={lock.isPending} onClick={() => lock.mutate()}>{t("lockAccount.button")}</Button>
        </div>
      )}
    </AuthShell>
  );
}
