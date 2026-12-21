import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { LANGUAGES, useI18n, useT } from "@/i18n";
import { Alert, Badge, Button, Card, Check, EmptyRow, Field, Select, Spinner, cx, fmtDate } from "@/ui";

type Settings = Schemas["SettingsOut"];
type SettingsForm = Schemas["SettingsForm"];
type Layout = Schemas["Layout"];
type Template = Schemas["TemplateOut"];
type Tab = "sending" | "design" | "messages" | "log";

const K = {
  settings: ["mail", "settings"] as const,
  layout: ["mail", "layout"] as const,
  templates: (language: string) => ["mail", "templates", language] as const,
  log: ["mail", "log"] as const,
};

const TABS: Tab[] = ["sending", "design", "messages", "log"];

export function MailPage() {
  const tr = useT();
  const { data: me } = useMe();
  const [tab, setTab] = useState<Tab>(() => (location.hash.slice(1) as Tab) || "sending");
  const choose = (t: Tab) => {
    setTab(t);
    history.replaceState(null, "", `#${t}`);
  };
  return (
    <>
      <PageHeader title={tr("mail.title")} subtitle={tr("mail.subtitle", { account: me?.tenant_name ?? tr("branding.yourAccount") })} />
      <div role="tablist" className="mb-6 flex gap-1 border-b border-slate-200">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => choose(t)}
            className={cx("-mb-px border-b-2 px-4 py-2 text-sm font-medium",
              tab === t ? "border-brand text-brand" : "border-transparent text-slate-500 hover:text-slate-800")}>
            {tr(`mail.tabs.${t}`)}
          </button>
        ))}
      </div>
      {tab === "sending" && <SendingTab />}
      {tab === "design" && <DesignTab />}
      {tab === "messages" && <MessagesTab />}
      {tab === "log" && <LogTab />}
    </>
  );
}

// ------------------------------------------------------------------ sending

type Preset = { key: string; label: string; host: string; port: number; security: "starttls" | "ssl" | "none"; username?: string; hint?: string };
const PRESETS: Preset[] = [
  { key: "office365", label: "Microsoft 365 / Outlook", host: "smtp.office365.com", port: 587, security: "starttls", hint: "Use the mailbox address as the user name. SMTP AUTH must be allowed for the mailbox." },
  { key: "zoho", label: "Zoho Mail", host: "smtp.zoho.com", port: 465, security: "ssl", hint: "Use an app-specific password if two-factor is on." },
  { key: "sendgrid", label: "SendGrid", host: "smtp.sendgrid.net", port: 587, security: "starttls", username: "apikey", hint: "The user name is literally \"apikey\"; the password is your SendGrid API key." },
  { key: "mailgun", label: "Mailgun", host: "smtp.mailgun.org", port: 587, security: "starttls", hint: "Use the SMTP credentials from your Mailgun domain settings." },
  { key: "ses", label: "Amazon SES (us-east-1)", host: "email-smtp.us-east-1.amazonaws.com", port: 587, security: "starttls", hint: "Use SES SMTP credentials (not your AWS keys). Change the region in the host if needed." },
  { key: "brevo", label: "Brevo", host: "smtp-relay.brevo.com", port: 587, security: "starttls", hint: "Use your Brevo login and the SMTP key." },
];

export type SForm = { enabled: boolean; provider: "smtp" | "gmail"; host: string; port: string; security: "starttls" | "ssl" | "none"; username: string; password: string; from_email: string; from_name: string; reply_to: string };

export const toSForm = (s: Settings): SForm => ({
  enabled: s.own ? s.enabled : true,
  provider: (s.provider as SForm["provider"]) ?? "smtp",
  host: s.host ?? "",
  port: String(s.port ?? 587),
  security: (s.security as SForm["security"]) ?? "starttls",
  username: s.username ?? "",
  password: "",
  from_email: s.from_email ?? "",
  from_name: s.from_name ?? "",
  reply_to: s.reply_to ?? "",
});

export const toBody = (f: SForm): SettingsForm => ({
  enabled: f.enabled,
  provider: f.provider,
  host: f.provider === "gmail" ? null : f.host,
  port: f.provider === "gmail" ? null : Number(f.port),
  security: f.provider === "gmail" ? null : f.security,
  username: f.username || null,
  password: f.password || null,
  from_email: f.from_email,
  from_name: f.from_name || null,
  reply_to: f.reply_to || null,
});

