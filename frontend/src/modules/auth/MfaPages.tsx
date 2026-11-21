import { useMutation } from "@tanstack/react-query";
import { ChevronRight, Mail, Smartphone, type LucideIcon } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, api, call } from "@/api/client";
import { useMe } from "@/app/queries";
import { Alert, Button, Field, Spinner } from "@/ui";
import { AuthShell } from "./AuthShell";
import { useAuthStep } from "./useAuthStep";

function CodeField({ value, onChange, digits = 6 }: { value: string; onChange: (v: string) => void; digits?: number }) {
  return (
    <Field label={`${digits}-digit code`} name="code" inputMode="numeric" autoComplete="one-time-code" pattern={`[0-9]{${digits}}`} maxLength={digits} required autoFocus
      className="[&_input]:text-center [&_input]:font-mono [&_input]:text-lg [&_input]:tracking-[0.5em]"
      value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))} />
  );
}

/** Run once when the page opens (StrictMode runs effects twice in development). */
function useOnce(fn: () => void) {
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    fn();
  }, [fn]);
}

/** Sends a sign-in code by email, with a "send again" countdown. */
function useEmailCode() {
  const [wait, setWait] = useState(0);
  const send = useMutation({
    mutationFn: () => call(api.POST("/api/v1/auth/mfa/email/send")),
    onSuccess: (r) => setWait(r.resend_after),
    // Signing in again straight after the last code: that code is still good.
    onError: (e) => { if (recent(e)) setWait(30); },
  });
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  return { send, wait };
}

const recent = (e: unknown) => e instanceof ApiError && e.detail === "code_recently_sent";

function SentNote({ email }: { email: ReturnType<typeof useEmailCode> }) {
  const { send, wait } = email;
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm">
      <span className="flex min-w-0 items-center gap-2 text-slate-600">
        <Mail className="h-4 w-4 shrink-0 text-slate-400" />
        {send.isPending ? "Sending a code…" : recent(send.error) ? "A code was sent a moment ago. Check your inbox." : send.data ? <span className="truncate">Sent to <b className="font-medium text-slate-800">{send.data.sent_to}</b></span> : "No code sent yet"}
      </span>
      <button type="button" onClick={() => send.mutate()} disabled={send.isPending || wait > 0}
        className="shrink-0 font-medium text-brand-ink underline-offset-2 hover:underline disabled:cursor-default disabled:text-slate-400 disabled:no-underline">
        {wait > 0 ? `Send again in ${wait}s` : send.data ? "Send again" : "Send code"}
      </button>
    </div>
  );
}

function Choice({ icon: Icon, title, text, onClick }: { icon: LucideIcon; title: string; text: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      className="group flex w-full items-center gap-3.5 rounded-2xl border border-slate-200 bg-white p-4 text-left transition hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-md">
      <span className="brand-tile-soft flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"><Icon className="h-5 w-5" /></span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-slate-900">{title}</span>
        <span className="block text-sm text-slate-500">{text}</span>
      </span>
      <ChevronRight className="h-4 w-4 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-slate-600" />
    </button>
  );
}

export function MfaSetupPage() {
  const { data: me } = useMe();
  const [method, setMethod] = useState<"app" | "email" | null>(null);
  if (!me) return <AuthShell title="Set up two-factor sign-in"><Spinner /></AuthShell>;
  const chosen = method ?? (me.email_code_available ? null : "app");

  if (chosen === "app") return <AppSetup onBack={me.email_code_available ? () => setMethod(null) : undefined} />;
  if (chosen === "email") return <EmailSetup onBack={() => setMethod(null)} />;
  return (
    <AuthShell title="Set up two-factor sign-in" subtitle="Choose how you'll confirm it's you each time you sign in.">
      <div className="space-y-3">
        <Choice icon={Mail} title="Code by email" text="We email you a 4-digit code when you sign in." onClick={() => setMethod("email")} />
        <Choice icon={Smartphone} title="Authenticator app" text="Google Authenticator, Microsoft Authenticator, 1Password." onClick={() => setMethod("app")} />
      </div>
    </AuthShell>
  );
}

function BackLink({ onBack }: { onBack?: () => void }) {
  if (!onBack) return null;
  return (
    <button type="button" onClick={onBack} className="w-full text-center text-sm text-slate-500 hover:text-slate-800">
      Choose another way
    </button>
  );
}

function AppSetup({ onBack }: { onBack?: () => void }) {
  const [code, setCode] = useState("");
  const [qr, setQr] = useState<string | null>(null);
  const start = useMutation({ mutationFn: () => call(api.POST("/api/v1/auth/mfa/enroll")) });
  const confirm = useAuthStep(() => call(api.POST("/api/v1/auth/mfa/enroll/confirm", { body: { code } })));

  useOnce(start.mutate);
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
          <BackLink onBack={onBack} />
        </form>
      )}
    </AuthShell>
  );
}

function EmailSetup({ onBack }: { onBack: () => void }) {
  const [code, setCode] = useState("");
  const email = useEmailCode();
  const confirm = useAuthStep(() => call(api.POST("/api/v1/auth/mfa/email/enroll/confirm", { body: { code } })));
  useOnce(email.send.mutate);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    confirm.mutate(undefined);
  };
  return (
    <AuthShell title="Sign in with a code by email" subtitle="We've emailed you a 4-digit code. Enter it to turn this on. From now on we'll email a new code each time you sign in.">
      <form className="space-y-4" onSubmit={submit}>
        <SentNote email={email} />
        {email.send.error && !recent(email.send.error) && <Alert>{email.send.error.message}</Alert>}
        <CodeField value={code} onChange={setCode} digits={4} />
        {confirm.error && <Alert>{confirm.error.message}</Alert>}
        <Button type="submit" className="w-full" busy={confirm.isPending} disabled={code.length !== 4}>Turn on codes by email</Button>
        <BackLink onBack={onBack} />
      </form>
    </AuthShell>
  );
}

export function MfaVerifyPage() {
  const { data: me } = useMe();
  if (!me) return <AuthShell title="Two-factor sign-in"><Spinner /></AuthShell>;
  return me.mfa_method === "email" ? <EmailVerify /> : <AppVerify />;
}

function AppVerify() {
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

function EmailVerify() {
  const [code, setCode] = useState("");
  const email = useEmailCode();
  const verify = useAuthStep(() => call(api.POST("/api/v1/auth/mfa/verify", { body: { code } })));
  useOnce(email.send.mutate);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    verify.mutate(undefined);
  };
  return (
    <AuthShell title="Check your email" subtitle="We've sent you a 4-digit sign-in code. It works once and expires in 10 minutes.">
      <form className="space-y-4" onSubmit={submit}>
        <SentNote email={email} />
        {email.send.error && !recent(email.send.error) && <Alert>{email.send.error.message}</Alert>}
        <CodeField value={code} onChange={setCode} digits={4} />
        {verify.error && <Alert>{verify.error.message}</Alert>}
        <Button type="submit" className="w-full" busy={verify.isPending} disabled={code.length !== 4}>Verify</Button>
      </form>
    </AuthShell>
  );
}
