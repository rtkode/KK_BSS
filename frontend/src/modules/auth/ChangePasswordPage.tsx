import { useState, type FormEvent } from "react";
import { api, call } from "@/api/client";
import { Alert, Button, Field } from "@/ui";
import { useT } from "@/i18n";
import { AuthShell } from "./AuthShell";
import { useAuthStep } from "./useAuthStep";

export function ChangePasswordPage() {
  const t = useT();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const change = useAuthStep(() =>
    call(api.POST("/api/v1/auth/password", { body: { current_password: current, new_password: next } })),
  );
  const mismatch = confirm.length > 0 && next !== confirm;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!mismatch) change.mutate(undefined);
  };
  return (
    <AuthShell title={t("password.title")} subtitle={t("password.subtitle")}>
      <form className="space-y-4" onSubmit={submit}>
        <Field label={t("password.temporary")} name="current" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        <Field label={t("password.new")} name="new" type="password" autoComplete="new-password" required minLength={12} value={next} onChange={(e) => setNext(e.target.value)}
          hint={t("password.rules")} />
        <Field label={t("password.confirm")} name="confirm" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        {mismatch && <Alert>{t("password.mismatch")}</Alert>}
        {change.error && <Alert>{change.error.message}</Alert>}
        <Button type="submit" className="w-full" busy={change.isPending} disabled={mismatch}>{t("password.save")}</Button>
      </form>
    </AuthShell>
  );
}
