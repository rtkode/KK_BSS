import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api, call, type Me } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { keys } from "@/app/queries";
import { Alert, Badge, Button, Card, Check, Field, Spinner } from "@/ui";
import { ConfirmCodeField } from "@/modules/auth/ConfirmCodeField";

const KEY = ["system-security"] as const;

export function SecurityPage() {
  const qc = useQueryClient();
  const state = useQuery({ queryKey: KEY, queryFn: () => call(api.GET("/api/v1/system/security")) });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [agree, setAgree] = useState(false);
  const change = useMutation({
    mutationFn: (enabled: boolean) =>
      call(api.PUT("/api/v1/system/security/two-factor", { body: { enabled, password, code: code || null, confirm: true } })),
    onSuccess: (s) => {
      qc.setQueryData(KEY, s);
      qc.setQueryData<Me | null>(keys.me, (old) => old && { ...old, two_factor_on: s.two_factor_on });
      setPassword(""); setCode(""); setAgree(false);
    },
  });

  if (state.isPending) return <Spinner />;
  if (state.error) return <Alert>{state.error.message}</Alert>;
  const on = state.data.two_factor_on;
  const submit = (e: FormEvent) => { e.preventDefault(); change.mutate(!on); };

  return (
    <>
      <PageHeader title="Security" subtitle="Sign-in rules for everyone on the platform." />
      <Card title="Two-factor sign-in" actions={on ? <Badge tone="green">on</Badge> : <Badge tone="amber">off</Badge>}>
        <form className="space-y-4" onSubmit={submit}>
          {on ? (
            <p className="text-sm text-slate-600">
              Everyone who has set up two-factor sign-in (an authenticator app or a code by email) enters a code when they sign in, and Super Admins must set one up.
              You can switch this off while developing so sign-in is just email and password.
            </p>
          ) : (
            <Alert>
              Two-factor sign-in is off: anyone with a password can sign in, including Super Admins. Switch it back on
              before real customers or partners use the platform. What people already set up keeps working when it's on again.
            </Alert>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Your password" name="confirm_password" type="password" required value={password}
              onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            <ConfirmCodeField value={code} onChange={setCode} show={on} />
          </div>
          {on && <Check label="I understand every account can then sign in without a code." checked={agree} onChange={setAgree} />}
          {change.error && <Alert>{change.error.message}</Alert>}
          {change.isSuccess && <Alert tone="success">{on ? "Two-factor sign-in is on again." : "Two-factor sign-in is off."}</Alert>}
          <div className="flex justify-end">
            <Button type="submit" variant={on ? "danger" : "primary"} busy={change.isPending} disabled={on && !agree}>
              {on ? "Switch two-factor off" : "Switch two-factor on"}
            </Button>
          </div>
        </form>
      </Card>
    </>
  );
}
