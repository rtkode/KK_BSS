import { useMutation } from "@tanstack/react-query";
import { Check as CheckIcon, Circle, Copy, ExternalLink, Eye, ImageUp, Plus, Power, Store, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Card, Check, Field, Select, Spinner, cx, fmtDate } from "@/ui";
import { PartnerLogo } from "@/modules/network/partners";
import {
  groupFields, initialValue, useShopSaved, useStorefront, useTemplates,
  type SettingField, type Storefront, type Template,
} from "./storefronts";

/** /storefronts/:tenantId: one account's shop. */
export function StorefrontEditor() {
  const t = useT();
  const { tenantId = "" } = useParams();
  const q = useStorefront(tenantId);
  const a = q.data?.account;
  return (
    <div>
      <PageHeader title={a ? (a.own ? t("catalogues.yours", { name: a.name }) : a.name) : t("storefronts.title")}
        icon={a ? <PartnerLogo name={a.name} url={a.logo_url} className="size-12 rounded-2xl text-base" /> : undefined}
        subtitle={t("storefronts.editorSubtitle")} />
      <ShopSetup tenantId={tenantId} />
    </div>
  );
}

type Draft = { template_id: string | null; version_id: string | null; display_name: string; domain: string; settings: Record<string, unknown> };

function draftOf(s: Storefront): Draft {
  const settings: Record<string, unknown> = {};
  for (const f of s.settings_schema) settings[f.key] = initialValue(f, s.settings);
  return { template_id: s.template_id, version_id: s.version_id, display_name: s.display_name ?? "", domain: s.domain ?? "", settings };
}

/** The shop set-up: template, name, address, settings, preview and open/close. Also the
 *  Storefront tab on a partner. */