function SendingTab() {
  const t = useT();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: K.settings, queryFn: () => call(api.GET("/api/v1/mail/settings")) });
  const [f, setF] = useState<SForm | null>(null);
  const [testResult, setTestResult] = useState<Schemas["TestResult"] | null>(null);
  const formEl = useRef<HTMLFormElement>(null);
  useEffect(() => { if (q.data && !f) setF(toSForm(q.data)); }, [q.data, f]);

  const save = useMutation({
    mutationFn: (body: SettingsForm) => call(api.PUT("/api/v1/mail/settings", { body })),
    // Check the saved settings straight away, so the status always shows whether they work.
    onSuccess: (s, body) => { qc.setQueryData(K.settings, s); setF(toSForm(s)); if (s.enabled) test.mutate(body); },
  });
  const test = useMutation({
    mutationFn: (body: SettingsForm) => call(api.POST("/api/v1/mail/settings/test", { body })),
    onMutate: () => setTestResult(null),
    onSuccess: (r) => { setTestResult(r); qc.invalidateQueries({ queryKey: K.settings }); },
  });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/mail/settings")),
    onSuccess: (s) => { qc.setQueryData(K.settings, s); setF(toSForm(s)); setTestResult(null); },
  });

  if (q.isPending || !f) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const s = q.data;
  const set = <K extends keyof SForm>(k: K, v: SForm[K]) => { setF({ ...f, [k]: v }); save.reset(); };
  const input = (k: keyof SForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => set(k, e.target.value as never);
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(toBody(f)); };
  const runTest = () => { if (formEl.current?.reportValidity()) test.mutate(toBody(f)); };
  const needsPassword = !s.password_set || (s.own && (f.host !== (s.host ?? "") || f.username !== (s.username ?? "")));

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
      <Card title={t("mail.server")}>
        <form ref={formEl} className="space-y-5" onSubmit={submit}>
          {!s.own && (
            <Alert tone="info">
              {s.effective_from
                ? <>{t("mail.inheritA")} <b>{s.effective_owner}</b> {t("mail.inheritB", { from: s.effective_from })}</>
                : <>{t("mail.noServer")}</>}
            </Alert>
          )}
          <ServerFields f={f} setF={(x) => { setF(x); save.reset(); }} needsPassword={needsPassword} passwordSaved={s.password_set} />

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("mail.fromName")} name="from_name" maxLength={100} value={f.from_name} onChange={input("from_name")} placeholder={t("mail.fromNamePlaceholder")} hint={t("mail.fromNameHint")} />
            <Field label={t("mail.replyTo")} name="reply_to" type="email" value={f.reply_to} onChange={input("reply_to")} placeholder="support@yourcompany.com" hint={t("mail.replyToHint")} />
          </div>
          <Check label={t("mail.sendAutomated")} hint={t("mail.sendAutomatedHint")}
            checked={f.enabled} onChange={(v) => set("enabled", v)} />

          {testResult && (testResult.ok
            ? <Alert tone="success">{t("mail.testOk")}</Alert>
            : <Alert>{testResult.error}</Alert>)}
          {save.error && <Alert>{save.error.message}</Alert>}
          {save.isSuccess && <Alert tone="success">{t("mail.savedTest")}</Alert>}
          <div className="flex flex-wrap justify-between gap-2">
            <div>{s.own && <Button type="button" variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>{t("mail.removeServer")}</Button>}</div>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" busy={test.isPending} onClick={runTest}>{t("setup.test")}</Button>
              <Button type="submit" busy={save.isPending}>{t("common.save")}</Button>
            </div>
          </div>
        </form>
      </Card>
      <div className="space-y-6">
        <StatusCard s={s} />
        <TestSendCard disabled={!s.effective_from} />
      </div>
    </div>
  );
}

/** The server part of a mail settings form (Gmail or SMTP), shared by Settings > Email and
 *  Marketing > Mail settings. */
