import { useState, type FormEvent } from "react";
import { api, call } from "@/api/client";
import { Alert, Button, Field } from "@/ui";
import { AuthShell } from "./AuthShell";
import { useAuthStep } from "./useAuthStep";

export function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const login = useAuthStep(() => call(api.POST("/api/v1/auth/login", { body: { email, password } })));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate(undefined);
  };
  return (
    <AuthShell title="Sign in" subtitle="Use your work email and password.">
      <form className="space-y-4" onSubmit={submit}>
        <Field label="Email" name="email" type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field label="Password" name="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        {login.error && <Alert>{login.error.message}</Alert>}
        <Button type="submit" className="w-full" busy={login.isPending}>Sign in</Button>
      </form>
    </AuthShell>
  );
}
