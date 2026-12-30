import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ImageIcon, Mail, Server } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useCan } from "@/app/access";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { ServerFields, toBody, type SForm } from "@/modules/mail/MailPage";
import { useFmt } from "@/modules/dashboard/widgets";
import { useCapacity } from "./campaigns";
import { Alert, Badge, Button, Card, Check, Field, Spinner, cx, fmtDate } from "@/ui";

type MM = Schemas["MarketingMailOut"];
type Tab = "brand" | "server";
const KEY = ["campaigns", "mail-settings"] as const;
const TABS: Tab[] = ["brand", "server"];

/** /campaigns/mail-settings — how campaign emails are sent and what brand they carry. Every
 *  value is optional; empty ones come from Settings > Email and Branding. */
export function MailSettingsPage() {
  const t = useT();
  const q = useQuery({ queryKey: KEY, queryFn: () => call(api.GET("/api/v1/campaigns/mail-settings")) });
  const canEdit = useCan("campaigns.manage");
  const [tab, setTab] = useState<Tab>(() => (location.hash.slice(1) as Tab) || "brand");
  const choose = (x: Tab) => { setTab(x); history.replaceState(null, "", `#${x}`); };
  return (
    <>
      <PageHeader refresh title={t("campaigns.mm.title")} subtitle={t("campaigns.mm.subtitle")} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : (
        <div className="space-y-6">
          <InUse m={q.data} />
          <div role="tablist" data-tour="mm-tabs" className="flex gap-1 border-b border-slate-200">
            {TABS.map((x) => (
              <button key={x} role="tab" aria-selected={tab === x} onClick={() => choose(x)}
                className={cx("-mb-px border-b-2 px-4 py-2 text-sm font-medium",
                  tab === x ? "border-brand text-brand" : "border-transparent text-slate-500 hover:text-slate-800")}>
                {t(`campaigns.mm.tabs.${x}`)}
              </button>
            ))}
          </div>
          <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
            <div className="space-y-6">
              {tab === "brand" ? <BrandTab m={q.data} canEdit={canEdit} /> : <><ServerTab m={q.data} canEdit={canEdit} /><DailyLimitCard m={q.data} canEdit={canEdit} /><BounceCard canEdit={canEdit} /></>}
            </div>
            <div className="space-y-6">
              {canEdit && <TestCard disabled={q.data.in_use.server === "none"} />}
              <Card title={t("campaigns.mm.howTitle")}>
                <p className="text-sm text-slate-600">{t("campaigns.mm.howText")}</p>
                <p className="mt-2 text-sm text-slate-600">
                  {t("campaigns.mm.mainLinks")}{" "}
                  <Link className="text-brand underline" to="/settings/mail">{t("campaigns.mm.mainMail")}</Link>{" · "}
                  <Link className="text-brand underline" to="/settings/branding">{t("campaigns.mm.mainBranding")}</Link>
                </p>
              </Card>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------------ what's in use now

function Source({ own }: { own: boolean }) {
  const t = useT();
  return own ? <Badge tone="blue">{t("campaigns.mm.fromMarketing")}</Badge> : <Badge>{t("campaigns.mm.fromMain")}</Badge>;
}

function InUse({ m }: { m: MM }) {
  const t = useT();
  const u = m.in_use;
  const own = (f: string) => u.own.includes(f);
  const tile = (icon: ReactNode, label: string, value: ReactNode, source: ReactNode) => (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex items-center justify-between gap-2 text-xs font-medium uppercase tracking-wide text-slate-500">
        <span className="flex items-center gap-1.5">{icon}{label}</span>{source}
      </div>
      <div className="mt-2 min-w-0 text-sm text-slate-800">{value}</div>
    </div>
  );
  const logo = (url: string | null | undefined, dark: boolean) => (
    <div className={cx("flex h-14 flex-1 items-center justify-center rounded-lg border", dark ? "border-slate-800" : "border-slate-200")}
      style={{ background: dark ? "linear-gradient(160deg, #132a5c, #050b1e)" : "#ffffff" }}>
      {url ? <img src={url} alt="" className="max-h-10 max-w-[80%] object-contain" />
        : <span className={cx("text-xs", dark ? "text-slate-400" : "text-slate-400")}>{t("common.none")}</span>}
    </div>
  );
  return (
    <section data-tour="mm-in-use" aria-label={t("campaigns.mm.inUse")}>
      <h2 className="mb-2 text-sm font-semibold text-slate-700">{t("campaigns.mm.inUse")}</h2>
      <div className="grid gap-3 md:grid-cols-3">
        {tile(<Server className="size-3.5" />, t("campaigns.mm.server"),
          u.server === "none"
            ? <span className="font-semibold text-amber-700">{t("campaigns.mm.noServer")}</span>
            : <><div className="text-lg font-semibold">{u.server === "marketing" ? t("campaigns.mm.ownServer") : t("campaigns.mm.mainServer")}</div>
              <div className="truncate text-slate-500">{m.main.server_owner && u.server === "main" ? `${m.main.server_owner} · ` : ""}{u.from_email}</div></>,
          u.server === "none" ? null : <Source own={u.server === "marketing"} />)}
        {tile(<Mail className="size-3.5" />, t("campaigns.mm.sendsAs"),
          <><div className="truncate text-lg font-semibold">{u.from_name}</div>
            <div className="truncate text-slate-500">{u.reply_to ? t("campaigns.mm.repliesTo", { email: u.reply_to }) : t("campaigns.mm.noReplyTo")}</div></>,
          <Source own={own("from_name") || own("brand_name")} />)}
        {tile(<ImageIcon className="size-3.5" />, t("campaigns.mm.logos"),
          <div className="flex gap-2">{logo(u.logo_url, false)}{logo(u.logo_dark_url, true)}</div>,
          <Source own={own("logo_file") || own("logo_dark_file")} />)}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ sender and brand

type DForm = { brand_name: string; from_name: string; reply_to: string; support_email: string; address: string; website: string; app_store_url: string; play_store_url: string; footer_reason: string; view_text: string; unsubscribe_text: string; hide_view_link: boolean; hide_reason: boolean };
const toDForm = (m: MM): DForm => ({
  brand_name: m.brand_name ?? "", from_name: m.from_name ?? "", reply_to: m.reply_to ?? "",
  support_email: m.support_email ?? "", address: m.address ?? "", website: m.website ?? "",
  app_store_url: m.app_store_url ?? "", play_store_url: m.play_store_url ?? "",
  footer_reason: m.footer_reason ?? "", view_text: m.view_text ?? "", unsubscribe_text: m.unsubscribe_text ?? "",
  hide_view_link: m.hide_view_link ?? false,
  hide_reason: m.hide_reason ?? false,
});

function BrandTab({ m, canEdit }: { m: MM; canEdit: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const [f, setF] = useState<DForm>(() => toDForm(m));
  const save = useMutation({
    mutationFn: (body: DForm) => call(api.PUT("/api/v1/campaigns/mail-settings/details", {
      body: Object.fromEntries(Object.entries(body).map(([k, v]) => [k, typeof v === "string" ? v.trim() || null : v])) as never,
    })),
    onSuccess: (r) => { qc.setQueryData(KEY, r); setF(toDForm(r)); },
  });
  const input = (k: keyof DForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setF({ ...f, [k]: e.target.value }); save.reset(); };
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(f); };
  const main = m.main;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2" data-tour="mm-logos">
        <LogoCard kind="light" own={m.logo_url ?? null} main={main.logo_url ?? null} canEdit={canEdit} />
        <LogoCard kind="dark" own={m.logo_dark_url ?? null} main={main.logo_dark_url ?? null} canEdit={canEdit} />
      </div>
      <Card title={t("campaigns.mm.details")}>
        <form className="space-y-4" onSubmit={submit} data-tour="mm-details">
          <p className="text-sm text-slate-500">{t("campaigns.mm.detailsHint")}</p>
          <fieldset disabled={!canEdit} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t("campaigns.mm.brandName")} maxLength={100} value={f.brand_name} onChange={input("brand_name")} placeholder={main.brand_name} hint={t("campaigns.mm.brandNameHint")} />
              <Field label={t("mail.fromName")} maxLength={100} value={f.from_name} onChange={input("from_name")} placeholder={main.from_name || f.brand_name || main.brand_name} hint={t("campaigns.mm.fromNameHint")} />
              <Field label={t("mail.replyTo")} type="email" value={f.reply_to} onChange={input("reply_to")} placeholder={main.reply_to ?? "offers@yourcompany.com"} hint={t("campaigns.mm.replyToHint")} />
              <Field label={t("campaigns.mm.supportEmail")} type="email" value={f.support_email} onChange={input("support_email")} placeholder={main.support_email ?? "help@yourcompany.com"} hint={t("campaigns.mm.tagHint", { tag: "{{support_email}}" })} />
              <Field label={t("campaigns.mm.website")} maxLength={300} value={f.website} onChange={input("website")} placeholder="https://yourcompany.com" hint={t("campaigns.mm.tagHint", { tag: "{{website}}" })} />
              <Field label={t("campaigns.mm.appStore")} maxLength={500} value={f.app_store_url} onChange={input("app_store_url")} placeholder="https://apps.apple.com/app/..." hint={t("campaigns.mm.storeHint")} />
              <Field label={t("campaigns.mm.playStore")} maxLength={500} value={f.play_store_url} onChange={input("play_store_url")} placeholder="https://play.google.com/store/apps/details?id=..." hint={t("campaigns.mm.storeHint")} />
            </div>
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-slate-700">{t("campaigns.mm.address")}</span>
              <textarea rows={2} maxLength={300} value={f.address} onChange={input("address")} placeholder={t("campaigns.mm.addressPlaceholder")}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <span className="mt-1 block text-xs text-slate-500">{t("campaigns.mm.addressHint", { tag: "{{company_address}}" })}</span>
            </label>
            <div className="space-y-3 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200" data-tour="mm-footer">
              <div>
                <div className="text-sm font-medium text-slate-800">{t("campaigns.mm.footer")}</div>
                <p className="text-xs text-slate-500">{t("campaigns.mm.footerHint")}</p>
              </div>
              <label className="block text-sm">
                <span className="mb-1 block font-medium text-slate-700">{t("campaigns.mm.footerReason")}</span>
                <textarea rows={2} maxLength={300} value={f.footer_reason} onChange={input("footer_reason")} placeholder={main.footer_reason} disabled={f.hide_reason}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:opacity-50" />
                <span className="mt-1 block text-xs text-slate-500">{t("campaigns.mm.footerReasonHint", { tag: "{sender}" })}</span>
              </label>
              <label className="-mt-2 flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={f.hide_reason} onChange={(e) => { setF({ ...f, hide_reason: e.target.checked }); save.reset(); }} className="size-4 rounded border-slate-300" />
                {t("campaigns.mm.hideReason")}
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Field label={t("campaigns.mm.viewText")} maxLength={60} value={f.view_text} onChange={input("view_text")} placeholder={main.view_text} disabled={f.hide_view_link} />
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input type="checkbox" checked={f.hide_view_link} onChange={(e) => { setF({ ...f, hide_view_link: e.target.checked }); save.reset(); }} className="size-4 rounded border-slate-300" />
                    {t("campaigns.mm.hideViewLink")}
                  </label>
                </div>
                <Field label={t("campaigns.mm.unsubscribeText")} maxLength={60} value={f.unsubscribe_text} onChange={input("unsubscribe_text")} placeholder={main.unsubscribe_text} hint={t("campaigns.mm.unsubscribeHint")} />
              </div>
              <div className="rounded-lg bg-white px-3 py-3 text-center text-xs leading-relaxed text-slate-500 ring-1 ring-slate-200">
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">{t("campaigns.mm.footerPreview")}</div>
                {!f.hide_reason && <>{(f.footer_reason.trim() || main.footer_reason).replaceAll("{sender}", f.brand_name.trim() || main.brand_name)}<br /></>}
                {!f.hide_view_link && <><span className="underline">{f.view_text.trim() || main.view_text}</span> &nbsp;·&nbsp; </>}<span className="underline">{f.unsubscribe_text.trim() || main.unsubscribe_text}</span>
              </div>
            </div>
          </fieldset>
          {save.error && <Alert>{save.error.message}</Alert>}
          {save.isSuccess && <Alert tone="success">{t("campaigns.mm.saved")}</Alert>}
          {canEdit && <div className="flex justify-end"><Button type="submit" busy={save.isPending}>{t("common.save")}</Button></div>}
        </form>
      </Card>
    </>
  );
}

function LogoCard({ kind, own, main, canEdit }: { kind: "light" | "dark"; own: string | null; main: string | null; canEdit: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: (file: File) => {
      const body = new FormData();
      body.append("file", file);
      return call(api.POST("/api/v1/campaigns/mail-settings/logo/{kind}", { params: { path: { kind } }, body: body as never, bodySerializer: (b) => b as unknown as FormData }));
    },
    onSuccess: (r) => qc.setQueryData(KEY, r),
  });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/campaigns/mail-settings/logo/{kind}", { params: { path: { kind } } })),
    onSuccess: (r) => qc.setQueryData(KEY, r),
  });
  const shown = own ?? main;
  const dark = kind === "dark";
  return (
    <Card title={t(`campaigns.mm.logo.${kind}`)}>
      <div className={cx("flex h-24 items-center justify-center rounded-lg border", dark ? "border-slate-800" : "border-dashed border-slate-300")}
        style={{ background: dark ? "linear-gradient(160deg, #132a5c, #050b1e)" : "#ffffff" }}>
        {shown ? <img src={shown} alt={t(`campaigns.mm.logo.${kind}`)} className={cx("max-h-16 max-w-[70%] object-contain", !own && "opacity-60")} />
          : <span className="text-xs text-slate-400">{t("common.none")}</span>}
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="text-xs text-slate-500">
          {own ? <span className="inline-flex items-center gap-1 text-emerald-700"><CheckCircle2 className="size-3.5" />{t("campaigns.mm.logo.own")}</span>
            : main ? t("campaigns.mm.logo.usingMain") : t("campaigns.mm.logo.noneAnywhere")}
        </span>
        {canEdit && (
          <div className="flex gap-2">
            <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.svg" className="hidden"
              onChange={(e) => { const x = e.target.files?.[0]; if (x) upload.mutate(x); e.target.value = ""; }} />
            <Button variant="secondary" busy={upload.isPending} onClick={() => input.current?.click()}>{own ? t("campaigns.mm.logo.replace") : t("common.upload")}</Button>
            {own && <Button variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>{t("common.remove")}</Button>}
          </div>
        )}
      </div>
      <p className="mt-2 text-xs text-slate-500">{t(`campaigns.mm.logo.${kind}Hint`)}</p>
      {(upload.error ?? remove.error) && <div className="mt-3"><Alert>{(upload.error ?? remove.error)?.message}</Alert></div>}
    </Card>
  );
}