export function ShopSetup({ tenantId }: { tenantId: string }) {
  const t = useT();
  const q = useStorefront(tenantId);
  const tq = useTemplates();
  const saved = useShopSaved(tenantId);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [flash, setFlash] = useState(false);
  // A new copy of the shop (after a save or a logo upload) resets the form, unless there are
  // unsaved changes: those are kept.
  const base = useRef<string | null>(null);
  useEffect(() => {
    if (!q.data) return;
    const fresh = draftOf(q.data);
    const before = base.current;
    base.current = JSON.stringify(fresh);
    setDraft((d) => (d && before !== null && JSON.stringify(d) !== before ? d : fresh));
  }, [q.data]);

  const save = useMutation({
    mutationFn: (d: Draft) => call(api.PUT("/api/v1/storefronts/{tenant_id}", {
      params: { path: { tenant_id: tenantId } },
      body: { template_id: d.template_id, version_id: d.version_id, display_name: d.display_name, domain: d.domain || null, settings: d.settings },
    })),
    onSuccess: (s) => { saved(s); setDraft(draftOf(s)); setFlash(true); window.setTimeout(() => setFlash(false), 2500); },
  });
  const status = useMutation({
    mutationFn: (enabled: boolean) => call(api.POST("/api/v1/storefronts/{tenant_id}/status", { params: { path: { tenant_id: tenantId } }, body: { enabled } })),
    onSuccess: saved,
  });
  const preview = useMutation({
    mutationFn: () => call(api.POST("/api/v1/storefronts/{tenant_id}/preview", { params: { path: { tenant_id: tenantId } } })),
    onSuccess: (r) => window.open(r.url, "_blank", "noopener"),
  });

  const s = q.data;
  const dirty = useMemo(() => !!(s && draft) && JSON.stringify(draftOf(s)) !== JSON.stringify(draft), [s, draft]);
  if (q.isPending || tq.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  if (tq.error) return <Alert>{tq.error.message}</Alert>;
  if (!s || !draft) return null;

  const edit = s.can_manage;
  const templates = tq.data.templates.filter((x) => x.is_active || x.id === s.template_id);
  const picked = templates.find((x) => x.id === draft.template_id);
  const switched = draft.template_id !== s.template_id;
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });

  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0 space-y-5">
        <Card title={t("storefronts.template")}>
          {templates.length === 0 ? <p className="text-sm text-slate-500">{t("storefronts.noTemplates")}</p> : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 2xl:grid-cols-3">
              {templates.map((x) => (
                <TemplateChoice key={x.id} x={x} picked={x.id === draft.template_id} disabled={!edit}
                  onPick={() => set({ template_id: x.id, version_id: x.id === s.template_id ? s.version_id : x.latest_version_id })} />
              ))}
            </div>
          )}
          {picked && picked.versions.length > 1 && (
            <div className="mt-4 max-w-xs">
              <Select label={t("storefronts.version")} disabled={!edit} value={draft.version_id ?? ""}
                onChange={(e) => set({ version_id: e.target.value })}
                options={picked.versions.map((v, i) => ({ value: v.id, label: i === 0 ? t("storefronts.latest", { version: v.version }) : v.version }))} />
            </div>
          )}
          {s.account.newer_version && !switched && draft.version_id === s.version_id && (
            <p className="mt-3 text-sm text-amber-700">{t("storefronts.newerHint", { version: s.account.newer_version })}</p>
          )}
        </Card>

        <Card title={t("storefronts.details")}>
          <div className="grid gap-4 md:grid-cols-2">
            <Field label={t("storefronts.displayName")} hint={t("storefronts.displayNameHint")} placeholder={s.account.name}
              value={draft.display_name} disabled={!edit} maxLength={120} onChange={(e) => set({ display_name: e.target.value })} />
            <Field label={t("storefronts.domain")} placeholder="shop.example.com" value={draft.domain} disabled={!edit} maxLength={253}
              hint={s.platform_host ? t("storefronts.domainHint", { host: s.platform_host }) : undefined}
              onChange={(e) => set({ domain: e.target.value.trim().toLowerCase() })} />
          </div>
          <div className="mt-5 grid gap-4 border-t border-slate-100 pt-5 md:grid-cols-2">
            <ShopImage s={s} kind="logo" disabled={!edit} />
            <ShopImage s={s} kind="favicon" disabled={!edit} />
          </div>
        </Card>

        {s.template_id && !switched ? (
          s.settings_schema.length > 0 && (
            <SettingsForm fields={s.settings_schema} values={draft.settings} disabled={!edit}
              onChange={(key, v) => set({ settings: { ...draft.settings, [key]: v } })} />
          )
        ) : (
          draft.template_id && <Alert tone="info">{t("storefronts.saveToSettings")}</Alert>
        )}

        {edit && (
          <div className="sticky bottom-0 z-10 -mx-1 flex items-center justify-end gap-3 rounded-2xl bg-paper/90 px-1 py-3 backdrop-blur">
            {save.error && <span className="mr-auto text-sm text-red-700">{save.error.message}</span>}
            {flash && !dirty && <span className="mr-auto text-sm text-green-700">{t("common.saved")}</span>}
            <Button variant="secondary" disabled={!dirty || save.isPending} onClick={() => setDraft(draftOf(s))}>{t("common.discard")}</Button>
            <Button disabled={!dirty || !draft.template_id} busy={save.isPending} onClick={() => save.mutate(draft)}>{t("common.saveChanges")}</Button>
          </div>
        )}
      </div>

      <aside className="space-y-5">
        <StatusCard s={s} dirty={dirty} busy={status.isPending} previewing={preview.isPending}
          onStatus={(v) => status.mutate(v)} onPreview={() => preview.mutate()} />
        {(status.error || preview.error) && <Alert>{(status.error ?? preview.error)!.message}</Alert>}
      </aside>
    </div>
  );
}

function TemplateChoice({ x, picked, disabled, onPick }: { x: Template; picked: boolean; disabled: boolean; onPick: () => void }) {
  const t = useT();
  return (
    <button type="button" disabled={disabled && !picked} onClick={onPick} aria-pressed={picked}
      className={cx("overflow-hidden rounded-xl bg-white text-left ring-1 transition disabled:cursor-default",
        picked ? "ring-2 ring-brand" : "ring-slate-200 hover:ring-slate-300 disabled:opacity-60")}>
      <div className="relative aspect-[16/10] bg-slate-100">
        {x.preview_url ? <img src={x.preview_url} alt="" className="size-full object-cover object-top" /> : <Store className="absolute inset-0 m-auto size-8 text-slate-300" />}
        {picked && <span className="absolute right-2 top-2 grid size-6 place-items-center rounded-full bg-brand text-white"><CheckIcon className="size-4" /></span>}
      </div>
      <div className="p-2.5">
        <p className="text-sm font-semibold text-slate-900">{x.name} <span className="font-normal text-slate-500">{x.latest_version}</span></p>
        {x.description && <p className="line-clamp-2 text-xs text-slate-500">{x.description}</p>}
        {!x.is_active && <p className="text-xs text-amber-700">{t("storefronts.notOffered")}</p>}
      </div>
    </button>
  );
}

