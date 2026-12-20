import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, call, type Me } from "@/api/client";
import { PageHeader, useTwoFactorBannerHidden } from "@/app/AdminLayout";
import { keys } from "@/app/queries";
import { Alert, Badge, Button, Card, Check, Field, Spinner } from "@/ui";
import { ConfirmCodeField } from "@/modules/auth/ConfirmCodeField";
import { useT } from "@/i18n";
import { FailedSignIns, SignInProtection } from "./SignInProtection";

const KEY = ["system-security"] as const;

export function SecurityPage() {
  const t = useT();
  const qc = useQueryClient();
  const state = useQuery({ queryKey: KEY, queryFn: () => call(api.GET("/api/v1/system/security")) });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [agree, setAgree] = useState(false);
  const [bannerHidden, setBannerHidden] = useTwoFactorBannerHidden();
  const change = useMutation({
    mutationFn: (enabled: boolean) =>
      call(api.PUT("/api/v1/system/security/two-factor", { body: { enabled, password, code: code || null, confirm: true } })),
    onSuccess: (s) => {
      qc.setQueryData(KEY, s);
      qc.setQueryData<Me | null>(keys.me, (old) => old && { ...old, two_factor_on: s.two_factor_on });
      setPassword(""); setCode(""); setAgree(false);
      if (s.two_factor_on) setBannerHidden(false);
    },
  });

  if (state.isPending) return <Spinner />;
  if (state.error) return <Alert>{state.error.message}</Alert>;
  const on = state.data.two_factor_on;
  const submit = (e: FormEvent) => { e.preventDefault(); change.mutate(!on); };

  return (
    <>
      <PageHeader title={t("security.title")} subtitle={t("security.subtitle")} />
      <Card title={t("security.twoFactor")} actions={on ? <Badge tone="green">{t("common.on")}</Badge> : <Badge tone="amber">{t("common.off")}</Badge>}>
        <form className="space-y-4" onSubmit={submit}>
          {on ? (
            <p className="text-sm text-slate-600">
              {t("security.onText")}
            </p>
          ) : (
            <Alert>
              {t("security.offText")}
            </Alert>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("security.yourPassword")} name="confirm_password" type="password" required value={password}
              onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            <ConfirmCodeField value={code} onChange={setCode} show={on} />
          </div>
          {on && <Check label={t("security.understand")} checked={agree} onChange={setAgree} />}
          {!on && <Check label={t("security.showReminder")} hint={t("security.showReminderHint")} checked={!bannerHidden}
            onChange={(v) => setBannerHidden(!v)} />}
          {change.error && <Alert>{change.error.message}</Alert>}
          {change.isSuccess && <Alert tone="success">{on ? t("security.onAgain") : t("security.isOff")}</Alert>}
          <div className="flex justify-end">
            <Button type="submit" variant={on ? "danger" : "primary"} busy={change.isPending} disabled={on && !agree}>
              {on ? t("security.switchOff") : t("security.switchOn")}
            </Button>
          </div>
        </form>
      </Card>
      <div className="mt-6 space-y-6">
        <SignInProtection />
        <FailedSignIns />
      </div>
    </>
  );
}
