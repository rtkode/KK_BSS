import { useState, type FormEvent } from "react";
import { api, call, type Branding } from "@/api/client";
import { usePublicBranding } from "@/app/queries";
import { Alert, Button, Field } from "@/ui";
import { useT } from "@/i18n";
import { AuthShell } from "./AuthShell";
import { useAuthStep } from "./useAuthStep";

export function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const t = useT();
  const { data: branding } = usePublicBranding(true);
  const text = loginText(branding, t);
  const login = useAuthStep(() => call(api.POST("/api/v1/auth/login", { body: { email, password } })));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate(undefined);
  };
  return (
    <AuthShell title={text.heading} subtitle={text.message}>
      <form className="space-y-5" onSubmit={submit}>
        <Field label={t("login.email")} name="email" type="email" size="lg" placeholder={t("login.emailPlaceholder")} autoComplete="username"
          required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field label={t("login.password")} name="password" type={showPassword ? "text" : "password"} size="lg" placeholder="••••••••••••"
          autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)}
          trailing={
            <button type="button" onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? t("login.hidePassword") : t("login.showPassword")}
              className="flex h-8 w-8 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-100 hover:text-slate-700">
              {showPassword ? <EyeOffIcon /> : <EyeIcon />}
            </button>
          } />
        {login.error && <Alert>{login.error.message}</Alert>}
        <Button type="submit" className="group h-11 w-full text-[0.95rem]" busy={login.isPending}>
          {text.button}
          {!login.isPending && <span aria-hidden className="transition group-hover:translate-x-0.5">→</span>}
        </Button>
      </form>
    </AuthShell>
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