export function ServerFields({ f, setF, needsPassword, passwordSaved }: {
  f: SForm; setF: (f: SForm) => void; needsPassword: boolean; passwordSaved: boolean;
}) {
  const t = useT();
  const set = <K extends keyof SForm>(k: K, v: SForm[K]) => setF({ ...f, [k]: v });
  const input = (k: keyof SForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => set(k, e.target.value as never);
  const applyPreset = (key: string) => {
    const p = PRESETS.find((x) => x.key === key);
    if (p) setF({ ...f, provider: "smtp", host: p.host, port: String(p.port), security: p.security, username: p.username ?? f.username });
  };
  const preset = PRESETS.find((p) => p.host === f.host);
  const s = { password_set: passwordSaved };
  return (
    <>
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-slate-700">{t("mail.how")}</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <ProviderCard selected={f.provider === "gmail"} onClick={() => set("provider", "gmail")} title={t("mail.gmail")}
            text={t("mail.gmailText")} />
          <ProviderCard selected={f.provider === "smtp"} onClick={() => set("provider", "smtp")} title={t("mail.smtp")}
            text={t("mail.smtpText")} />
        </div>
      </fieldset>

      {f.provider === "gmail" ? (
        <div className="space-y-4">
          <ol className="list-decimal space-y-1 rounded-lg bg-slate-50 px-8 py-3 text-sm text-slate-700">
            <li>{t("mail.gmailStep1")}</li>
            <li>{t("mail.gmailStep2a")} <a className="text-brand underline" href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">{t("mail.gmailAppPasswords")}</a>{t("mail.gmailStep2b", { name: location.hostname })}</li>
            <li>{t("mail.gmailStep3")}</li>
          </ol>
          <Field label={t("mail.googleAccount")} name="from_email" type="email" required value={f.from_email} onChange={input("from_email")} placeholder="noreply@yourcompany.com" autoComplete="off" />
          <Field label={t("mail.appPassword")} name="password" type="password" required={needsPassword} value={f.password} onChange={input("password")}
            placeholder={s.password_set && !needsPassword ? t("mail.passwordSaved") : "abcd efgh ijkl mnop"} autoComplete="new-password" />
        </div>
      ) : (
        <div className="space-y-4">
          <Select label={t("mail.quickSetup")} name="preset" value={preset?.key ?? ""} onChange={(e) => applyPreset(e.target.value)}
            options={[{ value: "", label: t("mail.knownProvider") }, ...PRESETS.map((p) => ({ value: p.key, label: p.label }))]} />
          {preset?.hint && <p className="-mt-2 text-xs text-slate-500">{t(`mail.presetHints.${preset.key}`)}</p>}
          <div className="grid gap-4 sm:grid-cols-[1fr_110px_160px]">
            <Field label={t("mail.host")} name="host" required value={f.host} onChange={input("host")} placeholder="smtp.example.com" autoComplete="off" />
            <Field label={t("setup.port")} name="port" type="number" min={1} max={65535} required value={f.port} onChange={input("port")} />
            <Select label={t("mail.security")} name="security" value={f.security} onChange={(e) => {
              const security = e.target.value as SForm["security"];
              const port = { starttls: "587", ssl: "465", none: "25" }[security];
              setF({ ...f, security, port: ["587", "465", "25", ""].includes(f.port) ? port : f.port });
            }} options={[{ value: "starttls", label: "STARTTLS (587)" }, { value: "ssl", label: "SSL/TLS (465)" }, { value: "none", label: t("mail.securityNone") }]} />
          </div>
          {f.security === "none" && <Alert>{t("mail.noEncryption")}</Alert>}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("mail.username")} name="username" value={f.username} onChange={input("username")} autoComplete="off" hint={t("mail.usernameHint")} />
            <Field label={t("setup.password")} name="password" type="password" value={f.password} onChange={input("password")}
              placeholder={s.password_set && !needsPassword ? t("mail.passwordSaved") : ""} autoComplete="new-password" />
          </div>
          <Field label={t("mail.fromAddress")} name="from_email" type="email" required value={f.from_email} onChange={input("from_email")} placeholder="noreply@yourcompany.com"
            hint={t("mail.fromHint")} />
        </div>
      )}
    </>
  );
}

