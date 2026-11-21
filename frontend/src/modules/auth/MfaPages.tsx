import { useMutation } from "@tanstack/react-query";
import QRCode from "qrcode";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, call } from "@/api/client";
import { Alert, Button, Field, Spinner } from "@/ui";
import { AuthShell } from "./AuthShell";
import { useAuthStep } from "./useAuthStep";

function CodeField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Field label="6-digit code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required autoFocus
      value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))} />
  );
}

export function MfaSetupPage() {
  const [code, setCode] = useState("");
  const [qr, setQr] = useState<string | null>(null);
  const start = useMutation({ mutationFn: () => call(api.POST("/api/v1/auth/mfa/enroll")) });
  const confirm = useAuthStep(() => call(api.POST("/api/v1/auth/mfa/enroll/confirm", { body: { code } })));

  const started = useRef(false);
  useEffect(() => {
    // Start enrollment once when the page opens (StrictMode runs effects twice in development).
    if (started.current) return;
    started.current = true;
    start.mutate();
  }, [start]);
  useEffect(() => {
    if (start.data) QRCode.toDataURL(start.data.otpauth_uri, { margin: 1, width: 200 }).then(setQr);
  }, [start.data]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    confirm.mutate(undefined);
  };
  return (
    <AuthShell title="Set up two-factor sign-in" subtitle="Scan the code with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password), then enter the 6-digit code it shows.">
      {start.isPending && <Spinner />}
      {start.error && <Alert>{start.error.message}</Alert>}
      {start.data && (
        <form className="space-y-4" onSubmit={submit}>
          <div className="flex justify-center rounded-lg border border-slate-200 bg-white p-4">
            {qr ? <img src={qr} alt="QR code for your authenticator app" width={200} height={200} /> : <Spinner />}
          </div>
          <details className="text-xs text-slate-600">
            <summary className="cursor-pointer">Can't scan? Enter this key instead</summary>
            <code className="mt-2 block break-all rounded bg-slate-100 p-2 font-mono">{start.data.secret}</code>
          </details>
          <CodeField value={code} onChange={setCode} />
          {confirm.error && <Alert>{confirm.error.message}</Alert>}
          <Button type="submit" className="w-full" busy={confirm.isPending}>Turn on two-factor sign-in</Button>
        </form>
      )}
    </AuthShell>
  );
}

export function MfaVerifyPage() {
  const [code, setCode] = useState("");
  const verify = useAuthStep(() => call(api.POST("/api/v1/auth/mfa/verify", { body: { code } })));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    verify.mutate(undefined);
  };
  return (
    <AuthShell title="Two-factor sign-in" subtitle="Enter the 6-digit code from your authenticator app.">
      <form className="space-y-4" onSubmit={submit}>
        <CodeField value={code} onChange={setCode} />
        {verify.error && <Alert>{verify.error.message}</Alert>}
        <Button type="submit" className="w-full" busy={verify.isPending}>Verify</Button>
      </form>
    </AuthShell>
  );
}
