import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, ArrowRight, Check as CheckIcon, CircleCheck, FileSpreadsheet, Plus, Search, Trash2, Wifi } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Button, Card, Check, Field, Select, Spinner, cx, fmtDate } from "@/ui";
import { CONTINENTS, Flag, useCountries, useGeoNames, useRegions, type Country } from "@/modules/geo/geo";
import {
  AUTH_TYPES, BILLING, CONTACT_ROLES, Chips, ENVIRONMENTS, KINDS, SUPPLY_TYPES, mainSupply, MaskedSecret, PORTAL_PURPOSES, PROTOCOLS, PURPOSES,
  PLAN_TYPES, SERVICES, SIM_TYPES, STEPS, TECHNOLOGIES, networksToText, revealer, splitList, supplierKeys, textToNetworks,
  useSupplier, useSupplierRights, type PlanType, type StepKey, type Supplier,
} from "./suppliers";
import { SupplierSummaryView } from "./SupplierPage";
import { MarketsPicker } from "@/modules/network/MarketsPicker";
import { ParamInput } from "./ApiConsolePage";
import { type Adapter, useAdapters } from "./integrations";
import { CDR_SETTINGS, CdrBox } from "./cdr";
import { SetupRateImport, importedLines, postSheet, sheetCountries, sheetForm, type PendingImport } from "./SetupRateImport";
import { rateKeys, useRateCards } from "./rates";
import { MvnoSetup, RateParts, type RatePart } from "./MvnoSetup";

const STEP_ICONS: Record<StepKey, string> = {
  company: "1", contacts: "2", services: "3", coverage: "4", api: "5", portals: "6", review: "7",
};

/**
 * New supplier and its setup, one step at a time (/suppliers/new, /suppliers/:id/setup?step=).
 * Every step is saved on "Save and continue", so a setup can be left and finished later.
 */