function ProviderCard({ selected, onClick, title, text }: { selected: boolean; onClick: () => void; title: string; text: string }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={selected}
      className={cx("rounded-lg border p-3 text-left transition", selected ? "border-brand bg-brand/5 ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
      <span className="block text-sm font-semibold text-slate-800">{title}</span>
      <span className="mt-0.5 block text-xs text-slate-500">{text}</span>
    </button>
  );
}

function StatusCard({ s }: { s: Settings }) {
  const t = useT();
  const row = (label: string, value: ReactNode) => (
    <div className="flex justify-between gap-3 py-1.5 text-sm"><dt className="text-slate-500">{label}</dt><dd className="text-right">{value}</dd></div>
  );
  return (
    <Card title={t("users.status")}>
      <dl className="divide-y divide-slate-100">
        {row(t("mail.tabs.sending"), s.effective_from ? <Badge tone="green">{t("common.on")}</Badge> : <Badge tone="amber">{t("mail.notSetUp")}</Badge>)}
        {row(t("mail.sendsAs"), s.effective_from ?? "—")}
        {!s.own && s.effective_owner && row(t("mail.serverFrom"), s.effective_owner)}
        {s.own && row(t("mail.lastTest"), s.last_test_at ? <>{s.last_test_ok ? <Badge tone="green">{t("mail.passed")}</Badge> : <Badge tone="red">{t("mail.failed")}</Badge>} <span className="text-xs text-slate-500">{fmtDate(s.last_test_at)}</span></> : t("mail.notTested"))}
        {row(t("mail.lastSent"), fmtDate(s.last_sent_at))}
      </dl>
      {s.own && s.last_test_ok === false && s.last_error && <p className="mt-2 text-xs text-red-700">{s.last_error}</p>}
    </Card>
  );
}

function TestSendCard({ disabled, templateKey = "test", title, language }: { disabled?: boolean; templateKey?: string; title?: string; language?: string }) {
  const t = useT();
  const { data: me } = useMe();
  const qc = useQueryClient();
  const [to, setTo] = useState("");
  const send = useMutation({
    mutationFn: () => call(api.POST("/api/v1/mail/test-send", { body: { to: to || null, key: templateKey, language: language ?? null } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mail"] }),
  });
  return (
    <Card title={title ?? t("mail.sendTest")}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
        <Field label={t("mail.sendTo")} name="test_to" type="email" value={to} onChange={(e) => { setTo(e.target.value); send.reset(); }} placeholder={me?.email ?? "you@example.com"} />
        {send.data && (send.data.ok
          ? <Alert tone="success">{t("mail.sentCheck", { email: to || me?.email })}</Alert>
          : <Alert>{send.data.error}</Alert>)}
        {send.error && <Alert>{send.error.message}</Alert>}
        <Button type="submit" variant="secondary" className="w-full" busy={send.isPending} disabled={disabled}>{t("mail.sendTestButton")}</Button>
        {disabled && <p className="text-xs text-slate-500">{t("mail.saveServerFirst")}</p>}
      </form>
    </Card>
  );
}

// ------------------------------------------------------------------ design

const PRESET_LOOKS: { label: "clean" | "minimal" | "bold" | "classic"; layout: Partial<Layout> }[] = [
  { label: "clean", layout: { header_background: null, header_text_color: "#FFFFFF", background: "#F1F5F9", content_background: "#FFFFFF", text_color: "#1E293B", footer_background: null, footer_text_color: "#64748B", button_shape: "rounded", corner_radius: 8, logo_align: "left", font_family: "system" } },
  { label: "minimal", layout: { header_background: "#FFFFFF", header_text_color: "#0F172A", background: "#FFFFFF", content_background: "#FFFFFF", text_color: "#334155", footer_background: "#FFFFFF", footer_text_color: "#94A3B8", button_shape: "square", corner_radius: 0, logo_align: "center", font_family: "helvetica" } },
  { label: "bold", layout: { header_background: null, header_text_color: "#FFFFFF", background: "#E2E8F0", content_background: "#FFFFFF", text_color: "#0F172A", footer_background: "#0F172A", footer_text_color: "#CBD5E1", button_shape: "pill", corner_radius: 16, logo_align: "center", font_family: "verdana", heading_size: 26 } },
  { label: "classic", layout: { header_background: "#1F2937", header_text_color: "#F9FAFB", background: "#F5F5F4", content_background: "#FFFFFF", text_color: "#292524", footer_background: "#F5F5F4", footer_text_color: "#78716C", button_shape: "square", corner_radius: 2, logo_align: "left", font_family: "georgia" } },
];

function useDebounced<T>(value: T, ms = 350): T {
  const [v, setV] = useState(value);
  useEffect(() => { const timer = setTimeout(() => setV(value), ms); return () => clearTimeout(timer); }, [value, ms]);
  return v;
}

function usePreview(body: Schemas["PreviewForm"] | null) {
  const debounced = useDebounced(body);
  return useQuery({
    queryKey: ["mail", "preview", debounced],
    queryFn: () => call(api.POST("/api/v1/mail/preview", { body: debounced! })),
    enabled: !!debounced,
    placeholderData: (prev) => prev,
  });
}

function Preview({ body, title }: { body: Schemas["PreviewForm"] | null; title?: string }) {
  const t = useT();
  const p = usePreview(body);
  const [width, setWidth] = useState<"desktop" | "mobile">("desktop");
  const [mode, setMode] = useState<"html" | "text">("html");
  const seg = (on: boolean) => cx("rounded-md px-2.5 py-1 text-xs font-medium", on ? "bg-white shadow-sm text-slate-800" : "text-slate-500");
  return (
    <Card title={title ?? t("common.preview")} actions={
      <div className="flex gap-2">
        <div className="flex rounded-lg bg-slate-100 p-0.5">
          <button type="button" className={seg(mode === "html")} onClick={() => setMode("html")}>{t("mail.email")}</button>
          <button type="button" className={seg(mode === "text")} onClick={() => setMode("text")}>{t("mail.plainText")}</button>
        </div>
        <div className="flex rounded-lg bg-slate-100 p-0.5">
          <button type="button" className={seg(width === "desktop")} onClick={() => setWidth("desktop")}>{t("mail.desktop")}</button>
          <button type="button" className={seg(width === "mobile")} onClick={() => setWidth("mobile")}>{t("mail.phone")}</button>
        </div>
      </div>}>
      {p.error && <Alert>{p.error.message}</Alert>}
      {p.data ? (
        <div>
          <div className="mb-3 rounded-lg border border-slate-200 px-3 py-2 text-sm">
            <span className="text-slate-500">{t("mail.subjectLabel")} </span><span data-testid="preview-subject" className="font-medium">{p.data.subject}</span>
            {p.isFetching && <Spinner className="ml-2 inline h-3 w-3" />}
          </div>
          <div className="flex justify-center rounded-lg bg-slate-100 p-3">
            {mode === "html"
              ? <iframe title={t("mail.emailPreview")} sandbox="" srcDoc={p.data.html}
                  className={cx("h-[640px] rounded border-0 bg-white transition-all", width === "desktop" ? "w-full" : "w-[375px]")} />
              : <pre className={cx("h-[640px] overflow-auto whitespace-pre-wrap rounded bg-white p-4 text-sm", width === "desktop" ? "w-full" : "w-[375px]")}>{p.data.text}</pre>}
          </div>
        </div>
      ) : <Spinner />}
    </Card>
  );
}

function DesignTab() {
  const { t, tOr, lang } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: K.layout, queryFn: () => call(api.GET("/api/v1/mail/layout")) });
  const [l, setL] = useState<Layout | null>(null);
  const [sample, setSample] = useState("welcome_user");
  useEffect(() => { if (q.data && !l) setL(q.data.layout); }, [q.data, l]);
  const save = useMutation({
    mutationFn: (body: Layout) => call(api.PUT("/api/v1/mail/layout", { body })),
    onSuccess: (r) => { qc.setQueryData(K.layout, r); setL(r.layout); },
  });
  const reset = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/mail/layout")),
    onSuccess: (r) => { qc.setQueryData(K.layout, r); setL(r.layout); },
  });
  const templates = useQuery({ queryKey: K.templates(lang), queryFn: () => call(api.GET("/api/v1/mail/templates", { params: { query: { language: lang } } })) });

  if (q.isPending || !l) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const d = q.data;
  const set = <K extends keyof Layout>(k: K, v: Layout[K]) => { setL({ ...l, [k]: v }); save.reset(); };
  const num = (k: keyof Layout) => (e: React.ChangeEvent<HTMLInputElement>) => set(k, Number(e.target.value) as never);
  const dirty = JSON.stringify(l) !== JSON.stringify(d.layout);

  return (
    <div className="grid gap-6 xl:grid-cols-[440px_1fr]">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(l); }}>
        <Card>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-slate-700">{t("mail.startLook")}</span>
            {PRESET_LOOKS.map((p) => (
              <Button key={p.label} type="button" variant="secondary" className="px-3 py-1" onClick={() => setL({ ...l, ...p.layout })}>{t(`mail.looks.${p.label}`)}</Button>
            ))}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {d.own ? t("mail.ownDesign") : d.inherited_from ? t("mail.inheritedDesign", { name: d.inherited_from }) : t("mail.standardDesign")}
            {" "}{t("mail.brandColours")} <a href="/settings/branding" className="underline">{t("mail.brandingLink")}</a>.
          </p>
        </Card>

        <Section title={t("mail.logoHeader")}>
          <Check label={t("mail.showLogo")} hint={t("mail.showLogoHint")} checked={l.show_logo ?? true} onChange={(v) => set("show_logo", v)} />
          <div className="grid grid-cols-2 gap-3">
            <Select label={t("mail.logoPosition")} name="logo_align" value={l.logo_align ?? "left"} onChange={(e) => set("logo_align", e.target.value as Layout["logo_align"])}
              options={[{ value: "left", label: t("customizer.option.left") }, { value: "center", label: t("customizer.option.center") }, { value: "right", label: t("customizer.option.right") }]} />
            <Range label={t("mail.logoWidth")} unit="px" min={40} max={320} step={10} value={l.logo_width ?? 140} onChange={num("logo_width")} />
          </div>
          <Field label={t("mail.headerText")} name="header_text" maxLength={150} value={l.header_text ?? ""} onChange={(e) => set("header_text", e.target.value || null)} placeholder={t("mail.headerTextPlaceholder")} />
          <div className="grid grid-cols-2 gap-3">
            <Colour label={t("mail.headerBackground")} value={l.header_background} brand onChange={(v) => set("header_background", v)} />
            <Colour label={t("mail.headerText")} value={l.header_text_color ?? "#FFFFFF"} onChange={(v) => set("header_text_color", v ?? "#FFFFFF")} />
          </div>
        </Section>

        <Section title={t("mail.body")}>
          <div className="grid grid-cols-2 gap-3">
            <Colour label={t("mail.pageBackground")} value={l.background ?? "#F1F5F9"} onChange={(v) => set("background", v ?? "#F1F5F9")} />
            <Colour label={t("mail.contentBackground")} value={l.content_background ?? "#FFFFFF"} onChange={(v) => set("content_background", v ?? "#FFFFFF")} />
            <Colour label={t("mail.text")} value={l.text_color ?? "#1E293B"} onChange={(v) => set("text_color", v ?? "#1E293B")} />
            <Colour label={t("mail.headings")} value={l.heading_color} brand onChange={(v) => set("heading_color", v)} />
            <Colour label={t("mail.links")} value={l.link_color} brand onChange={(v) => set("link_color", v)} />
          </div>
          <Select label={t("mail.font")} name="font_family" value={l.font_family ?? "system"} onChange={(e) => set("font_family", e.target.value as Layout["font_family"])}
            options={d.fonts.map((f) => ({ value: f.key, label: f.label }))} />
          <div className="grid grid-cols-2 gap-3">
            <Range label={t("mail.textSize")} unit="px" min={12} max={20} value={l.font_size ?? 15} onChange={num("font_size")} />
            <Range label={t("mail.headingSize")} unit="px" min={16} max={32} value={l.heading_size ?? 22} onChange={num("heading_size")} />
            <Range label={t("mail.lineSpacing")} min={1.2} max={2} step={0.1} value={l.line_height ?? 1.6} onChange={num("line_height")} />
            <Range label={t("mail.contentWidth")} unit="px" min={480} max={720} step={10} value={l.content_width ?? 600} onChange={num("content_width")} />
            <Range label={t("mail.cornerRounding")} unit="px" min={0} max={24} value={l.corner_radius ?? 8} onChange={num("corner_radius")} />
          </div>
        </Section>

        <Section title={t("mail.button")}>
          <div className="grid grid-cols-2 gap-3">
            <Colour label={t("mail.buttonColour")} value={l.button_color} brand onChange={(v) => set("button_color", v)} />
            <Colour label={t("mail.buttonText")} value={l.button_text_color ?? "#FFFFFF"} onChange={(v) => set("button_text_color", v ?? "#FFFFFF")} />
          </div>
          <Select label={t("mail.shape")} name="button_shape" value={l.button_shape ?? "rounded"} onChange={(e) => set("button_shape", e.target.value as Layout["button_shape"])}
            options={[{ value: "square", label: t("mail.shapes.square") }, { value: "rounded", label: t("mail.shapes.rounded") }, { value: "pill", label: t("mail.shapes.pill") }]} />
        </Section>

        <Section title={t("mail.footer")}>
          <TextArea label={t("mail.footerText")} name="footer_text" rows={3} value={l.footer_text ?? ""} onChange={(v) => set("footer_text", v)} variables={d.variables} />
          <div className="grid grid-cols-2 gap-3">
            <Colour label={t("mail.footerBackground")} value={l.footer_background} brand={t("mail.sameAsPage")} onChange={(v) => set("footer_background", v)} />
            <Colour label={t("mail.footerTextColour")} value={l.footer_text_color ?? "#64748B"} onChange={(v) => set("footer_text_color", v ?? "#64748B")} />
          </div>
          <Range label={t("mail.footerTextSize")} unit="px" min={10} max={16} value={l.footer_font_size ?? 13} onChange={num("footer_font_size")} />
          <TextArea label={t("mail.belowFooter")} name="below_footer_text" rows={2} value={l.below_footer_text ?? ""} onChange={(v) => set("below_footer_text", v)} variables={d.variables}
            hint={t("mail.belowFooterHint")} />
        </Section>

        {save.error && <Alert>{save.error.message}</Alert>}
        {save.isSuccess && !dirty && <Alert tone="success">{t("mail.designSaved")}</Alert>}
        <div className="sticky bottom-0 flex justify-between gap-2 rounded-xl border border-slate-200 bg-white/95 p-3 shadow-sm backdrop-blur">
          <Button type="button" variant="danger" disabled={!d.own} busy={reset.isPending} onClick={() => reset.mutate()}>
            {d.inherited_from || !d.own ? t("mail.reset") : t("mail.resetStandard")}
          </Button>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" disabled={!dirty} onClick={() => setL(d.layout)}>{t("mail.undo")}</Button>
            <Button type="submit" busy={save.isPending} disabled={!dirty && d.own}>{t("mail.saveDesign")}</Button>
          </div>
        </div>
      </form>

      <div className="space-y-3">
        <Select label={t("mail.previewWith")} name="sample" value={sample} onChange={(e) => setSample(e.target.value)}
          options={(templates.data ?? [{ key: "welcome_user", name: "New user" }]).map((x) => ({ value: x.key, label: tOr(`mail.templates.${x.key}.name`, x.name) }))} />
        <Preview body={{ key: sample, layout: l, language: lang }} />
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <Card title={title}><div className="space-y-3">{children}</div></Card>;
}

