import { useMutation, useQuery } from "@tanstack/react-query";
import { useAccountLinks } from "@/modules/network/scope";
import { Check as CheckIcon, Circle, Copy, ExternalLink, Eye, ImageUp, Layers, Monitor, Plus, Power, RotateCcw, Smartphone, Server, Store, Trash2, Wand2, X, Zap } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Card, Check, Field, Select, Spinner, cx, fmtDate } from "@/ui";
import { PartnerLogo } from "@/modules/network/partners";
import { NoStorefrontTag } from "@/modules/network/BusinessTypes";
import { Segmented } from "@/modules/catalogues/CataloguesPage";
import { CustomerDataSettings } from "./CustomerData";
import { ShopChatRow } from "./ShopChat";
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
      <ShopPanels tenantId={tenantId} />
    </div>
  );
}

type Section = "shop" | "customer-data";

/** One shop's two sides: its set-up (template, content, open/close) and its customer data
 *  settings (what checkout asks, where it sells, identity checks). Each partner's shop has its
 *  own customer data settings; one without uses the account above's. Also the Storefront tab
 *  on a partner. */
export function ShopPanels({ tenantId }: { tenantId: string }) {
  const t = useT();
  const me = useMe().data;
  const [params, setParams] = useSearchParams();
  const canData = !!me && (me.permissions.includes("storefront.view") || me.permissions.includes("customers.view"));
  const section: Section = canData && params.get("section") === "customer-data" ? "customer-data" : "shop";
  const go = (v: Section) => {
    const next = new URLSearchParams(params);
    if (v === "shop") next.delete("section"); else next.set("section", v);
    setParams(next, { replace: true });
  };
  return (
    <div>
      {canData && (
        <div className="mb-5">
          <Segmented value={section} onChange={go}
            options={[["shop", t("storefronts.sectionShop")], ["customer-data", t("storefronts.sectionCustomerData")]]} />
        </div>
      )}
      {section === "shop" ? <ShopSetup tenantId={tenantId} /> : (
        <CustomerDataSettings tenant={tenantId}
          intro={<p className="max-w-3xl text-sm text-slate-600">{t("storefronts.customerDataHint")}</p>} />
      )}
    </div>
  );
}

type Framework = "static" | "nextjs";
type Draft = { framework: Framework; template_id: string | null; version_id: string | null; display_name: string; domain: string; settings: Record<string, unknown> };

function draftOf(s: Storefront): Draft {
  const settings: Record<string, unknown> = {};
  for (const f of s.settings_schema) settings[f.key] = initialValue(f, s.settings);
  return { framework: s.framework ?? "static", template_id: s.template_id, version_id: s.version_id, display_name: s.display_name ?? "", domain: s.domain ?? "", settings };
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
      body: { framework: d.framework, template_id: d.template_id, version_id: d.version_id, display_name: d.display_name, domain: d.domain || null, settings: d.settings },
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
        {!s.account.retail && (
          <div role="status" className="flex flex-wrap items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50/80 p-4 text-sm text-amber-900">
            <NoStorefrontTag />
            <p className="min-w-0 flex-1">{t("partners.btype.noStorefrontNote")}</p>
            {!s.account.own && <Link to={`/network/${s.account.id}/setup?step=basics`} className="text-sm font-medium text-brand hover:underline">{t("partners.btype.editTypes")}</Link>}
          </div>
        )}
        <FrontEndCard s={s} value={draft.framework} disabled={!edit} onPick={(framework) => set({ framework })} />
        {s.builder && s.template_id && !switched && draft.framework === "static" && <BuilderCard s={s} tenantId={tenantId} />}
        <Card title={draft.framework === "nextjs" ? t("storefronts.front.templateFallback") : t("storefronts.template")}>
          {draft.framework === "nextjs" && <p className="mb-4 text-sm text-slate-500">{t("storefronts.front.templateFallbackHint")}</p>}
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
              tenantId={tenantId} canPreview={!!s.version_id}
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
            <Button disabled={!dirty || (!draft.template_id && draft.framework !== "nextjs")} busy={save.isPending} onClick={() => save.mutate(draft)}>{t("common.saveChanges")}</Button>
          </div>
        )}
      </div>

      <aside className="space-y-5">
        <Card title={t("storefronts.chat.title")}>
          <ShopChatRow a={s.account} canManage={s.can_manage} boxed />
        </Card>
        <StatusCard s={s} dirty={dirty} busy={status.isPending} previewing={preview.isPending}
          onStatus={(v) => status.mutate(v)} onPreview={() => preview.mutate()} />
        {(status.error || preview.error) && <Alert>{(status.error ?? preview.error)!.message}</Alert>}
      </aside>
    </div>
  );
}

/** Which front end the shop runs on: its template (the current framework, a React site the
 *  browser fills in) or Next.js (every page rendered on the server, for search engines). */