export function SupplierWizard() {
  const t = useT();
  const { supplierId } = useParams();
  const [params, setParams] = useSearchParams();
  const q = useSupplier(supplierId);
  const s = q.data;
  const reached = s ? s.setup_step : 1;
  const wanted = (params.get("step") as StepKey | null) ?? (s ? STEPS[Math.max(0, s.setup_step - 1)]! : "company");
  const step: StepKey = STEPS.includes(wanted) && STEPS.indexOf(wanted) < reached ? wanted : STEPS[Math.max(0, reached - 1)]!;
  const index = STEPS.indexOf(step);
  const go = (k: StepKey) => setParams({ step: k }, { replace: false });

  if (supplierId && q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;

  return (
    <>
      <PageHeader
        title={s ? s.name : t("suppliers.wizard.newTitle")}
        subtitle={t("suppliers.wizard.subtitle")}
        actions={<Link to={s ? `/suppliers/${s.id}` : "/suppliers"} className="text-sm font-medium text-slate-600 hover:text-slate-900">{s ? t("suppliers.wizard.toOverview") : t("suppliers.wizard.backToList")}</Link>}
      />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <nav data-tour="wizard-steps" aria-label={t("suppliers.wizard.steps")}>
          <ol className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:gap-1 lg:overflow-visible">
            {STEPS.map((k, i) => {
              const open = i < reached;
              const done = i < reached - 1 || (s?.status !== "draft" && !!s);
              const current = k === step;
              return (
                <li key={k} className="shrink-0">
                  <button type="button" disabled={!open} onClick={() => go(k)} aria-current={current ? "step" : undefined}
                    className={cx("flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm transition",
                      current ? "bg-white shadow-card ring-1 ring-slate-200" : open ? "hover:bg-white/70" : "cursor-not-allowed opacity-50")}>
                    <span className={cx("flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                      current ? "btn-primary text-white" : done ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500")}>
                      {done && !current ? <CheckIcon className="h-3.5 w-3.5" /> : STEP_ICONS[k]}
                    </span>
                    <span className="min-w-0">
                      <span className={cx("block font-medium", current ? "text-slate-900" : "text-slate-700")}>{t(`suppliers.steps.${k}.title`)}</span>
                      <span className="hidden text-xs text-slate-500 lg:block">{t(`suppliers.steps.${k}.hint`)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          {s && <p className="mt-4 hidden px-3 text-xs text-slate-500 lg:block">{t("suppliers.wizard.savedNote")}</p>}
        </nav>

        <div className="min-w-0">
          {/* The countries step saves the MVNO country on its own: that mustn't clear the map. */}
          <StepBody key={step === "coverage" ? step : `${step}-${s?.updated_at ?? "new"}`} step={step} s={s} index={index}
            onNext={() => go(STEPS[Math.min(STEPS.length - 1, index + 1)]!)}
            onBack={() => index > 0 && go(STEPS[index - 1]!)} />
        </div>
      </div>
    </>
  );
}

type StepProps = { s: Supplier; index: number; onNext: (s?: Supplier) => void; onBack: () => void };

function StepBody({ step, s, index, onNext, onBack }: { step: StepKey; s: Supplier | undefined; index: number; onNext: (s?: Supplier) => void; onBack: () => void }) {
  if (step === "company" || !s) return <CompanyStep s={s} index={index} onNext={onNext} onBack={onBack} />;
  const props = { s, index, onNext, onBack };
  switch (step) {
    case "contacts": return <ContactsStep {...props} />;
    case "services": return <ServicesStep {...props} />;
    case "coverage": return <CoverageStep {...props} />;
    case "api": return <ConnectionsStep {...props} />;
    case "portals": return <PortalsStep {...props} />;
    default: return <ReviewStep {...props} />;
  }
}

/** Saves a step: PUT the form, refresh the caches, then move on. */
function useStepSave<B>(s: Supplier | undefined, run: (body: B) => Promise<Supplier>, onNext: (s?: Supplier) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: (saved) => {
      qc.setQueryData(supplierKeys.one(saved.id), saved);
      void qc.invalidateQueries({ queryKey: supplierKeys.list });
      if (s) onNext(saved);
    },
  });
}

/** `plain`: the content has forms of its own, so only the buttons below are the step's form. */
function StepCard({ title, intro, children, onSubmit, footer, plain }: { title: string; intro: string; children: ReactNode; onSubmit: () => void; footer: ReactNode; plain?: boolean }) {
  const submit = (e: FormEvent) => { e.preventDefault(); onSubmit(); };
  const card = (
    <Card title={title}>
      <p className="-mt-1 mb-5 text-sm text-slate-500">{intro}</p>
      <div className="space-y-5">{children}</div>
    </Card>
  );
  const bar = "sticky bottom-0 z-10 mt-4 flex flex-wrap items-center justify-end gap-2 rounded-2xl border border-slate-200/80 bg-white/90 px-4 py-3 backdrop-blur";
  if (plain) return <div data-tour="wizard-form">{card}<form data-tour="wizard-footer" className={bar} onSubmit={submit}>{footer}</form></div>;
  return (
    <form data-tour="wizard-form" onSubmit={submit}>
      {card}
      <div data-tour="wizard-footer" className={bar}>{footer}</div>
    </form>
  );
}

function Footer({ index, busy, error, onBack, label }: { index: number; busy: boolean; error: Error | null; onBack: () => void; label?: string }) {
  const t = useT();
  return (
    <>
      {error && <div className="mr-auto max-w-xl"><Alert>{error.message}</Alert></div>}
      {index > 0 && <Button type="button" variant="secondary" onClick={onBack}><ArrowLeft className="h-4 w-4" /> {t("suppliers.wizard.back")}</Button>}
      <Button type="submit" busy={busy} data-tour="wizard-save">{label ?? t("suppliers.wizard.saveNext")} <ArrowRight className="h-4 w-4" /></Button>
    </>
  );
}

function Section({ title, children, hint }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <fieldset className="space-y-3 border-t border-slate-100 pt-5 first:border-t-0 first:pt-0">
      <legend className="sr-only">{title}</legend>
      <div>
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        {hint && <p className="text-xs text-slate-500">{hint}</p>}
      </div>
      {children}
    </fieldset>
  );
}

function TextArea({ label, value, onChange, rows = 3, hint }: { label: string; value: string; onChange: (v: string) => void; rows?: number; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-slate-700">{label}</span>
      <textarea value={value} rows={rows} onChange={(e) => onChange(e.target.value)}
        className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
      {hint && <span className="mt-1.5 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

const opts = <T extends string>(list: readonly T[], label: (o: T) => string) => list.map((o) => ({ value: o, label: label(o) }));
const v = (x: string | null | undefined) => x ?? "";

// ---------------------------------------------------------------- 1 company

function CompanyStep({ s, index, onNext, onBack }: { s: Supplier | undefined; index: number; onNext: (s?: Supplier) => void; onBack: () => void }) {
  const t = useT();
  const nav = useNavigate();
  const countries = useCountries();
  const names = useGeoNames();
  const qc = useQueryClient();
  const [f, setF] = useState({
    name: v(s?.name), legal_name: v(s?.legal_name), short_name: v(s?.short_name), code: v(s?.code), aliases: (s?.aliases ?? []).join(", "),
    kind: s?.kind ?? "mvno", website: v(s?.website), country_iso2: v(s?.country_iso2), address_line1: v(s?.address_line1),
    address_line2: v(s?.address_line2), city: v(s?.city), state: v(s?.state), postal_code: v(s?.postal_code),
    registration_number: v(s?.registration_number), tax_id: v(s?.tax_id), notes: v(s?.notes),
    supply_types: (s?.supply_types ?? ["travel"]) as string[],
  });
  const [codeTouched, setCodeTouched] = useState(!!s);
  const set = <K extends keyof typeof f>(k: K, val: (typeof f)[K]) => setF((x) => ({ ...x, [k]: val }));
  const suggestCode = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 20);
  const save = useMutation({
    mutationFn: () => {
      const body: Schemas["CompanyForm"] = { ...f, aliases: splitList(f.aliases), country_iso2: f.country_iso2 || null };
      return s
        ? call(api.PUT("/api/v1/suppliers/{supplier_id}/company", { params: { path: { supplier_id: s.id } }, body }))
        : call(api.POST("/api/v1/suppliers", { body }));
    },
    onSuccess: (saved) => {
      qc.setQueryData(supplierKeys.one(saved.id), saved);
      void qc.invalidateQueries({ queryKey: supplierKeys.list });
      if (s) onNext(saved);
      else nav(`/suppliers/${saved.id}/setup?step=contacts`, { replace: true });
    },
  });
  const sortedCountries = useMemo(() => [...(countries.data ?? [])].sort((a, b) => names.country(a).localeCompare(names.country(b))), [countries.data, names]);

  return (
    <StepCard title={t("suppliers.steps.company.title")} intro={t("suppliers.steps.company.intro")} onSubmit={() => save.mutate()}
      footer={<Footer index={index} busy={save.isPending} error={save.error} onBack={onBack} label={s ? undefined : t("suppliers.wizard.createDraft")} />}>
      <Section title={t("suppliers.company.identity")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("suppliers.company.name")} hint={t("suppliers.company.nameHint")} value={f.name} required autoFocus
            onChange={(e) => { set("name", e.target.value); if (!codeTouched) set("code", suggestCode(e.target.value)); }} />
          <Field label={t("suppliers.company.legalName")} value={f.legal_name} onChange={(e) => set("legal_name", e.target.value)} />
          <Field label={t("suppliers.company.shortName")} hint={t("suppliers.company.shortNameHint")} value={f.short_name} maxLength={40} onChange={(e) => set("short_name", e.target.value)} />
          <Field label={t("suppliers.company.code")} hint={t("suppliers.company.codeHint")} value={f.code} required maxLength={20}
            onChange={(e) => { setCodeTouched(true); set("code", e.target.value.toUpperCase()); }} />
          <Field label={t("suppliers.company.aliases")} hint={t("suppliers.company.aliasesHint")} value={f.aliases} onChange={(e) => set("aliases", e.target.value)} />
          <Select label={t("suppliers.company.kind")} value={f.kind} onChange={(e) => set("kind", e.target.value)} options={opts(KINDS, (k) => t(`suppliers.kind.${k}`))} />
        </div>
        <div className="mt-3 space-y-1.5" data-tour="supplier-supply-types">
          <div className="text-sm font-medium text-slate-700">{t("suppliers.company.supplyTypes")}</div>
          <Chips options={SUPPLY_TYPES} value={f.supply_types} label={(o) => t(`supply.long.${o}`)}
            onChange={(x) => x.length && set("supply_types", x)} />
          <p className="text-xs text-slate-500">{t("suppliers.company.supplyTypesHint")}</p>
        </div>
      </Section>
      <Section title={t("suppliers.company.address")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Select label={t("suppliers.company.country")} value={f.country_iso2} onChange={(e) => set("country_iso2", e.target.value)}
            options={[{ value: "", label: "—" }, ...sortedCountries.map((c) => ({ value: c.iso2, label: names.country(c) }))]} />
          <Field label={t("suppliers.company.website")} placeholder="https://" value={f.website} onChange={(e) => set("website", e.target.value)} />
          <Field label={t("suppliers.company.address1")} value={f.address_line1} onChange={(e) => set("address_line1", e.target.value)} />
          <Field label={t("suppliers.company.address2")} value={f.address_line2} onChange={(e) => set("address_line2", e.target.value)} />
          <Field label={t("suppliers.company.city")} value={f.city} onChange={(e) => set("city", e.target.value)} />
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("suppliers.company.state")} value={f.state} onChange={(e) => set("state", e.target.value)} />
            <Field label={t("suppliers.company.postalCode")} value={f.postal_code} onChange={(e) => set("postal_code", e.target.value)} />
          </div>
        </div>
      </Section>
      <Section title={t("suppliers.company.registration")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("suppliers.company.registrationNumber")} value={f.registration_number} onChange={(e) => set("registration_number", e.target.value)} />
          <Field label={t("suppliers.company.taxId")} value={f.tax_id} onChange={(e) => set("tax_id", e.target.value)} />
        </div>
        <TextArea label={t("suppliers.company.notes")} value={f.notes} onChange={(x) => set("notes", x)} />
      </Section>
    </StepCard>
  );
}

// ---------------------------------------------------------------- 2 contacts

type ContactRow = Omit<Schemas["ContactForm"], "email"> & { email: string; key: string };

function ContactsStep({ s, index, onNext, onBack }: StepProps) {
  const t = useT();
  const [f, setF] = useState({ email: v(s.email), phone: v(s.phone), support_email: v(s.support_email), support_phone: v(s.support_phone), support_hours: v(s.support_hours) });
  const [rows, setRows] = useState<ContactRow[]>(() =>
    s.contacts.length
      ? s.contacts.map((c) => ({ ...c, email: v(c.email), phone: v(c.phone), mobile: v(c.mobile), job_title: v(c.job_title), notes: v(c.notes), key: c.id }))
      : [{ key: "new-0", role: "commercial", name: "", email: "", phone: "", mobile: "", job_title: "", notes: "", is_primary: true }],
  );
  const setRow = (i: number, patch: Partial<ContactRow>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : patch.is_primary ? { ...x, is_primary: false } : x)));
  const save = useStepSave(s, () => {
    const contacts = rows.filter((r) => r.name.trim()).map(({ key: _k, ...r }) => ({ ...r, email: r.email || null }));
    const body: Schemas["ContactsForm"] = { ...f, email: f.email || null, support_email: f.support_email || null, contacts };
    return call(api.PUT("/api/v1/suppliers/{supplier_id}/contacts", { params: { path: { supplier_id: s.id } }, body }));
  }, onNext);

  return (
    <StepCard title={t("suppliers.steps.contacts.title")} intro={t("suppliers.steps.contacts.intro")} onSubmit={() => save.mutate(undefined)}
      footer={<Footer index={index} busy={save.isPending} error={save.error} onBack={onBack} />}>
      <Section title={t("suppliers.contacts.main")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("suppliers.contacts.email")} type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
          <Field label={t("suppliers.contacts.phone")} type="tel" placeholder="+44 20 7946 0000" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
        </div>
      </Section>
      <Section title={t("suppliers.contacts.support")} hint={t("suppliers.contacts.supportHint")}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t("suppliers.contacts.email")} type="email" value={f.support_email} onChange={(e) => setF({ ...f, support_email: e.target.value })} />
          <Field label={t("suppliers.contacts.phone")} type="tel" value={f.support_phone} onChange={(e) => setF({ ...f, support_phone: e.target.value })} />
          <Field label={t("suppliers.contacts.hours")} placeholder={t("suppliers.contacts.hoursExample")} value={f.support_hours} onChange={(e) => setF({ ...f, support_hours: e.target.value })} />
        </div>
      </Section>
      <Section title={t("suppliers.contacts.people")} hint={t("suppliers.contacts.peopleHint")}>
        <div className="space-y-3">
          {rows.map((r, i) => (
            <div key={r.key} className="rounded-xl border border-slate-200 p-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <Select label={t("suppliers.contacts.role")} value={r.role ?? "commercial"} onChange={(e) => setRow(i, { role: e.target.value })} options={opts(CONTACT_ROLES, (k) => t(`suppliers.role.${k}`))} />
                <Field label={t("suppliers.contacts.name")} value={r.name} onChange={(e) => setRow(i, { name: e.target.value })} />
                <Field label={t("suppliers.contacts.jobTitle")} value={v(r.job_title)} onChange={(e) => setRow(i, { job_title: e.target.value })} />
                <Field label={t("suppliers.contacts.email")} type="email" value={r.email} onChange={(e) => setRow(i, { email: e.target.value })} />
                <Field label={t("suppliers.contacts.phone")} type="tel" value={v(r.phone)} onChange={(e) => setRow(i, { phone: e.target.value })} />
                <Field label={t("suppliers.contacts.mobile")} type="tel" value={v(r.mobile)} onChange={(e) => setRow(i, { mobile: e.target.value })} />
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <Check label={t("suppliers.contacts.primary")} checked={!!r.is_primary} onChange={(on) => setRow(i, { is_primary: on })} />
                <Button type="button" variant="secondary" onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /> {t("common.remove")}</Button>
              </div>
            </div>
          ))}
          <Button type="button" variant="secondary" onClick={() => setRows([...rows, { key: `new-${rows.length}-${Date.now()}`, role: "technical", name: "", email: "", phone: "", mobile: "", job_title: "", notes: "", is_primary: rows.length === 0 }])}>
            <Plus className="h-4 w-4" /> {t("suppliers.contacts.add")}
          </Button>
        </div>
      </Section>
    </StepCard>
  );
}

// ---------------------------------------------------------------- 3 services

function ServicesStep({ s, index, onNext, onBack }: StepProps) {
  const t = useT();
  const [f, setF] = useState({
    services: s.services.length ? s.services : ["data"],
    plan_types: (s.plan_types.length ? s.plan_types : ["data"]) as PlanType[], sim_types: s.sim_types.length ? s.sim_types : ["esim"], technologies: s.technologies.length ? s.technologies : ["4g", "5g"],
    smdp_address: v(s.smdp_address), default_apn: v(s.default_apn), currency: v(s.currency), billing_model: v(s.billing_model),
    payment_terms_days: s.payment_terms_days == null ? "" : String(s.payment_terms_days), contract_start: v(s.contract_start), contract_end: v(s.contract_end),
  });
  const full = f.plan_types.includes("full");
  const save = useStepSave(s, () => {
    const body: Schemas["ServicesForm"] = {
      ...f, payment_terms_days: f.payment_terms_days === "" ? null : Number(f.payment_terms_days),
      contract_start: f.contract_start || null, contract_end: f.contract_end || null, billing_model: f.billing_model || null, currency: f.currency || null,
    };
    return call(api.PUT("/api/v1/suppliers/{supplier_id}/services", { params: { path: { supplier_id: s.id } }, body }));
  }, onNext);
  // Each card switches its plan type on or off; at least one stays on. Full service brings
  // voice and SMS (fine-tuned below); without it the supplier carries data alone.
  const plan = (k: PlanType, title: string, text: string) => {
    const on = f.plan_types.includes(k);
    const toggle = () => {
      const next = PLAN_TYPES.filter((p) => (p === k ? !on : f.plan_types.includes(p)));
      if (!next.length) return;
      const hasFull = next.includes("full");
      const services = hasFull ? (f.services.length > 1 ? f.services : [...SERVICES]) : ["data"];
      setF({ ...f, plan_types: next, services });
    };
    return (
      <button type="button" aria-pressed={on} onClick={toggle}
        className={cx("flex-1 rounded-2xl border p-4 text-left transition", on ? "border-brand bg-brand/5 ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
        <span className="flex items-center gap-2 font-semibold text-slate-900"><Wifi className="h-4 w-4" />{title}</span>
        <span className="mt-1 block text-sm text-slate-600">{text}</span>
      </button>
    );
  };

  return (
    <StepCard title={t("suppliers.steps.services.title")} intro={t("suppliers.steps.services.intro")} onSubmit={() => save.mutate(undefined)}
      footer={<Footer index={index} busy={save.isPending} error={save.error} onBack={onBack} />}>
      <Section title={t("suppliers.services.what")} hint={t("suppliers.services.pickBoth")}>
        <div className="flex flex-col gap-3 sm:flex-row">
          {plan("data", t("suppliers.services.dataOnly"), t("suppliers.services.dataOnlyText"))}
          {plan("full", t("suppliers.services.full"), t("suppliers.services.fullText"))}
        </div>
        {full && (
          <div>
            <p className="mb-1.5 text-xs text-slate-500">{t("suppliers.services.fullIncludes")}</p>
            <Chips options={SERVICES} value={f.services} locked={["data"]}
              onChange={(x) => { const services = ["data", ...x.filter((y) => y !== "data")]; if (services.length > 1) setF({ ...f, services }); }}
              label={(o) => t(`suppliers.service.${o}`)} />
          </div>
        )}
      </Section>
      <Section title={t("suppliers.services.sims")}>
        <Chips options={SIM_TYPES} value={f.sim_types} onChange={(x) => setF({ ...f, sim_types: x })} label={(o) => t(`suppliers.sim.${o}Long`)} />
        {f.sim_types.includes("esim") && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("suppliers.services.smdp")} hint={t("suppliers.services.smdpHint")} placeholder="smdp.example.com" value={f.smdp_address} onChange={(e) => setF({ ...f, smdp_address: e.target.value })} />
            <Field label={t("suppliers.services.apn")} value={f.default_apn} onChange={(e) => setF({ ...f, default_apn: e.target.value })} />
          </div>
        )}
        {!f.sim_types.includes("esim") && (
          <Field label={t("suppliers.services.apn")} value={f.default_apn} className="sm:max-w-xs" onChange={(e) => setF({ ...f, default_apn: e.target.value })} />
        )}
      </Section>
      <Section title={t("suppliers.services.tech")} hint={t("suppliers.services.techHint")}>
        <Chips options={TECHNOLOGIES} value={f.technologies} onChange={(x) => setF({ ...f, technologies: x })} label={(o) => t(`suppliers.tech.${o}`)} />
      </Section>
      <Section title={t("suppliers.services.commercial")}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t("suppliers.services.currency")} placeholder="USD" maxLength={3} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} />
          <Select label={t("suppliers.services.billing")} value={f.billing_model} onChange={(e) => setF({ ...f, billing_model: e.target.value })}
            options={[{ value: "", label: "—" }, ...opts(BILLING, (b) => t(`suppliers.billing.${b}`))]} />
          <Field label={t("suppliers.services.terms")} type="number" min={0} max={365} value={f.payment_terms_days} onChange={(e) => setF({ ...f, payment_terms_days: e.target.value })} />
          <Field label={t("suppliers.services.contractStart")} type="date" value={f.contract_start} onChange={(e) => setF({ ...f, contract_start: e.target.value })} />
          <Field label={t("suppliers.services.contractEnd")} type="date" value={f.contract_end} onChange={(e) => setF({ ...f, contract_end: e.target.value })} />
        </div>
      </Section>
    </StepCard>
  );
}

