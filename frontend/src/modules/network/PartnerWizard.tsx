import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, ArrowRight, Check as CheckIcon, CircleAlert, CircleCheck, Lock, Plus, Rocket, ShieldCheck, Trash2,
} from "lucide-react";
import { useLayoutEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useCatalog } from "@/i18n/catalog";
import { LANGUAGES, useT } from "@/i18n";
import { Alert, Button, Card, Field, SecretOnce, Select, Spinner, cx } from "@/ui";
import { BillingModelPicker, BillingTypePicker, type BillingType, BusinessTypeChips, BusinessTypePicker, NoStorefrontTag, typesProblem } from "./BusinessTypes";
import { MarketsPicker, marketsSummary } from "./MarketsPicker";
import { PartnerRatesPanel } from "./PartnerRatesPanel";
import { useSupplierSave } from "./supplierRemoval";
import { Flag, useCountries, useGeoNames, type Country } from "@/modules/geo/geo";
import {
  BILLING, CONTACT_ROLES, LevelPicker, PartnerLogo, PartnerLogoField, STEPS, nul, partnerKeys, uploadPartnerLogo, usePartner, usePartnerOptions, v,
  type Level, type Partner, type StepKey,
} from "./partners";

/**
 * New partner, one step at a time (/network/new, /network/:tenantId/setup?step=).
 * The account exists from step 1 in "onboarding" status: nobody can sign in to it until the
 * last step activates it. Every step is saved on "Save and continue".
 */