function FrontEndCard({ s, value, disabled, onPick }: { s: Storefront; value: Framework; disabled: boolean; onPick: (v: Framework) => void }) {
  const t = useT();
  const options: { key: Framework; icon: typeof Monitor; points: string[]; tag?: string }[] = [
    { key: "static", icon: Layers, points: [t("storefronts.front.staticP1"), t("storefronts.front.staticP2"), t("storefronts.front.staticP3")] },
    { key: "nextjs", icon: Zap, tag: t("storefronts.front.seoTag"), points: [t("storefronts.front.nextP1"), t("storefronts.front.nextP2"), t("storefronts.front.nextP3")] },
  ];
  const server = s.nextjs_ready ? "ready" : s.nextjs_configured ? "down" : "missing";
  return (
    <Card title={t("storefronts.front.title")}>
      <p className="mb-4 max-w-3xl text-sm text-slate-600">{t("storefronts.front.hint")}</p>
      <div role="radiogroup" aria-label={t("storefronts.front.title")} className="grid gap-3 md:grid-cols-2">
        {options.map(({ key, icon: Icon, points, tag }) => {
          const on = value === key;
          return (
            <button key={key} type="button" role="radio" aria-checked={on} disabled={disabled && !on} onClick={() => onPick(key)}
              className={cx("relative rounded-2xl bg-white p-4 text-left ring-1 transition disabled:cursor-default",
                on ? "ring-2 ring-brand shadow-sm" : "ring-slate-200 hover:ring-slate-300 disabled:opacity-60")}>
              <div className="flex items-center gap-3">
                <span className={cx("grid size-10 place-items-center rounded-xl", on ? "bg-brand text-white" : "bg-slate-100 text-slate-600")}><Icon className="size-5" /></span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-slate-900">{t(`storefronts.front.${key}`)}</p>
                  <p className="text-xs text-slate-500">{t(`storefronts.front.${key}Sub`)}</p>
                </div>
                {tag && <Badge tone="green">{tag}</Badge>}
                {on && <span className="grid size-6 place-items-center rounded-full bg-brand text-white"><CheckIcon className="size-4" /></span>}
              </div>
              <ul className="mt-3 space-y-1 text-sm text-slate-600">
                {points.map((p) => <li key={p} className="flex gap-2"><CheckIcon className="mt-0.5 size-4 shrink-0 text-slate-400" />{p}</li>)}
              </ul>
            </button>
          );
        })}
      </div>
      {value === "nextjs" && (
        <p role="status" className={cx("mt-4 flex items-start gap-2 rounded-xl px-3 py-2.5 text-sm",
          server === "ready" ? "bg-green-50 text-green-800" : "bg-amber-50 text-amber-900")}>
          <Server className="mt-0.5 size-4 shrink-0" />
          {t(`storefronts.front.server_${server}`)}
        </p>
      )}
    </Card>
  );
}