// ---------------------------------------------------------------- 4 coverage

type CovRow = { country_iso2: string; data: boolean; voice: boolean; sms: boolean; technologies: string[]; networks: string; is_active: boolean; notes: string };

function CoverageStep({ s, index, onNext, onBack }: StepProps) {
  const t = useT();
  const names = useGeoNames();
  const countries = useCountries();
  const regions = useRegions();
  // Travel (and IoT) suppliers have a map of countries; an MVNO supplier has the one country it
  // operates in, with its plans. A supplier of both fills in both parts.
  const types = s.supply_types ?? ["travel"];
  const withMvno = types.includes("local");
  const withMap = !withMvno || types.length > 1;
  const [params] = useSearchParams();
  const [part, setPart] = useState<RatePart>(!withMap || (withMvno && params.get("part") === "mvno") ? "mvno" : "travel");
  const [missing, setMissing] = useState(false);
  const hasVoice = s.services.includes("voice");
  const hasSms = s.services.includes("sms");
  const fresh = (iso2: string): CovRow => ({ country_iso2: iso2, data: true, voice: hasVoice, sms: hasSms, technologies: [...s.technologies], networks: "", is_active: true, notes: "" });
  const [rows, setRows] = useState<CovRow[]>(() => s.coverage.map((c) => ({ ...c, networks: networksToText(c.networks), notes: v(c.notes) })));
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("");
  const [view, setView] = useState<"map" | "list">("map");
  const picked = useMemo(() => new Set(rows.map((r) => r.country_iso2)), [rows]);
  const byIso = useMemo(() => new Map((countries.data ?? []).map((c) => [c.iso2, c])), [countries.data]);
  const label = (iso2: string) => { const c = byIso.get(iso2); return c ? names.country(c) : iso2; };

  const add = (list: string[]) => setRows((r) => [...r, ...list.filter((x) => !r.some((y) => y.country_iso2 === x)).map(fresh)].sort((a, b) => label(a.country_iso2).localeCompare(label(b.country_iso2))));
  const remove = (iso2: string) => setRows((r) => r.filter((x) => x.country_iso2 !== iso2));
  // The map gives the whole new list: keep the details of countries already there.
  const fromMap = (next: string[]) => {
    const want = new Set(next);
    setRows((r) => [...r.filter((x) => want.has(x.country_iso2)), ...next.filter((x) => !r.some((y) => y.country_iso2 === x)).map(fresh)]
      .sort((a, b) => label(a.country_iso2).localeCompare(label(b.country_iso2))));
  };
  const patch = (iso2: string, p: Partial<CovRow>) => setRows((r) => r.map((x) => (x.country_iso2 === iso2 ? { ...x, ...p } : x)));
  // A rate sheet imported here: its countries join the list now, its rate card is saved with the step.
  const [sheet, setSheet] = useState<PendingImport | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const fromSheet = (p: PendingImport) => {
    const found = sheetCountries(p.result);
    // The sheet's countries become the list: countries not in it are taken off; ones already
    // listed keep their details (technologies, networks) with the sheet's services added.
    setRows((r) => {
      const old = new Map(r.map((x) => [x.country_iso2, x]));
      const by = new Map<string, CovRow>();
      for (const c of found) {
        const row = old.get(c.iso2) ?? fresh(c.iso2);
        const nets = textToNetworks(row.networks);
        for (const n of c.networks) if (!nets.some((x) => x.name.toLowerCase() === n.name.toLowerCase())) nets.push(n);
        by.set(c.iso2, {
          ...row, is_active: true,
          // No data rate: the country is listed but not ticked for data (it can't be sold).
          data: old.has(c.iso2) ? row.data || c.data : c.data,
          voice: hasVoice && (old.has(c.iso2) ? row.voice || c.voice : c.voice),
          sms: hasSms && (old.has(c.iso2) ? row.sms || c.sms : c.sms),
          networks: networksToText(nets),
        });
      }
      return [...by.values()].sort((a, b) => label(a.country_iso2).localeCompare(label(b.country_iso2)));
    });
    setSheet(p);
    setSheetOpen(false);
  };
  const rateCards = useRateCards(s.id);
  const hasRates = (rateCards.data ?? []).some((c) => c.state !== "withdrawn");
  const sheetIsos = useMemo(() => new Set(sheet ? sheetCountries(sheet.result).map((c) => c.iso2) : []), [sheet]);
  const sheetDropped = [...sheetIsos].filter((x) => !picked.has(x));
  const allRows = (p: Partial<CovRow>) => setRows((r) => r.map((x) => ({ ...x, ...p })));

  const available = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (countries.data ?? [])
      .filter((c) => !picked.has(c.iso2))
      .filter((c) => !needle || `${c.name} ${names.country(c)} ${c.iso2} ${c.iso3}`.toLowerCase().includes(needle))
      .sort((a, b) => names.country(a).localeCompare(names.country(b)));
  }, [countries.data, picked, q, names]);
  const shown = rows.filter((r) => !filter || label(r.country_iso2).toLowerCase().includes(filter.toLowerCase()) || r.country_iso2.toLowerCase() === filter.toLowerCase());

  const qc = useQueryClient();
  const save = useStepSave(s, async () => {
    if (withMvno && !s.mvno_country) {
      setPart("mvno");
      setMissing(true); // said beside the country itself
      throw new Error(t("suppliers.mvno.needed"));
    }
    setMissing(false);
    const body: Schemas["CoverageListForm"] = { countries: !withMap ? [] : rows.map((r) => ({ ...r, networks: textToNetworks(r.networks), notes: r.notes || null })) };
    const saved = await call(api.PUT("/api/v1/suppliers/{supplier_id}/coverage", { params: { path: { supplier_id: s.id } }, body }));
    if (sheet) {
      // Rows for countries taken off the list since the import are left out of the rate card.
      const gone = importedLines(sheet.result).filter((l) => !picked.has(l.country_iso2)).map((l) => l.row!);
      await postSheet(s.id, sheetForm(sheet.opts, sheet.skip, sheet.card, sheet.file, true, gone), mainSupply(s.supply_types));
      setSheet(null);
      void qc.invalidateQueries({ queryKey: rateKeys.all });
    }
    return saved;
  }, onNext);

  if (countries.isPending) return <Spinner />;
  const parts = withMvno && withMap ? <RateParts s={s} value={part} onChange={setPart} countries={rows.length} /> : null;
  const footer = <Footer index={index} busy={save.isPending} error={missing ? null : save.error} onBack={onBack} />;
  if (part === "mvno") {
    return (
      <StepCard plain title={t("suppliers.steps.coverage.title")} intro={t("suppliers.mvno.intro")} onSubmit={() => save.mutate(undefined)} footer={footer}>
        {parts}
        <MvnoSetup s={s} missing={missing} />
      </StepCard>
    );
  }
  return (
    <StepCard title={t("suppliers.steps.coverage.title")} intro={t("suppliers.steps.coverage.intro")} onSubmit={() => save.mutate(undefined)} footer={footer}>
      {parts}
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-semibold text-slate-900">{t("suppliers.coverage.add")}</h3>
        <Button type="button" variant="secondary" data-tour="wizard-import-sheet" onClick={() => setSheetOpen(true)} className="ml-auto">
          <FileSpreadsheet className="h-4 w-4" /> {t(sheet ? "suppliers.sheet.change" : "suppliers.sheet.open")}
        </Button>
        <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs font-medium" role="group" aria-label={t("suppliers.coverage.view")}>
          {(["map", "list"] as const).map((x) => (
            <button key={x} type="button" aria-pressed={view === x} onClick={() => setView(x)}
              className={cx("rounded-md px-3 py-1", view === x ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
              {t(`suppliers.coverage.${x}`)}
            </button>
          ))}
        </div>
      </div>
      {sheet && (
        <div className="flex flex-wrap items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <FileSpreadsheet className="mt-0.5 h-5 w-5 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="font-medium">{t("suppliers.sheet.pending", { file: sheet.file.name, count: sheetIsos.size - sheetDropped.length })}</p>
            <p className="text-xs">{t(hasRates ? "suppliers.sheet.pendingReplaces" : "suppliers.sheet.pendingHint")}</p>
            {sheetDropped.length > 0 && <p className="mt-1 text-xs text-amber-800">{t("suppliers.sheet.pendingDropped", { count: sheetDropped.length })}</p>}
          </div>
          <div className="flex gap-3 text-xs font-medium">
            <button type="button" className="hover:underline" onClick={() => setSheetOpen(true)}>{t("suppliers.sheet.review")}</button>
            <button type="button" className="text-red-700 hover:underline" onClick={() => setSheet(null)}>{t("suppliers.sheet.drop")}</button>
          </div>
        </div>
      )}
      {sheetOpen && <SetupRateImport supplier={s} initial={sheet} selected={rows.map((r) => r.country_iso2)} onClose={() => setSheetOpen(false)} onDone={fromSheet} />}
      {view === "map" && <MarketsPicker countries={countries.data ?? []} value={rows.map((r) => r.country_iso2)} onChange={fromMap} />}
      <div className={cx("grid gap-5", view === "list" && "2xl:grid-cols-[18rem_minmax(0,1fr)]")}>
        {view === "list" && <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {(regions.data ?? []).filter((r) => r.is_active).map((r) => (
              <button key={r.id} type="button" onClick={() => add(r.countries)}
                className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200">
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: r.color ?? "#94a3b8" }} />+ {names.region(r)}
              </button>
            ))}
          </div>
          <label className="relative block">
            <span className="sr-only">{t("suppliers.coverage.search")}</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("suppliers.coverage.search")}
              className="w-full rounded-lg border border-slate-300 py-1.5 pl-8 pr-2 text-sm outline-none focus:border-brand" />
          </label>
          <div className="max-h-64 space-y-3 overflow-y-auto rounded-xl border border-slate-200 p-2 2xl:max-h-[26rem]">
            {CONTINENTS.map((ct) => {
              const list = available.filter((c: Country) => c.continent === ct);
              if (!list.length) return null;
              return (
                <div key={ct}>
                  <div className="mb-1 flex items-center justify-between px-1">
                    <span className="text-[0.7rem] font-semibold uppercase tracking-wide text-slate-500">{names.continent(ct)}</span>
                    <button type="button" className="text-[0.7rem] font-medium text-brand-ink hover:underline" onClick={() => add(list.map((c) => c.iso2))}>{t("suppliers.coverage.addAll")}</button>
                  </div>
                  {list.map((c) => (
                    <button key={c.iso2} type="button" onClick={() => add([c.iso2])} className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-sm hover:bg-slate-50">
                      <Flag iso2={c.iso2} className="h-3 w-4" /><span className="flex-1 truncate">{names.country(c)}</span><Plus className="h-3.5 w-3.5 text-slate-400" />
                    </button>
                  ))}
                </div>
              );
            })}
            {available.length === 0 && <p className="py-4 text-center text-xs text-slate-500">{t("suppliers.coverage.noneLeft")}</p>}
          </div>
        </div>}

        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900">{t("suppliers.coverage.served", { count: rows.length })}</h3>
            {rows.length > 0 && (
              <>
                <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t("suppliers.coverage.filter")} aria-label={t("suppliers.coverage.filter")}
                  className="ml-auto w-40 rounded-lg border border-slate-300 px-2 py-1 text-xs outline-none focus:border-brand" />
                <details className="relative">
                  <summary className="cursor-pointer list-none rounded-lg px-2 py-1 text-xs font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50">{t("suppliers.coverage.bulk")}</summary>
                  <div className="absolute right-0 z-20 mt-1 w-64 space-y-2 rounded-xl bg-white p-3 text-xs shadow-lg ring-1 ring-slate-200">
                    {hasVoice && <button type="button" className="block hover:underline" onClick={() => allRows({ voice: true })}>{t("suppliers.coverage.allVoice")}</button>}
                    {hasSms && <button type="button" className="block hover:underline" onClick={() => allRows({ sms: true })}>{t("suppliers.coverage.allSms")}</button>}
                    <button type="button" className="block hover:underline" onClick={() => allRows({ technologies: [...s.technologies] })}>{t("suppliers.coverage.allTech")}</button>
                    <button type="button" className="block text-red-700 hover:underline" onClick={() => setRows([])}>{t("suppliers.coverage.removeAll")}</button>
                  </div>
                </details>
              </>
            )}
          </div>
          {!hasVoice && <p className="text-xs text-slate-500">{t("suppliers.coverage.dataOnlyNote")}</p>}
          {rows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">{t("suppliers.coverage.empty")}</div>
          ) : (
            <div className="max-h-[32rem] overflow-auto rounded-xl border border-slate-200">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 z-10 bg-slate-50 text-[0.7rem] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-2">{t("suppliers.coverage.country")}</th>
                    <th className="px-2 py-2 text-center">{t("suppliers.service.data")}</th>
                    <th className="px-2 py-2 text-center">{t("suppliers.service.voice")}</th>
                    <th className="px-2 py-2 text-center">{t("suppliers.service.sms")}</th>
                    <th className="px-2 py-2">{t("suppliers.coverage.tech")}</th>
                    <th className="px-2 py-2">{t("suppliers.coverage.networks")}</th>
                    <th className="px-2 py-2"><span className="sr-only">{t("common.remove")}</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shown.map((r) => (
                    <tr key={r.country_iso2} className={cx(!r.is_active && "opacity-50")}>
                      <td className="sticky left-0 z-[1] whitespace-nowrap bg-white px-3 py-1.5">
                        <div className="flex items-center gap-2"><Flag iso2={r.country_iso2} className="h-3 w-4" /><span className="font-medium text-slate-900">{label(r.country_iso2)}</span></div>
                      </td>
                      <td className="px-2 text-center"><input type="checkbox" aria-label={t("suppliers.service.data")} className="accent-[var(--brand-primary)]" checked={r.data} onChange={(e) => patch(r.country_iso2, { data: e.target.checked })} /></td>
                      <td className="px-2 text-center"><input type="checkbox" aria-label={t("suppliers.service.voice")} className="accent-[var(--brand-primary)]" disabled={!hasVoice} checked={r.voice} onChange={(e) => patch(r.country_iso2, { voice: e.target.checked })} /></td>
                      <td className="px-2 text-center"><input type="checkbox" aria-label={t("suppliers.service.sms")} className="accent-[var(--brand-primary)]" disabled={!hasSms} checked={r.sms} onChange={(e) => patch(r.country_iso2, { sms: e.target.checked })} /></td>
                      <td className="px-2 py-1.5">
                        <div className="flex gap-1">
                          {(["3g", "4g", "5g"] as const).map((x) => (
                            <button key={x} type="button" aria-pressed={r.technologies.includes(x)}
                              onClick={() => patch(r.country_iso2, { technologies: r.technologies.includes(x) ? r.technologies.filter((y) => y !== x) : [...r.technologies, x] })}
                              className={cx("rounded px-1.5 py-0.5 text-[0.65rem] font-semibold uppercase ring-1", r.technologies.includes(x) ? "bg-brand/10 text-brand-ink ring-brand/40" : "text-slate-400 ring-slate-200")}>
                              {x}
                            </button>
                          ))}
                        </div>
                      </td>
                      <td className="px-2 py-1.5">
                        <input value={r.networks} onChange={(e) => patch(r.country_iso2, { networks: e.target.value })} placeholder={t("suppliers.coverage.networksPlaceholder")}
                          aria-label={t("suppliers.coverage.networks")} className="w-full min-w-[10rem] rounded-md border border-slate-200 px-2 py-1 text-xs outline-none focus:border-brand" />
                      </td>
                      <td className="px-2 text-right">
                        <button type="button" aria-label={t("common.remove")} onClick={() => remove(r.country_iso2)} className="text-slate-400 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-slate-500">{t("suppliers.coverage.networksHint")}</p>
        </div>
      </div>
    </StepCard>
  );
}

// ---------------------------------------------------------------- 5 API connections

type ConnRow = Omit<Schemas["ConnectionForm"], "their_ips" | "settings"> & {
  key: string; their_ips: string; secret_set: boolean; secret_hint: string | null; callback_secret_set: boolean; callback_secret_hint: string | null;
  private_key_set?: boolean; private_key_hint?: string | null; settings: Record<string, string | boolean>; env_set?: Record<string, boolean>;
  last_test_ok?: boolean | null; last_test_message?: string | null; last_test_at?: string | null;
};

const SECRET_LABEL: Record<string, string> = { api_key: "apiKey", basic: "password", token: "password", bearer: "token", oauth2: "clientSecret", hmac: "signingSecret", mtls: "passphrase", ssh_key: "passphrase" };

/** Saved settings as form values (numbers become text, yes/no stays a tick). */
const settingsIn = (x: Record<string, unknown> | undefined) =>
  Object.fromEntries(Object.entries(x ?? {}).map(([k, val]) => [k, typeof val === "boolean" ? val : String(val ?? "")]));

type SftpParts = { host: string; port: string; folder: string };

/** An sFTP address shown as host, port and folder (saved as sftp://host:port/folder). */
function sftpParts(url: string | null | undefined): SftpParts {
  const m = /^(?:sftp:\/\/)?([^/:]*)(?::(\d*))?(\/.*)?$/i.exec((url ?? "").trim());
  return m ? { host: m[1] ?? "", port: m[2] || "22", folder: m[3] ?? "" } : { host: url ?? "", port: "22", folder: "" };
}

function sftpUrl({ host, port, folder }: SftpParts): string {
  const h = host.trim().replace(/^sftp:\/\//i, "");
  if (!h) return "";
  const f = folder.trim();
  return `sftp://${h}:${port.trim() || "22"}${f ? (f.startsWith("/") ? f : `/${f}`) : ""}`;
}

const plain = (x: string | null | undefined) => (x ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");

/** The one integration that is this supplier's own (by its name or code), if there is exactly one. */
function ownAdapter(adapters: Adapter[], s: Supplier): Adapter | undefined {
  const text = [s.name, s.legal_name, s.code].map(plain).join(" ");
  const hits = adapters.filter((a) => a.supplier_names.length > 0 && a.supplier_names.some((w) => text.includes(plain(w))));
  return hits.length === 1 ? hits[0] : undefined;
}

/** A supplier is offered its own integration and the generic ones (sFTP), never another supplier's.
 * Only a supplier none of the integrations belongs to sees them all. */
function allowedAdapters(adapters: Adapter[], s: Supplier): Adapter[] {
  const own = ownAdapter(adapters, s);
  return adapters.filter((a) => a.supplier_names.length === 0 || !own || a.key === own.key);
}

/** Whether a .env variable is set on the server: known only for a saved, unchanged name. */
const envState = (r: ConnRow, name: string | null | undefined): boolean | null => {
  const n = name?.trim().toUpperCase();
  return n && r.env_set && n in r.env_set ? r.env_set[n]! : null;
};

function ConnectionsStep({ s, index, onNext, onBack }: StepProps) {
  const t = useT();
  const rights = useSupplierRights();
  const qc = useQueryClient();
  const allAdapters = useAdapters().data?.adapters;
  const adapters = useMemo(() => allowedAdapters(allAdapters ?? [], s), [allAdapters, s]);
  const own = ownAdapter(adapters, s);
  const blank = (n: number): ConnRow => ({
    key: `new-${n}-${Date.now()}`, name: n === 0 ? t("suppliers.api.defaultName") : "", purpose: "provisioning", environment: "production", protocol: "rest",
    base_url: "", auth_type: "api_key", header_name: "X-API-Key", their_ips: "", timeout_seconds: 30, is_active: true,
    secret_set: false, secret_hint: null, callback_secret_set: false, callback_secret_hint: null, clear_secret: false, clear_callback_secret: false,
    adapter: null, settings: {}, clear_private_key: false,
    ...(own ? { adapter: own.key, auth_type: own.auth_types[0] ?? "none" } : {}),
  });
  const [rows, setRows] = useState<ConnRow[]>(() =>
    s.connections.length ? s.connections.map((c) => ({ ...c, key: c.id, their_ips: c.their_ips.join(", "), settings: settingsIn(c.settings), clear_secret: false, clear_callback_secret: false, clear_private_key: false })) : [],
  );
  /** Choosing an integration sets the sign-in method it needs. */
  const pickAdapter = (i: number, key: string) => {
    const a = adapters.find((x) => x.key === key);
    const r = rows[i]!;
    patch(i, { adapter: key || null, auth_type: a && !a.auth_types.includes(r.auth_type ?? "") ? a.auth_types[0] : r.auth_type });
  };
  const pickProtocol = (i: number, protocol: string) => {
    const r = rows[i]!;
    if (protocol === "sftp") patch(i, { protocol, adapter: "sftp", auth_type: ["basic", "ssh_key"].includes(r.auth_type ?? "") ? r.auth_type : "basic" });
    else patch(i, { protocol, adapter: r.adapter === "sftp" ? null : r.adapter });
  };
  const [dirty, setDirty] = useState(false);
  /** A web API connection with no integration, or another supplier's, gets this supplier's own. */
  useEffect(() => {
    if (!own) return;
    const allowed = new Set(adapters.map((a) => a.key));
    const fix = (r: ConnRow) => r.protocol !== "sftp" && (!r.adapter || !allowed.has(r.adapter));
    if (!rows.some(fix)) return;
    setDirty(true);
    setRows((rs) => rs.map((r) => (fix(r) ? { ...r, adapter: own.key, auth_type: own.auth_types.includes(r.auth_type ?? "") ? r.auth_type : own.auth_types[0] ?? "none" } : r)));
  }, [own, adapters, rows]);
  const patch = (i: number, p: Partial<ConnRow>) => { setDirty(true); setRows((r) => r.map((x, j) => (j === i ? { ...x, ...p } : x))); };
  const body = () => {
    const connections = rows.map(({ key: _k, secret_set: _a, secret_hint: _b, callback_secret_set: _c, callback_secret_hint: _d, last_test_ok: _e, last_test_message: _f, last_test_at: _g, private_key_set: _h, private_key_hint: _i, env_set: _j, ...r }) => ({
      ...r, their_ips: splitList(r.their_ips), secret: null, callback_secret: r.callback_secret || null, private_key: null,
      username_env: r.username_env?.trim() || null, secret_env: r.secret_env?.trim() || null, private_key_env: r.private_key_env?.trim() || null,
      settings: Object.fromEntries(Object.entries(r.settings).filter(([, x]) => x !== "")),
    }));
    return { connections };
  };
  const save = useStepSave(s, () => call(api.PUT("/api/v1/suppliers/{supplier_id}/connections", { params: { path: { supplier_id: s.id } }, body: body() })), onNext);
  /** Check a connection. Unsaved changes are saved first (staying on this step), then checked. */
  const test = useMutation({
    mutationFn: async (i: number) => {
      let id = rows[i]?.id ?? null;
      if (dirty || !id) {
        const saved = await call(api.PUT("/api/v1/suppliers/{supplier_id}/connections", { params: { path: { supplier_id: s.id } }, body: body() }));
        setRows(saved.connections.map((c) => ({ ...c, key: c.id, their_ips: c.their_ips.join(", "), settings: settingsIn(c.settings), clear_secret: false, clear_callback_secret: false, clear_private_key: false })));
        setDirty(false);
        id = saved.connections[i]?.id ?? null;
      }
      if (!id) throw new Error(t("suppliers.api.saveToTest"));
      const r = await call(api.POST("/api/v1/suppliers/{supplier_id}/connections/{connection_id}/test", { params: { path: { supplier_id: s.id, connection_id: id } } }));
      return { r, id };
    },
    onSuccess: ({ r, id }) => {
      setRows((rs) => rs.map((x) => (x.id === id ? { ...x, last_test_ok: r.ok, last_test_message: r.message, last_test_at: r.tested_at } : x)));
    },
    // Refresh once done: the step then reloads with what was saved and the check's result.
    onSettled: () => void qc.invalidateQueries({ queryKey: supplierKeys.all }),
  });

  return (
    <StepCard title={t("suppliers.steps.api.title")} intro={t("suppliers.steps.api.intro")} onSubmit={() => save.mutate(undefined)}
      footer={<Footer index={index} busy={save.isPending} error={save.error} onBack={onBack} />}>
      <Alert tone="info">{t("suppliers.api.secretNote")}</Alert>
      {rows.length === 0 && <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">{t("suppliers.api.empty")}</div>}
      {rows.map((r, i) => {
        const secretLabel = SECRET_LABEL[r.auth_type ?? "none"];
        return (
          <div key={r.key} data-tour="api-connection" className="space-y-4 rounded-2xl border border-slate-200 p-4 sm:p-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className={cx("rounded-full px-2 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wide", r.environment === "production" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800")}>
                {t(`suppliers.env.${r.environment}`)}
              </span>
              <span className="font-semibold text-slate-900">{r.name || t("suppliers.api.untitled")}</span>
              <Button type="button" variant="secondary" className="ml-auto" onClick={() => { setDirty(true); setRows(rows.filter((_, j) => j !== i)); }}>
                <Trash2 className="h-4 w-4" /> {t("common.remove")}
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label={t("suppliers.api.name")} value={r.name} required onChange={(e) => patch(i, { name: e.target.value })} />
              <Select label={t("suppliers.api.purpose")} value={r.purpose} onChange={(e) => patch(i, { purpose: e.target.value })} options={opts(PURPOSES, (x) => t(`suppliers.purpose.${x}`))} />
              <Select label={t("suppliers.api.environment")} value={r.environment} onChange={(e) => patch(i, { environment: e.target.value })} options={opts(ENVIRONMENTS, (x) => t(`suppliers.env.${x}`))} />
              <Select label={t("suppliers.api.protocol")} value={r.protocol} onChange={(e) => pickProtocol(i, e.target.value)} options={opts(PROTOCOLS, (x) => t(`suppliers.protocol.${x}`))} />
            </div>
            {r.protocol === "sftp" ? (() => {
              const a = sftpParts(r.base_url);
              const set = (p: Partial<SftpParts>) => patch(i, { base_url: sftpUrl({ ...a, ...p }) });
              return (
                <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,0.6fr)_minmax(0,1.4fr)_minmax(0,0.8fr)]">
                  <Field label={t("suppliers.api.sftpHost")} value={a.host} required placeholder="sftp.supplier.com" onChange={(e) => set({ host: e.target.value })} />
                  <Field label={t("suppliers.api.sftpPort")} type="number" min={1} max={65535} value={a.port} onChange={(e) => set({ port: e.target.value })} />
                  <Field label={t("suppliers.api.sftpFolder")} value={a.folder} placeholder="/outgoing" hint={t("suppliers.api.sftpFolderHint")} onChange={(e) => set({ folder: e.target.value })} />
                  <Field label={t("suppliers.api.timeout")} type="number" min={1} max={300} value={r.timeout_seconds ?? 30} onChange={(e) => patch(i, { timeout_seconds: Number(e.target.value) })} />
                </div>
              );
            })() : (
              <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
                <Field label={t("suppliers.api.baseUrl")} value={r.base_url} required placeholder="https://api.supplier.com/v1" onChange={(e) => patch(i, { base_url: e.target.value })} />
                <Field label={t("suppliers.api.version")} value={v(r.api_version)} onChange={(e) => patch(i, { api_version: e.target.value })} />
                <Field label={t("suppliers.api.timeout")} type="number" min={1} max={300} value={r.timeout_seconds ?? 30} onChange={(e) => patch(i, { timeout_seconds: Number(e.target.value) })} />
              </div>
            )}
            {r.protocol === "sftp" && (
              <CdrBox supplierId={s.id} connectionId={r.id && !dirty ? r.id : null} settings={r.settings} canSync={rights.manage}
                onSetting={(k, x) => patch(i, { settings: { ...r.settings, [k]: x } })} />
            )}
            <Field label={t("suppliers.api.docs")} value={v(r.docs_url)} placeholder="https://" onChange={(e) => patch(i, { docs_url: e.target.value })} />

            <IntegrationBox row={r} adapters={adapters} onPick={(k) => pickAdapter(i, k)} onSetting={(k, x) => patch(i, { settings: { ...r.settings, [k]: x } })}
              consoleLink={r.id && !dirty && r.adapter ? `/suppliers/api-console?connection=${r.id}` : null} />

            <div data-tour="api-auth" className="space-y-3 rounded-xl bg-slate-50 p-4">
              <Select label={t("suppliers.api.auth")} value={r.auth_type} className="sm:max-w-xs" onChange={(e) => patch(i, { auth_type: e.target.value })} options={opts(AUTH_TYPES, (x) => t(`suppliers.auth.${x}`))} />
              <div className="grid gap-3 sm:grid-cols-2">
                {r.auth_type === "api_key" && <Field label={t("suppliers.api.header")} value={v(r.header_name)} onChange={(e) => patch(i, { header_name: e.target.value })} />}
                {["basic", "oauth2", "hmac", "token", "ssh_key"].includes(r.auth_type ?? "") && (
                  <EnvField label={t(r.auth_type === "oauth2" ? "suppliers.api.clientId" : r.auth_type === "hmac" ? "suppliers.api.keyId" : "suppliers.api.username")}
                    name={v(r.username_env)} placeholder="ROAM_USERNAME" isSet={envState(r, r.username_env)} legacy={!r.username_env && !!r.username}
                    onChange={(x) => patch(i, { username_env: x })} onClearLegacy={() => patch(i, { username: null })} />
                )}
                {["oauth2", "token"].includes(r.auth_type ?? "") && <Field label={t("suppliers.api.tokenUrl")} value={v(r.token_url)} placeholder="https://" onChange={(e) => patch(i, { token_url: e.target.value })} />}
                {r.auth_type === "oauth2" && <Field label={t("suppliers.api.scope")} value={v(r.scope)} onChange={(e) => patch(i, { scope: e.target.value })} />}
                {secretLabel && (
                  <EnvField label={t(`suppliers.secret.${secretLabel}`)} name={v(r.secret_env)} placeholder="ROAM_PASSWORD" isSet={envState(r, r.secret_env)}
                    legacy={!r.secret_env && r.secret_set && !r.clear_secret} onChange={(x) => patch(i, { secret_env: x })}
                    onClearLegacy={() => patch(i, { clear_secret: true })} />
                )}
                {r.auth_type === "ssh_key" && (
                  <EnvField label={t("suppliers.secret.privateKey")} name={v(r.private_key_env)} placeholder="SUPPLIER_SFTP_KEY" hint={t("suppliers.envVar.keyHint")}
                    isSet={envState(r, r.private_key_env)} legacy={!r.private_key_env && !!r.private_key_set && !r.clear_private_key}
                    onChange={(x) => patch(i, { private_key_env: x })} onClearLegacy={() => patch(i, { clear_private_key: true })} />
                )}
              </div>
              {r.auth_type === "mtls" && <p className="text-xs text-slate-500">{t("suppliers.api.mtlsNote")}</p>}
              {r.auth_type === "token" && <p className="text-xs text-slate-500">{t("suppliers.api.tokenNote")}</p>}
            </div>

            <details data-tour="api-callbacks" className="group rounded-xl border border-slate-200 p-4" open={!!(r.callback_url || r.their_ips)}>
              <summary className="cursor-pointer text-sm font-medium text-slate-800">{t("suppliers.api.callbacks")}</summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <Field label={t("suppliers.api.callbackUrl")} hint={t("suppliers.api.callbackHint")} value={v(r.callback_url)} placeholder="https://" onChange={(e) => patch(i, { callback_url: e.target.value })} />
                <SecretField label={t("suppliers.secret.callbackSecret")} saved={r.callback_secret_set && !r.clear_callback_secret} hint={r.callback_secret_hint} value={v(r.callback_secret)}
                  onChange={(x) => patch(i, { callback_secret: x, clear_callback_secret: false })} onClear={() => patch(i, { callback_secret: null, clear_callback_secret: true })}
                  onReveal={rights.secrets && r.id && !dirty ? revealer(s.id, "callback", r.id) : undefined} />
                <Field label={t("suppliers.api.theirIps")} hint={t("suppliers.api.theirIpsHint")} value={r.their_ips} placeholder="203.0.113.10, 198.51.100.0/24" onChange={(e) => patch(i, { their_ips: e.target.value })} />
              </div>
            </details>

            <div className="flex flex-wrap items-center gap-3">
              <Check label={t("suppliers.api.active")} checked={r.is_active ?? true} onChange={(x) => patch(i, { is_active: x })} />
              <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">
                {r.last_test_message && (
                  <span className={cx("inline-flex items-center gap-1", r.last_test_ok ? "text-emerald-700" : "text-red-700")}>
                    {r.last_test_ok ? <CircleCheck className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
                    {r.last_test_message} {r.last_test_at && <span className="text-slate-400">({fmtDate(r.last_test_at)})</span>}
                  </span>
                )}
                <Button type="button" data-tour="api-test" variant="secondary" disabled={!r.base_url || test.isPending} busy={test.isPending && test.variables === i}
                  title={!r.id || dirty ? t("suppliers.api.saveToTest") : undefined} onClick={() => test.mutate(i)}>
                  {t("suppliers.api.test")}
                </Button>
              </div>
            </div>
          </div>
        );
      })}
      {test.error && <Alert>{test.error.message}</Alert>}
      <Button type="button" data-tour="api-add" variant="secondary" onClick={() => { setDirty(true); setRows([...rows, blank(rows.length)]); }}><Plus className="h-4 w-4" /> {t("suppliers.api.add")}</Button>
    </StepCard>
  );
}

/** Which integration calls this API, and its settings (reseller id, zone...). */
function IntegrationBox({ row: r, adapters, onPick, onSetting, consoleLink }: {
  row: ConnRow; adapters: Adapter[]; onPick: (key: string) => void; onSetting: (key: string, value: string | boolean) => void; consoleLink: string | null;
}) {
  const t = useT();
  const usable = adapters.filter((a) => a.protocols.includes(r.protocol ?? "rest"));
  const a = adapters.find((x) => x.key === r.adapter);
  return (
    <div data-tour="api-integration" className="space-y-3 rounded-xl border border-brand/20 bg-brand/[0.03] p-4">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] sm:items-end">
        <Select label={t("suppliers.api.integration")} value={r.adapter ?? ""} onChange={(e) => onPick(e.target.value)}
          options={[{ value: "", label: t("suppliers.api.noIntegration") }, ...usable.map((x) => ({ value: x.key, label: x.name }))]} />
        <p className="pb-2 text-xs text-slate-500">{a ? a.description : t("suppliers.api.integrationHint")}</p>
      </div>
      {a && a.settings_fields.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {a.settings_fields.filter((p) => !(r.protocol === "sftp" && CDR_SETTINGS.has(p.name))).map((p) => (
            <ParamInput key={p.name} p={p} value={r.settings[p.name] ?? (p.type === "boolean" ? false : "")} onChange={(x) => onSetting(p.name, x)} />
          ))}
        </div>
      )}
      {a && a.env_vars.length > 0 && <p className="text-xs text-slate-500">{t("suppliers.api.envNote", { names: a.env_vars.join(", ") })}</p>}
      {consoleLink && <Link to={consoleLink} className="inline-block text-sm font-medium text-brand-ink hover:underline">{t("suppliers.api.openConsole")}</Link>}
    </div>
  );
}