function Range({ label, unit, value, onChange, min, max, step = 1 }: { label: string; unit?: string; value: number; onChange: (e: React.ChangeEvent<HTMLInputElement>) => void; min: number; max: number; step?: number }) {
  return (
    <label className="block">
      <span className="mb-1 flex justify-between text-sm font-medium text-slate-700">{label}<span className="tabular-nums text-slate-500">{value}{unit}</span></span>
      <input type="range" aria-label={label} className="w-full accent-[var(--brand-primary)]" min={min} max={max} step={step} value={value} onChange={onChange} />
    </label>
  );
}

function Colour({ label, value, onChange, brand }: { label: string; value: string | null | undefined; onChange: (v: string | null) => void; brand?: boolean | string }) {
  const t = useT();
  const [text, setText] = useState(value ?? "");
  useEffect(() => setText(value ?? ""), [value]);
  const brandLabel = typeof brand === "string" ? brand : t("mail.brand");
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      <div className="flex items-center gap-1.5">
        <input type="color" aria-label={t("branding.picker", { label })} value={value ?? "#888888"} onChange={(e) => onChange(e.target.value.toUpperCase())}
          className={cx("h-9 w-10 shrink-0 cursor-pointer rounded border border-slate-300", !value && "opacity-40")} />
        <input aria-label={label} value={text} placeholder={brand ? brandLabel : ""}
          onChange={(e) => { setText(e.target.value); if (/^#[0-9A-Fa-f]{6}$/.test(e.target.value)) onChange(e.target.value.toUpperCase()); if (!e.target.value && brand) onChange(null); }}
          className="w-full min-w-0 rounded-lg border border-slate-300 px-2 py-2 font-mono text-xs" />
        {brand && value && <button type="button" title={t("mail.use", { what: brandLabel })} aria-label={`${label}: ${t("mail.use", { what: brandLabel })}`} onClick={() => onChange(null)} className="text-xs text-slate-400 hover:text-slate-700">↺</button>}
      </div>
    </label>
  );
}

function TextArea({ label, name, value, onChange, rows, variables, hint, toolbar }: {
  label: string; name: string; value: string; onChange: (v: string) => void; rows: number; variables: string[]; hint?: string; toolbar?: boolean;
}) {
  const t = useT();
  const ref = useRef<HTMLTextAreaElement>(null);
  const insert = (before: string, after = "", placeholder = "") => {
    const el = ref.current;
    if (!el) return onChange(value + before + placeholder + after);
    const { selectionStart: a, selectionEnd: b } = el;
    const chosen = value.slice(a, b) || placeholder;
    const next = value.slice(0, a) + before + chosen + after + value.slice(b);
    onChange(next);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a + before.length, a + before.length + chosen.length); });
  };
  const tool = "rounded px-2 py-0.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50";
  return (
    <div>
      <label htmlFor={name} className="mb-1 block text-sm font-medium text-slate-700">{label}</label>
      {toolbar && (
        <div className="mb-1.5 flex flex-wrap gap-1">
          <button type="button" className={tool} onClick={() => insert("\n\n# ", "\n\n", t("mail.tool.heading"))}>{t("mail.tool.heading")}</button>
          <button type="button" className={cx(tool, "font-bold")} onClick={() => insert("**", "**", t("mail.tool.boldText"))}>B</button>
          <button type="button" className={tool} onClick={() => insert("[", "](https://)", t("mail.tool.linkText"))}>{t("mail.tool.link")}</button>
          <button type="button" className={tool} onClick={() => insert("\n\n- ", "\n- \n\n", t("mail.tool.item"))}>{t("mail.tool.list")}</button>
          <button type="button" className={tool} onClick={() => insert("`", "`", "code")}>{t("mail.tool.code")}</button>
          <button type="button" className={tool} onClick={() => insert("\n\n{{button}}\n\n")}>{t("mail.button")}</button>
        </div>
      )}
      <textarea ref={ref} id={name} name={name} rows={rows} value={value} onChange={(e) => onChange(e.target.value)}
        className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm shadow-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        <span className="text-xs text-slate-500">{t("mail.insert")}</span>
        {variables.map((v) => (
          <button key={v} type="button" onClick={() => insert(`{{${v}}}`)} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 hover:bg-slate-200">{v}</button>
        ))}
      </div>
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

// ------------------------------------------------------------------ messages

type TForm = { enabled: boolean; subject: string; body: string; button_label: string };
const toTForm = (t: Template): TForm => ({ enabled: t.enabled, subject: t.subject, body: t.body, button_label: t.button_label ?? "" });

function MessagesTab() {
  const { t: tr, tOr, lang: uiLang } = useI18n();
  const [language, setLanguage] = useState(uiLang);
  const q = useQuery({ queryKey: K.templates(language), queryFn: () => call(api.GET("/api/v1/mail/templates", { params: { query: { language } } })) });
  const [selected, setSelected] = useState("welcome_user");
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const t = q.data.find((x) => x.key === selected) ?? q.data[0];
  if (!t) return null;
  return (
    <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
      <nav aria-label={tr("mail.tabs.messages")} className="space-y-1">
        {LANGUAGES.length > 1 && (
          <div className="mb-3">
            <Select label={tr("mail.wordingLanguage")} name="wording_language" value={language} onChange={(e) => setLanguage(e.target.value)}
              options={LANGUAGES.map((l) => ({ value: l.code, label: l.name }))} />
            <p className="mt-1 text-xs text-slate-500">{tr("mail.wordingLanguageHint")}</p>
          </div>
        )}
        {q.data.map((x) => (
          <button key={x.key} onClick={() => setSelected(x.key)} aria-current={x.key === t.key}
            className={cx("block w-full rounded-lg px-3 py-2 text-left text-sm", x.key === t.key ? "bg-brand/10 font-medium text-brand" : "text-slate-700 hover:bg-slate-100")}>
            <span className="flex items-center justify-between gap-2">
              {tOr(`mail.templates.${x.key}.name`, x.name)}
              {!x.enabled ? <Badge tone="red">{tr("common.off")}</Badge> : x.customized ? <Badge tone="blue">{tr("mail.edited")}</Badge> : null}
            </span>
          </button>
        ))}
      </nav>
      <TemplateEditor key={`${t.key}-${language}`} t={t} language={language} />
    </div>
  );
}

function TemplateEditor({ t, language }: { t: Template; language: string }) {
  const { t: tr, tOr } = useI18n();
  const qc = useQueryClient();
  const [f, setF] = useState<TForm>(toTForm(t));
  const update = (saved: Template) => {
    qc.setQueryData<Template[]>(K.templates(language), (old) => old?.map((x) => (x.key === saved.key ? saved : x)));
    // Switching a message on or off applies to every language.
    qc.invalidateQueries({ queryKey: ["mail", "templates"], predicate: (q) => q.queryKey[2] !== language });
    setF(toTForm(saved));
  };
  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/mail/templates/{key}", { params: { path: { key: t.key }, query: { language } }, body: { ...f, button_label: f.button_label || null } })),
    onSuccess: update,
  });
  const reset = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/mail/templates/{key}", { params: { path: { key: t.key }, query: { language } } })),
    onSuccess: update,
  });
  const set = <K extends keyof TForm>(k: K, v: TForm[K]) => { setF({ ...f, [k]: v }); save.reset(); };
  const dirty = JSON.stringify(f) !== JSON.stringify(toTForm(t));

  return (
    <div className="grid gap-6 2xl:grid-cols-2">
      <div className="space-y-4">
        <Card title={tOr(`mail.templates.${t.key}.name`, t.name)}>
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
            <p className="text-sm text-slate-600">{tOr(`mail.templates.${t.key}.description`, t.description)}</p>
            {t.inherited_from && <Alert tone="info">{tr("mail.inheritedWording", { name: t.inherited_from })}</Alert>}
            {t.key !== "test" && <Check label={tr("mail.sendThis")} hint={tr("mail.sendThisHint")} checked={f.enabled} onChange={(v) => set("enabled", v)} />}
            <Field label={tr("mail.subject")} name="subject" required maxLength={200} value={f.subject} onChange={(e) => set("subject", e.target.value)} />
            <TextArea label={tr("mail.message")} name="body" rows={12} toolbar value={f.body} onChange={(v) => set("body", v)} variables={t.variables}
              hint={tr("mail.messageHint")} />
            {t.has_button && <Field label={tr("mail.buttonLabel")} name="button_label" maxLength={60} value={f.button_label} onChange={(e) => set("button_label", e.target.value)} placeholder={t.default_button_label ?? ""} />}
            {save.error && <Alert>{save.error.message}</Alert>}
            {save.isSuccess && !dirty && <Alert tone="success">{tr("common.saved")}</Alert>}
            <div className="flex flex-wrap justify-between gap-2">
              <Button type="button" variant="danger" disabled={!t.customized} busy={reset.isPending} onClick={() => reset.mutate()}>{tr("mail.resetDefault")}</Button>
              <div className="flex gap-2">
                <Button type="button" variant="secondary" disabled={!dirty} onClick={() => setF(toTForm(t))}>{tr("mail.undo")}</Button>
                <Button type="submit" busy={save.isPending} disabled={!dirty}>{tr("mail.saveMessage")}</Button>
              </div>
            </div>
          </form>
        </Card>
        <TestSendCard templateKey={t.key} title={tr("mail.sendMeThis")} language={language} />
      </div>
      <Preview title={tr("mail.previewSample")} body={{ key: t.key, subject: f.subject, body: f.body, button_label: f.button_label || null, language }} />
    </div>
  );
}