/** For templates with the drag-and-drop builder: where the shop's pages are designed. */
function BuilderCard({ s, tenantId }: { s: Storefront; tenantId: string }) {
  const t = useT();
  const links = useAccountLinks();
  return (
    <div className="flex flex-wrap items-center gap-4 rounded-2xl bg-gradient-to-br from-brand/10 via-white to-white p-5 ring-1 ring-brand/20">
      <span className="grid size-12 place-items-center rounded-xl bg-brand text-white"><Wand2 className="size-6" /></span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-slate-900">{t("builder.cardTitle")}</p>
        <p className="text-sm text-slate-600">{t("builder.cardText")}</p>
        <p className="mt-1 text-xs text-slate-500">
          {s.builder_published_at ? t("builder.cardPublished", { when: fmtDate(s.builder_published_at) }) : t("builder.neverPublished")}
          {s.builder_changed && <> · <span className="font-semibold text-amber-700">{t("builder.unpublished")}</span></>}
        </p>
      </div>
      <Link to={links.builder(tenantId)} className="inline-flex items-center gap-2 rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:brightness-110">
        <Wand2 className="size-4" />{t("builder.open")}
      </Link>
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
        {x.builder && <p className="mt-1 inline-flex items-center gap-1 rounded-full bg-brand/10 px-2 py-0.5 text-[11px] font-semibold text-brand"><Wand2 className="size-3" />{t("builder.dragAndDrop")}</p>}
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

function SettingsForm({ fields, values, disabled, onChange, tenantId, canPreview }: {
  fields: SettingField[]; values: Record<string, unknown>; disabled: boolean; onChange: (key: string, v: unknown) => void;
  tenantId: string; canPreview: boolean;
}) {
  const t = useT();
  const groups = groupFields(fields, t("storefronts.otherSettings"));
  const [open, setOpen] = useState(groups[0]?.[0] ?? "");
  const current = groups.find(([g]) => g === open) ?? groups[0];
  if (!current) return null;
  // A setting can name a page of the template that shows it at work: shown beside the group.
  const route = current[1].find((f) => f.preview)?.preview ?? null;
  const inputs = current[1].map((f) => <SettingInput key={f.key} f={f} value={values[f.key]} disabled={disabled} onChange={(v) => onChange(f.key, v)} />);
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
      {route ? (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <div className="grid content-start gap-4">{inputs}</div>
          <LivePreview tenantId={tenantId} route={route} values={values} enabled={canPreview} />
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">{inputs}</div>
      )}
    </Card>
  );
}

/** The shop's own page for a setting (a preview link, framed), sent the unsaved values as they
 *  change, so a partner sees a choice before saving it. */
function LivePreview({ tenantId, route, values, enabled }: {
  tenantId: string; route: string; values: Record<string, unknown>; enabled: boolean;
}) {
  const t = useT();
  const [device, setDevice] = useState<"desktop" | "phone">("desktop");
  const frame = useRef<HTMLIFrameElement>(null);
  const link = useQuery({
    queryKey: ["storefront-preview-link", tenantId],
    queryFn: () => call(api.POST("/api/v1/storefronts/{tenant_id}/preview", { params: { path: { tenant_id: tenantId } } })),
    enabled, staleTime: 30 * 60_000, retry: false,
  });
  const [src, tab] = useMemo(() => {
    if (!link.data) return [null, null];
    const u = new URL(link.data.url, window.location.origin);
    u.hash = route;
    const own = u.toString();
    u.searchParams.set("embed", "1");
    return [u.toString(), own];
  }, [link.data, route]);
  const send = (msg: Record<string, unknown>) => frame.current?.contentWindow?.postMessage(msg, "*");
  const push = () => send({ type: "kk-preview-settings", settings: values });
  useEffect(push, [values]); // eslint-disable-line react-hooks/exhaustive-deps

  const seg = (on: boolean) => cx("inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition",
    on ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800");
  return (
    <div className="flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-slate-50">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-2">
        <span className="mr-auto inline-flex items-center gap-1.5 text-sm font-medium text-slate-700">
          <span className="size-2 rounded-full bg-green-500" />{t("storefronts.livePreview")}
        </span>
        <div className="inline-flex rounded-lg bg-slate-200/70 p-0.5">
          <button type="button" className={seg(device === "desktop")} onClick={() => setDevice("desktop")}><Monitor className="size-3.5" />{t("storefronts.previewDesktop")}</button>
          <button type="button" className={seg(device === "phone")} onClick={() => setDevice("phone")}><Smartphone className="size-3.5" />{t("storefronts.previewPhone")}</button>
        </div>
        <button type="button" title={t("storefronts.previewReplay")} disabled={!src} onClick={() => send({ type: "kk-preview-replay" })}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-slate-600 hover:bg-white hover:text-slate-900 disabled:opacity-40">
          <RotateCcw className="size-3.5" />{t("storefronts.previewReplay")}
        </button>
        {tab && (
          <a href={tab} target="_blank" rel="noreferrer" title={t("storefronts.previewOpen")}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-white hover:text-slate-900"><ExternalLink className="size-3.5" /></a>
        )}
      </div>
      <div className="flex flex-1 justify-center p-3">
        {!enabled ? (
          <p className="self-center py-16 text-center text-sm text-slate-500">{t("storefronts.previewNeedsTemplate")}</p>
        ) : link.error ? (
          <Alert>{link.error.message}</Alert>
        ) : !src ? (
          <div className="self-center py-16"><Spinner /></div>
        ) : (
          <div className={cx("overflow-hidden bg-white transition-all duration-300",
            device === "phone" ? "w-[390px] max-w-full rounded-[28px] border-[6px] border-slate-800 shadow-lg" : "w-full rounded-xl border border-slate-200")}>
            <iframe ref={frame} src={src} title={t("storefronts.livePreview")} onLoad={push}
              className="block h-[640px] w-full" sandbox="allow-scripts" />
          </div>
        )}
      </div>
      <p className="border-t border-slate-200 px-3 py-2 text-xs text-slate-500">{t("storefronts.previewHint")}</p>
    </div>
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
  if (f.type === "select" && Object.keys(f.option_help ?? {}).length > 0) {
    return (
      <div role="radiogroup" aria-label={f.label}>{label}
        <div className="grid gap-2 sm:grid-cols-2">
          {f.options.map((o) => {
            const on = (text || (typeof f.default === "string" ? f.default : "")) === o;
            return (
              <button key={o} type="button" role="radio" aria-checked={on} disabled={disabled} onClick={() => onChange(o)}
                className={cx("flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition disabled:cursor-not-allowed",
                  on ? "border-brand bg-brand/5 ring-4 ring-brand/10" : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50")}>
                <span className={cx("mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border", on ? "border-brand bg-brand" : "border-slate-300")}>
                  {on && <span className="size-1.5 rounded-full bg-white" />}
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-slate-900">{o}</span>
                  {f.option_help?.[o] && <span className="mt-0.5 block text-xs text-slate-500">{f.option_help[o]}</span>}
                </span>
              </button>
            );
          })}
        </div>
        {help}
      </div>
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