/** A credential kept in the server's .env: only the variable's name is entered here. */
function EnvField({ label, name, placeholder, hint, isSet, legacy, onChange, onClearLegacy }: {
  label: string; name: string; placeholder: string; hint?: string; isSet: boolean | null; legacy: boolean;
  onChange: (v: string) => void; onClearLegacy: () => void;
}) {
  const t = useT();
  return (
    <div>
      <Field label={label} value={name} placeholder={placeholder} autoComplete="off" spellCheck={false} className="font-mono"
        hint={hint ?? t("suppliers.envVar.hint")} onChange={(e) => onChange(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ""))} />
      {isSet !== null && (
        <span className={cx("mt-1 inline-flex items-center gap-1 text-xs", isSet ? "text-emerald-700" : "text-amber-700")}>
          {isSet ? <CircleCheck className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
          {t(isSet ? "suppliers.envVar.set" : "suppliers.envVar.notSet")}
        </span>
      )}
      {legacy && (
        <p className="mt-1 text-xs text-amber-700">
          {t("suppliers.envVar.legacy")}{" "}
          <button type="button" className="font-medium text-red-700 hover:underline" onClick={onClearLegacy}>{t("common.remove")}</button>
        </p>
      )}
    </div>
  );
}

/** A secret input. When one is saved it shows masked, with Replace and Remove. */
function SecretField({ label, saved, hint, value, onChange, onClear, onReveal }: {
  label: string; saved: boolean; hint: string | null | undefined; value: string; onChange: (v: string) => void; onClear: () => void; onReveal?: () => Promise<string>;
}) {
  const t = useT();
  const [replacing, setReplacing] = useState(false);
  if (saved && !replacing) {
    return (
      <div>
        <span className="mb-1.5 block text-sm font-medium text-slate-700">{label}</span>
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2">
          <MaskedSecret set hint={hint} onReveal={onReveal} />
          <span className="ml-auto flex gap-3 text-xs font-medium">
            <button type="button" className="text-brand-ink hover:underline" onClick={() => setReplacing(true)}>{t("suppliers.secret.replace")}</button>
            <button type="button" className="text-red-700 hover:underline" onClick={onClear}>{t("common.remove")}</button>
          </span>
        </div>
      </div>
    );
  }
  return (
    <Field label={label} type="password" autoComplete="new-password" value={value} hint={saved ? t("suppliers.secret.replaceHint") : t("suppliers.secret.encryptedHint")}
      onChange={(e) => onChange(e.target.value)} />
  );
}