export function PartnerWizard() {
  const t = useT();
  const { tenantId } = useParams();
  const [params, setParams] = useSearchParams();
  const q = usePartner(tenantId);
  const p = q.data;
  const reached = p ? (p.status === "onboarding" ? p.profile.setup_step : STEPS.length) : 1;
  const wanted = (params.get("step") as StepKey | null) ?? (p ? STEPS[Math.max(0, reached - 1)]! : "basics");
  const step: StepKey = STEPS.includes(wanted) && STEPS.indexOf(wanted) < reached ? wanted : STEPS[Math.max(0, reached - 1)]!;
  const index = STEPS.indexOf(step);
  const go = (k: StepKey) => setParams({ step: k });

  if (tenantId && q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const missing = new Set((p?.checklist ?? []).filter((c) => !c.ok).map((c) => c.step));

  return (
    <>
      <PageHeader title={p ? p.name : t("partners.wizard.newTitle")} subtitle={t("partners.wizard.subtitle")}
        icon={p ? <PartnerLogo name={p.name} url={p.logo_url} className="size-12 rounded-2xl text-base" /> : undefined}
        actions={<Link to={p && p.status !== "onboarding" ? `/network/${p.id}` : "/network"} className="text-sm font-medium text-slate-600 hover:text-slate-900">
          {p && p.status !== "onboarding" ? t("partners.wizard.toOverview") : t("partners.wizard.backToList")}</Link>} />
      {p?.status === "onboarding" && (
        <div className="mb-5 flex items-start gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <Lock className="mt-0.5 size-4 shrink-0" />
          <span>{t("partners.wizard.lockedNote")}</span>
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-[15.5rem_minmax(0,1fr)]">
        <nav data-tour="wizard-steps" aria-label={t("partners.wizard.steps")}>
          <ol className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:gap-1 lg:overflow-visible">
            {STEPS.map((k, i) => {
              const open = i < reached;
              const current = k === step;
              const done = open && !current && i < reached - 1 && !missing.has(k);
              const warn = open && !current && missing.has(k) && i < reached - 1;
              return (
                <li key={k} className="shrink-0">
                  <button type="button" disabled={!open} onClick={() => go(k)} aria-current={current ? "step" : undefined}
                    className={cx("flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm transition",
                      current ? "bg-white shadow-card ring-1 ring-slate-200" : open ? "hover:bg-white/70" : "cursor-not-allowed opacity-50")}>
                    <span className={cx("flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                      current ? "btn-primary text-white" : warn ? "bg-amber-100 text-amber-700" : done ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500")}>
                      {done ? <CheckIcon className="size-3.5" /> : warn ? "!" : i + 1}
                    </span>
                    <span className="min-w-0">
                      <span className={cx("block font-medium", current ? "text-slate-900" : "text-slate-700")}>{t(`partners.steps.${k}.title`)}</span>
                      <span className="hidden text-xs text-slate-500 lg:block">{t(`partners.steps.${k}.hint`)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          {p && <p className="mt-4 hidden px-3 text-xs text-slate-500 lg:block">{t("partners.wizard.savedNote")}</p>}
        </nav>
        <div className="min-w-0">
          <StepBody key={`${step}-${p?.id ?? "new"}`} step={step} p={p} index={index}
            onNext={() => go(STEPS[Math.min(STEPS.length - 1, index + 1)]!)} onBack={() => index > 0 && go(STEPS[index - 1]!)} goTo={go} />
        </div>
      </div>
    </>
  );
}

type StepProps = { p: Partner; index: number; onNext: () => void; onBack: () => void; goTo: (k: StepKey) => void };

function StepBody({ step, p, ...rest }: { step: StepKey; p: Partner | undefined; index: number; onNext: () => void; onBack: () => void; goTo: (k: StepKey) => void }) {
  if (step === "basics" || !p) return <BasicsStep p={p} {...rest} />;
  const props = { p, ...rest };
  switch (step) {
    case "market": return <MarketStep {...props} />;
    case "company": return <CompanyStep {...props} />;
    case "commercial": return <CommercialStep {...props} />;
    case "contacts": return <ContactsStep {...props} />;
    case "access": return <AccessStep {...props} />;
    case "suppliers": return <SuppliersStep {...props} />;
    case "rates": return <RatesStep {...props} />;
    default: return <ReviewStep {...props} />;
  }
}

function useSave(p: Partner | undefined, run: () => Promise<Partner>, onNext: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: (saved) => {
      qc.setQueryData(partnerKeys.one(saved.id), saved);
      void qc.invalidateQueries({ queryKey: partnerKeys.list });
      if (p) onNext();
    },
  });
}

function StepCard({ title, intro, children, onSubmit, footer }: { title: string; intro: string; children: ReactNode; onSubmit: () => void; footer: ReactNode }) {
  // A step opens at its top. The first field takes the cursor (autoFocus), and the browser would
  // otherwise scroll down to it, so the form seemed to load from the bottom.
  useLayoutEffect(() => {
    window.scrollTo({ top: 0 });
    document.querySelector("main")?.scrollTo({ top: 0 });
  }, [title]);
  return (
    <form data-tour="wizard-form" onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(); }}>
      <Card title={title}>
        <p className="-mt-1 mb-5 text-sm text-slate-500">{intro}</p>
        <div className="space-y-6">{children}</div>
      </Card>
      <div data-tour="wizard-footer" className="sticky bottom-0 z-10 mt-4 flex flex-wrap items-center justify-end gap-2 rounded-2xl border border-slate-200/80 bg-white/90 px-4 py-3 backdrop-blur">
        {footer}
      </div>
    </form>
  );
}

function Footer({ index, busy, error, onBack, label }: { index: number; busy: boolean; error: Error | null; onBack: () => void; label?: string }) {
  const t = useT();
  return (
    <>
      {error && <div className="mr-auto max-w-xl"><Alert>{error.message}</Alert></div>}
      {index > 0 && <Button type="button" variant="secondary" onClick={onBack}><ArrowLeft className="size-4" />{t("partners.wizard.back")}</Button>}
      <Button type="submit" busy={busy} data-tour="wizard-save">{label ?? t("partners.wizard.saveNext")}<ArrowRight className="size-4" /></Button>
    </>
  );
}

function Section({ title, hint, action, children }: { title: string; hint?: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <fieldset className="space-y-3 border-t border-slate-100 pt-5 first:border-t-0 first:pt-0">
      <legend className="sr-only">{title}</legend>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
          {hint && <p className="text-xs text-slate-500">{hint}</p>}
        </div>
        {action}
      </div>
      {children}
    </fieldset>
  );
}

function useSortedCountries() {
  const countries = useCountries();
  const names = useGeoNames();
  return useMemo(() => {
    const list = [...(countries.data ?? [])].sort((a, b) => names.country(a).localeCompare(names.country(b)));
    return { list, name: (c: Country) => names.country(c), byIso: new Map(list.map((c) => [c.iso2, c])) };
  }, [countries.data, names]);
}

// ---------------------------------------------------------------- 1 basics

function BasicsStep({ p, index, onNext, onBack }: { p: Partner | undefined; index: number; onNext: () => void; onBack: () => void }) {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const options = usePartnerOptions();
  const parents = options.data?.parents ?? [];
  const [search] = useSearchParams();
  const [parentId, setParentId] = useState(p?.parent_id ?? search.get("parent") ?? "");
  // Partners only: resellers are made on their own page (a name, a login and a commission).
  const type: "partner" | "reseller" = p?.type === "reseller" ? "reseller" : "partner";
  const [f, setF] = useState({ name: v(p?.name), code: v(p?.profile.code), legal_name: v(p?.profile.legal_name) });
  const [types, setTypes] = useState<string[]>(p?.profile.business_types?.length ? p.profile.business_types : ["travel", "retail"]);
  const [closeShop, setCloseShop] = useState(false);
  // Taking Retail away closes the partner's shop: ask for a tick first.
  const shopClosing = !!p && (p.profile.business_types ?? []).includes("retail") && !types.includes("retail");
  const problem = typesProblem(types);
  const [codeTouched, setCodeTouched] = useState(!!p);
  const [logo, setLogo] = useState<File | null>(null);
  const set = <K extends keyof typeof f>(k: K, val: (typeof f)[K]) => setF((x) => ({ ...x, [k]: val }));
  const suggest = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 20);
  const parent = parents.find((x) => x.id === (parentId || parents[0]?.id));
  const save = useMutation({
    mutationFn: () => {
      const body: Schemas["BasicsIn"] = { ...f, business_types: types, legal_name: nul(f.legal_name), type, parent_id: parentId || parents[0]?.id || null, confirm_storefront_off: closeShop };
      return p
        ? call(api.PUT("/api/v1/partners/{tenant_id}/basics", { params: { path: { tenant_id: p.id } }, body }))
        : call(api.POST("/api/v1/partners", { body })).then(async (made) => {
          // The logo goes up once the partner exists; a bad file doesn't undo the partner.
          if (!logo) return made;
          try { return await uploadPartnerLogo(made.id, logo); } catch { return made; }
        });
    },
    onSuccess: (saved) => {
      qc.setQueryData(partnerKeys.one(saved.id), saved);
      void qc.invalidateQueries({ queryKey: partnerKeys.list });
      if (p) onNext();
      else nav(`/network/${saved.id}/setup?step=market`, { replace: true });
    },
  });

  return (
    <StepCard title={t("partners.steps.basics.title")} intro={t("partners.steps.basics.intro")} onSubmit={() => { if (!problem) save.mutate(); }}
      footer={<Footer index={index} busy={save.isPending} error={save.error} onBack={onBack} label={p ? undefined : t("partners.wizard.start")} />}>
      <Section title={t("partners.basics.place")} hint={t("partners.basics.placeHint")}>
        {p ? (
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">{t("partners.basics.under", { name: p.parent_name ?? "—" })} · {t(`partners.tier.${p.type === "reseller" ? "reseller" : "partner"}`)}</p>
        ) : (
          <>
            <Select label={t("partners.basics.parent")} value={parentId || parents[0]?.id || ""} onChange={(e) => setParentId(e.target.value)}
              options={parents.map((x) => ({ value: x.id, label: `${" ".repeat(x.depth)}${x.name}` }))} />
            <p className="text-sm text-slate-600">{t(parent && parent.type === "partner" ? "partners.basics.subPartnerOnly" : "partners.basics.partnerOnly")}</p>
          </>
        )}
      </Section>
      <Section title={t("partners.basics.business")} hint={t("partners.basics.businessHint")}>
        <BusinessTypePicker value={types} onChange={setTypes} reseller={type === "reseller"} />
        {problem && <Alert>{t(`partners.btype.${problem}`)}</Alert>}
        {shopClosing && (
          <label className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-900 ring-1 ring-amber-200">
            <input type="checkbox" className="mt-0.5" required checked={closeShop} onChange={(e) => setCloseShop(e.target.checked)} />
            <span>{t("partners.btype.closeShop")}</span>
          </label>
        )}
      </Section>
      <Section title={t("partners.basics.identity")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={`${t("partners.basics.name")} *`} hint={t("partners.basics.nameHint")} value={f.name} required minLength={2} autoFocus
            onChange={(e) => { set("name", e.target.value); if (!codeTouched) set("code", suggest(e.target.value)); }} />
          <Field label={`${t("partners.basics.code")} *`} hint={t("partners.basics.codeHint")} value={f.code} required maxLength={20} className="[&_input]:font-mono"
            onChange={(e) => { setCodeTouched(true); set("code", e.target.value.toUpperCase().replace(/\s/g, "_")); }} />
          <Field label={t("partners.basics.legalName")} hint={t("partners.basics.legalHint")} value={f.legal_name} onChange={(e) => set("legal_name", e.target.value)} className="sm:col-span-2" />
        </div>
        <div className="mt-4 rounded-xl border border-dashed border-slate-200 p-4">
          <PartnerLogoField p={p} name={f.name} pending={logo} onPending={setLogo} />
        </div>
      </Section>
    </StepCard>
  );
}

// ---------------------------------------------------------------- 2 market

function MarketStep({ p, index, onNext, onBack }: StepProps) {
  const t = useT();
  const { list, name, byIso } = useSortedCountries();
  const [f, setF] = useState({ country_iso2: v(p.profile.country_iso2), currency: v(p.profile.currency), timezone: v(p.profile.timezone), language: v(p.profile.language) });
  const [markets, setMarkets] = useState<string[]>(p.profile.markets);
  // Markets served is optional: off (the default) hides the map and saves none.
  const [pickMarkets, setPickMarkets] = useState(p.profile.markets.length > 0);
  const set = <K extends keyof typeof f>(k: K, val: (typeof f)[K]) => setF((x) => ({ ...x, [k]: val }));
  const home = byIso.get(f.country_iso2);
  const currencies = useMemo(() => {
    const out = new Map<string, string>();
    for (const c of home?.currencies ?? []) out.set(c.code, `${c.code}${c.name ? ` · ${c.name}` : ""}`);
    for (const c of ["USD", "EUR", "GBP", "AED", "INR", "SGD"]) if (!out.has(c)) out.set(c, c);
    if (f.currency && !out.has(f.currency)) out.set(f.currency, f.currency);
    return [...out.entries()];
  }, [home, f.currency]);
  const pickCountry = (iso: string) => {
    const c = byIso.get(iso);
    setF((x) => ({
      ...x, country_iso2: iso,
      currency: c?.currencies[0]?.code ?? x.currency,
      timezone: c?.timezones.includes(x.timezone) ? x.timezone : (c?.timezones[0] ?? ""),
    }));
    if (iso && !markets.includes(iso)) setMarkets((m) => [iso, ...m]);
  };
  const toggleMarkets = (on: boolean) => {
    setPickMarkets(on);
    if (on && f.country_iso2 && !markets.includes(f.country_iso2)) setMarkets((m) => [f.country_iso2, ...m]);
  };
  const save = useSave(p, () => call(api.PUT("/api/v1/partners/{tenant_id}/market", {
    params: { path: { tenant_id: p.id } },
    body: { country_iso2: f.country_iso2, currency: f.currency, timezone: nul(f.timezone), language: nul(f.language), markets: pickMarkets ? markets : [] },
  })), onNext);

  return (
    <StepCard title={t("partners.steps.market.title")} intro={t("partners.steps.market.intro")} onSubmit={() => save.mutate()}
      footer={<Footer index={index} busy={save.isPending} error={save.error} onBack={onBack} />}>
      <Section title={t("partners.market.home")} hint={t("partners.market.homeHint")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("partners.market.country")} *</span>
            <div className="flex items-center gap-2">
              {f.country_iso2 && <Flag iso2={f.country_iso2} className="h-5 w-7 shrink-0 rounded-sm" />}
              <select required value={f.country_iso2} onChange={(e) => pickCountry(e.target.value)}
                className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30">
                <option value="">{t("partners.market.pick")}</option>
                {list.map((c) => <option key={c.iso2} value={c.iso2}>{name(c)}</option>)}
              </select>
            </div>
          </label>
          <Select label={`${t("partners.market.currency")} *`} value={f.currency} onChange={(e) => set("currency", e.target.value)}
            options={[{ value: "", label: "—" }, ...currencies.map(([value, label]) => ({ value, label }))]} />
          <Select label={t("partners.market.timezone")} value={f.timezone} onChange={(e) => set("timezone", e.target.value)}
            options={[{ value: "", label: "—" }, ...[...new Set([...(home?.timezones ?? []), ...(f.timezone ? [f.timezone] : [])])].map((z) => ({ value: z, label: z }))]} />
          <Select label={t("partners.market.language")} value={f.language} onChange={(e) => set("language", e.target.value)}
            options={[{ value: "", label: t("partners.market.languageDefault") }, ...LANGUAGES.map((l) => ({ value: l.code, label: l.name }))]} />
        </div>
      </Section>
      <Section title={t("partners.market.markets")} hint={pickMarkets ? t("partners.market.marketsHint") : t("partners.market.marketsOff")}
        action={<span className="flex shrink-0 items-center gap-2 text-xs font-medium text-slate-600">
          {pickMarkets ? t("partners.market.marketsOn") : t("partners.market.marketsOffShort")}
          <PartSwitch on={pickMarkets} onChange={toggleMarkets} label={t("partners.market.markets")} />
        </span>}>
        {pickMarkets && <MarketsPicker countries={list} value={markets} onChange={setMarkets} home={f.country_iso2 || undefined} />}
      </Section>
    </StepCard>
  );
}

// ---------------------------------------------------------------- 3 company

function CompanyStep({ p, index, onNext, onBack }: StepProps) {
  const t = useT();
  const pr = p.profile;
  const [f, setF] = useState({
    legal_name: v(pr.legal_name) || p.name, registration_number: v(pr.registration_number), tax_id: v(pr.tax_id), address_line1: v(pr.address_line1),
    address_line2: v(pr.address_line2), city: v(pr.city), state: v(pr.state), postal_code: v(pr.postal_code), website: v(pr.website),
    email: v(pr.email), phone: v(pr.phone), support_email: v(pr.support_email), support_phone: v(pr.support_phone),
  });
  const set = <K extends keyof typeof f>(k: K, val: string) => setF((x) => ({ ...x, [k]: val }));
  const save = useSave(p, () => call(api.PUT("/api/v1/partners/{tenant_id}/company", {
    params: { path: { tenant_id: p.id } },
    body: Object.fromEntries(Object.entries(f).map(([k, x]) => [k, k === "legal_name" || k === "email" ? x.trim() : nul(x)])) as Schemas["CompanyIn"],
  })), onNext);
  const F = (k: keyof typeof f, label: string, extra: Omit<React.InputHTMLAttributes<HTMLInputElement>, "size"> & { hint?: string; className?: string } = {}) =>
    <Field label={label} value={f[k]} onChange={(e) => set(k, e.target.value)} {...extra} />;

  return (
    <StepCard title={t("partners.steps.company.title")} intro={t("partners.steps.company.intro")} onSubmit={() => save.mutate()}
      footer={<Footer index={index} busy={save.isPending} error={save.error} onBack={onBack} />}>
      <Section title={t("partners.company.legal")}>
        <div className="grid gap-3 sm:grid-cols-3">
          {F("legal_name", `${t("partners.basics.legalName")} *`, { required: true, autoFocus: true, className: "sm:col-span-3" })}
          {F("registration_number", t("partners.company.registration"))}
          {F("tax_id", t("partners.company.taxId"), { hint: t("partners.company.taxHint") })}
          {F("website", t("partners.company.website"), { placeholder: "https://" })}
        </div>
      </Section>
      <Section title={t("partners.company.address")}>
        <div className="grid gap-3 sm:grid-cols-2">
          {F("address_line1", t("partners.company.address1"))}
          {F("address_line2", t("partners.company.address2"))}
          {F("city", t("partners.company.city"))}
          <div className="grid grid-cols-2 gap-3">
            {F("state", t("partners.company.state"))}
            {F("postal_code", t("partners.company.postalCode"))}
          </div>
        </div>
      </Section>
      <Section title={t("partners.company.reach")} hint={t("partners.company.reachHint")}>
        <div className="grid gap-3 sm:grid-cols-2">
          {F("email", `${t("partners.company.email")} *`, { type: "email", required: true })}
          {F("phone", t("partners.company.phone"), { type: "tel" })}
          {F("support_email", t("partners.company.supportEmail"), { type: "email" })}
          {F("support_phone", t("partners.company.supportPhone"), { type: "tel" })}
        </div>
      </Section>
    </StepCard>
  );
}

// ---------------------------------------------------------------- 4 commercial

function CommercialStep({ p, index, onNext, onBack }: StepProps) {
  const t = useT();
  const pr = p.profile;
  const [f, setF] = useState({
    billing_model: pr.billing_model as (typeof BILLING)[number], billing_type: (pr.billing_type ?? "usage") as BillingType, billing_email: v(pr.billing_email), credit_limit: v(pr.credit_limit),
    payment_terms_days: v(pr.payment_terms_days), commission_pct: v(pr.commission_pct), contract_start: v(pr.contract_start),
    contract_end: v(pr.contract_end), notes: v(pr.notes),
  });
  const set = <K extends keyof typeof f>(k: K, val: (typeof f)[K]) => setF((x) => ({ ...x, [k]: val }));
  const save = useSave(p, () => call(api.PUT("/api/v1/partners/{tenant_id}/commercial", {
    params: { path: { tenant_id: p.id } },
    body: {
      billing_model: f.billing_model, billing_type: f.billing_type, billing_email: nul(f.billing_email), credit_limit: f.billing_model === "postpaid" ? nul(f.credit_limit.replace(",", ".")) : null,
      payment_terms_days: f.payment_terms_days ? Number(f.payment_terms_days) : null, commission_pct: nul(f.commission_pct.replace(",", ".")),
      contract_start: nul(f.contract_start), contract_end: nul(f.contract_end), notes: nul(f.notes),
    } as Schemas["CommercialIn"],
  })), onNext);
  const cur = pr.currency ?? "";

  return (
    <StepCard title={t("partners.steps.commercial.title")} intro={t("partners.steps.commercial.intro")} onSubmit={() => save.mutate()}
      footer={<Footer index={index} busy={save.isPending} error={save.error} onBack={onBack} />}>
      <Section title={t("partners.commercial.billing")}>
        <BillingModelPicker value={f.billing_model} onChange={(b) => set("billing_model", b)} />
        {pr.billing_model === "wallet" && f.billing_model !== "wallet" && <Alert tone="info">{t("partners.billFlow.walletKept")}</Alert>}
        <div>
          <p className="mb-2 text-sm font-medium text-slate-700">{t("partners.billingType.title")}</p>
          <BillingTypePicker value={f.billing_type} onChange={(b) => set("billing_type", b)} />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t("partners.commercial.creditLimit")} inputMode="decimal" disabled={f.billing_model !== "postpaid"}
            hint={f.billing_model !== "postpaid" ? t("partners.billFlow.creditPostpaidOnly") : cur ? t("partners.commercial.inCurrency", { currency: cur }) : undefined}
            value={f.billing_model === "postpaid" ? f.credit_limit : ""} onChange={(e) => set("credit_limit", e.target.value)} placeholder="0.00" />
          <div>
            <Field label={`${t("partners.commercial.terms")}${f.billing_model === "postpaid" ? " *" : ""}`} inputMode="numeric" value={f.payment_terms_days}
              required={f.billing_model === "postpaid"} onChange={(e) => set("payment_terms_days", e.target.value.replace(/\D/g, ""))} />
            <div className="mt-1.5 flex gap-1">
              {[7, 15, 30, 45, 60].map((d) => (
                <button key={d} type="button" onClick={() => set("payment_terms_days", String(d))}
                  className={cx("rounded-md px-2 py-0.5 text-xs ring-1", f.payment_terms_days === String(d) ? "bg-brand text-white ring-brand" : "text-slate-600 ring-slate-200 hover:ring-slate-300")}>
                  {d}
                </button>
              ))}
            </div>
          </div>
          <Field label={t("partners.commercial.billingEmail")} type="email" value={f.billing_email} onChange={(e) => set("billing_email", e.target.value)} />
        </div>
      </Section>
      <Section title={t("partners.commercial.deal")} hint={t("partners.commercial.dealHint")}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t("partners.commercial.commission")} inputMode="decimal" value={f.commission_pct} onChange={(e) => set("commission_pct", e.target.value)} placeholder="0" />
          <Field label={t("partners.commercial.start")} type="date" value={f.contract_start} onChange={(e) => set("contract_start", e.target.value)} />
          <Field label={t("partners.commercial.end")} type="date" value={f.contract_end} onChange={(e) => set("contract_end", e.target.value)} />
        </div>
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("partners.commercial.notes")}</span>
          <textarea rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)}
            className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
        </label>
      </Section>
    </StepCard>
  );
}

