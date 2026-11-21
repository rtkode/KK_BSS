import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { Alert, Badge, Button, Card, Check, EmptyRow, Field, Select, Spinner, cx, fmtDate } from "@/ui";

type Settings = Schemas["SettingsOut"];
type SettingsForm = Schemas["SettingsForm"];
type Layout = Schemas["Layout"];
type Template = Schemas["TemplateOut"];
type Tab = "sending" | "design" | "messages" | "log";

const K = {
  settings: ["mail", "settings"] as const,
  layout: ["mail", "layout"] as const,
  templates: ["mail", "templates"] as const,
  log: ["mail", "log"] as const,
};

const TABS: { key: Tab; label: string }[] = [
  { key: "sending", label: "Sending" },
  { key: "design", label: "Email design" },
  { key: "messages", label: "Messages" },
  { key: "log", label: "Sent mail" },
];

export function MailPage() {
  const { data: me } = useMe();
  const [tab, setTab] = useState<Tab>(() => (location.hash.slice(1) as Tab) || "sending");
  const choose = (t: Tab) => {
    setTab(t);
    history.replaceState(null, "", `#${t}`);
  };
  return (
    <>
      <PageHeader title="Email"
        subtitle={`How ${me?.tenant_name ?? "your account"} sends automated emails: the mail server, the look of every email and the wording of each message. Accounts below you use these until they set their own.`} />
      <div role="tablist" className="mb-6 flex gap-1 border-b border-slate-200">
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => choose(t.key)}
            className={cx("-mb-px border-b-2 px-4 py-2 text-sm font-medium",
              tab === t.key ? "border-brand text-brand" : "border-transparent text-slate-500 hover:text-slate-800")}>
            {t.label}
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

type SForm = { enabled: boolean; provider: "smtp" | "gmail"; host: string; port: string; security: "starttls" | "ssl" | "none"; username: string; password: string; from_email: string; from_name: string; reply_to: string };

const toSForm = (s: Settings): SForm => ({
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

const toBody = (f: SForm): SettingsForm => ({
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
  const applyPreset = (key: string) => {
    const p = PRESETS.find((x) => x.key === key);
    if (p) setF({ ...f, provider: "smtp", host: p.host, port: String(p.port), security: p.security, username: p.username ?? f.username });
  };
  const preset = PRESETS.find((p) => p.host === f.host);
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(toBody(f)); };
  const runTest = () => { if (formEl.current?.reportValidity()) test.mutate(toBody(f)); };
  const needsPassword = !s.password_set || (s.own && (f.host !== (s.host ?? "") || f.username !== (s.username ?? "")));

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
      <Card title="Mail server">
        <form ref={formEl} className="space-y-5" onSubmit={submit}>
          {!s.own && (
            <Alert tone="info">
              {s.effective_from
                ? <>This account has no server of its own, so emails go out through <b>{s.effective_owner}</b> as {s.effective_from}, with your design and wording. Set up your own below to send from your domain.</>
                : <>No mail server is set up yet, so automated emails (new users, password resets, notices) are not sent. Set one up below.</>}
            </Alert>
          )}
          <fieldset>
            <legend className="mb-2 text-sm font-medium text-slate-700">How do you send email?</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <ProviderCard selected={f.provider === "gmail"} onClick={() => set("provider", "gmail")} title="Gmail or Google Workspace"
                text="Sign in with an app password. No server details needed." />
              <ProviderCard selected={f.provider === "smtp"} onClick={() => set("provider", "smtp")} title="SMTP server"
                text="Microsoft 365, Zoho, SendGrid, Amazon SES, your own server…" />
            </div>
          </fieldset>

          {f.provider === "gmail" ? (
            <div className="space-y-4">
              <ol className="list-decimal space-y-1 rounded-lg bg-slate-50 px-8 py-3 text-sm text-slate-700">
                <li>Turn on 2-Step Verification for the Google account you'll send from.</li>
                <li>Open <a className="text-brand underline" href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">Google app passwords</a>, create one named "{location.hostname}", and copy the 16 characters.</li>
                <li>Paste it below. Spaces are fine. Workspace admins may need to allow app passwords first.</li>
              </ol>
              <Field label="Google account (sends the mail)" name="from_email" type="email" required value={f.from_email} onChange={input("from_email")} placeholder="noreply@yourcompany.com" autoComplete="off" />
              <Field label="App password" name="password" type="password" required={needsPassword} value={f.password} onChange={input("password")}
                placeholder={s.password_set && !needsPassword ? "Saved. Leave empty to keep it." : "abcd efgh ijkl mnop"} autoComplete="new-password" />
            </div>
          ) : (
            <div className="space-y-4">
              <Select label="Quick setup" name="preset" value={preset?.key ?? ""} onChange={(e) => applyPreset(e.target.value)}
                options={[{ value: "", label: "Fill in for a known provider…" }, ...PRESETS.map((p) => ({ value: p.key, label: p.label }))]} />
              {preset?.hint && <p className="-mt-2 text-xs text-slate-500">{preset.hint}</p>}
              <div className="grid gap-4 sm:grid-cols-[1fr_110px_160px]">
                <Field label="Server host" name="host" required value={f.host} onChange={input("host")} placeholder="smtp.example.com" autoComplete="off" />
                <Field label="Port" name="port" type="number" min={1} max={65535} required value={f.port} onChange={input("port")} />
                <Select label="Security" name="security" value={f.security} onChange={(e) => {
                  const security = e.target.value as SForm["security"];
                  const port = { starttls: "587", ssl: "465", none: "25" }[security];
                  setF({ ...f, security, port: ["587", "465", "25", ""].includes(f.port) ? port : f.port });
                }} options={[{ value: "starttls", label: "STARTTLS (587)" }, { value: "ssl", label: "SSL/TLS (465)" }, { value: "none", label: "None (not secure)" }]} />
              </div>
              {f.security === "none" && <Alert>Without encryption the password and every email cross the network in plain text. Use this only for a relay on a private network.</Alert>}
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="User name" name="username" value={f.username} onChange={input("username")} autoComplete="off" hint="Leave empty if the server doesn't need a sign-in." />
                <Field label="Password" name="password" type="password" value={f.password} onChange={input("password")}
                  placeholder={s.password_set && !needsPassword ? "Saved. Leave empty to keep it." : ""} autoComplete="new-password" />
              </div>
              <Field label="From address" name="from_email" type="email" required value={f.from_email} onChange={input("from_email")} placeholder="noreply@yourcompany.com"
                hint="The server must allow sending as this address." />
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="From name" name="from_name" maxLength={100} value={f.from_name} onChange={input("from_name")} placeholder="Your platform name" hint="Shown as the sender. Empty: your platform name." />
            <Field label="Reply-to address" name="reply_to" type="email" value={f.reply_to} onChange={input("reply_to")} placeholder="support@yourcompany.com" hint="Where replies go. Empty: the from address." />
          </div>
          <Check label="Send automated emails" hint="Switch off to pause all sending from this account without losing the settings."
            checked={f.enabled} onChange={(v) => set("enabled", v)} />

          {testResult && (testResult.ok
            ? <Alert tone="success">Connected and signed in. The settings work.</Alert>
            : <Alert>{testResult.error}</Alert>)}
          {save.error && <Alert>{save.error.message}</Alert>}
          {save.isSuccess && <Alert tone="success">Saved. Send yourself a test email to check the whole path.</Alert>}
          <div className="flex flex-wrap justify-between gap-2">
            <div>{s.own && <Button type="button" variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>Remove this server</Button>}</div>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" busy={test.isPending} onClick={runTest}>Test connection</Button>
              <Button type="submit" busy={save.isPending}>Save</Button>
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
  const row = (label: string, value: ReactNode) => (
    <div className="flex justify-between gap-3 py-1.5 text-sm"><dt className="text-slate-500">{label}</dt><dd className="text-right">{value}</dd></div>
  );
  return (
    <Card title="Status">
      <dl className="divide-y divide-slate-100">
        {row("Sending", s.effective_from ? <Badge tone="green">on</Badge> : <Badge tone="amber">not set up</Badge>)}
        {row("Sends as", s.effective_from ?? "—")}
        {!s.own && s.effective_owner && row("Server from", s.effective_owner)}
        {s.own && row("Last test", s.last_test_at ? <>{s.last_test_ok ? <Badge tone="green">passed</Badge> : <Badge tone="red">failed</Badge>} <span className="text-xs text-slate-500">{fmtDate(s.last_test_at)}</span></> : "not tested")}
        {row("Last email sent", fmtDate(s.last_sent_at))}
      </dl>
      {s.own && s.last_test_ok === false && s.last_error && <p className="mt-2 text-xs text-red-700">{s.last_error}</p>}
    </Card>
  );
}

function TestSendCard({ disabled, templateKey = "test", title = "Send a test email" }: { disabled?: boolean; templateKey?: string; title?: string }) {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const [to, setTo] = useState("");
  const send = useMutation({
    mutationFn: () => call(api.POST("/api/v1/mail/test-send", { body: { to: to || null, key: templateKey } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mail"] }),
  });
  return (
    <Card title={title}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
        <Field label="Send to" name="test_to" type="email" value={to} onChange={(e) => { setTo(e.target.value); send.reset(); }} placeholder={me?.email ?? "you@example.com"} />
        {send.data && (send.data.ok
          ? <Alert tone="success">Sent to {to || me?.email}. Check the inbox (and the spam folder).</Alert>
          : <Alert>{send.data.error}</Alert>)}
        {send.error && <Alert>{send.error.message}</Alert>}
        <Button type="submit" variant="secondary" className="w-full" busy={send.isPending} disabled={disabled}>Send test email</Button>
        {disabled && <p className="text-xs text-slate-500">Save a mail server first.</p>}
      </form>
    </Card>
  );
}

// ------------------------------------------------------------------ design

const PRESET_LOOKS: { label: string; layout: Partial<Layout> }[] = [
  { label: "Clean", layout: { header_background: null, header_text_color: "#FFFFFF", background: "#F1F5F9", content_background: "#FFFFFF", text_color: "#1E293B", footer_background: null, footer_text_color: "#64748B", button_shape: "rounded", corner_radius: 8, logo_align: "left", font_family: "system" } },
  { label: "Minimal", layout: { header_background: "#FFFFFF", header_text_color: "#0F172A", background: "#FFFFFF", content_background: "#FFFFFF", text_color: "#334155", footer_background: "#FFFFFF", footer_text_color: "#94A3B8", button_shape: "square", corner_radius: 0, logo_align: "center", font_family: "helvetica" } },
  { label: "Bold", layout: { header_background: null, header_text_color: "#FFFFFF", background: "#E2E8F0", content_background: "#FFFFFF", text_color: "#0F172A", footer_background: "#0F172A", footer_text_color: "#CBD5E1", button_shape: "pill", corner_radius: 16, logo_align: "center", font_family: "verdana", heading_size: 26 } },
  { label: "Classic", layout: { header_background: "#1F2937", header_text_color: "#F9FAFB", background: "#F5F5F4", content_background: "#FFFFFF", text_color: "#292524", footer_background: "#F5F5F4", footer_text_color: "#78716C", button_shape: "square", corner_radius: 2, logo_align: "left", font_family: "georgia" } },
];

function useDebounced<T>(value: T, ms = 350): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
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
  const p = usePreview(body);
  const [width, setWidth] = useState<"desktop" | "mobile">("desktop");
  const [mode, setMode] = useState<"html" | "text">("html");
  const seg = (on: boolean) => cx("rounded-md px-2.5 py-1 text-xs font-medium", on ? "bg-white shadow-sm text-slate-800" : "text-slate-500");
  return (
    <Card title={title ?? "Preview"} actions={
      <div className="flex gap-2">
        <div className="flex rounded-lg bg-slate-100 p-0.5">
          <button type="button" className={seg(mode === "html")} onClick={() => setMode("html")}>Email</button>
          <button type="button" className={seg(mode === "text")} onClick={() => setMode("text")}>Plain text</button>
        </div>
        <div className="flex rounded-lg bg-slate-100 p-0.5">
          <button type="button" className={seg(width === "desktop")} onClick={() => setWidth("desktop")}>Desktop</button>
          <button type="button" className={seg(width === "mobile")} onClick={() => setWidth("mobile")}>Phone</button>
        </div>
      </div>}>
      {p.error && <Alert>{p.error.message}</Alert>}
      {p.data ? (
        <div>
          <div className="mb-3 rounded-lg border border-slate-200 px-3 py-2 text-sm">
            <span className="text-slate-500">Subject: </span><span data-testid="preview-subject" className="font-medium">{p.data.subject}</span>
            {p.isFetching && <Spinner className="ml-2 inline h-3 w-3" />}
          </div>
          <div className="flex justify-center rounded-lg bg-slate-100 p-3">
            {mode === "html"
              ? <iframe title="Email preview" sandbox="" srcDoc={p.data.html}
                  className={cx("h-[640px] rounded border-0 bg-white transition-all", width === "desktop" ? "w-full" : "w-[375px]")} />
              : <pre className={cx("h-[640px] overflow-auto whitespace-pre-wrap rounded bg-white p-4 text-sm", width === "desktop" ? "w-full" : "w-[375px]")}>{p.data.text}</pre>}
          </div>
        </div>
      ) : <Spinner />}
    </Card>
  );
}

function DesignTab() {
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
  const templates = useQuery({ queryKey: K.templates, queryFn: () => call(api.GET("/api/v1/mail/templates")) });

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
            <span className="text-sm font-medium text-slate-700">Start from a look:</span>
            {PRESET_LOOKS.map((p) => (
              <Button key={p.label} type="button" variant="secondary" className="px-3 py-1" onClick={() => setL({ ...l, ...p.layout })}>{p.label}</Button>
            ))}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {d.own ? "This account has its own design." : d.inherited_from ? `Currently using the design of ${d.inherited_from}.` : "Currently using the standard design."}
            {" "}Colours left on "brand" follow your <a href="/settings/branding" className="underline">branding</a>.
          </p>
        </Card>

        <Section title="Logo and header">
          <Check label="Show the logo" hint="Your branding logo, embedded in the email so it shows even when images from the web are blocked." checked={l.show_logo ?? true} onChange={(v) => set("show_logo", v)} />
          <div className="grid grid-cols-2 gap-3">
            <Select label="Logo position" name="logo_align" value={l.logo_align ?? "left"} onChange={(e) => set("logo_align", e.target.value as Layout["logo_align"])}
              options={[{ value: "left", label: "Left" }, { value: "center", label: "Centre" }, { value: "right", label: "Right" }]} />
            <Range label="Logo width" unit="px" min={40} max={320} step={10} value={l.logo_width ?? 140} onChange={num("logo_width")} />
          </div>
          <Field label="Header text" name="header_text" maxLength={150} value={l.header_text ?? ""} onChange={(e) => set("header_text", e.target.value || null)} placeholder="Empty: platform name when there's no logo" />
          <div className="grid grid-cols-2 gap-3">
            <Colour label="Header background" value={l.header_background} brand onChange={(v) => set("header_background", v)} />
            <Colour label="Header text" value={l.header_text_color ?? "#FFFFFF"} onChange={(v) => set("header_text_color", v ?? "#FFFFFF")} />
          </div>
        </Section>

        <Section title="Body">
          <div className="grid grid-cols-2 gap-3">
            <Colour label="Page background" value={l.background ?? "#F1F5F9"} onChange={(v) => set("background", v ?? "#F1F5F9")} />
            <Colour label="Content background" value={l.content_background ?? "#FFFFFF"} onChange={(v) => set("content_background", v ?? "#FFFFFF")} />
            <Colour label="Text" value={l.text_color ?? "#1E293B"} onChange={(v) => set("text_color", v ?? "#1E293B")} />
            <Colour label="Headings" value={l.heading_color} brand onChange={(v) => set("heading_color", v)} />
            <Colour label="Links" value={l.link_color} brand onChange={(v) => set("link_color", v)} />
          </div>
          <Select label="Font" name="font_family" value={l.font_family ?? "system"} onChange={(e) => set("font_family", e.target.value as Layout["font_family"])}
            options={d.fonts.map((f) => ({ value: f.key, label: f.label }))} />
          <div className="grid grid-cols-2 gap-3">
            <Range label="Text size" unit="px" min={12} max={20} value={l.font_size ?? 15} onChange={num("font_size")} />
            <Range label="Heading size" unit="px" min={16} max={32} value={l.heading_size ?? 22} onChange={num("heading_size")} />
            <Range label="Line spacing" min={1.2} max={2} step={0.1} value={l.line_height ?? 1.6} onChange={num("line_height")} />
            <Range label="Content width" unit="px" min={480} max={720} step={10} value={l.content_width ?? 600} onChange={num("content_width")} />
            <Range label="Corner rounding" unit="px" min={0} max={24} value={l.corner_radius ?? 8} onChange={num("corner_radius")} />
          </div>
        </Section>

        <Section title="Button">
          <div className="grid grid-cols-2 gap-3">
            <Colour label="Button colour" value={l.button_color} brand onChange={(v) => set("button_color", v)} />
            <Colour label="Button text" value={l.button_text_color ?? "#FFFFFF"} onChange={(v) => set("button_text_color", v ?? "#FFFFFF")} />
          </div>
          <Select label="Shape" name="button_shape" value={l.button_shape ?? "rounded"} onChange={(e) => set("button_shape", e.target.value as Layout["button_shape"])}
            options={[{ value: "square", label: "Square" }, { value: "rounded", label: "Rounded" }, { value: "pill", label: "Pill" }]} />
        </Section>

        <Section title="Footer">
          <TextArea label="Footer text" name="footer_text" rows={3} value={l.footer_text ?? ""} onChange={(v) => set("footer_text", v)} variables={d.variables} />
          <div className="grid grid-cols-2 gap-3">
            <Colour label="Footer background" value={l.footer_background} brand="same as page" onChange={(v) => set("footer_background", v)} />
            <Colour label="Footer text" value={l.footer_text_color ?? "#64748B"} onChange={(v) => set("footer_text_color", v ?? "#64748B")} />
          </div>
          <Range label="Footer text size" unit="px" min={10} max={16} value={l.footer_font_size ?? 13} onChange={num("footer_font_size")} />
          <TextArea label="Text below the footer" name="below_footer_text" rows={2} value={l.below_footer_text ?? ""} onChange={(v) => set("below_footer_text", v)} variables={d.variables}
            hint="Small print under the email: legal notice, address, why they get this email." />
        </Section>

        {save.error && <Alert>{save.error.message}</Alert>}
        {save.isSuccess && !dirty && <Alert tone="success">Design saved. Every automated email now uses it.</Alert>}
        <div className="sticky bottom-0 flex justify-between gap-2 rounded-xl border border-slate-200 bg-white/95 p-3 shadow-sm backdrop-blur">
          <Button type="button" variant="danger" disabled={!d.own} busy={reset.isPending} onClick={() => reset.mutate()}>
            {d.inherited_from || !d.own ? "Reset" : "Reset to standard"}
          </Button>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" disabled={!dirty} onClick={() => setL(d.layout)}>Undo changes</Button>
            <Button type="submit" busy={save.isPending} disabled={!dirty && d.own}>Save design</Button>
          </div>
        </div>
      </form>

      <div className="space-y-3">
        <Select label="Preview with" name="sample" value={sample} onChange={(e) => setSample(e.target.value)}
          options={(templates.data ?? [{ key: "welcome_user", name: "New user" }]).map((t) => ({ value: t.key, label: t.name }))} />
        <Preview body={{ key: sample, layout: l }} />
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
  const [text, setText] = useState(value ?? "");
  useEffect(() => setText(value ?? ""), [value]);
  const brandLabel = typeof brand === "string" ? brand : "brand";
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      <div className="flex items-center gap-1.5">
        <input type="color" aria-label={`${label} picker`} value={value ?? "#888888"} onChange={(e) => onChange(e.target.value.toUpperCase())}
          className={cx("h-9 w-10 shrink-0 cursor-pointer rounded border border-slate-300", !value && "opacity-40")} />
        <input aria-label={label} value={text} placeholder={brand ? brandLabel : ""}
          onChange={(e) => { setText(e.target.value); if (/^#[0-9A-Fa-f]{6}$/.test(e.target.value)) onChange(e.target.value.toUpperCase()); if (!e.target.value && brand) onChange(null); }}
          className="w-full min-w-0 rounded-lg border border-slate-300 px-2 py-2 font-mono text-xs" />
        {brand && value && <button type="button" title={`Use ${brandLabel}`} aria-label={`${label}: use ${brandLabel}`} onClick={() => onChange(null)} className="text-xs text-slate-400 hover:text-slate-700">↺</button>}
      </div>
    </label>
  );
}

function TextArea({ label, name, value, onChange, rows, variables, hint, toolbar }: {
  label: string; name: string; value: string; onChange: (v: string) => void; rows: number; variables: string[]; hint?: string; toolbar?: boolean;
}) {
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
          <button type="button" className={tool} onClick={() => insert("\n\n# ", "\n\n", "Heading")}>Heading</button>
          <button type="button" className={cx(tool, "font-bold")} onClick={() => insert("**", "**", "bold text")}>B</button>
          <button type="button" className={tool} onClick={() => insert("[", "](https://)", "link text")}>Link</button>
          <button type="button" className={tool} onClick={() => insert("\n\n- ", "\n- \n\n", "item")}>List</button>
          <button type="button" className={tool} onClick={() => insert("`", "`", "code")}>Code</button>
          <button type="button" className={tool} onClick={() => insert("\n\n{{button}}\n\n")}>Button</button>
        </div>
      )}
      <textarea ref={ref} id={name} name={name} rows={rows} value={value} onChange={(e) => onChange(e.target.value)}
        className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm shadow-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        <span className="text-xs text-slate-500">Insert:</span>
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
  const q = useQuery({ queryKey: K.templates, queryFn: () => call(api.GET("/api/v1/mail/templates")) });
  const [selected, setSelected] = useState("welcome_user");
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const t = q.data.find((x) => x.key === selected) ?? q.data[0];
  if (!t) return null;
  return (
    <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
      <nav aria-label="Messages" className="space-y-1">
        {q.data.map((x) => (
          <button key={x.key} onClick={() => setSelected(x.key)} aria-current={x.key === t.key}
            className={cx("block w-full rounded-lg px-3 py-2 text-left text-sm", x.key === t.key ? "bg-brand/10 font-medium text-brand" : "text-slate-700 hover:bg-slate-100")}>
            <span className="flex items-center justify-between gap-2">
              {x.name}
              {!x.enabled ? <Badge tone="red">off</Badge> : x.customized ? <Badge tone="blue">edited</Badge> : null}
            </span>
          </button>
        ))}
      </nav>
      <TemplateEditor key={t.key} t={t} />
    </div>
  );
}

function TemplateEditor({ t }: { t: Template }) {
  const qc = useQueryClient();
  const [f, setF] = useState<TForm>(toTForm(t));
  const update = (saved: Template) => {
    qc.setQueryData<Template[]>(K.templates, (old) => old?.map((x) => (x.key === saved.key ? saved : x)));
    setF(toTForm(saved));
  };
  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/mail/templates/{key}", { params: { path: { key: t.key } }, body: { ...f, button_label: f.button_label || null } })),
    onSuccess: update,
  });
  const reset = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/mail/templates/{key}", { params: { path: { key: t.key } } })),
    onSuccess: update,
  });
  const set = <K extends keyof TForm>(k: K, v: TForm[K]) => { setF({ ...f, [k]: v }); save.reset(); };
  const dirty = JSON.stringify(f) !== JSON.stringify(toTForm(t));

  return (
    <div className="grid gap-6 2xl:grid-cols-2">
      <div className="space-y-4">
        <Card title={t.name}>
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
            <p className="text-sm text-slate-600">{t.description}</p>
            {t.inherited_from && <Alert tone="info">Using the wording of {t.inherited_from}. Saving here makes your own copy.</Alert>}
            {t.key !== "test" && <Check label="Send this message" hint="Switched off, the action still happens but no email goes out." checked={f.enabled} onChange={(v) => set("enabled", v)} />}
            <Field label="Subject" name="subject" required maxLength={200} value={f.subject} onChange={(e) => set("subject", e.target.value)} />
            <TextArea label="Message" name="body" rows={12} toolbar value={f.body} onChange={(v) => set("body", v)} variables={t.variables}
              hint="Blank line = new paragraph. # Heading, **bold**, [link](https://…), - list item, `code`. {{button}} places the button." />
            {t.has_button && <Field label="Button label" name="button_label" maxLength={60} value={f.button_label} onChange={(e) => set("button_label", e.target.value)} placeholder={t.default_button_label ?? ""} />}
            {save.error && <Alert>{save.error.message}</Alert>}
            {save.isSuccess && !dirty && <Alert tone="success">Saved.</Alert>}
            <div className="flex flex-wrap justify-between gap-2">
              <Button type="button" variant="danger" disabled={!t.customized} busy={reset.isPending} onClick={() => reset.mutate()}>Reset to default</Button>
              <div className="flex gap-2">
                <Button type="button" variant="secondary" disabled={!dirty} onClick={() => setF(toTForm(t))}>Undo changes</Button>
                <Button type="submit" busy={save.isPending} disabled={!dirty}>Save message</Button>
              </div>
            </div>
          </form>
        </Card>
        <TestSendCard templateKey={t.key} title="Send me this message" />
      </div>
      <Preview title="Preview with sample details" body={{ key: t.key, subject: f.subject, body: f.body, button_label: f.button_label || null }} />
    </div>
  );
}

// ------------------------------------------------------------------ log

function LogTab() {
  const q = useQuery({ queryKey: K.log, queryFn: () => call(api.GET("/api/v1/mail/log", { params: { query: { limit: 100 } } })), refetchInterval: 15_000 });
  const tone = { sent: "green", failed: "red", skipped: "amber" } as const;
  return (
    <Card title="Recent emails" actions={<span className="text-xs text-slate-500">Message contents are not stored.</span>}>
      {q.error && <Alert>{q.error.message}</Alert>}
      <table className="w-full text-left text-sm">
        <thead className="text-xs uppercase tracking-wide text-slate-500">
          <tr><th className="py-2 pr-4">When</th><th className="py-2 pr-4">To</th><th className="py-2 pr-4">Subject</th><th className="py-2 pr-4">Message</th><th className="py-2">Result</th></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {q.isPending && <EmptyRow cols={5}><Spinner /></EmptyRow>}
          {q.data?.length === 0 && <EmptyRow cols={5}>No emails yet.</EmptyRow>}
          {q.data?.map((r, i) => (
            <tr key={i} className="align-top">
              <td className="whitespace-nowrap py-2 pr-4 text-slate-500">{fmtDate(r.created_at)}</td>
              <td className="py-2 pr-4">{r.to_email}</td>
              <td className="py-2 pr-4">{r.subject}</td>
              <td className="py-2 pr-4 font-mono text-xs text-slate-500">{r.template_key}</td>
              <td className="py-2">
                <Badge tone={tone[r.status as keyof typeof tone] ?? "slate"}>{r.status}</Badge>
                {r.error && <p className="mt-1 max-w-xs text-xs text-slate-500">{r.error}</p>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