function StatusCard({ s, dirty, busy, previewing, onStatus, onPreview }: {
  s: Storefront; dirty: boolean; busy: boolean; previewing: boolean; onStatus: (v: boolean) => void; onPreview: () => void;
}) {
  const t = useT();
  const ready = s.checks.every((c) => c.done);
  return (
    <Card>
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold text-slate-900">{t("storefronts.status")}</h2>
        {s.open ? <Badge tone="green">{t("storefronts.open")}</Badge> : s.enabled ? <Badge tone="amber">{t("storefronts.paused")}</Badge> : <Badge>{t("storefronts.closed")}</Badge>}
      </div>
      <p className="mt-1 text-sm text-slate-500">
        {s.open ? t("storefronts.openSince", { date: fmtDate(s.opened_at) }) : s.enabled ? t("storefronts.pausedHint") : t("storefronts.closedHint")}
      </p>

      <ul className="mt-4 space-y-1.5">
        {s.checks.map((c) => (
          <li key={c.key} className="flex items-start gap-2 text-sm">
            {c.done ? <CheckIcon className="mt-0.5 size-4 shrink-0 text-green-600" /> : <Circle className="mt-0.5 size-4 shrink-0 text-slate-300" />}
            <span className={c.done ? "text-slate-700" : "text-slate-500"}>{t(`storefronts.checks.${c.key}`)}</span>
          </li>
        ))}
      </ul>

      {s.open && !ready && <div className="mt-3"><Alert>{t("storefronts.openButIncomplete")}</Alert></div>}

      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="secondary" disabled={!s.version_id || dirty} busy={previewing} onClick={onPreview}
          title={dirty ? t("storefronts.saveFirst") : undefined}>
          <Eye className="size-4" />{t("storefronts.preview")}
        </Button>
        {s.can_manage && (s.enabled
          ? <Button variant="danger" busy={busy} onClick={() => onStatus(false)}><X className="size-4" />{t("storefronts.close")}</Button>
          : <Button disabled={!ready || dirty} busy={busy} onClick={() => onStatus(true)}><Power className="size-4" />{t("storefronts.openShop")}</Button>)}
      </div>

      <div className="mt-5 border-t border-slate-100 pt-4">
        <h3 className="text-xs font-medium uppercase tracking-wide text-slate-500">{t("storefronts.addresses")}</h3>
        <ul className="mt-2 space-y-1.5">
          {s.addresses.map((u) => <Address key={u} url={u} live={s.open} />)}
        </ul>
        {!s.store_domain && <p className="mt-2 text-xs text-slate-500">{t("storefronts.noStoreDomain")}</p>}
      </div>
      {s.updated_at && <p className="mt-4 text-xs text-slate-400">{t("storefronts.updated", { date: fmtDate(s.updated_at), who: s.updated_by ?? "—" })}</p>}
    </Card>
  );
}

function Address({ url, live }: { url: string; live: boolean }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <li className="flex items-center gap-1.5 text-sm">
      {live
        ? <a href={url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-brand hover:underline">{url}<ExternalLink className="ml-1 inline size-3.5" /></a>
        : <span className="min-w-0 flex-1 truncate text-slate-600">{url}</span>}
      <button type="button" title={t("common.copy")} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        onClick={() => { void navigator.clipboard?.writeText(url); setCopied(true); window.setTimeout(() => setCopied(false), 1500); }}>
        {copied ? <CheckIcon className="size-4 text-green-600" /> : <Copy className="size-4" />}
      </button>
    </li>
  );
}

