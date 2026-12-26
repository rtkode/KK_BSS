import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CardSim, Coins, ExternalLink, Mail, Pencil, Phone, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Card, Spinner, cx, fmtDate } from "@/ui";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { SupplierInvoices } from "@/modules/network/PartnerInvoices";
import { useSupplierStatus } from "./OfflineConfirm";
import { Facts, MaskedSecret, STEPS, StatusBadge, revealer, supplierKeys, useServiceLabel, useSupplier, useSupplierRights, type StepKey, type Supplier } from "./suppliers";

/** One supplier: everything set up for it, with status changes. */
export function SupplierPage() {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { supplierId } = useParams();
  const rights = useSupplierRights();
  const q = useSupplier(supplierId);
  const s = q.data;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "invoices" ? "invoices" : "details";
  // Suspending or deactivating takes what is on sale on the supplier offline: shown first, and
  // confirmed on purpose (the server refuses it otherwise).
  const status = useSupplierStatus({
    name: s?.name ?? "", supplierId: supplierId ?? "",
    run: (status, confirm) => call(api.POST("/api/v1/suppliers/{supplier_id}/status", { params: { path: { supplier_id: s!.id } }, body: { status, confirm_live: confirm } })),
    onSaved: (saved) => {
      qc.setQueryData(supplierKeys.one(saved.id), saved);
      void qc.invalidateQueries({ queryKey: supplierKeys.list });
    },
  });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/suppliers/{supplier_id}", { params: { path: { supplier_id: s!.id } } })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: supplierKeys.all });
      nav("/suppliers");
    },
  });

  if (q.isPending) return <Spinner />;
  if (q.error || !s) return <Alert>{q.error?.message}</Alert>;
  if (s.kind === "s2p_profile" && s.parent_id) return <Navigate to={`/s2p/${s.parent_id}`} replace />;
  const setupAt = STEPS[Math.max(0, s.setup_step - 1)];

  return (
    <>
      <PageHeader refresh
        title={s.name}
        subtitle={[s.legal_name, s.short_name].filter(Boolean).join(" · ") || undefined}
        actions={(
          <>
            <Button variant="secondary" onClick={() => nav(`/inventory?tab=sims&supplier_id=${s.id}`)}><CardSim className="h-4 w-4" /> {t("inventory.simStock")}</Button>
            <Button variant="secondary" onClick={() => nav(`/suppliers/${s.id}/rates`)}><Coins className="h-4 w-4" /> {t("suppliers.rates.open")}</Button>
            {rights.manage && s.status === "draft" && <Button onClick={() => nav(`/suppliers/${s.id}/setup?step=${setupAt}`)}>{t("suppliers.page.continueSetup")}</Button>}
            {rights.manage && s.status === "draft" && s.activated_at == null && (
              confirmDelete
                ? <Button variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>{t("suppliers.page.confirmDelete")}</Button>
                : <Button variant="secondary" onClick={() => setConfirmDelete(true)}><Trash2 className="h-4 w-4" /> {t("suppliers.page.deleteDraft")}</Button>
            )}
            {rights.manage && s.status === "active" && <Button variant="secondary" busy={status.busy("suspended")} onClick={() => status.set("suspended")}>{t("suppliers.page.suspend")}</Button>}
            {rights.manage && (s.status === "suspended" || s.status === "inactive") && <Button busy={status.busy("active")} disabled={!s.can_activate} onClick={() => status.set("active")}>{t("suppliers.page.reactivate")}</Button>}
            {rights.manage && s.status !== "inactive" && s.activated_at != null && <Button variant="danger" busy={status.busy("inactive")} onClick={() => status.set("inactive")}>{t("suppliers.page.deactivate")}</Button>}
          </>
        )}
      />
      <div className="mb-5 flex flex-wrap items-center gap-2 text-sm text-slate-600">
        <StatusBadge status={s.status} />
        <Badge>{s.code}</Badge>
        <span className="font-mono text-xs text-slate-500" title={t("suppliers.page.idHint")}>{s.id}</span>
        {s.activated_at && <span className="text-xs text-slate-500">· {t("suppliers.page.activeSince", { when: fmtDate(s.activated_at) })}</span>}
      </div>
      {(status.error || remove.error) && <div className="mb-4"><Alert>{(status.error ?? remove.error)!.message}</Alert></div>}
      {status.dialog}
      {s.status === "draft" && (
        <div className="mb-4"><Alert tone="info">{t("suppliers.page.draftNote", { step: Math.min(s.setup_step, STEPS.length), total: STEPS.length })}</Alert></div>
      )}
      {s.activated_at != null && (
        <div role="tablist" className="mb-4 inline-flex rounded-xl bg-slate-100 p-1">
          {(["details", "invoices"] as const).map((k) => (
            <button key={k} role="tab" type="button" aria-selected={tab === k}
              onClick={() => setParams((p) => { const n = new URLSearchParams(p); if (k === "details") { n.delete("tab"); n.delete("invoice"); } else n.set("tab", k); return n; }, { replace: true })}
              className={cx("rounded-lg px-4 py-1.5 text-sm font-medium", tab === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
              {t(`suppliers.page.tab.${k}`)}
            </button>
          ))}
        </div>
      )}
      {tab === "invoices" && s.activated_at != null
        ? <SupplierInvoices supplierId={s.id} name={s.name} />
        : <SupplierSummaryView s={s} editable={rights.manage} />}
    </>
  );
}

function Block({ title, step, editable, s, children }: { title: string; step: StepKey; editable: boolean; s: Supplier; children: ReactNode }) {
  const t = useT();
  return (
    <Card title={title} actions={editable && (
      <Link to={`/suppliers/${s.id}/setup?step=${step}`} className="inline-flex items-center gap-1 text-sm font-medium text-brand-ink hover:underline">
        <Pencil className="h-3.5 w-3.5" /> {t("common.edit")}
      </Link>
    )}>
      {children}
    </Card>
  );
}

/** Everything about a supplier, section by section (used on its page and the last setup step). */
export function SupplierSummaryView({ s, editable }: { s: Supplier; editable: boolean }) {
  const t = useT();
  const names = useGeoNames();
  const countries = useCountries();
  const rights = useSupplierRights();
  const serviceLabel = useServiceLabel();
  const country = (iso2: string | null | undefined) => {
    if (!iso2) return null;
    const c = countries.data?.find((x) => x.iso2 === iso2);
    return <span className="inline-flex items-center gap-1.5"><Flag iso2={iso2} className="h-3 w-4" />{c ? names.country(c) : iso2}</span>;
  };
  const address = [s.address_line1, s.address_line2, [s.postal_code, s.city].filter(Boolean).join(" "), s.state].filter(Boolean).join(", ");
  const active = s.coverage.filter((c) => c.is_active);
  const counts = { voice: active.filter((c) => c.voice).length, sms: active.filter((c) => c.sms).length, networks: active.reduce((n, c) => n + c.networks.length, 0) };
  const link = (url: string | null | undefined) => url ? <a href={url} target="_blank" rel="noreferrer" className="break-all text-brand-ink hover:underline">{url}<ExternalLink className="ml-1 inline h-3 w-3 align-baseline" /></a> : null;

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Block title={t("suppliers.steps.company.title")} step="company" editable={editable} s={s}>
        <Facts rows={[
          [t("suppliers.company.name"), s.name],
          [t("suppliers.company.legalName"), s.legal_name],
          [t("suppliers.company.shortName"), s.short_name],
          [t("suppliers.company.code"), <span className="font-mono">{s.code}</span>],
          [t("suppliers.company.aliases"), s.aliases.join(", ")],
          [t("suppliers.company.kind"), t(`suppliers.kind.${s.kind}`)],
          [t("suppliers.company.country"), country(s.country_iso2)],
          [t("suppliers.company.website"), link(s.website)],
          [t("suppliers.company.address"), address],
          [t("suppliers.company.registrationNumber"), s.registration_number],
          [t("suppliers.company.taxId"), s.tax_id],
        ]} />
        {s.notes && <p className="mt-4 whitespace-pre-line rounded-lg bg-slate-50 p-3 text-sm text-slate-700">{s.notes}</p>}
      </Block>

      <Block title={t("suppliers.steps.contacts.title")} step="contacts" editable={editable} s={s}>
        <Facts rows={[
          [t("suppliers.contacts.mainEmail"), s.email && <a className="text-brand-ink hover:underline" href={`mailto:${s.email}`}>{s.email}</a>],
          [t("suppliers.contacts.mainPhone"), s.phone],
          [t("suppliers.contacts.supportEmail"), s.support_email],
          [t("suppliers.contacts.supportPhone"), [s.support_phone, s.support_hours].filter(Boolean).join(" · ")],
        ]} />
        {s.contacts.length > 0 && (
          <ul className="mt-4 divide-y divide-slate-100 rounded-xl border border-slate-200">
            {s.contacts.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm">
                <span className="min-w-[10rem] font-medium text-slate-900">{c.name}{c.is_primary && <span className="ml-2"><Badge tone="blue">{t("suppliers.contacts.primaryShort")}</Badge></span>}
                  <span className="block text-xs font-normal text-slate-500">{t(`suppliers.role.${c.role}`)}{c.job_title ? ` · ${c.job_title}` : ""}</span>
                </span>
                {c.email && <a href={`mailto:${c.email}`} className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-900"><Mail className="h-3.5 w-3.5" />{c.email}</a>}
                {(c.phone || c.mobile) && <span className="inline-flex items-center gap-1 text-slate-700"><Phone className="h-3.5 w-3.5" />{[c.phone, c.mobile].filter(Boolean).join(" / ")}</span>}
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block title={t("suppliers.steps.services.title")} step="services" editable={editable} s={s}>
        <Facts rows={[
          [t("suppliers.services.what"), serviceLabel(s.services, s.plan_types)],
          [t("suppliers.services.sims"), s.sim_types.map((x) => t(`suppliers.sim.${x}Long`)).join(", ")],
          [t("suppliers.services.tech"), s.technologies.map((x) => t(`suppliers.tech.${x}`)).join(", ")],
          [t("suppliers.services.smdp"), s.smdp_address && <span className="font-mono text-xs">{s.smdp_address}</span>],
          [t("suppliers.services.apn"), s.default_apn],
          [t("suppliers.services.currency"), s.currency],
          [t("suppliers.services.billing"), s.billing_model && t(`suppliers.billing.${s.billing_model}`)],
          [t("suppliers.services.terms"), s.payment_terms_days != null ? t("suppliers.services.days", { count: s.payment_terms_days }) : null],
          [t("suppliers.services.contract"), s.contract_start || s.contract_end ? `${s.contract_start ?? "…"} → ${s.contract_end ?? "…"}` : null],
        ]} />
      </Block>

      <Block title={t("suppliers.steps.coverage.title")} step="coverage" editable={editable} s={s}>
        {s.supply_types?.includes("local") && <div className="mb-4"><Facts rows={[[t("suppliers.mvno.country"), country(s.mvno_country)]]} /></div>}
        <div className="mb-3 grid grid-cols-4 gap-2 text-center">
          {[[active.length, t("suppliers.coverage.countries")], [counts.voice, t("suppliers.service.voice")], [counts.sms, t("suppliers.service.sms")], [counts.networks, t("suppliers.coverage.networks")]].map(([n, l]) => (
            <div key={String(l)} className="rounded-xl bg-slate-50 py-2">
              <div className="text-xl font-semibold tabular-nums text-slate-900">{n}</div>
              <div className="text-[0.65rem] uppercase tracking-wide text-slate-500">{l}</div>
            </div>
          ))}
        </div>
        <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
          {active.map((c) => {
            const ct = countries.data?.find((x) => x.iso2 === c.country_iso2);
            const extra = [c.voice && t("suppliers.service.voice"), c.sms && "SMS", ...c.technologies.map((x) => x.toUpperCase()), ...c.networks.map((n) => n.name)].filter(Boolean).join(" · ");
            return (
              <span key={c.country_iso2} title={extra} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
                <Flag iso2={c.country_iso2} className="h-2.5 w-3.5" />{ct ? names.country(ct) : c.country_iso2}
              </span>
            );
          })}
          {active.length === 0 && <span className="text-sm text-slate-500">{t("suppliers.coverage.none")}</span>}
        </div>
      </Block>

      <Block title={t("suppliers.steps.api.title")} step="api" editable={editable} s={s}>
        {s.connections.length === 0 && <p className="text-sm text-slate-500">{t("suppliers.api.none")}</p>}
        <div className="space-y-3">
          {s.connections.map((c) => (
            <div key={c.id} className={cx("rounded-xl border border-slate-200 p-3 text-sm", !c.is_active && "opacity-60")}>
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span className="font-medium text-slate-900">{c.name}</span>
                <Badge tone={c.environment === "production" ? "green" : "amber"}>{t(`suppliers.env.${c.environment}`)}</Badge>
                <Badge>{t(`suppliers.purpose.${c.purpose}`)}</Badge>
                {c.last_test_ok != null && <Badge tone={c.last_test_ok ? "green" : "red"}>{c.last_test_ok ? t("suppliers.api.reachable") : t("suppliers.api.unreachable")}</Badge>}
              </div>
              <Facts rows={[
                [t("suppliers.api.baseUrl"), <span className="break-all font-mono text-xs">{c.base_url}</span>],
                [t("suppliers.api.auth"), `${t(`suppliers.auth.${c.auth_type}`)}${c.username ? ` · ${c.username}` : ""}${c.header_name && c.auth_type === "api_key" ? ` · ${c.header_name}` : ""}`],
                [t("suppliers.secret.label"), c.auth_type === "none" ? "—" : <MaskedSecret set={c.secret_set} hint={c.secret_hint} onReveal={rights.secrets ? revealer(s.id, "connection", c.id) : undefined} />],
                [t("suppliers.api.callbackUrl"), c.callback_url && <span className="break-all font-mono text-xs">{c.callback_url}</span>],
                ...(c.callback_url ? [[t("suppliers.secret.callbackSecret"), <MaskedSecret set={c.callback_secret_set} hint={c.callback_secret_hint} onReveal={rights.secrets ? revealer(s.id, "callback", c.id) : undefined} />] as [string, ReactNode]] : []),
                [t("suppliers.api.docs"), link(c.docs_url)],
              ]} />
            </div>
          ))}
        </div>
      </Block>

      <Block title={t("suppliers.steps.portals.title")} step="portals" editable={editable} s={s}>
        {s.portals.length === 0 && <p className="text-sm text-slate-500">{t("suppliers.portals.none")}</p>}
        <div className="space-y-3">
          {s.portals.map((p) => (
            <div key={p.id} className="rounded-xl border border-slate-200 p-3 text-sm">
              <div className="mb-2 flex items-center gap-2"><span className="font-medium text-slate-900">{p.name}</span><Badge>{t(`suppliers.portalPurpose.${p.purpose}`)}</Badge></div>
              <Facts rows={[
                [t("suppliers.portals.url"), link(p.url)],
                [t("suppliers.portals.username"), p.username],
                [t("suppliers.secret.password"), <MaskedSecret set={p.password_set} hint={p.password_hint} onReveal={rights.secrets ? revealer(s.id, "portal", p.id) : undefined} />],
                [t("suppliers.portals.mfa"), p.mfa_note],
              ]} />
            </div>
          ))}
        </div>
      </Block>
    </div>
  );
}