// ---------------------------------------------------------------- 5 contacts

type Row = { key: string; role: (typeof CONTACT_ROLES)[number]; name: string; job_title: string; email: string; phone: string };

function ContactsStep({ p, index, onNext, onBack }: StepProps) {
  const t = useT();
  const pr = p.profile;
  const [admin, setAdmin] = useState({ email: v(pr.admin_email), name: v(pr.admin_name) });
  const [rows, setRows] = useState<Row[]>(() => pr.contacts.length
    ? pr.contacts.map((c, i) => ({ key: `c${i}`, role: c.role, name: c.name, job_title: v(c.job_title), email: v(c.email), phone: v(c.phone) }))
    : [{ key: "c0", role: "commercial", name: "", job_title: "", email: "", phone: "" }]);
  const setRow = (i: number, patch: Partial<Row>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const save = useSave(p, () => call(api.PUT("/api/v1/partners/{tenant_id}/contacts", {
    params: { path: { tenant_id: p.id } },
    body: {
      admin_email: admin.email.trim(), admin_name: admin.name.trim(),
      contacts: rows.filter((r) => r.name.trim()).map(({ key: _k, ...r }) => ({ ...r, job_title: nul(r.job_title), email: nul(r.email), phone: nul(r.phone) })),
    },
  })), onNext);
  const input = "w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30";

  return (
    <StepCard title={t("partners.steps.contacts.title")} intro={t("partners.steps.contacts.intro")} onSubmit={() => save.mutate()}
      footer={<Footer index={index} busy={save.isPending} error={save.error} onBack={onBack} />}>
      <Section title={t("partners.contacts.admin")} hint={t("partners.contacts.adminHint")}>
        <div className="grid gap-3 rounded-xl bg-brand/5 p-4 ring-1 ring-brand/15 sm:grid-cols-2">
          <Field label={`${t("partners.contacts.adminName")} *`} value={admin.name} required autoFocus onChange={(e) => setAdmin({ ...admin, name: e.target.value })} />
          <Field label={`${t("partners.contacts.adminEmail")} *`} type="email" value={admin.email} required onChange={(e) => setAdmin({ ...admin, email: e.target.value })} />
          <p className="flex items-center gap-1.5 text-xs text-slate-600 sm:col-span-2"><ShieldCheck className="size-3.5 text-brand" />{t("partners.contacts.adminNote")}</p>
        </div>
      </Section>
      <Section title={t("partners.contacts.others")} hint={t("partners.contacts.othersHint")}>
        <div className="space-y-2">
          {rows.map((r, i) => (
            <div key={r.key} className="grid items-end gap-2 rounded-xl bg-slate-50 p-3 sm:grid-cols-[9rem_1fr_1fr_1fr_8rem_auto]">
              <label className="block text-xs text-slate-600">{t("partners.contacts.role")}
                <select value={r.role} onChange={(e) => setRow(i, { role: e.target.value as Row["role"] })} className={cx(input, "mt-1 bg-white")}>
                  {CONTACT_ROLES.map((x) => <option key={x} value={x}>{t(`partners.contactRole.${x}`)}</option>)}
                </select>
              </label>
              <label className="block text-xs text-slate-600">{t("partners.contacts.name")}<input value={r.name} onChange={(e) => setRow(i, { name: e.target.value })} className={cx(input, "mt-1")} /></label>
              <label className="block text-xs text-slate-600">{t("partners.contacts.title")}<input value={r.job_title} onChange={(e) => setRow(i, { job_title: e.target.value })} className={cx(input, "mt-1")} /></label>
              <label className="block text-xs text-slate-600">{t("partners.contacts.email")}<input type="email" value={r.email} onChange={(e) => setRow(i, { email: e.target.value })} className={cx(input, "mt-1")} /></label>
              <label className="block text-xs text-slate-600">{t("partners.contacts.phone")}<input type="tel" value={r.phone} onChange={(e) => setRow(i, { phone: e.target.value })} className={cx(input, "mt-1")} /></label>
              <button type="button" aria-label={t("common.remove")} onClick={() => setRows((x) => x.filter((_, j) => j !== i))}
                className="grid size-8 place-items-center rounded-lg text-slate-400 hover:bg-white hover:text-red-600"><Trash2 className="size-4" /></button>
            </div>
          ))}
        </div>
        <button type="button" onClick={() => setRows((x) => [...x, { key: `n${Date.now()}`, role: "billing", name: "", job_title: "", email: "", phone: "" }])}
          className="inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline"><Plus className="size-4" />{t("partners.contacts.add")}</button>
      </Section>
    </StepCard>
  );
}

// ---------------------------------------------------------------- 6 access

/** What the access editor edits: a level per module and on/off per part of a module. */
export type AccessValue = { modules: Record<string, Level>; parts: Record<string, boolean> };

export const accessOf = (p: Partner): AccessValue => ({
  modules: Object.fromEntries(p.modules.map((m) => [m.key, m.level as Level])),
  parts: Object.fromEntries(p.modules.flatMap((m) => (m.parts ?? []).map((x) => [x.key, x.on]))),
});

export const accessDirty = (p: Partner, v: AccessValue) =>
  p.modules.some((m) => (v.modules[m.key] ?? m.level) !== m.level || (m.parts ?? []).some((x) => (v.parts[x.key] ?? x.on) !== x.on));

function PartSwitch({ on, disabled, onChange, label }: { on: boolean; disabled?: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
      className={cx("relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition",
        on ? "bg-emerald-500" : "bg-slate-300", disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer")}>
      <span className={cx("inline-block h-4 w-4 rounded-full bg-white shadow transition", on ? "translate-x-4" : "translate-x-0.5")} />
    </button>
  );
}

export function AccessEditor({ p, value, onChange, disabled }: { p: Partner; value: AccessValue; onChange: (v: AccessValue) => void; disabled?: boolean }) {
  const t = useT();
  const cat = useCatalog();
  const core = p.modules.filter((m) => m.is_core);
  const business = p.modules.filter((m) => !m.is_core);
  const preset = (kind: "max" | "view" | "min") => {
    const out: Record<string, Level> = {};
    const parts: Record<string, boolean> = { ...value.parts };
    for (const m of p.modules) {
      if (!m.available) { out[m.key] = "off"; continue; }
      out[m.key] = kind === "max" ? m.ceiling : kind === "view" ? (m.ceiling === "off" ? "off" : "view") : m.is_core ? (m.ceiling === "off" ? "off" : "view") : "off";
      if (m.key === "iam" && m.ceiling === "full") out[m.key] = "full";
      if (kind === "max") for (const x of m.parts ?? []) parts[x.key] = x.allowed;
    }
    onChange({ modules: out, parts });
  };
  const group = (title: string, hint: string, list: typeof p.modules) => (
    <div>
      <div className="mb-2 flex items-baseline justify-between">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h4>
        <span className="text-xs text-slate-400">{hint}</span>
      </div>
      <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
        {list.map((m) => {
          const level = value.modules[m.key] ?? m.level;
          const note = !m.available ? t("partners.access.later") : m.ceiling === "off" ? t("partners.access.notAbove") : m.ceiling === "view" ? t("partners.access.viewAbove") : null;
          const parts = level === "off" ? [] : (m.parts ?? []);
          return (
            <li key={m.key} className={cx("px-4 py-2.5", !m.available && "opacity-60")}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-800">{cat.module(m.key, m.name)}</p>
                  <p className="text-xs text-slate-500">{note ?? cat.moduleText(m.key, m.description)}</p>
                </div>
                <LevelPicker value={level} ceiling={m.available ? m.ceiling : "off"} disabled={disabled}
                  onChange={(l) => onChange({ ...value, modules: { ...value.modules, [m.key]: l } })} />
              </div>
              {parts.length > 0 && (
                <ul className="mt-2 space-y-1.5 border-l-2 border-slate-100 pl-4">
                  {parts.map((x) => {
                    const on = value.parts[x.key] ?? x.on;
                    return (
                      <li key={x.key} className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-[13px] text-slate-700">{cat.part(x.key, x.name)}</p>
                          <p className="text-xs text-slate-400">{x.allowed ? cat.partText(x.key, x.description) : t("partners.access.notAbove")}</p>
                        </div>
                        <PartSwitch on={on} label={cat.part(x.key, x.name)} disabled={disabled || (!on && !x.allowed)}
                          onChange={(v) => onChange({ ...value, parts: { ...value.parts, [x.key]: v } })} />
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
  return (
    <div className="space-y-5">
      {!disabled && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-slate-500">{t("partners.access.presets")}</span>
          {(["max", "view", "min"] as const).map((k) => (
            <button key={k} type="button" onClick={() => preset(k)} className="rounded-full px-3 py-1 text-xs font-medium ring-1 ring-slate-200 hover:bg-slate-50">
              {t(`partners.access.preset.${k}`)}
            </button>
          ))}
        </div>
      )}
      {group(t("partners.access.core"), t("partners.access.coreHint"), core)}
      {group(t("partners.access.business"), t("partners.access.businessHint"), business)}
    </div>
  );
}

function AccessStep({ p, index, onNext, onBack }: StepProps) {
  const t = useT();
  const [value, setValue] = useState<AccessValue>(() => accessOf(p));
  const save = useSave(p, () => call(api.PUT("/api/v1/partners/{tenant_id}/access", { params: { path: { tenant_id: p.id } }, body: value })), onNext);
  return (
    <StepCard title={t("partners.steps.access.title")} intro={t("partners.steps.access.intro")} onSubmit={() => save.mutate()}
      footer={<Footer index={index} busy={save.isPending} error={save.error} onBack={onBack} />}>
      <div className="grid gap-2 text-xs text-slate-600 sm:grid-cols-3">
        {(["off", "view", "full"] as const).map((l) => (
          <div key={l} className="rounded-lg bg-slate-50 px-3 py-2"><span className="font-semibold text-slate-800">{t(`partners.level.${l}`)}</span> · {t(`partners.levelHint.${l}`)}</div>
        ))}
      </div>
      <AccessEditor p={p} value={value} onChange={setValue} />
    </StepCard>
  );
}

// ---------------------------------------------------------------- 7 suppliers

/** Reseller id per supplier as typed: the partner's own, else the one it would get (above / supplier). */
export type ResellerIds = Record<string, string>;
export const resellerIdsOf = (p: Partner): ResellerIds =>
  Object.fromEntries(p.suppliers.map((s) => [s.id, s.reseller_id ?? s.reseller_id_default ?? ""]));

export function SupplierPicker({ p, value, onChange, disabled, rids, onRids }: {
  p: Partner; value: Set<string>; onChange: (s: Set<string>) => void; disabled?: boolean;
  rids?: ResellerIds; onRids?: (r: ResellerIds) => void;
}) {
  const t = useT();
  if (p.suppliers.length === 0) return <p className="rounded-xl bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">{t("partners.suppliers.none")}</p>;
  type Choice = Partner["suppliers"][number];
  const plain = p.suppliers.filter((s) => s.kind !== "s2p_profile");
  // S2P profiles, by S2P: a partner gets one profile of each S2P at most.
  const groups = new Map<string, { name: string; items: Choice[] }>();
  for (const s of p.suppliers) {
    if (s.kind !== "s2p_profile" || !s.parent_id) continue;
    const g = groups.get(s.parent_id) ?? { name: s.parent_name ?? "", items: [] };
    g.items.push(s);
    groups.set(s.parent_id, g);
  }
  const toggle = (s: Choice) => {
    const n = new Set(value);
    if (n.has(s.id)) n.delete(s.id);
    else {
      if (s.parent_id) for (const x of groups.get(s.parent_id)?.items ?? []) n.delete(x.id);
      n.add(s.id);
    }
    onChange(n);
  };
  // The partner's reseller id at a picked supplier: prefilled with the one above, can be changed
  // for this partner only (the supplier master stays as it is).
  const ridField = (s: Choice) => {
    if (!rids || !value.has(s.id)) return null;
    const v = rids[s.id] ?? "";
    const def = s.reseller_id_default ?? "";
    const changed = v.trim() !== def;
    return (
      <div className="rounded-b-xl border border-t-0 border-slate-200 bg-slate-50/70 px-4 pb-3 pt-2.5">
        <label className="block text-xs font-medium text-slate-600" htmlFor={`rid-${s.id}`}>{t("partners.suppliers.resellerId")}</label>
        <div className="mt-1 flex items-center gap-2">
          <input id={`rid-${s.id}`} data-testid={`reseller-id-${s.code}`} value={v} disabled={disabled} maxLength={64}
            placeholder={def || t("partners.suppliers.resellerIdNone")}
            onChange={(e) => onRids?.({ ...rids, [s.id]: e.target.value })}
            className="h-8 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-sm text-slate-900 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20 disabled:bg-slate-100" />
          {changed && !disabled && (
            <button type="button" className="shrink-0 text-xs font-medium text-brand hover:underline" onClick={() => onRids?.({ ...rids, [s.id]: def })}>
              {t("partners.suppliers.resellerIdReset")}
            </button>
          )}
        </div>
        <p className={cx("mt-1 text-[11px]", changed ? "text-amber-700" : "text-slate-500")}>
          {changed
            ? (def ? t("partners.suppliers.resellerIdOwn", { value: def }) : t("partners.suppliers.resellerIdOwnNoDefault"))
            : (def ? t("partners.suppliers.resellerIdInherited") : t("partners.suppliers.resellerIdNoneHelp"))}
        </p>
      </div>
    );
  };
  const tile = (s: Choice, radio: boolean) => {
    const field = ridField(s);
    return <div key={s.id} className="flex flex-col">{button(s, radio, !!field)}{field}</div>;
  };
  const button = (s: Choice, radio: boolean, joined: boolean) => {
    const on = value.has(s.id);
    return (
      <button key={s.id} type="button" aria-pressed={on} disabled={disabled} onClick={() => toggle(s)}
        className={cx("flex items-start gap-3 border px-4 py-3 text-left transition disabled:cursor-default", joined ? "rounded-t-xl" : "rounded-xl",
          on ? "border-brand bg-brand/5 ring-2 ring-brand/20" : "border-slate-200 bg-white hover:border-slate-300")}>
        <span className={cx("mt-0.5 grid size-5 shrink-0 place-items-center border", radio ? "rounded-full" : "rounded-md", on ? "border-brand bg-brand text-white" : "border-slate-300")}>
          {on && <CheckIcon className="size-3.5" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-semibold text-slate-900">{radio && s.parent_name ? s.name.replace(`${s.parent_name} · `, "") : s.name}</span>
            {s.country_iso2 && <Flag iso2={s.country_iso2} className="h-3 w-4 shrink-0 rounded-[2px]" />}
          </span>
          <span className="block font-mono text-xs text-slate-500">{s.code}{radio ? ` · ${t("s2p.countries", { count: s.countries })}` : ""}</span>
          <span className="mt-1 flex flex-wrap gap-1">
            {s.sim_types.map((x) => <span key={x} className="rounded bg-slate-100 px-1.5 py-px text-[11px] text-slate-600">{t(`inventory.form.${x}`)}</span>)}
            {s.status !== "active" && <span className="rounded bg-amber-50 px-1.5 py-px text-[11px] text-amber-700">{t(`suppliers.status.${s.status}`)}</span>}
          </span>
        </span>
      </button>
    );
  };
  return (
    <div className="space-y-5">
      {plain.length > 0 && (
        <section>
          {groups.size > 0 && <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("partners.suppliers.networkSuppliers")}</h3>}
          <div className="grid items-start gap-3 sm:grid-cols-2 xl:grid-cols-3">{plain.map((s) => tile(s, false))}</div>
        </section>
      )}
      {[...groups.entries()].map(([id, g]) => (
        <section key={id}>
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("partners.suppliers.s2pGroup", { name: g.name })}</h3>
          <p className="mb-2 text-xs text-slate-500">{t("partners.suppliers.oneProfile")}</p>
          <div className="grid items-start gap-3 sm:grid-cols-2 xl:grid-cols-3">{g.items.map((s) => tile(s, true))}</div>
        </section>
      ))}
    </div>
  );
}

function SuppliersStep({ p, index, onNext, onBack }: StepProps) {
  const t = useT();
  const [value, setValue] = useState<Set<string>>(() => new Set(p.suppliers.filter((s) => s.assigned).map((s) => s.id)));
  const [rids, setRids] = useState<ResellerIds>(() => resellerIdsOf(p));
  const qc = useQueryClient();
  const save = useSupplierSave(p, value, rids, (saved) => {
    qc.setQueryData(partnerKeys.one(saved.id), saved);
    void qc.invalidateQueries({ queryKey: partnerKeys.list });
    onNext();
  });
  const inventory = p.modules.find((m) => m.key === "inventory")?.level !== "off";
  return (
    <StepCard title={t("partners.steps.suppliers.title")} intro={t("partners.steps.suppliers.intro")} onSubmit={save.start}
      footer={<Footer index={index} busy={save.busy} error={save.error} onBack={onBack} />}>
      {!inventory && <Alert tone="info">{t("partners.suppliers.inventoryOff")}</Alert>}
      <SupplierPicker p={p} value={value} onChange={setValue} rids={rids} onRids={setRids} />
      <p className="text-xs text-slate-500">{t("partners.suppliers.stockLater")}</p>
      {save.dialog}
    </StepCard>
  );
}

// ---------------------------------------------------------------- 8 rate card

function RatesStep({ p, onNext, onBack }: StepProps) {
  const t = useT();
  const save = useSave(p, () => call(api.POST("/api/v1/partners/{tenant_id}/steps/rates", { params: { path: { tenant_id: p.id } } })), onNext);
  const ok = !!p.rate_card;
  return (
    <div className="space-y-4">
      <Card title={t("partners.steps.rates.title")}>
        <p className="-mt-1 text-sm text-slate-500">{t("partners.steps.rates.intro")}</p>
      </Card>
      <PartnerRatesPanel p={p} compact />
      <div data-tour="wizard-footer" className="sticky bottom-0 z-10 flex flex-wrap items-center justify-end gap-2 rounded-2xl border border-slate-200/80 bg-white/90 px-4 py-3 backdrop-blur">
        {save.error && <div className="mr-auto max-w-xl"><Alert>{save.error.message}</Alert></div>}
        {!ok && <span className="mr-auto text-sm text-amber-700">{t("partners.steps.rates.needed")}</span>}
        <Button type="button" variant="secondary" onClick={onBack}><ArrowLeft className="size-4" />{t("partners.wizard.back")}</Button>
        <Button type="button" disabled={!ok} busy={save.isPending} onClick={() => save.mutate()}>{t("partners.wizard.saveNext")}<ArrowRight className="size-4" /></Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- 9 review

function ReviewStep({ p, index, onBack, goTo }: StepProps) {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const cat = useCatalog();
  const { byIso, name, list } = useSortedCountries();
  const activate = useMutation({
    mutationFn: () => call(api.POST("/api/v1/partners/{tenant_id}/activate", { params: { path: { tenant_id: p.id } } })),
    onSuccess: (r) => { qc.setQueryData(partnerKeys.one(p.id), r.partner); void qc.invalidateQueries({ queryKey: partnerKeys.list }); },
  });
  const pr = p.profile;
  const ready = p.checklist.every((c) => c.ok);
  const country = pr.country_iso2 ? byIso.get(pr.country_iso2) : undefined;
  const on = p.modules.filter((m) => m.level !== "off");
  const done = activate.data;

  if (done) {
    return (
      <Card>
        <div className="flex flex-col items-center px-4 py-6 text-center">
          <span className="grid size-14 place-items-center rounded-full bg-emerald-100 text-emerald-600"><CircleCheck className="size-8" /></span>
          <h2 className="mt-4 text-lg font-semibold text-slate-900">{t("partners.review.liveTitle", { name: p.name })}</h2>
          <p className="mt-1 max-w-md text-sm text-slate-600">{t("partners.review.liveText")}</p>
          {done.admin_temporary_password && (
            <div className="mt-5 w-full max-w-md text-left">
              <SecretOnce label={t("partners.review.tempPassword", { email: done.admin_email ?? "" })} value={done.admin_temporary_password}
                note={done.admin_emailed ? t("users.secretEmailed") : t("users.secretShare")} />
            </div>
          )}
          <div className="mt-6 flex gap-2">
            <Button variant="secondary" onClick={() => nav("/network")}>{t("partners.wizard.backToList")}</Button>
            <Button onClick={() => nav(`/network/${p.id}`)}>{t("partners.review.open")}</Button>
          </div>
        </div>
      </Card>
    );
  }

  const block = (step: StepKey, rows: [string, ReactNode][]) => (
    <section className="rounded-xl ring-1 ring-slate-200">
      <header className="flex items-center justify-between px-4 pt-3">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t(`partners.steps.${step}.title`)}</h4>
        {p.status === "onboarding" && <button type="button" onClick={() => goTo(step)} className="text-xs font-medium text-brand hover:underline">{t("common.edit")}</button>}
      </header>
      <dl className="grid gap-x-6 gap-y-1.5 px-4 pb-3 pt-2 text-sm sm:grid-cols-2">
        {rows.filter(([, x]) => x !== null && x !== "" && x !== undefined).map(([k, x]) => (
          <div key={k} className="flex min-w-0 justify-between gap-3"><dt className="shrink-0 text-slate-500">{k}</dt><dd className="truncate text-right text-slate-900">{x}</dd></div>
        ))}
      </dl>
    </section>
  );

  return (
    <div className="space-y-4">
      <Card title={t("partners.steps.review.title")}>
        <p className="-mt-1 mb-4 text-sm text-slate-500">{t("partners.steps.review.intro")}</p>
        <ul className="grid gap-2 sm:grid-cols-2">
          {p.checklist.map((c) => (
            <li key={c.key} className={cx("flex items-center gap-2 rounded-lg px-3 py-2 text-sm", c.ok ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-900")}>
              {c.ok ? <CircleCheck className="size-4 shrink-0" /> : <CircleAlert className="size-4 shrink-0" />}
              <span className="flex-1">{t(`partners.check.${c.key}`)}</span>
              {!c.ok && <button type="button" onClick={() => goTo(c.step as StepKey)} className="text-xs font-medium underline">{t("partners.review.fix")}</button>}
            </li>
          ))}
        </ul>
      </Card>
      {block("basics", [[t("partners.basics.name"), p.name], [t("partners.basics.code"), <span className="font-mono">{pr.code}</span>],
        [t("partners.review.tier"), t(`partners.tier.${p.type === "reseller" ? "reseller" : "partner"}`)], [t("partners.review.segment"), <span className="inline-flex flex-wrap justify-end gap-1"><BusinessTypeChips types={pr.business_types ?? []} />{!(pr.business_types ?? []).includes("retail") && <NoStorefrontTag />}</span>],
        [t("partners.basics.parent"), p.parent_name ?? ""]])}
      {block("market", [[t("partners.market.country"), country ? <span className="inline-flex items-center gap-1.5"><Flag iso2={country.iso2} className="h-3 w-4 rounded-[2px]" />{name(country)}</span> : ""],
        [t("partners.market.currency"), pr.currency ?? ""], [t("partners.market.timezone"), pr.timezone ?? ""],
        [t("partners.market.markets"), pr.markets.length ? marketsSummary(t, pr.markets, list.length) : ""]])}
      {block("company", [[t("partners.basics.legalName"), pr.legal_name ?? ""], [t("partners.company.taxId"), pr.tax_id ?? ""],
        [t("partners.company.email"), pr.email ?? ""], [t("partners.company.city"), pr.city ?? ""]])}
      {block("commercial", [[t("partners.commercial.billing"), t(`partners.billing.${pr.billing_model}`)],
        [t("partners.billingType.title"), t(`partners.billingType.${pr.billing_type ?? "usage"}`)],
        [t("partners.commercial.creditLimit"), pr.credit_limit != null ? `${pr.credit_limit.toLocaleString()} ${pr.currency ?? ""}` : ""],
        [t("partners.commercial.terms"), pr.payment_terms_days != null ? t("partners.review.days", { count: pr.payment_terms_days }) : ""],
        [t("partners.commercial.commission"), pr.commission_pct != null ? `${pr.commission_pct}%` : ""]])}
      {block("contacts", [[t("partners.contacts.admin"), pr.admin_email ? `${pr.admin_name ?? ""} · ${pr.admin_email}` : ""],
        [t("partners.contacts.others"), pr.contacts.length ? String(pr.contacts.length) : ""]])}
      {block("access", [[t("partners.review.modules"), on.map((m) => `${cat.module(m.key, m.name)}${m.level === "view" ? ` (${t("partners.level.view")})` : ""}`).join(", ")]])}
      {block("suppliers", [[t("partners.review.suppliers"), p.suppliers.filter((s) => s.assigned).map((s) => (s.reseller_id ? `${s.name} (${t("partners.suppliers.resellerId")} ${s.reseller_id})` : s.name)).join(", ") || t("common.none")]])}
      {block("rates", [[t("partners.review.rateCard"), p.rate_card ? `v${p.rate_card.version}${p.rate_card.name ? ` · ${p.rate_card.name}` : ""} · ${t("prates.stat.linesN", { count: p.rate_card.lines })} · ${p.rate_card.currency}` : t("common.none")]])}

      <div data-tour="wizard-footer" className="sticky bottom-0 z-10 flex flex-wrap items-center justify-end gap-2 rounded-2xl border border-slate-200/80 bg-white/90 px-4 py-3 backdrop-blur">
        {activate.error && <div className="mr-auto max-w-xl"><Alert>{activate.error.message}</Alert></div>}
        {!ready && <span className="mr-auto text-sm text-amber-700">{t("partners.review.notReady")}</span>}
        {index > 0 && <Button type="button" variant="secondary" onClick={onBack}><ArrowLeft className="size-4" />{t("partners.wizard.back")}</Button>}
        {p.status === "onboarding" && <Button type="button" variant="secondary" onClick={() => nav("/network")}>{t("partners.review.keepDraft")}</Button>}
        {p.status === "onboarding" && p.rights.manage && (
          <Button type="button" disabled={!ready} busy={activate.isPending} onClick={() => activate.mutate()}><Rocket className="size-4" />{t("partners.review.activate")}</Button>
        )}
      </div>
    </div>
  );
}
