import { useMutation } from "@tanstack/react-query";
import { ChevronRight, Mail, Smartphone, type LucideIcon } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, api, call } from "@/api/client";
import { useMe } from "@/app/queries";
import { Alert, Button, Field, Spinner } from "@/ui";
import { useT } from "@/i18n";
import { AuthShell } from "./AuthShell";
import { useAuthStep } from "./useAuthStep";

function CodeField({ value, onChange, digits = 6 }: { value: string; onChange: (v: string) => void; digits?: number }) {
  const t = useT();
  return (
    <Field label={t("mfa.codeLabel", { digits })} name="code" inputMode="numeric" autoComplete="one-time-code" pattern={`[0-9]{${digits}}`} maxLength={digits} required autoFocus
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
    const timer = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);
  return { send, wait };
}

const recent = (e: unknown) => e instanceof ApiError && e.detail === "code_recently_sent";

function SentNote({ email }: { email: ReturnType<typeof useEmailCode> }) {
  const t = useT();
  const { send, wait } = email;
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm">
      <span className="flex min-w-0 items-center gap-2 text-slate-600">
        <Mail className="h-4 w-4 shrink-0 text-slate-400" />
        {send.isPending ? t("mfa.sendingCode") : recent(send.error) ? t("mfa.sentMoment") : send.data ? <span className="truncate">{t("mfa.sentTo")} <b className="font-medium text-slate-800">{send.data.sent_to}</b></span> : t("mfa.noCodeYet")}
      </span>
      <button type="button" onClick={() => send.mutate()} disabled={send.isPending || wait > 0}
        className="shrink-0 font-medium text-brand-ink underline-offset-2 hover:underline disabled:cursor-default disabled:text-slate-400 disabled:no-underline">
        {wait > 0 ? t("mfa.sendAgainIn", { seconds: wait }) : send.data ? t("mfa.sendAgain") : t("mfa.sendCode")}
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
  const t = useT();
  const { data: me } = useMe();
  const [method, setMethod] = useState<"app" | "email" | null>(null);
  if (!me) return <AuthShell title={t("mfa.setupTitle")}><Spinner /></AuthShell>;
  const chosen = me.app_required ? "app" : method ?? (me.email_code_available ? null : "app");

  if (chosen === "app") return <AppSetup onBack={me.email_code_available && !me.app_required ? () => setMethod(null) : undefined} note={me.app_required ? t("mfa.appRequired") : undefined} />;
  if (chosen === "email") return <EmailSetup onBack={() => setMethod(null)} />;
  return (
    <AuthShell title={t("mfa.setupTitle")} subtitle={t("mfa.chooseSubtitle")}>
      <div className="space-y-3">
        <Choice icon={Mail} title={t("mfa.emailChoice")} text={t("mfa.emailChoiceText")} onClick={() => setMethod("email")} />
        <Choice icon={Smartphone} title={t("mfa.appChoice")} text={t("mfa.appChoiceText")} onClick={() => setMethod("app")} />
      </div>
    </AuthShell>
  );
}

function BackLink({ onBack }: { onBack?: () => void }) {
  const t = useT();
  if (!onBack) return null;
  return (
    <button type="button" onClick={onBack} className="w-full text-center text-sm text-slate-500 hover:text-slate-800">
      {t("mfa.anotherWay")}
    </button>
  );
}

function AppSetup({ onBack, note }: { onBack?: () => void; note?: string }) {
  const t = useT();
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
    <AuthShell title={t("mfa.setupTitle")} subtitle={t("mfa.scanSubtitle")}>
      {start.isPending && <Spinner />}
      {start.error && <Alert>{start.error.message}</Alert>}
      {note && <div className="mb-4"><Alert tone="info">{note}</Alert></div>}
      {start.data && (
        <form className="space-y-4" onSubmit={submit}>
          <div className="flex justify-center rounded-lg border border-slate-200 bg-white p-4">
            {qr ? <img src={qr} alt={t("mfa.qrAlt")} width={200} height={200} /> : <Spinner />}
          </div>
          <details className="text-xs text-slate-600">
            <summary className="cursor-pointer">{t("mfa.cantScan")}</summary>
            <code className="mt-2 block break-all rounded bg-slate-100 p-2 font-mono">{start.data.secret}</code>
          </details>
          <CodeField value={code} onChange={setCode} />
          {confirm.error && <Alert>{confirm.error.message}</Alert>}
          <Button type="submit" className="w-full" busy={confirm.isPending}>{t("mfa.turnOnApp")}</Button>
          <BackLink onBack={onBack} />
        </form>
      )}
    </AuthShell>
  );
}

