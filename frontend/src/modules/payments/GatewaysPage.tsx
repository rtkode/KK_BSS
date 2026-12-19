import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Check as CheckIcon, CircleCheck, CreditCard, ExternalLink, KeyRound, Plus, Trash2, Webhook } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Card, Check, Field, Spinner, cx, fmtDate } from "@/ui";
import { StatePill, stateCard, type CardState } from "@/app/CardState";
import {
  GATEWAY_STEPS, payKeys, useGateway, useGatewayAccounts, useGatewaySaved, useGateways, useProviders,
  type Gateway, type GatewayStep, type GatewayUpdate, type Provider,
} from "./payments";

const BASE = "/master-data/payment-gateways";

/** A provider's mark: its initial on its own colour (no third-party logos). */
export function ProviderMark({ provider, className }: { provider: string; className?: string }) {
  const colours: Record<string, string> = { stripe: "bg-indigo-600", razorpay: "bg-[#0369a1]", paypal: "bg-[#1e40af]" };
  return (
    <span className={cx("flex shrink-0 items-center justify-center rounded-xl font-semibold text-white", colours[provider] ?? "bg-slate-700", className ?? "size-10 text-base")}>
      {provider.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function GatewayStatus({ status }: { status: string }) {
  const t = useT();
  const tone = status === "active" ? "green" : status === "draft" ? "amber" : "slate";
  return <Badge tone={tone}>{t(`payments.gw.status.${status}`)}</Badge>;
}

/** Master data > Payment gateways: the gateways accounts can take shop payments with. */
export function GatewaysPage() {
  const t = useT();
  const q = useGateways();
  return (
    <div>
      <PageHeader refresh title={t("payments.gw.title")} subtitle={t("payments.gw.subtitle")}
        actions={<Link to={`${BASE}/new`}><Button><Plus className="size-4" />{t("payments.gw.new")}</Button></Link>} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : q.data.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <CreditCard className="mx-auto size-8 text-slate-400" />
          <p className="mt-2 font-medium text-slate-800">{t("payments.gw.emptyTitle")}</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">{t("payments.gw.emptyText")}</p>
          <Link to={`${BASE}/new`} className="mt-4 inline-block"><Button><Plus className="size-4" />{t("payments.gw.new")}</Button></Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {q.data.map((g) => <GatewayCard key={g.id} g={g} />)}
        </div>
      )}
    </div>
  );
}

function GatewayCard({ g }: { g: Gateway }) {
  const t = useT();
  const modes = [g.allow_test && t("payments.mode.test"), g.allow_live && t("payments.mode.live")].filter(Boolean).join(" · ");
  const st: CardState = g.status === "active" ? "live" : g.status === "draft" ? "part" : "off";
  return (
    <Link to={`${BASE}/${g.id}`} data-state={st} className={cx("group flex flex-col rounded-2xl bg-white ring-1 ring-slate-200/80 transition hover:shadow-md hover:ring-slate-300", stateCard(st))}>
      <div className="flex items-center gap-3 p-4">
        <span className="sc-dim"><ProviderMark provider={g.provider} /></span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold text-slate-900 group-hover:text-brand">{g.name}</h3>
          <p className="truncate text-xs text-slate-500">{g.provider_name} · {g.code}</p>
        </div>
        <StatePill state={st}>{t(`payments.gw.status.${g.status}`)}</StatePill>
      </div>
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-slate-100 px-4 py-2.5 text-xs text-slate-500">
        <span className="truncate">{modes} · {g.currencies.length ? g.currencies.join(", ") : t("payments.gw.anyCurrency")}</span>
        <span className="shrink-0">{t("payments.gw.accountsCount", { count: g.accounts, active: g.active_accounts })}</span>
      </div>
    </Link>
  );
}

// ---------------------------------------------------------------- the step-by-step set-up

/** New gateway and its set-up, one step at a time (/master-data/payment-gateways/new, /:id?step=). */
export function GatewayWizard() {
  const t = useT();
  const { gatewayId } = useParams();
  const [params, setParams] = useSearchParams();
  const q = useGateway(gatewayId);
  const providers = useProviders();
  const g = q.data;
  const reached = g ? g.setup_step : 1;
  const wanted = (params.get("step") as GatewayStep | null) ?? (g ? GATEWAY_STEPS[Math.max(0, (g.status === "draft" ? g.setup_step : 4) - 1)]! : "provider");
  const step: GatewayStep = GATEWAY_STEPS.includes(wanted) && GATEWAY_STEPS.indexOf(wanted) < reached ? wanted : GATEWAY_STEPS[Math.max(0, reached - 1)]!;
  const go = (k: GatewayStep) => setParams({ step: k });

  if ((gatewayId && q.isPending) || providers.isPending) return <Spinner />;
  if (q.error || providers.error) return <Alert>{(q.error ?? providers.error)!.message}</Alert>;
  const provider = providers.data.find((p) => p.key === g?.provider);

  return (
    <>
      <PageHeader title={g ? g.name : t("payments.gw.newTitle")} subtitle={g ? `${g.provider_name} · ${g.code}` : t("payments.gw.newSubtitle")}
        actions={<Link to={BASE} className="text-sm font-medium text-slate-600 hover:text-slate-900">{t("payments.gw.backToList")}</Link>} />
      <div className="grid gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <nav aria-label={t("payments.gw.stepsLabel")}>
          <ol className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:gap-1 lg:overflow-visible">
            {GATEWAY_STEPS.map((k, i) => {
              const open = i < reached;
              const done = i < reached - 1 || (!!g && g.status !== "draft");
              const current = k === step;
              return (
                <li key={k} className="shrink-0">
                  <button type="button" disabled={!open} onClick={() => go(k)} aria-current={current ? "step" : undefined}
                    className={cx("flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm transition",
                      current ? "bg-white shadow-card ring-1 ring-slate-200" : open ? "hover:bg-white/70" : "cursor-not-allowed opacity-50")}>
                    <span className={cx("flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                      current ? "btn-primary text-white" : done ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500")}>
                      {done && !current ? <CheckIcon className="size-3.5" /> : i + 1}
                    </span>
                    <span className="min-w-0">
                      <span className={cx("block font-medium", current ? "text-slate-900" : "text-slate-700")}>{t(`payments.gw.steps.${k}.title`)}</span>
                      <span className="hidden text-xs text-slate-500 lg:block">{t(`payments.gw.steps.${k}.hint`)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          {g && <p className="mt-4 hidden px-3 text-xs text-slate-500 lg:block">{t("payments.gw.savedNote")}</p>}
        </nav>
        <div className="min-w-0">
          {step === "provider" || !g || !provider ? (
            <ProviderStep key={g?.updated_at ?? "new"} g={g} providers={providers.data} onNext={() => go("requirements")} />
          ) : step === "requirements" ? (
            <RequirementsStep key={g.updated_at} g={g} p={provider} onBack={() => go("provider")} onNext={() => go("options")} />
          ) : step === "options" ? (
            <OptionsStep key={g.updated_at} g={g} p={provider} onBack={() => go("requirements")} onNext={() => go("review")} />
          ) : (
            <ReviewStep g={g} p={provider} onBack={() => go("options")} onEdit={go} />
          )}
        </div>
      </div>
    </>
  );
}

function StepCard({ title, intro, children, onSubmit, footer }: { title: string; intro: string; children: ReactNode; onSubmit?: () => void; footer: ReactNode }) {
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit?.(); }}>
      <Card title={title}>
        <p className="-mt-1 mb-5 text-sm text-slate-500">{intro}</p>
        <div className="space-y-6">{children}</div>
      </Card>
      <div className="sticky bottom-0 z-10 mt-4 flex flex-wrap items-center justify-end gap-2 rounded-2xl border border-slate-200/80 bg-white/90 px-4 py-3 backdrop-blur">
        {footer}
      </div>
    </form>
  );
}

function Footer({ busy, error, onBack, label }: { busy?: boolean; error?: Error | null; onBack?: () => void; label?: string }) {
  const t = useT();
  return (
    <>
      {error && <div className="mr-auto max-w-xl"><Alert>{error.message}</Alert></div>}
      {onBack && <Button type="button" variant="secondary" onClick={onBack}><ArrowLeft className="size-4" />{t("payments.back")}</Button>}
      <Button type="submit" busy={busy}>{label ?? t("payments.saveNext")}<ArrowRight className="size-4" /></Button>
    </>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="space-y-3 border-t border-slate-100 pt-5 first:border-t-0 first:pt-0">
      <div>
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        {hint && <p className="text-xs text-slate-500">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function useSaveStep(g: Gateway, onNext: () => void) {
  const saved = useGatewaySaved();
  return useMutation({
    mutationFn: (body: GatewayUpdate) => call(api.PUT("/api/v1/payments/gateways/{gateway_id}", { params: { path: { gateway_id: g.id } }, body })),
    onSuccess: (x) => { saved(x); onNext(); },
  });
}

// 1. Provider, name and code

function ProviderStep({ g, providers, onNext }: { g: Gateway | undefined; providers: Provider[]; onNext: () => void }) {
  const t = useT();
  const nav = useNavigate();
  const saved = useGatewaySaved();
  const [provider, setProvider] = useState(g?.provider ?? "stripe");
  const [name, setName] = useState(g?.name ?? "Stripe");
  const [code, setCode] = useState(g?.code ?? "STRIPE");
  const [touched, setTouched] = useState(!!g);
  const [description, setDescription] = useState(g?.description ?? "");
  const save = useMutation({
    mutationFn: () => g
      ? call(api.PUT("/api/v1/payments/gateways/{gateway_id}", { params: { path: { gateway_id: g.id } }, body: { step: 1, name, code, description } }))
      : call(api.POST("/api/v1/payments/gateways", { body: { provider, name, code, description } })),
    onSuccess: (x) => {
      saved(x);
      if (g) onNext();
      else nav(`${BASE}/${x.id}?step=requirements`, { replace: true });
    },
  });
  const pick = (p: Provider) => {
    if (g) return;
    setProvider(p.key);
    if (!touched) { setName(p.name); setCode(p.key.toUpperCase().slice(0, 20)); }
  };
  return (
    <StepCard title={t("payments.gw.steps.provider.title")} intro={t("payments.gw.steps.provider.intro")} onSubmit={() => save.mutate()}
      footer={<Footer busy={save.isPending} error={save.error} />}>
      <Section title={t("payments.gw.provider")} hint={g ? t("payments.gw.providerFixed") : t("payments.gw.providerHint")}>
        <div className="grid gap-3 md:grid-cols-3">
          {providers.map((p) => {
            const on = provider === p.key;
            return (
              <button key={p.key} type="button" onClick={() => pick(p)} disabled={!!g && !on} aria-pressed={on}
                className={cx("flex flex-col gap-2 rounded-2xl p-4 text-left ring-1 transition",
                  on ? "bg-brand/5 ring-2 ring-brand" : "bg-white ring-slate-200 hover:ring-slate-300", !!g && !on && "opacity-40")}>
                <span className="flex items-center gap-3">
                  <ProviderMark provider={p.key} className="size-9 text-sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-slate-900">{p.name}</span>
                    {p.available ? <span className="text-xs text-emerald-700">{t("payments.gw.ready")}</span> : <span className="text-xs text-amber-700">{t("payments.gw.comingLater")}</span>}
                  </span>
                  {on && <CircleCheck className="size-5 text-brand" />}
                </span>
                <span className="text-xs leading-relaxed text-slate-500">{p.summary}</span>
                <span className="text-xs text-slate-500">{t("payments.gw.needs", { fields: p.credentials.filter((f) => f.required).map((f) => f.label).join(", ") })}</span>
              </button>
            );
          })}
        </div>
        {!providers.find((p) => p.key === provider)?.available && <Alert tone="info">{t("payments.gw.draftOnly")}</Alert>}
      </Section>
      <Section title={t("payments.gw.naming")}>
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
          <Field label={t("payments.gw.name")} value={name} required minLength={2} maxLength={80} onChange={(e) => { setName(e.target.value); if (!touched && !g) setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20)); }} />
          <Field label={t("payments.gw.code")} value={code} required maxLength={20} hint={t("payments.gw.codeHint")} onChange={(e) => { setTouched(true); setCode(e.target.value.toUpperCase()); }} />
        </div>
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("payments.gw.description")}</span>
          <textarea value={description} rows={3} maxLength={2000} onChange={(e) => setDescription(e.target.value)} placeholder={t("payments.gw.descriptionPlaceholder")}
            className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15" />
          <span className="mt-1.5 block text-xs text-slate-500">{t("payments.gw.descriptionHint")}</span>
        </label>
      </Section>
    </StepCard>
  );
}

// 2. What every account must supply, and the modes allowed

export function Requirements({ p }: { p: Provider }) {
  const t = useT();
  return (
    <>
      <Section title={t("payments.gw.before")} hint={t("payments.gw.beforeHint", { provider: p.name })}>
        <ul className="space-y-2">
          {p.requirements.map((r) => (
            <li key={r} className="flex gap-2 text-sm text-slate-700"><CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" />{r}</li>
          ))}
        </ul>
      </Section>
      <Section title={t("payments.gw.enters")} hint={t("payments.gw.entersHint")}>
        <div className="overflow-x-auto rounded-xl ring-1 ring-slate-200">
          <table className="w-full min-w-[36rem] text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr><th className="px-3 py-2 font-medium">{t("payments.gw.field")}</th><th className="px-3 py-2 font-medium">{t("payments.gw.needed")}</th><th className="px-3 py-2 font-medium">{t("payments.gw.startsWith")}</th><th className="px-3 py-2 font-medium">{t("payments.gw.where")}</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {p.credentials.map((f) => (
                <tr key={f.key} className="align-top">
                  <td className="px-3 py-2.5">
                    <span className="flex items-center gap-1.5 font-medium text-slate-900">{f.secret && <KeyRound className="size-3.5 text-slate-400" />}{f.label}</span>
                    {f.help && <span className="mt-0.5 block text-xs text-slate-500">{f.help}</span>}
                  </td>
                  <td className="px-3 py-2.5 text-xs">
                    {f.automatic && p.webhook === "auto" ? <Badge tone="blue">{t("payments.gw.automatic")}</Badge> : f.required ? <Badge tone="amber">{t("payments.gw.required")}</Badge> : <Badge>{t("payments.gw.optional")}</Badge>}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-xs text-slate-600">
                    {Object.entries(f.prefixes).map(([m, v]) => <span key={m} className="block whitespace-nowrap">{t(`payments.mode.${m}`)}: {v.join(" / ")}</span>)}
                    {Object.keys(f.prefixes).length === 0 && "—"}
                  </td>
                  <td className="px-3 py-2.5 text-xs text-slate-600">{f.where || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title={t("payments.gw.webhookTitle")} hint={p.webhook === "auto" ? t("payments.gw.webhookAuto", { provider: p.name }) : t("payments.gw.webhookManual", { provider: p.name })}>
        {p.webhook_events.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {p.webhook_events.map((e) => <span key={e} className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2 py-1 font-mono text-xs text-slate-600"><Webhook className="size-3" />{e}</span>)}
          </div>
        )}
      </Section>
      {p.steps.length > 0 && (
        <Section title={t("payments.gw.accountSteps")}>
          <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">{p.steps.map((s) => <li key={s}>{s}</li>)}</ol>
        </Section>
      )}
      <p className="flex flex-wrap gap-4 text-sm">
        <a href={p.docs_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-brand hover:underline">{t("payments.gw.docs", { provider: p.name })}<ExternalLink className="size-3.5" /></a>
        <a href={p.dashboard_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-brand hover:underline">{t("payments.gw.dashboard", { provider: p.name })}<ExternalLink className="size-3.5" /></a>
      </p>
    </>
  );
}

function RequirementsStep({ g, p, onBack, onNext }: { g: Gateway; p: Provider; onBack: () => void; onNext: () => void }) {
  const t = useT();
  const [test, setTest] = useState(g.allow_test);
  const [live, setLive] = useState(g.allow_live);
  const save = useSaveStep(g, onNext);
  return (
    <StepCard title={t("payments.gw.steps.requirements.title")} intro={t("payments.gw.steps.requirements.intro", { provider: p.name })}
      onSubmit={() => save.mutate({ step: 2, allow_test: test, allow_live: live })}
      footer={<Footer busy={save.isPending} error={save.error} onBack={onBack} />}>
      <Requirements p={p} />
      <Section title={t("payments.gw.modes")} hint={t("payments.gw.modesHint")}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Check label={t("payments.gw.allowTest")} hint={t("payments.gw.allowTestHint")} checked={test} onChange={setTest} />
          <Check label={t("payments.gw.allowLive")} hint={t("payments.gw.allowLiveHint")} checked={live} onChange={setLive} />
        </div>
      </Section>
    </StepCard>
  );
}

// 3. Currencies, payment methods, notes

function OptionsStep({ g, p, onBack, onNext }: { g: Gateway; p: Provider; onBack: () => void; onNext: () => void }) {
  const t = useT();
  const [currencies, setCurrencies] = useState(g.currencies.join(", "));
  const [methods, setMethods] = useState<string[]>(g.payment_methods);
  const [notes, setNotes] = useState(g.notes ?? "");
  const save = useSaveStep(g, onNext);
  const list = currencies.split(/[\s,;]+/).map((c) => c.trim().toUpperCase()).filter(Boolean);
  return (
    <StepCard title={t("payments.gw.steps.options.title")} intro={t("payments.gw.steps.options.intro")}
      onSubmit={() => save.mutate({ step: 3, currencies: list, payment_methods: methods, notes })}
      footer={<Footer busy={save.isPending} error={save.error} onBack={onBack} />}>
      <Section title={t("payments.gw.currencies")} hint={p.currencies ? t("payments.gw.currenciesFixed", { provider: p.name, list: p.currencies.join(", ") }) : t("payments.gw.currenciesHint")}>
        <Field label={t("payments.gw.currencyCodes")} value={currencies} placeholder="USD, EUR, GBP" onChange={(e) => setCurrencies(e.target.value)}
          hint={list.length ? t("payments.gw.currencyOnly", { list: list.join(", ") }) : t("payments.gw.currencyAny")} />
      </Section>
      <Section title={t("payments.gw.methods")} hint={t("payments.gw.methodsHint", { provider: p.name })}>
        <div className="grid gap-3 sm:grid-cols-2">
          {p.payment_methods.map((m) => (
            <Check key={m.key} label={m.label} hint={m.note || undefined} checked={methods.includes(m.key)}
              onChange={(on) => setMethods((x) => on ? [...x, m.key] : x.filter((k) => k !== m.key))} />
          ))}
        </div>
        {methods.length === 0 && <p className="text-xs text-slate-500">{t("payments.gw.methodsNone", { provider: p.name })}</p>}
      </Section>
      <Section title={t("payments.gw.notes")} hint={t("payments.gw.notesHint")}>
        <textarea value={notes} rows={3} maxLength={4000} onChange={(e) => setNotes(e.target.value)}
          className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-4 focus:ring-brand/15" />
      </Section>
    </StepCard>
  );
}

// 4. Review, activate, and who uses it

function ReviewStep({ g, p, onBack, onEdit }: { g: Gateway; p: Provider; onBack: () => void; onEdit: (s: GatewayStep) => void }) {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const saved = useGatewaySaved();
  const accounts = useGatewayAccounts(g.id);
  const status = useMutation({
    mutationFn: (s: "active" | "inactive") => call(api.POST("/api/v1/payments/gateways/{gateway_id}/status", { params: { path: { gateway_id: g.id } }, body: { status: s } })),
    onSuccess: saved,
  });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/payments/gateways/{gateway_id}", { params: { path: { gateway_id: g.id } } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: payKeys.gateways }); nav(BASE, { replace: true }); },
  });
  const [confirm, setConfirm] = useState(false);
  const methods = g.payment_methods.map((k) => p.payment_methods.find((m) => m.key === k)?.label ?? k);
  const row = (label: string, value: ReactNode, step: GatewayStep) => (
    <div className="flex items-start justify-between gap-4 py-2.5">
      <dt className="w-40 shrink-0 text-sm text-slate-500">{label}</dt>
      <dd className="min-w-0 flex-1 text-sm text-slate-900">{value}</dd>
      <button type="button" onClick={() => onEdit(step)} className="shrink-0 text-xs font-medium text-brand hover:underline">{t("payments.edit")}</button>
    </div>
  );
  return (
    <div className="space-y-4">
      <Card title={t("payments.gw.steps.review.title")} actions={<GatewayStatus status={g.status} />}>
        <p className="-mt-1 mb-4 text-sm text-slate-500">{g.status === "active" ? t("payments.gw.reviewActive") : t("payments.gw.steps.review.intro")}</p>
        <dl className="divide-y divide-slate-100">
          {row(t("payments.gw.provider"), <span className="flex items-center gap-2"><ProviderMark provider={g.provider} className="size-6 text-xs" />{g.provider_name}</span>, "provider")}
          {row(t("payments.gw.name"), <>{g.name} <span className="text-slate-500">· {g.code}</span></>, "provider")}
          {row(t("payments.gw.description"), g.description || <span className="text-slate-400">—</span>, "provider")}
          {row(t("payments.gw.modes"), [g.allow_test && t("payments.mode.test"), g.allow_live && t("payments.mode.live")].filter(Boolean).join(" · "), "requirements")}
          {row(t("payments.gw.enters"), p.credentials.filter((f) => f.required || !f.automatic).map((f) => `${f.label}${f.required ? "" : ` (${t("payments.gw.optional").toLowerCase()})`}`).join(", "), "requirements")}
          {row(t("payments.gw.currencies"), g.currencies.length ? g.currencies.join(", ") : t("payments.gw.anyCurrency"), "options")}
          {row(t("payments.gw.methods"), methods.length ? methods.join(", ") : t("payments.gw.methodsFromProvider", { provider: p.name }), "options")}
        </dl>
        {!g.provider_available && <div className="mt-4"><Alert tone="info">{t("payments.gw.draftOnly")}</Alert></div>}
        {status.error && <div className="mt-4"><Alert>{status.error.message}</Alert></div>}
      </Card>

      <Card title={t("payments.gw.usedBy")}>
        {accounts.isPending ? <Spinner /> : (accounts.data ?? []).length === 0 ? (
          <p className="text-sm text-slate-500">{t("payments.gw.noAccounts")}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {accounts.data!.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <Link to={`/payments/${a.id}`} className="font-medium text-slate-900 hover:text-brand">{a.name}</Link>
                <span className="flex items-center gap-2 text-xs text-slate-500">{t(`payments.mode.${a.mode}`)}<Badge tone={a.status === "active" ? "green" : "slate"}>{t(`payments.acc.status.${a.status}`)}</Badge></span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-slate-500">{t("payments.gw.assignHint")}</p>
      </Card>

      <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-end gap-2 rounded-2xl border border-slate-200/80 bg-white/90 px-4 py-3 backdrop-blur">
        {g.accounts === 0 && (confirm
          ? <span className="mr-auto flex items-center gap-2 text-sm">{t("payments.gw.deleteConfirm")}<Button variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>{t("payments.gw.delete")}</Button><Button variant="secondary" onClick={() => setConfirm(false)}>{t("payments.cancel")}</Button></span>
          : <button type="button" onClick={() => setConfirm(true)} className="mr-auto inline-flex items-center gap-1 text-sm text-slate-500 hover:text-red-600"><Trash2 className="size-4" />{t("payments.gw.delete")}</button>)}
        {remove.error && <Alert>{remove.error.message}</Alert>}
        <Button type="button" variant="secondary" onClick={onBack}><ArrowLeft className="size-4" />{t("payments.back")}</Button>
        {g.status === "active"
          ? <Button variant="secondary" busy={status.isPending} onClick={() => status.mutate("inactive")}>{t("payments.gw.deactivate")}</Button>
          : <Button busy={status.isPending} disabled={!g.provider_available} onClick={() => status.mutate("active")}><CircleCheck className="size-4" />{t("payments.gw.activate")}</Button>}
      </div>
      {g.activated_at && <p className="text-right text-xs text-slate-500">{t("payments.gw.activatedAt", { date: fmtDate(g.activated_at) })}</p>}
    </div>
  );
}