function SettingsForm({ fields, values, disabled, onChange }: {
  fields: SettingField[]; values: Record<string, unknown>; disabled: boolean; onChange: (key: string, v: unknown) => void;
}) {
  const t = useT();
  const groups = groupFields(fields, t("storefronts.otherSettings"));
  const [open, setOpen] = useState(groups[0]?.[0] ?? "");
  const current = groups.find(([g]) => g === open) ?? groups[0];
  if (!current) return null;
  return (
    <Card title={t("storefronts.content")}>
      <p className="-mt-1 mb-4 text-sm text-slate-500">{t("storefronts.contentHint")}</p>
      <div className="mb-5 flex flex-wrap gap-1 border-b border-slate-200">
        {groups.map(([g, fs]) => (
          <button key={g} type="button" onClick={() => setOpen(g)}
            className={cx("-mb-px border-b-2 px-3 py-2 text-sm font-medium", g === current[0] ? "border-brand text-brand" : "border-transparent text-slate-500 hover:text-slate-800")}>
            {g} <span className="text-xs text-slate-400">{fs.length}</span>
          </button>
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {current[1].map((f) => <SettingInput key={f.key} f={f} value={values[f.key]} disabled={disabled} onChange={(v) => onChange(f.key, v)} />)}
      </div>
    </Card>
  );
}

const INPUT = "block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 hover:border-slate-400 focus:border-brand focus:ring-4 focus:ring-brand/15 disabled:bg-slate-50";

function SettingInput({ f, value, disabled, onChange }: { f: SettingField; value: unknown; disabled: boolean; onChange: (v: unknown) => void }) {
  const t = useT();
  const text = typeof value === "string" ? value : "";
  const placeholder = typeof f.default === "string" ? f.default : undefined;
  const label = <span className="mb-1.5 block text-sm font-medium text-slate-700">{f.label}</span>;
  const help = f.help && <span className="mt-1.5 block text-xs text-slate-500">{f.help}</span>;
  const max = f.max_length ?? undefined;

  if (f.type === "boolean") {
    return <div className="md:col-span-2"><Check label={f.label} hint={f.help ?? undefined} checked={value === true} disabled={disabled} onChange={onChange} /></div>;
  }
  if (f.type === "textarea") {
    return (
      <label className="block md:col-span-2">{label}
        <textarea className={cx(INPUT, "min-h-20")} rows={3} value={text} placeholder={placeholder} disabled={disabled} maxLength={max} onChange={(e) => onChange(e.target.value)} />
        {help}
      </label>
    );
  }
  if (f.type === "color") {
    const ok = /^#[0-9a-fA-F]{6}$/.test(text);
    return (
      <label className="block">{label}
        <div className="flex items-center gap-2">
          <input type="color" className="h-9 w-11 cursor-pointer rounded-lg border border-slate-300 bg-white p-1" value={ok ? text : "#000000"} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
          <input className={INPUT} value={text} placeholder={placeholder} disabled={disabled} maxLength={7} onChange={(e) => onChange(e.target.value)} />
        </div>
        {help}
      </label>
    );
  }
  if (f.type === "select") {
    return (
      <label className="block">{label}
        <select className={INPUT} value={text} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
          {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
        {help}
      </label>
    );
  }
  if (f.type === "list") {
    const rows = Array.isArray(value) ? (value as Record<string, string>[]) : [];
    const put = (next: Record<string, string>[]) => onChange(next);
    return (
      <div className="md:col-span-2">
        {label}
        <div className="space-y-2">
          {rows.map((row, i) => (
            <div key={i} className="flex items-start gap-2 rounded-xl bg-slate-50 p-2.5">
              <span className="mt-2 w-5 shrink-0 text-right text-xs tabular-nums text-slate-400">{i + 1}</span>
              <div className="grid min-w-0 flex-1 gap-2 md:grid-cols-2">
                {f.fields.map((sub) => sub.type === "textarea" ? (
                  <textarea key={sub.key} className={cx(INPUT, "md:col-span-2")} rows={2} placeholder={sub.label} aria-label={sub.label} disabled={disabled}
                    maxLength={sub.max_length ?? undefined} value={row[sub.key] ?? ""} onChange={(e) => put(rows.map((r, j) => j === i ? { ...r, [sub.key]: e.target.value } : r))} />
                ) : (
                  <input key={sub.key} className={INPUT} placeholder={sub.label} aria-label={sub.label} disabled={disabled}
                    maxLength={sub.max_length ?? undefined} value={row[sub.key] ?? ""} onChange={(e) => put(rows.map((r, j) => j === i ? { ...r, [sub.key]: e.target.value } : r))} />
                ))}
              </div>
              {!disabled && (
                <button type="button" title={t("common.remove")} onClick={() => put(rows.filter((_, j) => j !== i))}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="size-4" /></button>
              )}
            </div>
          ))}
          {!disabled && rows.length < f.max_items && (
            <button type="button" onClick={() => put([...rows, Object.fromEntries(f.fields.map((x) => [x.key, ""]))])}
              className="inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline"><Plus className="size-4" />{t("storefronts.addRow")}</button>
          )}
        </div>
        {help}
      </div>
    );
  }
  const type = f.type === "email" ? "email" : f.type === "url" ? "url" : f.type === "phone" ? "tel" : "text";
  return (
    <label className="block">{label}
      <input type={type} className={INPUT} value={text} placeholder={placeholder} disabled={disabled} maxLength={max} onChange={(e) => onChange(e.target.value)} />
      {help}
    </label>
  );
}

/** The shop's own logo or browser-tab icon: upload, replace, or go back to the account's. */
function ShopImage({ s, kind, disabled }: { s: Storefront; kind: "logo" | "favicon"; disabled: boolean }) {
  const t = useT();
  const saved = useShopSaved(s.account.id);
  const input = useRef<HTMLInputElement>(null);
  const path = { params: { path: { tenant_id: s.account.id, kind } } };
  const upload = useMutation({
    mutationFn: (file: File) => {
      const body = new FormData();
      body.append("file", file);
      return call(api.POST("/api/v1/storefronts/{tenant_id}/images/{kind}", { ...path, body: body as never, bodySerializer: (b) => b as unknown as FormData }));
    },
    onSuccess: saved,
  });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/storefronts/{tenant_id}/images/{kind}", path)),
    onSuccess: saved,
  });
  const url = kind === "logo" ? s.logo_url : s.favicon_url;
  const own = kind === "logo" ? s.own_logo : s.own_favicon;
  const err = upload.error ?? remove.error;
  return (
    <div>
      <p className="mb-1.5 text-sm font-medium text-slate-700">{t(`storefronts.${kind}`)}</p>
      <div className="flex items-center gap-3">
        <div className={cx("grid shrink-0 place-items-center overflow-hidden rounded-xl bg-[repeating-conic-gradient(#f1f5f9_0_25%,#fff_0_50%)] bg-[length:12px_12px] ring-1 ring-slate-200",
          kind === "logo" ? "h-14 w-36" : "size-14")}>
          {url ? <img src={url} alt="" className="max-h-full max-w-full object-contain p-1.5" /> : <span className="px-2 text-center text-xs text-slate-400">{t("storefronts.noImage")}</span>}
        </div>
        <div className="min-w-0 space-y-1">
          <p className="text-xs text-slate-500">{own ? t("storefronts.ownImage") : url ? t("storefronts.accountImage") : t(`storefronts.${kind}Hint`)}</p>
          {!disabled && (
            <div className="flex flex-wrap gap-3 text-sm">
              <button type="button" disabled={upload.isPending} onClick={() => input.current?.click()} className="inline-flex items-center gap-1 font-medium text-brand hover:underline disabled:opacity-50">
                <ImageUp className="size-4" />{upload.isPending ? t("storefronts.uploading") : own ? t("storefronts.replace") : t("storefronts.uploadImage")}
              </button>
              {own && <button type="button" disabled={remove.isPending} onClick={() => remove.mutate()} className="text-slate-500 hover:text-red-600">{t("storefronts.useAccount")}</button>}
            </div>
          )}
        </div>
      </div>
      <input ref={input} type="file" className="hidden" accept={kind === "logo" ? "image/png,image/jpeg,image/webp" : "image/png,image/jpeg,image/webp,image/x-icon,.ico"}
        onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ""; }} />
      {err && <p className="mt-1.5 text-xs text-red-700">{err.message}</p>}
    </div>
  );
}
