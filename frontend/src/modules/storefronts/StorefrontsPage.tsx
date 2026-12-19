import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, LayoutTemplate, Store, Trash2, Upload } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Button, Check, Field, Modal, Spinner, cx, fmtDate } from "@/ui";
import { NeedBar, StatePill, byState, legendOf, stateCard, StateLegend, type CardState } from "@/app/CardState";
import { PartnerLogo } from "@/modules/network/partners";
import { NoStorefrontTag } from "@/modules/network/BusinessTypes";
import { Segmented } from "@/modules/catalogues/CataloguesPage";
import { CustomerDataSettings } from "./CustomerData";
import { ShopChatRow } from "./ShopChat";
import { kb, shopKeys, useShopAccounts, useTemplates, useUploadTemplate, type ShopAccount, type Template } from "./storefronts";

type View = "shops" | "templates" | "customer-data";

/** Storefronts: each account's customer shop, the library of templates shops are built from,
 *  and (for the platform) the default customer data settings every shop starts from. */
export function StorefrontsPage() {
  const t = useT();
  const me = useMe().data;
  const [params, setParams] = useSearchParams();
  // The platform has no shop of its own: its customer data settings are every shop's default.
  const platform = !!me && me.tenant_type === "platform";
  const raw = params.get("view");
  const view: View = raw === "templates" ? "templates" : raw === "customer-data" && platform ? "customer-data" : "shops";
  const options: [View, string][] = [["shops", t("storefronts.shops")], ["templates", t("storefronts.templates")]];
  if (platform) options.push(["customer-data", t("storefronts.defaults")]);
  return (
    <div>
      <PageHeader refresh title={t("storefronts.title")} subtitle={t("storefronts.subtitle")} />
      <div className="mb-5">
        <Segmented value={view} onChange={(v) => setParams(v === "shops" ? {} : { view: v }, { replace: true })}
          options={options} />
      </div>
      {view === "shops" && <Shops />}
      {view === "templates" && <Templates />}
      {view === "customer-data" && me && (
        <CustomerDataSettings tenant={me.tenant_id}
          intro={<p className="max-w-3xl text-sm text-slate-600">{t("storefronts.defaultsHint")}</p>} />
      )}
    </div>
  );
}

function Shops() {
  const t = useT();
  const q = useShopAccounts();
  const [search, setSearch] = useState("");
  const [pick, setPick] = useState<CardState | null>(null);
  const rows = q.data ?? [];
  const shown = useMemo(() => byState(rows.filter((a) => (!search || a.name.toLowerCase().includes(search.toLowerCase())) && (!pick || shopState(a) === pick)), shopState, (a) => a.own), [rows, search, pick]);
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  if (rows.length === 0) return <p className="py-8 text-center text-sm text-slate-500">{t("storefronts.noAccounts")}</p>;
  const open = rows.filter((a) => a.open).length;
  const set = rows.filter((a) => a.template_name || a.framework === "nextjs").length;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("catalogues.dash.search")}
          className="w-64 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15" />
        <StateLegend value={pick} onPick={setPick} items={legendOf(rows, shopState, { live: t("storefronts.st.live"), part: t("storefronts.st.part"), off: t("storefronts.st.off") })} />
        <p className="text-sm text-slate-500">{t("storefronts.summary", { open, set, count: rows.length })}</p>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {shown.map((a) => <ShopCard key={a.id} a={a} />)}
      </div>
    </div>
  );
}

/** Open = live; switched on but held back (a set-up step missing) = half way; closed or no shop allowed = off. */
function shopState(a: ShopAccount): CardState {
  return !a.retail || !a.enabled ? "off" : a.open ? "live" : "part";
}