// ------------------------------------------------------------------ sending server

const toServerForm = (m: MM): SForm => ({
  enabled: m.host ? m.server_on : true,
  provider: (m.provider as SForm["provider"]) ?? "smtp",
  host: m.host ?? "",
  port: String(m.port ?? 587),
  security: (m.security as SForm["security"]) ?? "starttls",
  username: m.username ?? "",
  password: "",
  from_email: m.from_email ?? "",
  from_name: "",
  reply_to: "",
});

function ServerTab({ m, canEdit }: { m: MM; canEdit: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const [own, setOwn] = useState(m.server_on);
  const [f, setF] = useState<SForm>(() => toServerForm(m));
  const [result, setResult] = useState<Schemas["TestResult"] | null>(null);
  const formEl = useRef<HTMLFormElement>(null);
  useEffect(() => { setOwn(m.server_on); }, [m.server_on]);
  const body = (on: boolean) => ({ ...toBody({ ...f, enabled: on }), from_name: null, reply_to: null });

  const save = useMutation({
    mutationFn: (on: boolean) => call(api.PUT("/api/v1/campaigns/mail-settings/server", { body: body(on) })),
    onSuccess: (r, on) => { qc.setQueryData(KEY, r); setF(toServerForm(r)); if (on) test.mutate(); },
  });
  const test = useMutation({
    mutationFn: () => call(api.POST("/api/v1/campaigns/mail-settings/server/test", { body: body(true) })),
    onMutate: () => setResult(null),
    onSuccess: (r) => { setResult(r); qc.invalidateQueries({ queryKey: KEY }); },
  });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/campaigns/mail-settings/server")),
    onSuccess: (r) => { qc.setQueryData(KEY, r); setF(toServerForm(r)); setOwn(false); setResult(null); },
  });
  const turn = (on: boolean) => {
    setOwn(on);
    // Switching off a saved server keeps its details but sends through the main settings.
    if (!on && m.server_on && m.host) save.mutate(false);
  };
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(true); };
  const needsPassword = !m.password_set || (!!m.host && (f.host !== (m.host ?? "") || f.username !== (m.username ?? "")));
  const main = m.main;

  return (
    <Card title={t("campaigns.mm.serverTitle")}>
      <div className="space-y-5">
        <div data-tour="mm-server-switch">
          <Check label={t("campaigns.mm.useOwn")} hint={t("campaigns.mm.useOwnHint")} checked={own} disabled={!canEdit} onChange={turn} />
        </div>
        {!own && (
          <Alert tone="info">
            {main.from_email
              ? t("campaigns.mm.usingMain", { from: main.from_email, owner: main.server_owner ?? "" })
              : t("campaigns.mm.noMain")}
          </Alert>
        )}
        {own && (
          <form ref={formEl} className="space-y-5" onSubmit={submit}>
            <fieldset disabled={!canEdit} className="space-y-5">
              <ServerFields f={f} setF={(x) => { setF(x); save.reset(); }} needsPassword={needsPassword} passwordSaved={m.password_set} />
            </fieldset>
            {m.host && (
              <p className="text-xs text-slate-500">
                {t("mail.lastTest")}: {m.last_test_at ? <>{m.last_test_ok ? <Badge tone="green">{t("mail.passed")}</Badge> : <Badge tone="red">{t("mail.failed")}</Badge>} {fmtDate(m.last_test_at)}</> : t("mail.notTested")}
              </p>
            )}
            {result && (result.ok ? <Alert tone="success">{t("mail.testOk")}</Alert> : <Alert>{result.error}</Alert>)}
            {save.error && <Alert>{save.error.message}</Alert>}
            {canEdit && (
              <div className="flex flex-wrap justify-between gap-2">
                <div>{m.host && <Button type="button" variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>{t("campaigns.mm.removeServer")}</Button>}</div>
                <div className="flex gap-2">
                  <Button type="button" variant="secondary" busy={test.isPending} onClick={() => { if (formEl.current?.reportValidity()) test.mutate(); }}>{t("setup.test")}</Button>
                  <Button type="submit" busy={save.isPending}>{t("common.save")}</Button>
                </div>
              </div>
            )}
          </form>
        )}
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ daily limit

/** How many campaign emails may go out per 24 hours: worked out for Gmail, or typed in. */
function DailyLimitCard({ m, canEdit }: { m: MM; canEdit: boolean }) {
  const t = useT();
  const fmt = useFmt();
  const qc = useQueryClient();
  const cap = useCapacity("").data;
  const [v, setV] = useState(m.daily_limit ? String(m.daily_limit) : "");
  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/campaigns/mail-settings/daily-limit", { body: { daily_limit: v ? Number(v) : null } })),
    onSuccess: (r) => { qc.setQueryData(KEY, r); void qc.invalidateQueries({ queryKey: ["campaigns", "capacity"] }); void qc.invalidateQueries({ queryKey: ["campaigns", "running"] }); },
  });
  if (!cap || cap.kind === "none") return null;
  return (
    <Card title={t("campaigns.mm.limit.title")}>
      <form className="space-y-4" data-tour="mm-limit" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <p className="text-sm text-slate-600">
          {cap.kind === "other" ? t("campaigns.mm.limit.other") : t("campaigns.mm.limit.gmail", { server: fmt.num(cap.server_limit ?? 0), automatic: fmt.num(cap.automatic ?? 0) })}
          {cap.kind !== "other" && cap.shared && ` ${t("campaigns.mm.limit.shared")}`}
        </p>
        <div>
          <div className="flex items-baseline justify-between text-sm">
            <span className="text-slate-600">{t("campaigns.mm.limit.used")}</span>
            <span className="tabular-nums"><b className="text-lg">{fmt.num(cap.sent_last_day)}</b>{cap.daily_limit ? ` / ${fmt.num(cap.daily_limit)}` : ""}</span>
          </div>
          {cap.daily_limit && <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-brand" style={{ width: `${Math.min(100, (100 * cap.sent_last_day) / cap.daily_limit)}%` }} /></div>}
        </div>
        <fieldset disabled={!canEdit}>
          <Field label={t("campaigns.mm.limit.field")} type="number" min={1} max={10000000} value={v} onChange={(e) => { setV(e.target.value); save.reset(); }}
            placeholder={cap.automatic ? fmt.num(cap.automatic) : t("campaigns.mm.limit.none")} hint={t("campaigns.mm.limit.hint")} />
        </fieldset>
        {save.error && <Alert>{save.error.message}</Alert>}
        {save.isSuccess && <Alert tone="success">{t("campaigns.mm.limit.saved")}</Alert>}
        {canEdit && <div className="flex justify-end"><Button type="submit" busy={save.isPending}>{t("common.save")}</Button></div>}
      </form>
    </Card>
  );
}

