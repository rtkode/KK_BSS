import { useMutation, useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ApiError, api, call, type Branding } from "@/api/client";
import { portalFromPath, sameOriginPath } from "@/app/portal";
import { usePublicBranding } from "@/app/queries";
import { Alert, Button, Field, cx } from "@/ui";
import { useT } from "@/i18n";
import { AuthShell } from "./AuthShell";
import { useAuthStep } from "./useAuthStep";

type Methods = { password: boolean; code: boolean; captcha?: boolean };
type CaptchaFields = { captcha_token?: string; captcha_answer?: string };
type Captcha = { body: CaptchaFields; box: ReactNode; after: (error?: unknown) => void };

const captchaError = (e: unknown) => e instanceof ApiError && (e.detail === "captcha_required" || e.detail === "captcha_wrong");

/** The picture puzzle Settings > Security asks for after repeated failures. Each picture works
 * once, so a new one loads after every try. */
function useCaptcha(initially: boolean): Captcha {
  const t = useT();
  const [needed, setNeeded] = useState(initially);
  const [round, setRound] = useState(0);
  const [answer, setAnswer] = useState("");
  useEffect(() => { if (initially) setNeeded(true); }, [initially]);
  const pic = useQuery({
    queryKey: ["captcha", round],
    queryFn: () => call(api.POST("/api/v1/auth/captcha")),
    enabled: needed,
    staleTime: Infinity,
    gcTime: 0,
  });
  const reload = () => { setRound((r) => r + 1); setAnswer(""); };
  const after = (error?: unknown) => {
    if (captchaError(error)) setNeeded(true);
    if (needed || captchaError(error)) reload();
  };
  const body: CaptchaFields = needed && pic.data ? { captcha_token: pic.data.token, captcha_answer: answer } : {};
  const box = needed ? (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <div className="flex h-[70px] w-[220px] items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
          {pic.data ? <img src={pic.data.image} alt={t("login.captchaAlt")} width={220} height={70} /> : null}
        </div>
        <button type="button" onClick={reload} aria-label={t("login.captchaNew")} title={t("login.captchaNew")}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800">
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>
      <Field label={t("login.captchaLabel")} name="captcha" autoComplete="off" required maxLength={8}
        className="[&_input]:font-mono [&_input]:uppercase [&_input]:tracking-[0.3em]"
        value={answer} onChange={(e) => setAnswer(e.target.value.toUpperCase())} />
    </div>
  ) : null;
  return { body, box, after };
}

export function LoginPage() {
  const t = useT();
  const { pathname } = useLocation();
  const portal = portalFromPath(pathname);
  const { data: branding, error } = usePublicBranding(true);
  const text = loginText(branding, t);
  const [mode, setMode] = useState<"password" | "code">("password");
  const [email, setEmail] = useState("");
  // Email first: then only the ways this person can sign in (both for an unknown address).
  const [methods, setMethods] = useState<Methods | null>(null);
  const lookup = useMutation({
    mutationFn: () => call(api.POST("/api/v1/auth/login/methods", { body: { email, portal } })),
    onSuccess: (m) => { setMethods(m); setMode(m.password ? "password" : "code"); },
  });
  if (error instanceof ApiError && error.status === 404) return <UnknownPortal />;
  if (!methods) {
    return (
      <AuthShell title={text.heading} subtitle={text.message}>
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); lookup.mutate(); }}>
          <Field label={t("login.email")} name="email" type="email" size="lg" placeholder={t("login.emailPlaceholder")} autoComplete="username"
            required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
          {lookup.error && <Alert>{lookup.error.message}</Alert>}
          <Button type="submit" className="group h-11 w-full text-[0.95rem]" busy={lookup.isPending}>
            {t("login.continue")}
            {!lookup.isPending && <span aria-hidden className="transition group-hover:translate-x-0.5">→</span>}
          </Button>
        </form>
      </AuthShell>
    );
  }
  return <MethodsStep email={email} methods={methods} text={text} portal={portal} onChangeEmail={() => { setMethods(null); lookup.reset(); }} mode={mode} setMode={setMode} />;
}

function MethodsStep({ email, methods, text, portal, onChangeEmail, mode, setMode }: {
  email: string; methods: Methods; text: ReturnType<typeof loginText>; portal: string | null; onChangeEmail: () => void;
  mode: "password" | "code"; setMode: (m: "password" | "code") => void;
}) {
  const t = useT();
  const captcha = useCaptcha(!!methods.captcha);
  const both = methods.password && methods.code;
  return (
    <AuthShell title={text.heading} subtitle={text.message}>
      <div className="mb-5 flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-4 py-2.5 text-sm">
        <span className="truncate font-medium text-slate-700">{email}</span>
        <button type="button" onClick={onChangeEmail} className="shrink-0 font-medium text-brand-ink hover:underline">
          {t("login.changeEmail")}
        </button>
      </div>
      {both && (
        <div role="tablist" className="mb-5 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 text-sm font-medium">
          {(["password", "code"] as const).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => setMode(m)}
              className={cx("rounded-lg px-3 py-2 transition", mode === m ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
              {t(m === "password" ? "login.withPassword" : "login.withCode")}
            </button>
          ))}
        </div>
      )}
      {mode === "password"
        ? <PasswordForm email={email} button={text.button} portal={portal} captcha={captcha} />
        : <CodeForm email={email} portal={portal} captcha={captcha} />}
    </AuthShell>
  );
}

