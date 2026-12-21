import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, call, type Branding } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { BrandMark } from "@/app/BrandingProvider";
import { keys, useMe } from "@/app/queries";
import { LANGUAGES, useT } from "@/i18n";
import { Alert, Button, Card, Field, Select, Spinner, cx } from "@/ui";

type Form = {
  platform_name: string;
  primary_color: string;
  accent_color: string;
  login_title: string;
  login_subtitle: string;
  support_email: string;
  custom_domain: string;
  default_language: string;
  own_login_page: boolean;
};

const toForm = (b: Branding): Form => ({
  platform_name: b.platform_name,
  primary_color: b.primary_color,
  accent_color: b.accent_color,
  login_title: b.login_title ?? "",
  login_subtitle: b.login_subtitle ?? "",
  support_email: b.support_email ?? "",
  custom_domain: b.custom_domain ?? "",
  default_language: b.default_language ?? "",
  own_login_page: b.own_login_page ?? false,
});

export function BrandingPage() {
  const t = useT();
  const qc = useQueryClient();
  const { data: me } = useMe();
  const canEdit = !!me?.permissions.includes("branding.manage");
  const branding = useQuery({ queryKey: keys.branding, queryFn: () => call(api.GET("/api/v1/branding")) });
  const [form, setForm] = useState<Form | null>(null);
  useEffect(() => {
    if (branding.data && !form) setForm(toForm(branding.data));
  }, [branding.data, form]);

  const refresh = (b: Branding) => {
    qc.setQueryData(keys.branding, b);
    qc.setQueryData(keys.currentBranding, b);
  };
  const save = useMutation({
    mutationFn: (f: Form) =>
      call(api.PUT("/api/v1/branding", {
        body: { ...f, login_title: f.login_title || null, login_subtitle: f.login_subtitle || null, support_email: f.support_email || null, custom_domain: f.custom_domain || null, default_language: f.default_language || null },
      })),
    onSuccess: refresh,
  });

  if (branding.isPending || !form) return <Spinner />;
  if (branding.error) return <Alert>{branding.error.message}</Alert>;

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(form);
  };
  const isPartner = me?.tenant_type !== "platform";
  const preview: Branding = { ...branding.data, ...form, login_title: form.login_title || null, login_subtitle: form.login_subtitle || null, support_email: form.support_email || null, custom_domain: form.custom_domain || null, default_language: form.default_language || null };

  return (
    <>
      <PageHeader title={t("branding.title")} subtitle={t("branding.subtitle", { account: me?.tenant_name ?? t("branding.yourAccount") })} />
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <Card title={t("branding.details")}>
          <form className="space-y-4" onSubmit={submit}>
            <fieldset disabled={!canEdit} className="space-y-4">
              <Field label={t("branding.platformName")} name="platform_name" required maxLength={100} value={form.platform_name} onChange={set("platform_name")} />
              <div className="grid grid-cols-2 gap-4">
                <ColorField label={t("branding.primaryColour")} value={form.primary_color} onChange={(v) => setForm({ ...form, primary_color: v })} />
                <ColorField label={t("branding.panelColour")} value={form.accent_color} onChange={(v) => setForm({ ...form, accent_color: v })} />
              </div>
              <Field label={t("branding.headline")} name="login_title" maxLength={150} value={form.login_title} onChange={set("login_title")} placeholder={form.platform_name} />
              <Field label={t("branding.tagline")} name="login_subtitle" maxLength={255} value={form.login_subtitle} onChange={set("login_subtitle")} />
              <Field label={t("branding.supportEmail")} name="support_email" type="email" value={form.support_email} onChange={set("support_email")} hint={t("branding.supportEmailHint")} />
              <div>
                <Select label={t("branding.language")} name="default_language" value={form.default_language}
                  onChange={(e) => setForm({ ...form, default_language: e.target.value })}
                  options={[
                    { value: "", label: t("branding.languageInherit") },
                    ...LANGUAGES.filter((l) => l.code in (branding.data.languages ?? {})).map((l) => ({ value: l.code, label: l.name })),
                  ]} />
                <span className="mt-1.5 block text-xs text-slate-500">{t("branding.languageHint")}</span>
              </div>
              <Field label={t("branding.customDomain")} name="custom_domain" maxLength={253} value={form.custom_domain} onChange={set("custom_domain")}
                placeholder="portal.example.com" hint={t("branding.customDomainHint")} />
              {isPartner && (
                <label className="flex items-start gap-3 rounded-lg border border-slate-200 p-3 text-sm">
                  <input type="checkbox" className="mt-0.5" checked={form.own_login_page}
                    onChange={(e) => setForm({ ...form, own_login_page: e.target.checked })} />
                  <span>
                    <span className="block font-medium text-slate-900">{t("branding.ownLoginPage")}</span>
                    <span className="mt-0.5 block text-xs text-slate-500">{t("branding.ownLoginPageHint")}</span>
                  </span>
                </label>
              )}
            </fieldset>
            {save.error && <Alert>{save.error.message}</Alert>}
            {save.isSuccess && <Alert tone="success">{t("branding.saved")}</Alert>}
            {canEdit && <div className="flex justify-end"><Button type="submit" busy={save.isPending}>{t("common.saveChanges")}</Button></div>}
          </form>
        </Card>
        <div className="space-y-6">
          <LoginPageCard branding={branding.data} isPartner={isPartner} />
          <Card title={t("common.preview")}>
            <div className="space-y-4">
              <BrandMark branding={preview} />
              <div className="rounded-lg p-4 text-white" style={{ background: form.accent_color }}>
                <p className="font-semibold">{form.login_title || form.platform_name}</p>
                {form.login_subtitle && <p className="mt-1 text-sm opacity-80">{form.login_subtitle}</p>}
              </div>
              <button type="button" className="w-full rounded-lg px-4 py-2 text-sm font-medium text-white" style={{ background: form.primary_color }}>
                {t("branding.signIn")}
              </button>
            </div>
          </Card>
          <ImageCard kind="logo" title={t("branding.logoLight")} hint={t("branding.logoLightHint")} current={branding.data.logo_url} canEdit={canEdit} onChange={refresh} backdrop="light" />
          <ImageCard kind="logo-dark" title={t("branding.logoDark")} hint={t("branding.logoDarkHint")} current={branding.data.logo_dark_url ?? null} canEdit={canEdit} onChange={refresh} backdrop="dark" />
          <ImageCard kind="favicon" title={t("branding.favicon")} hint={t("branding.faviconHint")} current={branding.data.favicon_url} canEdit={canEdit} onChange={refresh} />
        </div>
      </div>
    </>
  );
}