function EmailSetup({ onBack }: { onBack: () => void }) {
  const t = useT();
  const [code, setCode] = useState("");
  const email = useEmailCode();
  const confirm = useAuthStep(() => call(api.POST("/api/v1/auth/mfa/email/enroll/confirm", { body: { code } })));
  useOnce(email.send.mutate);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    confirm.mutate(undefined);
  };
  return (
    <AuthShell title={t("mfa.emailSetupTitle")} subtitle={t("mfa.emailSetupSubtitle")}>
      <form className="space-y-4" onSubmit={submit}>
        <SentNote email={email} />
        {email.send.error && !recent(email.send.error) && <Alert>{email.send.error.message}</Alert>}
        <CodeField value={code} onChange={setCode} digits={4} />
        {confirm.error && <Alert>{confirm.error.message}</Alert>}
        <Button type="submit" className="w-full" busy={confirm.isPending} disabled={code.length !== 4}>{t("mfa.turnOnEmail")}</Button>
        <BackLink onBack={onBack} />
      </form>
    </AuthShell>
  );
}

export function MfaVerifyPage() {
  const t = useT();
  const { data: me } = useMe();
  if (!me) return <AuthShell title={t("mfa.verifyTitle")}><Spinner /></AuthShell>;
  return me.mfa_method === "email" ? <EmailVerify /> : <AppVerify />;
}

function AppVerify() {
  const t = useT();
  const [code, setCode] = useState("");
  const verify = useAuthStep(() => call(api.POST("/api/v1/auth/mfa/verify", { body: { code } })));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    verify.mutate(undefined);
  };
  return (
    <AuthShell title={t("mfa.verifyTitle")} subtitle={t("mfa.verifyAppSubtitle")}>
      <form className="space-y-4" onSubmit={submit}>
        <CodeField value={code} onChange={setCode} />
        {verify.error && <Alert>{verify.error.message}</Alert>}
        <Button type="submit" className="w-full" busy={verify.isPending}>{t("mfa.verify")}</Button>
      </form>
    </AuthShell>
  );
}

function EmailVerify() {
  const t = useT();
  const [code, setCode] = useState("");
  const email = useEmailCode();
  const verify = useAuthStep(() => call(api.POST("/api/v1/auth/mfa/verify", { body: { code } })));
  useOnce(email.send.mutate);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    verify.mutate(undefined);
  };
  return (
    <AuthShell title={t("mfa.checkEmailTitle")} subtitle={t("mfa.checkEmailSubtitle")}>
      <form className="space-y-4" onSubmit={submit}>
        <SentNote email={email} />
        {email.send.error && !recent(email.send.error) && <Alert>{email.send.error.message}</Alert>}
        <CodeField value={code} onChange={setCode} digits={4} />
        {verify.error && <Alert>{verify.error.message}</Alert>}
        <Button type="submit" className="w-full" busy={verify.isPending} disabled={code.length !== 4}>{t("mfa.verify")}</Button>
      </form>
    </AuthShell>
  );
}

/** A sign-in from a new browser or country: the code we email proves it's the inbox's owner. */
export function DeviceCheckPage() {
  const t = useT();
  const [code, setCode] = useState("");
  const [wait, setWait] = useState(0);
  const send = useMutation({
    mutationFn: () => call(api.POST("/api/v1/auth/device/send")),
    onSuccess: (r) => setWait(r.resend_after),
    onError: (e) => { if (recent(e)) setWait(30); },
  });
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);
  const verify = useAuthStep(() => call(api.POST("/api/v1/auth/device/verify", { body: { code } })));
  useOnce(send.mutate);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    verify.mutate(undefined);
  };
  return (
    <AuthShell title={t("device.title")} subtitle={t("device.subtitle")}>
      <form className="space-y-4" onSubmit={submit}>
        {send.data && (
          <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
            {t("device.where", { device: send.data.device, place: send.data.place })}
          </p>
        )}
        <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm">
          <span className="flex min-w-0 items-center gap-2 text-slate-600">
            <Mail className="h-4 w-4 shrink-0 text-slate-400" />
            {send.isPending ? t("mfa.sendingCode") : send.data ? <span className="truncate">{t("device.sentTo", { email: send.data.sent_to })}</span> : t("mfa.noCodeYet")}
          </span>
          <button type="button" onClick={() => send.mutate()} disabled={send.isPending || wait > 0}
            className="shrink-0 font-medium text-brand-ink underline-offset-2 hover:underline disabled:cursor-default disabled:text-slate-400 disabled:no-underline">
            {wait > 0 ? t("mfa.sendAgainIn", { seconds: wait }) : send.data ? t("mfa.sendAgain") : t("mfa.sendCode")}
          </button>
        </div>
        {send.error && !recent(send.error) && <Alert>{send.error.message}</Alert>}
        <CodeField value={code} onChange={setCode} />
        {verify.error && <Alert>{verify.error.message}</Alert>}
        <Button type="submit" className="w-full" busy={verify.isPending} disabled={code.length !== 6}>{t("device.verify")}</Button>
      </form>
    </AuthShell>
  );
}
