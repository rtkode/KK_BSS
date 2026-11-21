import { useState, type FormEvent } from "react";
import { api, call } from "@/api/client";
import { Alert, Button, Field } from "@/ui";
import { AuthShell } from "./AuthShell";
import { useAuthStep } from "./useAuthStep";

export function ChangePasswordPage() {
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
    <AuthShell title="Choose a new password" subtitle="This is your first sign-in, so replace the temporary password.">
      <form className="space-y-4" onSubmit={submit}>
        <Field label="Temporary password" name="current" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        <Field label="New password" name="new" type="password" autoComplete="new-password" required minLength={12} value={next} onChange={(e) => setNext(e.target.value)}
          hint="At least 12 characters, mixing three of: lower case, upper case, digits, symbols." />
        <Field label="Confirm new password" name="confirm" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        {mismatch && <Alert>The two new passwords don't match.</Alert>}
        {change.error && <Alert>{change.error.message}</Alert>}
        <Button type="submit" className="w-full" busy={change.isPending} disabled={mismatch}>Save password</Button>
      </form>
    </AuthShell>
  );
}