function PasswordForm({ email, button, portal, captcha }: { email: string; button: string; portal: string | null; captcha: Captcha }) {
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const t = useT();
  const login = useAuthStep(() => call(api.POST("/api/v1/auth/login", { body: { email, password, portal, ...captcha.body } })));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate(undefined, { onError: (err) => captcha.after(err) });
  };
  return (
      <form className="space-y-5" onSubmit={submit}>
        <input type="email" name="email" autoComplete="username" value={email} readOnly hidden />
        <Field label={t("login.password")} name="password" type={showPassword ? "text" : "password"} size="lg" placeholder="••••••••••••"
          autoComplete="current-password" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)}
          trailing={
            <button type="button" onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? t("login.hidePassword") : t("login.showPassword")}
              className="flex h-8 w-8 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-100 hover:text-slate-700">
              {showPassword ? <EyeOffIcon /> : <EyeIcon />}
            </button>
          } />
        {captcha.box}
        {login.error && <LoginError error={login.error} />}
        <Button type="submit" className="group h-11 w-full text-[0.95rem]" busy={login.isPending}>
          {button}
          {!login.isPending && <span aria-hidden className="transition group-hover:translate-x-0.5">→</span>}
        </Button>
      </form>
  );
}

/** Sign in without a password: we email a one-time code to the login address. */
function CodeForm({ email, portal, captcha }: { email: string; portal: string | null; captcha: Captcha }) {
  const t = useT();
  const [code, setCode] = useState("");
  const [wait, setWait] = useState(0);
  const send = useMutation({
    mutationFn: () => call(api.POST("/api/v1/auth/login/code/send", { body: { email, portal, ...captcha.body } })),
    onSuccess: (r) => { setWait(r.resend_after); setCode(""); captcha.after(); },
    onError: (err) => captcha.after(err),
  });
  const login = useAuthStep(() => call(api.POST("/api/v1/auth/login/code", { body: { email, code, portal, ...captcha.body } })));
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  if (!send.data) {
    return (
      <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
        <p className="text-sm text-slate-500">{t("login.codeHint")}</p>
        {captcha.box}
        {send.error && <Alert>{send.error.message}</Alert>}
        <Button type="submit" className="h-11 w-full text-[0.95rem]" busy={send.isPending} autoFocus>{t("login.sendCode")}</Button>
      </form>
    );
  }
  return (
    <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); login.mutate(undefined, { onError: (err) => captcha.after(err) }); }}>
      <p className="rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-600">
        {t("login.codeSent", { email: send.data.sent_to, minutes: send.data.valid_minutes })}
      </p>
      <Field label={t("login.code")} name="code" size="lg" inputMode="numeric" autoComplete="one-time-code" required autoFocus
        maxLength={6} placeholder="000000" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
        className="[&_input]:text-center [&_input]:text-lg [&_input]:tracking-[0.5em]" />
      {captcha.box}
      {(login.error ?? send.error) && <LoginError error={(login.error ?? send.error)!} />}
      <Button type="submit" className="h-11 w-full text-[0.95rem]" busy={login.isPending} disabled={code.length !== 6}>{t("login.signIn")}</Button>
      <div className="flex items-center justify-between text-sm">
        <span />
        <button type="button" disabled={send.isPending || wait > 0} onClick={() => send.mutate()}
          className="font-medium text-brand-ink hover:underline disabled:text-slate-400 disabled:no-underline">
          {wait > 0 ? t("confirmCode.againIn", { seconds: wait }) : t("confirmCode.sendAgain")}
        </button>
      </div>
    </form>
  );
}

/** A sign-in error. Someone on another account's sign-in page is shown the way to their own. */
function LoginError({ error }: { error: Error }) {
  const t = useT();
  const navigate = useNavigate();
  const detail = error instanceof ApiError ? (error.detail as { code?: string; login_url?: string; name?: string | null }) : null;
  if (detail?.code === "wrong_login_page" && detail.login_url) {
    const url = detail.login_url;
    const local = sameOriginPath(url);
    return (
      <Alert tone="info">
        <p>{detail.name ? t("login.wrongPageNamed", { name: detail.name }) : t("login.wrongPage")}</p>
        <a href={url} className="mt-2 inline-block font-medium underline"
          onClick={(e) => { if (local) { e.preventDefault(); navigate(local); } }}>
          {t("login.goToYourPage")} →
        </a>
      </Alert>
    );
  }
  return <Alert>{error.message}</Alert>;
}

/** /p/<name> that no partner has. Shown without anyone's branding. */
function UnknownPortal() {
  const t = useT();
  return (
    <div className="flex min-h-screen items-center justify-center p-6 text-center">
      <div className="max-w-sm">
        <p className="text-lg font-semibold text-slate-900">{t("login.unknownPortal")}</p>
        <p className="mt-2 text-sm text-slate-500">{t("login.unknownPortalHint")}</p>
      </div>
    </div>
  );
}

/** The sign-in form's wording: the account's own (Settings › Appearance) or the defaults in
 * the reader's language. Custom wording is shown as written, whatever the language. */
export function loginText(branding: Pick<Branding, "platform_name" | "login_custom"> | undefined, t: (key: string) => string) {
  const name = branding?.platform_name ?? "KK BSS";
  const c = branding?.login_custom;
  const fill = (t: string) => t.replaceAll("{name}", name);
  return {
    heading: c?.heading_hidden ? undefined : fill(c?.heading || t("login.heading")),
    message: c?.message_hidden ? undefined : fill(c?.message || t("login.message")),
    button: fill(c?.button || t("login.button")),
  };
}

const iconProps = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

function EyeIcon() {
  return (
    <svg {...iconProps}>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOffIcon() {
  return (
    <svg {...iconProps}>
      <path d="M3 3l18 18M10.6 5.1A10.7 10.7 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7c1.9 0 3.5-.6 4.9-1.4" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </svg>
  );
}