function ShopCard({ a }: { a: ShopAccount }) {
  const t = useT();
  const st = shopState(a);
  return (
    <div data-state={st} className={cx("group flex flex-col rounded-2xl bg-white ring-1 ring-slate-200/80 transition hover:shadow-md hover:ring-slate-300", stateCard(st))}>
      <Link to={`/storefronts/${a.id}`} className="flex items-center gap-3 p-3.5">
        <PartnerLogo name={a.name} url={a.logo_url} className="sc-dim size-10 rounded-xl text-sm" />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold text-slate-900 group-hover:text-brand">{a.own ? t("catalogues.yours", { name: a.name }) : a.name}</h3>
          <p className="truncate text-xs text-slate-500">
            {a.framework === "nextjs" && <span className="mr-1 rounded bg-slate-900 px-1 py-px text-[10px] font-semibold text-white">Next.js</span>}
            {a.template_name ? `${a.template_name} ${a.version ?? ""}` : a.framework === "nextjs" ? "" : t("storefronts.noTemplate")}
            {a.newer_version && <span className="text-amber-700"> · {t("storefronts.newer", { version: a.newer_version })}</span>}
          </p>
        </div>
        {!a.retail ? <NoStorefrontTag /> : <StatePill state={st}>{a.open ? t("storefronts.open") : st === "part" ? t("storefronts.st.held") : t("storefronts.closed")}</StatePill>}
      </Link>
      {st === "off" ? (
        <Link to={`/storefronts/${a.id}`} className="mt-auto block">
          <NeedBar action={<>{t("storefronts.setUp")}<ArrowRight className="size-3.5" /></>}>{!a.retail ? t("storefronts.st.noRetail") : !a.template_name && a.framework !== "nextjs" ? t("storefronts.noTemplate") : t("storefronts.st.closed")}</NeedBar>
        </Link>
      ) : <>
      <ShopChatRow a={a} />
      <Link to={`/storefronts/${a.id}`} className="mt-auto flex items-center justify-between gap-2 border-t border-slate-100 px-3.5 py-2 text-xs">
        <span className={cx("truncate", a.catalogues_on_sale ? "text-slate-500" : "text-amber-700")}>
          {a.catalogues_on_sale ? t("promos.dash.onSale", { count: a.catalogues_on_sale }) : t("promos.dash.nothingOnSale")}
          <span className="text-slate-400"> · {t(`storefronts.customerData_${a.customer_data}`)}</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 font-medium text-brand">{t("storefronts.setUp")}<ArrowRight className="size-3.5" /></span>
      </Link>
      </>}
    </div>
  );
}

function Templates() {
  const t = useT();
  const q = useTemplates();
  const [upload, setUpload] = useState(false);
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const { templates, can_upload } = q.data;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-slate-500">{can_upload ? t("storefronts.libraryHint") : t("storefronts.libraryHintPartner")}</p>
        {can_upload && <Button onClick={() => setUpload(true)}><Upload className="size-4" />{t("storefronts.upload")}</Button>}
      </div>
      {templates.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <LayoutTemplate className="mx-auto size-8 text-slate-400" />
          <p className="mt-2 text-sm text-slate-500">{t("storefronts.noTemplates")}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {templates.map((x) => <TemplateCard key={x.id} x={x} canManage={can_upload} />)}
        </div>
      )}
      {upload && <UploadModal onClose={() => setUpload(false)} />}
    </div>
  );
}