/** Where this account's people sign in, with the addresses to share. */
function LoginPageCard({ branding, isPartner }: { branding: Branding; isPartner: boolean }) {
  const t = useT();
  const own = branding.own_login_page && (branding.login_addresses?.length ?? 0) > 0;
  const addresses = own ? branding.login_addresses ?? [] : branding.login_url ? [branding.login_url] : [];
  return (
    <Card title={t("branding.loginPage")}>
      <p className="mb-3 text-sm text-slate-600">
        {!isPartner ? t("branding.loginPagePlatform") : own ? t("branding.loginPageOwn") : t("branding.loginPageParent")}
      </p>
      <ul className="space-y-2">
        {addresses.map((url) => <CopyLine key={url} value={url} />)}
      </ul>
    </Card>
  );
}

export function CopyLine({ value }: { value: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(value).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <li className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2">
      <a href={value} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-mono text-xs text-slate-700 hover:underline">{value}</a>
      <button type="button" onClick={copy} className="shrink-0 text-xs font-medium text-brand-ink hover:underline">
        {copied ? t("branding.copied") : t("branding.copy")}
      </button>
    </li>
  );
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const t = useT();
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      <div className="flex items-center gap-2">
        <input type="color" aria-label={t("branding.picker", { label })} value={value} onChange={(e) => onChange(e.target.value.toUpperCase())} className="h-9 w-12 cursor-pointer rounded border border-slate-300" />
        <input value={value} onChange={(e) => onChange(e.target.value)} pattern="#[0-9A-Fa-f]{6}" required className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm" />
      </div>
    </label>
  );
}

function ImageCard({ kind, title, hint, current, canEdit, onChange, backdrop }: {
  kind: "logo" | "logo-dark" | "favicon"; title: string; hint: string; current: string | null; canEdit: boolean; onChange: (b: Branding) => void;
  /** Logos are previewed on the kind of background they are made for. */
  backdrop?: "light" | "dark";
}) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: (file: File) => {
      const body = new FormData();
      body.append("file", file);
      return call(api.POST("/api/v1/branding/{kind}", { params: { path: { kind } }, body: body as never, bodySerializer: (b) => b as unknown as FormData }));
    },
    onSuccess: onChange,
  });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/branding/{kind}", { params: { path: { kind } } })),
    onSuccess: onChange,
  });
  return (
    <Card title={title}>
      <div className="flex items-center gap-4">
        <div className={cx("flex h-16 shrink-0 items-center justify-center rounded border border-dashed border-slate-300", backdrop ? "w-40" : "w-24 bg-slate-50")}
          style={backdrop ? { background: backdrop === "dark" ? "linear-gradient(160deg, #132a5c, #050b1e)" : "#ffffff" } : undefined}>
          {current ? <img src={current} alt={title} className={cx("max-h-14 object-contain", backdrop ? "max-w-36" : "max-w-20")} /> : <span className="text-xs text-slate-400">{t("common.none")}</span>}
        </div>
        {canEdit && (
          <div className="space-x-2">
            <input ref={input} type="file" accept={kind === "favicon" ? ".ico,image/png" : "image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.svg"} className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ""; }} />
            <Button variant="secondary" busy={upload.isPending} onClick={() => input.current?.click()}>{t("common.upload")}</Button>
            {current && <Button variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>{t("common.remove")}</Button>}
          </div>
        )}
      </div>
      <p className="mt-3 text-xs text-slate-500">{hint}</p>
      {(upload.error ?? remove.error) && <div className="mt-3"><Alert>{(upload.error ?? remove.error)?.message}</Alert></div>}
    </Card>
  );
}