// ------------------------------------------------------------------ log

function LogTab() {
  const t = useT();
  const q = useQuery({ queryKey: K.log, queryFn: () => call(api.GET("/api/v1/mail/log", { params: { query: { limit: 100 } } })), refetchInterval: 15_000 });
  const tone = { sent: "green", failed: "red", skipped: "amber" } as const;
  return (
    <Card title={t("mail.recent")} actions={<span className="text-xs text-slate-500">{t("mail.notStored")}</span>}>
      {q.error && <Alert>{q.error.message}</Alert>}
      <table className="w-full text-left text-sm">
        <thead className="text-xs uppercase tracking-wide text-slate-500">
          <tr><th className="py-2 pr-4">{t("audit.when")}</th><th className="py-2 pr-4">{t("mail.to")}</th><th className="py-2 pr-4">{t("mail.subject")}</th><th className="py-2 pr-4">{t("mail.message")}</th><th className="py-2">{t("mail.result")}</th></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {q.isPending && <EmptyRow cols={5}><Spinner /></EmptyRow>}
          {q.data?.length === 0 && <EmptyRow cols={5}>{t("mail.noEmails")}</EmptyRow>}
          {q.data?.map((r, i) => (
            <tr key={i} className="align-top">
              <td className="whitespace-nowrap py-2 pr-4 text-slate-500">{fmtDate(r.created_at)}</td>
              <td className="py-2 pr-4">{r.to_email}</td>
              <td className="py-2 pr-4">{r.subject}</td>
              <td className="py-2 pr-4 font-mono text-xs text-slate-500">{r.template_key}</td>
              <td className="py-2">
                <Badge tone={tone[r.status as keyof typeof tone] ?? "slate"}>{t(`mail.status.${r.status}`)}</Badge>
                {r.error && <p className="mt-1 max-w-xs text-xs text-slate-500">{r.error}</p>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