// ------------------------------------------------------------------ bounced emails

type BB = Schemas["BounceBoxOut"];
const BKEY = [...KEY, "bounces"] as const;

/** Reads the mailbox emails come back to, so bad addresses are marked and left out next time. */
function BounceCard({ canEdit }: { canEdit: boolean }) {
  const q = useQuery({ queryKey: BKEY, queryFn: () => call(api.GET("/api/v1/campaigns/mail-settings/bounces")) });
  // A new sender starts the form afresh.
  return q.data ? <BounceForm key={`${q.data.mailbox}:${q.data.from_email}`} b={q.data} canEdit={canEdit} /> : null;
}

function BounceForm({ b, canEdit }: { b: BB; canEdit: boolean }) {
  const t = useT();
  const fmt = useFmt();
  const qc = useQueryClient();
  const formEl = useRef<HTMLFormElement>(null);
  const [on, setOn] = useState(b.reading);
  const [f, setF] = useState({
    same: !!b.same_login_host && b.same_login, host: b.host ?? "", port: String(b.port ?? 993), username: b.username ?? b.from_email ?? "", password: "",
  });
  const body = (reading: boolean): Schemas["BounceBoxForm"] => ({
    reading, same_login: f.same, host: f.same ? null : f.host.trim() || null, port: f.same ? null : Number(f.port) || null,
    username: f.same ? null : f.username.trim() || null, password: f.same ? null : f.password || null,
  });
  const fresh = () => { test.reset(); save.reset(); check.reset(); };
  const test = useMutation({ mutationFn: () => call(api.POST("/api/v1/campaigns/mail-settings/bounces/test", { body: body(true) })) });
  const save = useMutation({
    mutationFn: (reading: boolean) => call(api.PUT("/api/v1/campaigns/mail-settings/bounces", { body: body(reading) })),
    onSuccess: (r) => { qc.setQueryData(BKEY, r); setF((x) => ({ ...x, password: "" })); test.reset(); },
  });
  const check = useMutation({
    mutationFn: () => call(api.POST("/api/v1/campaigns/mail-settings/bounces/check")),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["campaigns"] }),
  });
  const turn = (v: boolean) => { setOn(v); fresh(); if (!v && b.reading) save.mutate(false); };
  const set = (k: "host" | "port" | "username" | "password") => (e: React.ChangeEvent<HTMLInputElement>) => { setF({ ...f, [k]: e.target.value }); fresh(); };
  const kept = b.password_set && f.host.trim().toLowerCase() === (b.host ?? "") && f.username.trim() === (b.username ?? "");
  if (b.mailbox === "none") return null;
  return (
    <Card title={t("campaigns.bounce.title")}>
      <div className="space-y-4" data-tour="mm-bounces">
        <p className="text-sm text-slate-600">{t("campaigns.bounce.text", { email: b.from_email ?? "" })}</p>
        {b.mailbox === "above" ? (
          <Alert tone="info">{t(b.reading ? "campaigns.bounce.aboveOn" : "campaigns.bounce.aboveOff", { owner: b.owner ?? "" })}</Alert>
        ) : (
          <>
            <Check label={t("campaigns.bounce.on")} hint={t("campaigns.bounce.onHint")} checked={on} disabled={!canEdit} onChange={turn} />
            {on && (
              <form ref={formEl} className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(true); }}>
                <fieldset disabled={!canEdit} className="space-y-4">
                  {b.same_login_host && (
                    <Check label={t("campaigns.bounce.same")} hint={t("campaigns.bounce.sameHint", { host: b.same_login_host })} checked={f.same} disabled={!canEdit} onChange={(v) => { setF({ ...f, same: v }); fresh(); }} />
                  )}
                  {!f.same && (
                    <>
                      <p className="text-sm text-slate-500">{t("campaigns.bounce.loginHint", { email: b.from_email ?? "" })}</p>
                      <div className="grid gap-4 sm:grid-cols-[1fr_120px]">
                        <Field label={t("campaigns.bounce.host")} required maxLength={253} value={f.host} onChange={set("host")} placeholder="imap.gmail.com" hint={t("campaigns.bounce.hostHint")} />
                        <Field label={t("campaigns.bounce.port")} type="number" min={1} max={65535} required value={f.port} onChange={set("port")} />
                      </div>
                      <div className="grid gap-4 sm:grid-cols-2">
                        <Field label={t("campaigns.bounce.username")} required maxLength={254} autoComplete="off" value={f.username} onChange={set("username")} />
                        <Field label={t("campaigns.bounce.password")} type="password" required={!kept} maxLength={500} autoComplete="new-password" value={f.password} onChange={set("password")}
                          placeholder={kept ? "••••••••" : ""} hint={t(kept ? "campaigns.bounce.passwordKept" : "campaigns.bounce.passwordHint")} />
                      </div>
                    </>
                  )}
                </fieldset>
                {b.reading && (
                  <div className="rounded-xl bg-slate-50 p-3 text-sm text-slate-600 ring-1 ring-slate-200">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span><b className="mr-1 text-lg tabular-nums text-slate-900">{fmt.num(b.found)}</b>{t("campaigns.bounce.found")}</span>
                      <span className="text-xs">{b.last_check_at ? <>{b.last_ok ? <Badge tone="green">{t("campaigns.bounce.reading")}</Badge> : <Badge tone="red">{t("campaigns.bounce.notReading")}</Badge>} {t("campaigns.bounce.lastCheck", { at: fmtDate(b.last_check_at) })}</> : t("campaigns.bounce.notYet")}</span>
                    </div>
                    {b.last_error && <p className="mt-1 break-words text-xs text-red-600">{b.last_error}</p>}
                  </div>
                )}
                {test.data && (test.data.ok ? <Alert tone="success">{t("campaigns.bounce.testOk")}</Alert> : <Alert>{test.data.error}</Alert>)}
                {check.data && (check.data.ok ? <Alert tone="success">{t("campaigns.bounce.checked", { count: check.data.new })}</Alert> : <Alert>{check.data.error}</Alert>)}
                {(save.error || test.error || check.error) && <Alert>{(save.error ?? test.error ?? check.error)?.message}</Alert>}
                {save.isSuccess && b.reading && <Alert tone="success">{t("campaigns.bounce.saved")}</Alert>}
                {canEdit && (
                  <div className="flex flex-wrap justify-end gap-2">
                    {b.reading && <Button type="button" variant="secondary" busy={check.isPending} onClick={() => { fresh(); check.mutate(); }}>{t("campaigns.bounce.checkNow")}</Button>}
                    <Button type="button" variant="secondary" busy={test.isPending} onClick={() => { if (formEl.current?.reportValidity()) test.mutate(); }}>{t("setup.test")}</Button>
                    <Button type="submit" busy={save.isPending}>{t("common.save")}</Button>
                  </div>
                )}
              </form>
            )}
            {!on && save.error && <Alert>{save.error.message}</Alert>}
          </>
        )}
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ test email

function TestCard({ disabled }: { disabled: boolean }) {
  const t = useT();
  const me = useMe().data;
  const [to, setTo] = useState("");
  const send = useMutation({
    mutationFn: () => call(api.POST("/api/v1/campaigns/mail-settings/test-send", { body: { to: to || null } })),
  });
  return (
    <Card title={t("campaigns.mm.testTitle")}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); send.mutate(); }} data-tour="mm-test">
        <p className="text-xs text-slate-500">{t("campaigns.mm.testHint")}</p>
        <Field label={t("mail.sendTo")} type="email" value={to} onChange={(e) => { setTo(e.target.value); send.reset(); }} placeholder={me?.email ?? "you@example.com"} />
        {send.data && (send.data.ok ? <Alert tone="success">{t("mail.sentCheck", { email: to || me?.email })}</Alert> : <Alert>{send.data.error}</Alert>)}
        {send.error && <Alert>{send.error.message}</Alert>}
        <Button type="submit" disabled={disabled} busy={send.isPending}>{t("mail.sendTest")}</Button>
      </form>
    </Card>
  );
}