function TemplateCard({ x, canManage }: { x: Template; canManage: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: shopKeys.all });
  const offer = useMutation({
    mutationFn: (is_active: boolean) => call(api.PUT("/api/v1/storefronts/templates/{template_id}", { params: { path: { template_id: x.id } }, body: { is_active } })),
    onSuccess: refresh,
  });
  const drop = useMutation({
    mutationFn: (version_id: string) => call(api.DELETE("/api/v1/storefronts/templates/{template_id}/versions/{version_id}", { params: { path: { template_id: x.id, version_id } } })),
    onSuccess: refresh,
  });
  const [confirm, setConfirm] = useState<string | null>(null);
  const latest = x.versions[0];
  return (
    <div className="overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200/80">
      <div className="relative aspect-[16/9] bg-slate-100">
        {x.preview_url ? <img src={x.preview_url} alt="" className="size-full object-cover object-top" /> : <Store className="absolute inset-0 m-auto size-10 text-slate-300" />}
        {!x.is_active && <span className="absolute left-3 top-3 rounded-lg bg-slate-900/80 px-2 py-1 text-xs font-medium text-white">{t("storefronts.notOffered")}</span>}
      </div>
      <div className="space-y-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-semibold text-slate-900">{x.name} <span className="text-sm font-normal text-slate-500">{x.latest_version}</span></h3>
            {x.description && <p className="mt-0.5 text-sm text-slate-500">{x.description}</p>}
            <p className="mt-1 text-xs text-slate-500">
              {t("storefronts.usedBy", { count: x.shops })}
              {latest && <> · {latest.sells.map((s) => t(`storefronts.sells.${s === "psim" ? "psim" : "esim"}`)).join(", ")} · {t("storefronts.settingsCount", { count: latest.settings })}</>}
            </p>
          </div>
          {canManage && <div className="shrink-0 whitespace-nowrap"><Check label={t("storefronts.offered")} checked={x.is_active} disabled={offer.isPending} onChange={(v) => offer.mutate(v)} /></div>}
        </div>
        {canManage && (
          <div className="rounded-xl bg-slate-50 p-2">
            <p className="px-1.5 pb-1 text-xs font-medium uppercase tracking-wide text-slate-500">{t("storefronts.versions")}</p>
            <ul className="divide-y divide-slate-200/70 text-sm">
              {x.versions.map((v) => (
                <li key={v.id} className="flex items-center gap-2 px-1.5 py-1.5">
                  <span className="w-14 shrink-0 font-medium tabular-nums text-slate-800">{v.version}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-slate-500" title={v.notes ?? undefined}>
                    {fmtDate(v.created_at)} · {kb(v.size_bytes)}{v.notes ? ` · ${v.notes}` : ""}
                  </span>
                  <span className="shrink-0 text-xs text-slate-500">{t("storefronts.usedBy", { count: v.shops })}</span>
                  <button type="button" disabled={v.shops > 0 || drop.isPending} onClick={() => setConfirm(v.id)}
                    title={v.shops > 0 ? t("storefronts.inUse") : t("storefronts.deleteVersion")}
                    className="rounded-lg p-1 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent">
                    <Trash2 className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {(offer.error || drop.error) && <Alert>{(offer.error ?? drop.error)!.message}</Alert>}
      </div>
      {confirm && (
        <Modal title={t("storefronts.deleteVersion")} onClose={() => setConfirm(null)}>
          <p className="text-sm text-slate-600">
            {x.versions.length === 1 ? t("storefronts.deleteLast", { name: x.name }) : t("storefronts.deleteText", { name: x.name, version: x.versions.find((v) => v.id === confirm)?.version ?? "" })}
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirm(null)}>{t("common.cancel")}</Button>
            <Button variant="danger" busy={drop.isPending} onClick={() => drop.mutate(confirm, { onSuccess: () => setConfirm(null) })}>{t("storefronts.delete")}</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function UploadModal({ onClose }: { onClose: () => void }) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [notes, setNotes] = useState("");
  const up = useUploadTemplate();
  return (
    <Modal title={t("storefronts.upload")} onClose={onClose}>
      {up.isSuccess ? (
        <div className="space-y-4">
          <Alert tone="success">{t("storefronts.uploaded", { name: up.data.name, version: up.data.latest_version ?? "" })}</Alert>
          <div className="flex justify-end"><Button onClick={onClose}>{t("common.close")}</Button></div>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (file) up.mutate({ file, notes }); }}>
          <p className="text-sm text-slate-600">{t("storefronts.uploadHint")}</p>
          <button type="button" onClick={() => input.current?.click()}
            className="flex w-full flex-col items-center gap-1 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-sm text-slate-600 hover:border-brand hover:bg-brand/5">
            <Upload className="size-5 text-slate-400" />
            {file ? <span className="font-medium text-slate-800">{file.name} · {kb(file.size)}</span> : t("storefronts.pickZip")}
          </button>
          <input ref={input} type="file" accept=".zip,application/zip" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <Field label={t("storefronts.notes")} hint={t("storefronts.notesHint")} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
          {up.error && <Alert>{up.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={!file} busy={up.isPending}>{t("storefronts.uploadGo")}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