// ---------------------------------------------------------------- 6 portals

type PortalRow = Schemas["PortalForm"] & { key: string; password_set: boolean; password_hint: string | null };

function PortalsStep({ s, index, onNext, onBack }: StepProps) {
  const t = useT();
  const rights = useSupplierRights();
  const [rows, setRows] = useState<PortalRow[]>(() => s.portals.map((p) => ({ ...p, key: p.id, clear_password: false })));
  const [dirty, setDirty] = useState(false);
  const patch = (i: number, p: Partial<PortalRow>) => { setDirty(true); setRows((r) => r.map((x, j) => (j === i ? { ...x, ...p } : x))); };
  const save = useStepSave(s, () => {
    const portals = rows.map(({ key: _k, password_set: _a, password_hint: _b, ...r }) => ({ ...r, password: r.password || null }));
    return call(api.PUT("/api/v1/suppliers/{supplier_id}/portals", { params: { path: { supplier_id: s.id } }, body: { portals } }));
  }, onNext);

  return (
    <StepCard title={t("suppliers.steps.portals.title")} intro={t("suppliers.steps.portals.intro")} onSubmit={() => save.mutate(undefined)}
      footer={<Footer index={index} busy={save.isPending} error={save.error} onBack={onBack} />}>
      {rows.length === 0 && <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">{t("suppliers.portals.empty")}</div>}
      {rows.map((r, i) => (
        <div key={r.key} className="space-y-3 rounded-2xl border border-slate-200 p-4 sm:p-5">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,2fr)]">
            <Field label={t("suppliers.portals.name")} value={r.name} required onChange={(e) => patch(i, { name: e.target.value })} />
            <Select label={t("suppliers.portals.purpose")} value={r.purpose} onChange={(e) => patch(i, { purpose: e.target.value })} options={opts(PORTAL_PURPOSES, (x) => t(`suppliers.portalPurpose.${x}`))} />
            <Field label={t("suppliers.portals.url")} value={r.url} required placeholder="https://portal.supplier.com" onChange={(e) => patch(i, { url: e.target.value })} />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t("suppliers.portals.username")} value={v(r.username)} autoComplete="off" onChange={(e) => patch(i, { username: e.target.value })} />
            <SecretField label={t("suppliers.secret.password")} saved={r.password_set && !r.clear_password} hint={r.password_hint} value={v(r.password)}
              onChange={(x) => patch(i, { password: x, clear_password: false })} onClear={() => patch(i, { password: null, clear_password: true })}
              onReveal={rights.secrets && r.id && !dirty ? revealer(s.id, "portal", r.id) : undefined} />
            <Field label={t("suppliers.portals.mfa")} hint={t("suppliers.portals.mfaHint")} value={v(r.mfa_note)} onChange={(e) => patch(i, { mfa_note: e.target.value })} />
          </div>
          <div className="flex justify-end">
            <Button type="button" variant="secondary" onClick={() => { setDirty(true); setRows(rows.filter((_, j) => j !== i)); }}><Trash2 className="h-4 w-4" /> {t("common.remove")}</Button>
          </div>
        </div>
      ))}
      <Button type="button" variant="secondary" onClick={() => { setDirty(true); setRows([...rows, { key: `new-${Date.now()}`, name: rows.length ? "" : t("suppliers.portals.defaultName"), purpose: "management", url: "", password_set: false, password_hint: null, clear_password: false }]); }}>
        <Plus className="h-4 w-4" /> {t("suppliers.portals.add")}
      </Button>
    </StepCard>
  );
}

// ---------------------------------------------------------------- 7 review

function ReviewStep({ s, index, onBack }: StepProps) {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const activate = useMutation({
    mutationFn: () => call(api.POST("/api/v1/suppliers/{supplier_id}/status", { params: { path: { supplier_id: s.id } }, body: { status: "active", confirm_live: false } })),
    onSuccess: (saved) => {
      qc.setQueryData(supplierKeys.one(saved.id), saved);
      void qc.invalidateQueries({ queryKey: supplierKeys.list });
      nav(`/suppliers/${s.id}`);
    },
  });
  const missing = s.checks.filter((c) => c.required && !c.ok);
  return (
    <div className="space-y-4">
      <Card title={t("suppliers.steps.review.title")}>
        <p className="-mt-1 mb-4 text-sm text-slate-500">{t("suppliers.steps.review.intro")}</p>
        <ul data-tour="review-checks" className="grid gap-2 sm:grid-cols-2">
          {s.checks.map((c) => (
            <li key={c.key} className={cx("flex items-start gap-2 rounded-xl px-3 py-2 text-sm", c.ok ? "bg-emerald-50 text-emerald-900" : c.required ? "bg-red-50 text-red-900" : "bg-amber-50 text-amber-900")}>
              {c.ok ? <CircleCheck className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
              <span>
                <span className="font-medium">{t(`suppliers.checks.${c.key}`)}</span>
                {!c.ok && <span className="block text-xs opacity-80">{c.required ? t("suppliers.checks.required") : t("suppliers.checks.recommended")}</span>}
              </span>
            </li>
          ))}
        </ul>
      </Card>
      <SupplierSummaryView s={s} editable />
      <div data-tour="wizard-footer" className="sticky bottom-0 z-10 flex flex-wrap items-center justify-end gap-2 rounded-2xl border border-slate-200/80 bg-white/90 px-4 py-3 backdrop-blur">
        {activate.error && <div className="mr-auto"><Alert>{activate.error.message}</Alert></div>}
        {missing.length > 0 && <span className="mr-auto text-sm text-slate-600">{t("suppliers.wizard.fixFirst", { count: missing.length })}</span>}
        <Button type="button" variant="secondary" onClick={onBack}><ArrowLeft className="h-4 w-4" /> {t("suppliers.wizard.back")}</Button>
        {s.status === "draft" ? (
          <>
            <Button type="button" variant="secondary" onClick={() => nav("/suppliers")}>{t("suppliers.wizard.keepDraft")}</Button>
            <Button type="button" data-tour="wizard-activate" disabled={!s.can_activate || index < 0} busy={activate.isPending} onClick={() => activate.mutate()}>
              <CircleCheck className="h-4 w-4" /> {t("suppliers.wizard.activate")}
            </Button>
          </>
        ) : (
          <Button type="button" onClick={() => nav(`/suppliers/${s.id}`)}>{t("common.done")}</Button>
        )}
      </div>
    </div>
  );
}
