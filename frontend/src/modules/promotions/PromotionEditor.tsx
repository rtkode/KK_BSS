import { Signature } from "@/app/Signature";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAccountLinks, usePartnerScope } from "@/modules/network/scope";
import {
  AlertTriangle, ArrowLeft, ArrowRight, Check as CheckIcon, ChevronDown, CircleCheck, CircleX, Copy, Download, FlaskConical, Pause, Play, Plus, Rocket,
  Save, Square, Trash2, Wand2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ApiError, api, call } from "@/api/client";
import { getLanguage, useT } from "@/i18n";
import { Alert, Button, Card, Check, Modal, Spinner, cx } from "@/ui";
import { Segmented } from "@/modules/catalogues/CataloguesPage";
import { MarginChip, catIcon, fmtMargin, money, sizeLabel } from "@/modules/catalogues/catalogues";
import { Flag } from "@/modules/geo/geo";
import {
  COLORS, DEFAULT_COLOR, MODES, MODE_ICON, OFFERS, OFFER_ICON, PromoStateBadge, PromoTicket, promoKeys, useOfferText, usePromotion, usePromotions,
  useWhenText, type Mode, type Offer, type PromoDetail, type PromoIn, type PromoItem, type PromoState, type PromoTotals, type PromotionsOut,
} from "./promotions";

type Form = {
  name: string; description: string; badge: string; color: string; mode: Mode; code: string; code_prefix: string; code_count: number;
  offer: Offer; value: number | null; max_discount: number | null; min_price: number | null; scope: "all" | "selected";
  catalogue_ids: string[]; bundle_ids: string[]; service: "" | "data" | "full"; starts_at: string; ends_at: string; weekdays: number[];
  usage_limit: number | null; per_customer: number | null; new_customers: boolean; in_shop: boolean; terms: string;
};

const STEPS = ["basics", "offer", "applies", "when", "review"] as const;
const LAST = STEPS.length - 1;

const pad = (n: number) => String(n).padStart(2, "0");
/** ISO -> the value of a datetime-local input, in the browser's time. */
const toLocal = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fromLocal = (s: string) => (s ? new Date(s).toISOString() : null);
const startOfDay = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const endOfDay = (d: Date) => { const x = new Date(d); x.setHours(23, 59, 0, 0); return x; };
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

function blank(): Form {
  return {
    name: "", description: "", badge: "", color: DEFAULT_COLOR, mode: "code", code: "", code_prefix: "", code_count: 100,
    offer: "percent", value: 10, max_discount: null, min_price: null, scope: "all", catalogue_ids: [], bundle_ids: [], service: "",
    starts_at: toLocal(new Date().toISOString()), ends_at: toLocal(endOfDay(addDays(new Date(), 30)).toISOString()), weekdays: [],
    usage_limit: null, per_customer: 1, new_customers: false, in_shop: false, terms: "",
  };
}

function fromDetail(p: PromoDetail): Form {
  return {
    name: p.name, description: p.description ?? "", badge: p.badge ?? "", color: p.color || DEFAULT_COLOR, mode: p.mode, code: p.code ?? "",
    code_prefix: p.code_prefix ?? "", code_count: p.codes_total || 100, offer: p.offer, value: p.value, max_discount: p.max_discount ?? null,
    min_price: p.min_price ?? null, scope: p.scope, catalogue_ids: p.catalogue_ids, bundle_ids: p.bundle_ids, service: p.service ?? "",
    starts_at: toLocal(p.starts_at), ends_at: toLocal(p.ends_at), weekdays: p.weekdays, usage_limit: p.usage_limit ?? null,
    per_customer: p.per_customer ?? null, new_customers: p.new_customers, in_shop: p.in_shop, terms: p.terms ?? "",
  };
}

function bodyOf(f: Form): PromoIn {
  return {
    name: f.name.trim() || "—", description: f.description || null, badge: f.badge || null, color: f.color || null, mode: f.mode,
    code: f.mode === "code" ? f.code : null, code_prefix: f.mode === "unique" ? f.code_prefix || null : null,
    code_count: f.mode === "unique" ? f.code_count : null, offer: f.offer, value: f.value ?? 0,
    max_discount: f.offer === "percent" ? f.max_discount : null, min_price: f.min_price, scope: f.scope,
    catalogue_ids: f.scope === "selected" ? f.catalogue_ids : [], bundle_ids: f.scope === "selected" ? f.bundle_ids : [],
    service: f.service || null, starts_at: fromLocal(f.starts_at), ends_at: fromLocal(f.ends_at), weekdays: f.weekdays,
    usage_limit: f.usage_limit, per_customer: f.mode === "unique" ? null : f.per_customer, new_customers: f.new_customers,
    in_shop: f.mode !== "unique" && f.in_shop, terms: f.terms.trim() || null,
  };
}

/** Partners > Promotions > (one): a five-step editor, ending on a review with the impact on
 *  every bundle, a checkout tester and the codes. */
export function PromotionEditor() {
  const { promotionId } = useParams();
  const [params] = useSearchParams();
  const isNew = !promotionId;
  const one = usePromotion(promotionId);
  const scope = usePartnerScope();
  const tenantId = isNew ? scope?.tenantId ?? params.get("tenant") ?? undefined : one.data?.tenant_id;
  const list = usePromotions(tenantId);

  if ((!isNew && one.isPending) || list.isPending) return <Spinner />;
  if (one.error) return <Alert>{one.error.message}</Alert>;
  if (list.error) return <Alert>{list.error.message}</Alert>;
  if (!tenantId) return <Alert>{"Missing account."}</Alert>;
  return <Editor key={promotionId ?? "new"} tenantId={tenantId} detail={one.data} ctx={list.data} />;
}

function Editor({ tenantId, detail, ctx }: { tenantId: string; detail?: PromoDetail; ctx: PromotionsOut }) {
  const t = useT();
  const nav = useNavigate();
  const links = useAccountLinks();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const [form, setForm] = useState<Form>(() => (detail ? fromDetail(detail) : blank()));
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [askDelete, setAskDelete] = useState(false);
  const [step, setStep] = useState(() => {
    const n = Number(params.get("step"));
    return Number.isInteger(n) && n >= 0 && n <= LAST && params.has("step") ? n : detail ? LAST : 0;
  });
  const manage = (detail ? detail.can_manage : ctx.can_manage) && detail?.status !== "archived";
  const currency = ctx.currency;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => { setForm((f) => ({ ...f, [k]: v })); setDirty(true); };

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // What the promotion does to each bundle, worked out by the server as the form changes.
  const body = useMemo(() => bodyOf(form), [form]);
  const [debounced, setDebounced] = useState(body);
  useEffect(() => { const h = setTimeout(() => setDebounced(body), 250); return () => clearTimeout(h); }, [body]);
  const preview = useQuery({
    queryKey: ["promotions", "preview", tenantId, debounced],
    queryFn: () => call(api.POST("/api/v1/promotions/preview", { params: { query: { tenant_id: tenantId } }, body: debounced })),
    placeholderData: keepPreviousData,
    retry: false,
  });
  const items = preview.data?.items ?? detail?.items ?? [];
  const totals = preview.data?.totals ?? detail?.totals ?? null;

  // The shared code: well formed and free in this account?
  const code = form.code.replace(/\s+/g, "").toUpperCase();
  const codeCheck = useQuery({
    queryKey: ["promotions", "check", tenantId, code, detail?.id],
    enabled: form.mode === "code" && code.length >= 3,
    queryFn: () => call(api.GET("/api/v1/promotions/check-code", { params: { query: { tenant_id: tenantId, code, promotion_id: detail?.id } } })),
    staleTime: 10_000,
  });
  const suggest = async () => {
    const r = await call(api.GET("/api/v1/promotions/suggest-code", { params: { query: { tenant_id: tenantId, prefix: form.badge.replace(/[^A-Za-z0-9]/g, "").slice(0, 8) } } }));
    set("code", r.code);
  };

  const after = (p: PromoDetail, at?: number) => {
    void qc.invalidateQueries({ queryKey: promoKeys.all });
    qc.setQueryData(promoKeys.one(p.id), p);
    setDirty(false);
    setError(null);
    if (!detail) nav(links.promotion(p.id, at ?? step), { replace: true });
    else setForm(fromDetail(p));
  };
  const fail = (e: Error) => setError(e.message);
  const savedId = useRef<string | null>(detail?.id ?? null);
  const saveCall = () => savedId.current
    ? call(api.PUT("/api/v1/promotions/{promotion_id}", { params: { path: { promotion_id: savedId.current } }, body: bodyOf(form) }))
    : call(api.POST("/api/v1/promotions", { params: { query: { tenant_id: tenantId } }, body: bodyOf(form) }));
  const save = useMutation({ mutationFn: saveCall, onSuccess: (p) => after(p), onError: fail });
  const status = useMutation({
    mutationFn: async (v: { status: "active" | "paused" | "draft" | "archived"; confirm?: boolean }) => {
      if (!savedId.current || dirty) {
        const p = await saveCall();
        savedId.current = p.id;
        setDirty(false);
      }
      return call(api.POST("/api/v1/promotions/{promotion_id}/status", { params: { path: { promotion_id: savedId.current! } }, body: { status: v.status, confirm_below_cost: !!v.confirm } }));
    },
    onSuccess: (p) => { setConfirm(null); after(p, LAST); },
    onError: (e: Error) => {
      const d = e instanceof ApiError && Array.isArray(e.detail) ? (e.detail as unknown[]) : [];
      if (e instanceof ApiError && e.status === 409 && d[0] === "below_cost") setConfirm(Number(d[1] ?? 1));
      else fail(e);
    },
  });
  const copy = useMutation({
    mutationFn: () => call(api.POST("/api/v1/promotions/{promotion_id}/copy", { params: { path: { promotion_id: detail!.id } } })),
    onSuccess: (p) => { void qc.invalidateQueries({ queryKey: promoKeys.all }); nav(links.promotion(p.id, 0)); }, onError: fail,
  });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/promotions/{promotion_id}", { params: { path: { promotion_id: detail!.id } } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: promoKeys.all }); nav(links.promotions(tenantId)); }, onError: fail,
  });

  // What each step needs before the next one makes sense.
  const v = form.value;
  const offerProblem = v == null || Number.isNaN(v) ? t("promos.need.value")
    : form.offer === "percent" && !(v > 0 && v <= 100) ? t("promos.need.percent")
    : form.offer === "amount" && !(v > 0) ? t("promos.need.amount")
    : form.offer === "bonus_data" && !(v >= 1 && v <= 1000) ? t("promos.need.bonus")
    : form.offer === "price" && !(v >= 0) ? t("promos.need.value") : null;
  const codeProblem = form.mode !== "code" ? null
    : !/^[A-Z0-9][A-Z0-9_-]{2,39}$/.test(code) ? t("promos.need.code")
    : codeCheck.data && codeCheck.data.code === code && !codeCheck.data.available ? t("promos.need.codeTaken") : null;
  const whenProblem = !form.starts_at ? t("promos.need.start")
    : form.ends_at && new Date(form.ends_at) <= new Date(form.starts_at) ? t("promos.need.end")
    : form.per_customer && form.usage_limit && form.per_customer > form.usage_limit ? t("promos.need.perCustomer") : null;
  const problems: (string | null)[] = [
    !form.name.trim() ? t("promos.need.name") : codeProblem ?? (form.mode === "unique" && !(form.code_count >= 1) ? t("promos.need.count") : null),
    offerProblem,
    form.scope === "selected" && !form.catalogue_ids.length && !form.bundle_ids.length ? t("promos.need.pick") : null,
    whenProblem,
    null,
  ];
  const firstBad = problems.findIndex((p) => p != null);
  const reachable = (i: number) => !!detail || firstBad === -1 || i <= firstBad;
  const go = (i: number) => { setStep(i); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const offer = useOfferText();
  const when = useWhenText();
  const summaries = [
    form.name || "—",
    offerProblem ? "—" : offer({ offer: form.offer, value: v ?? 0, max_discount: form.max_discount }, currency),
    totals ? t("promos.steps.bundlesN", { count: totals.bundles }) : "—",
    form.starts_at ? when({ starts_at: fromLocal(form.starts_at)!, ends_at: fromLocal(form.ends_at) }) : "—",
    detail ? t(`promos.state.${detail.state}`) : t("promos.steps.notSaved"),
  ];

  const state: PromoState = detail?.state ?? "draft";
  const ticket = {
    name: form.name, badge: form.badge || null, color: form.color, mode: form.mode, code: form.mode === "code" ? code || null : null,
    codes_total: detail?.codes_total ?? form.code_count, offer: form.offer, value: v ?? 0, max_discount: form.max_discount, scope: form.scope,
    catalogue_ids: form.catalogue_ids, bundle_ids: form.bundle_ids, starts_at: fromLocal(form.starts_at) ?? new Date().toISOString(),
    ends_at: fromLocal(form.ends_at), usage_limit: form.usage_limit, usage_count: detail?.usage_count ?? 0, new_customers: form.new_customers,
    in_shop: form.mode !== "unique" && form.in_shop, state, totals: totals ?? { bundles: 0, catalogues: 0, below_cost: 0, avg_discount_pct: null, avg_margin: null, avg_margin_before: null, lowest_final: null },
  };
  const aside = (
    <>
      <div>
        <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-400">{t("promos.preview")}</p>
        <PromoTicket p={ticket} currency={currency} />
      </div>
      <ImpactCard totals={totals} currency={currency} loading={preview.isFetching} error={preview.error?.message} />
    </>
  );

  return (
    <div className="min-w-0">
      <Link to={links.promotions(tenantId)} className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="size-4" />{t("promos.editor.back", { name: ctx.account.name })}
      </Link>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div className="flex min-w-0 items-center gap-4">
          <span className="hidden size-14 shrink-0 items-center justify-center rounded-2xl text-white sm:flex" style={{ background: form.color }}>
            {(() => { const I = OFFER_ICON[form.offer]; return <I className="size-6" strokeWidth={1.9} />; })()}
          </span>
          <div className="min-w-0">
            <p className="text-brand-ink mb-1 text-[0.7rem] font-semibold uppercase tracking-[0.16em]">{t("promos.title")}</p>
            <h1 className="font-display truncate text-[1.65rem] leading-[1.1] text-slate-900 sm:text-[2rem]"><Signature>{form.name || (detail ? detail.name : t("promos.editor.newTitle"))}</Signature></h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-slate-500">
              {detail && <PromoStateBadge state={detail.state} />}
              <span>{ctx.account.name}</span>
              {currency && <span>· {t("promos.editor.pricesIn", { currency })}</span>}
              {dirty && <span className="font-medium text-amber-700">· {t("catalogues.steps.unsaved")}</span>}
            </div>
          </div>
        </div>
        {detail && detail.can_manage && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" busy={copy.isPending} onClick={() => copy.mutate()}><Copy className="size-4" />{t("promos.editor.copy")}</Button>
            {detail.status !== "active" && !detail.usage_count && <Button variant="secondary" onClick={() => setAskDelete(true)}><Trash2 className="size-4" />{t("promos.editor.delete")}</Button>}
          </div>
        )}
      </div>

      <Stepper step={step} summaries={summaries} done={(i) => problems[i] == null && i < LAST} reachable={reachable} onPick={go} />
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      {detail?.status === "archived" && <div className="mb-4"><Alert tone="info">{t("promos.editor.archived")}</Alert></div>}

      {step === 0 && <TwoCol aside={aside}><BasicsStep form={form} set={set} disabled={!manage} code={code} check={codeCheck.data} checking={codeCheck.isFetching} suggest={suggest} detail={detail} max={ctx.shop_offers_max ?? 3} /></TwoCol>}
      {step === 1 && <TwoCol aside={aside}><OfferStep form={form} set={set} disabled={!manage} ctx={ctx} currency={currency} /></TwoCol>}
      {step === 2 && <AppliesStep form={form} set={set} disabled={!manage} ctx={ctx} items={items} totals={totals} currency={currency} loading={preview.isFetching} />}
      {step === 3 && <TwoCol aside={aside}><WhenStep form={form} set={set} disabled={!manage} /></TwoCol>}
      {step === 4 && (
        <ReviewStep form={form} detail={detail} ticket={ticket} items={items} totals={totals} currency={currency} problems={problems} onEdit={go}
          tenantId={tenantId} dirty={dirty} onDetail={(p) => after(p)} />
      )}

      <div className="sticky bottom-0 z-30 -mx-4 mt-6 border-t border-slate-200 bg-white/90 backdrop-blur sm:-mx-6 lg:-mx-8 2xl:-mx-12">
        <div className="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-6 lg:px-8 2xl:px-12">
          <Button variant="secondary" disabled={step === 0} onClick={() => go(step - 1)}><ArrowLeft className="size-4" />{t("catalogues.steps.back")}</Button>
          <p className="hidden flex-1 text-sm text-slate-500 sm:block">
            {problems[step] && step < LAST ? <span className="text-amber-700">{problems[step]}</span> : t("catalogues.steps.of", { n: step + 1, total: STEPS.length, name: t(`promos.steps.${STEPS[step]}`) })}
          </p>
          <div className="ml-auto flex flex-wrap gap-2">
            {manage && (dirty || !detail) && (
              <Button variant="secondary" busy={save.isPending} disabled={firstBad !== -1 && firstBad <= 1} onClick={() => save.mutate()}>
                <Save className="size-4" />{detail ? t("promos.editor.save") : t("catalogues.steps.saveDraft")}
              </Button>
            )}
            {step < LAST ? (
              <Button disabled={problems[step] != null} onClick={() => go(step + 1)}>{t("catalogues.steps.next")}<ArrowRight className="size-4" /></Button>
            ) : manage && detail?.status === "active" ? (
              <>
                <Button variant="secondary" busy={status.isPending} onClick={() => status.mutate({ status: "archived" })}><Square className="size-4" />{t("promos.editor.end")}</Button>
                <Button variant="secondary" busy={status.isPending} onClick={() => status.mutate({ status: "paused" })}><Pause className="size-4" />{t("promos.editor.pause")}</Button>
              </>
            ) : manage ? (
              <>
                {detail?.status === "paused" && <Button variant="secondary" busy={status.isPending} onClick={() => status.mutate({ status: "archived" })}><Square className="size-4" />{t("promos.editor.end")}</Button>}
                <Button busy={status.isPending} disabled={firstBad !== -1} onClick={() => status.mutate({ status: "active" })}>
                  {detail?.status === "paused" ? <Play className="size-4" /> : <Rocket className="size-4" />}
                  {detail?.status === "paused" ? t("promos.editor.resume") : dirty || !detail ? t("promos.editor.saveAndStart") : t("promos.editor.start")}
                </Button>
              </>
            ) : null}
          </div>
        </div>
      </div>

      {confirm != null && (
        <Modal title={t("promos.editor.belowTitle")} onClose={() => setConfirm(null)}>
          <p className="text-sm text-slate-600">{t("promos.editor.belowBody", { count: confirm })}</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirm(null)}>{t("common.cancel")}</Button>
            <Button busy={status.isPending} onClick={() => status.mutate({ status: "active", confirm: true })}>{t("promos.editor.belowGo")}</Button>
          </div>
        </Modal>
      )}
      {askDelete && detail && (
        <Modal title={t("promos.editor.deleteTitle")} onClose={() => setAskDelete(false)}>
          <p className="text-sm text-slate-600">{t("promos.editor.deleteBody", { name: detail.name })}</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAskDelete(false)}>{t("common.cancel")}</Button>
            <Button variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>{t("promos.editor.delete")}</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- layout

function TwoCol({ children, aside }: { children: ReactNode; aside: ReactNode }) {
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="min-w-0 space-y-5">{children}</div>
      <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">{aside}</aside>
    </div>
  );
}

function Stepper({ step, summaries, done, reachable, onPick }: { step: number; summaries: string[]; done: (i: number) => boolean; reachable: (i: number) => boolean; onPick: (i: number) => void }) {
  const t = useT();
  return (
    <ol className="mb-6 grid grid-cols-5 gap-1 rounded-2xl bg-white p-1.5 ring-1 ring-slate-200/80">
      {STEPS.map((k, i) => {
        const on = i === step;
        const ok = done(i) && !on;
        const can = reachable(i);
        return (
          <li key={k} className="min-w-0">
            <button type="button" disabled={!can} onClick={() => onPick(i)} aria-current={on ? "step" : undefined}
              className={cx("flex w-full min-w-0 items-center gap-2.5 rounded-xl px-2 py-2 text-left transition sm:px-3",
                on ? "bg-brand/10 ring-1 ring-brand/30" : can ? "hover:bg-slate-50" : "cursor-not-allowed opacity-50")}>
              <span className={cx("flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                on ? "bg-brand text-white" : ok ? "bg-emerald-500 text-white" : "bg-slate-100 text-slate-500")}>
                {ok ? <CheckIcon className="size-4" /> : i + 1}
              </span>
              <span className="hidden min-w-0 md:block">
                <span className={cx("block truncate text-sm font-medium", on ? "text-brand" : "text-slate-800")}>{t(`promos.steps.${k}`)}</span>
                <span className="block truncate text-[11px] text-slate-500">{summaries[i]}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function Section({ title, hint, children, aside }: { title: string; hint?: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <Card>
      <div className="-mt-1 mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold text-slate-900">{title}</h2>
          {hint && <p className="mt-0.5 text-sm text-slate-500">{hint}</p>}
        </div>
        {aside}
      </div>
      {children}
    </Card>
  );
}

const inputCls = "w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20 disabled:bg-slate-50 disabled:text-slate-500";
const labelCls = "mb-1 block text-sm font-medium text-slate-700";

function NumberInput({ value, onChange, disabled, suffix, placeholder, min, step, label, className }: {
  value: number | null; onChange: (v: number | null) => void; disabled?: boolean; suffix?: string; placeholder?: string; min?: number; step?: string; label: string; className?: string;
}) {
  return (
    <div className={cx("relative", className)}>
      <input type="number" inputMode="decimal" aria-label={label} className={cx(inputCls, "tabular-nums", suffix && "pr-14")} value={value ?? ""} min={min} step={step ?? "any"} disabled={disabled}
        placeholder={placeholder} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))} />
      {suffix && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-slate-400">{suffix}</span>}
    </div>
  );
}

function OptionCard({ on, onClick, icon: Icon, title, hint, disabled, color }: { on: boolean; onClick: () => void; icon: typeof Rocket; title: string; hint: string; disabled?: boolean; color?: string }) {
  return (
    <button type="button" role="radio" aria-checked={on} disabled={disabled} onClick={onClick}
      className={cx("flex items-start gap-3 rounded-xl p-3 text-left ring-1 transition disabled:cursor-not-allowed",
        on ? "bg-brand/5 ring-2 ring-brand" : "bg-white ring-slate-200 hover:ring-slate-300")}>
      <span className={cx("flex size-9 shrink-0 items-center justify-center rounded-lg", on ? "text-white" : "bg-slate-100 text-slate-500")} style={on ? { background: color ?? "var(--brand-primary)" } : undefined}>
        <Icon className="size-4.5" />
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-slate-900">{title}</span>
        <span className="mt-0.5 block text-xs leading-snug text-slate-500">{hint}</span>
      </span>
    </button>
  );
}

// ---------------------------------------------------------------- steps

type StepProps = { form: Form; set: <K extends keyof Form>(k: K, v: Form[K]) => void; disabled: boolean };

function BasicsStep({ form, set, disabled, code, check, checking, suggest, detail, max }: StepProps & {
  code: string; check?: { code: string; valid: boolean; available: boolean }; checking: boolean; suggest: () => void; detail?: PromoDetail;
  max: number;
}) {
  const t = useT();
  const locked = !!detail?.usage_count;
  return (
    <>
      <Section title={t("promos.basics.title")} hint={t("promos.basics.hint")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block sm:col-span-2">
            <span className={labelCls}>{t("promos.field.name")}</span>
            <input className={inputCls} value={form.name} maxLength={120} disabled={disabled} placeholder={t("promos.field.namePh")} onChange={(e) => set("name", e.target.value)} />
          </label>
          <label className="block">
            <span className={labelCls}>{t("promos.field.badge")}</span>
            <input className={inputCls} value={form.badge} maxLength={40} disabled={disabled} placeholder={t("promos.field.badgePh")} onChange={(e) => set("badge", e.target.value)} />
          </label>
          <div>
            <span className={labelCls}>{t("promos.field.color")}</span>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {COLORS.map((c) => (
                <button key={c} type="button" disabled={disabled} aria-label={c} aria-pressed={form.color === c} onClick={() => set("color", c)}
                  className={cx("size-7 rounded-full ring-offset-2 transition", form.color === c ? "ring-2 ring-slate-900" : "hover:scale-110")} style={{ background: c }} />
              ))}
            </div>
          </div>
          <label className="block sm:col-span-2">
            <span className={labelCls}>{t("promos.field.description")} <span className="font-normal text-slate-400">{t("promos.optional")}</span></span>
            <textarea className={cx(inputCls, "min-h-[72px]")} value={form.description} maxLength={4000} disabled={disabled} placeholder={t("promos.field.descriptionPh")} onChange={(e) => set("description", e.target.value)} />
          </label>
        </div>
      </Section>
      <Section title={t("promos.mode.title")} hint={locked ? t("promos.mode.locked") : t("promos.mode.hint")}>
        <div className="grid gap-2 sm:grid-cols-3" role="radiogroup">
          {MODES.map((m) => <OptionCard key={m} on={form.mode === m} disabled={disabled || locked} onClick={() => set("mode", m)} icon={MODE_ICON[m]} title={t(`promos.mode.${m}`)} hint={t(`promos.modeHint.${m}`)} color={form.color} />)}
        </div>
        {form.mode === "code" && (
          <div className="mt-4">
            <span className={labelCls}>{t("promos.field.code")}</span>
            <div className="flex gap-2">
              <input className={cx(inputCls, "font-mono uppercase tracking-wider")} value={form.code} maxLength={40} disabled={disabled} placeholder="SUMMER20"
                aria-label={t("promos.field.code")} onChange={(e) => set("code", e.target.value.toUpperCase())} />
              <Button variant="secondary" disabled={disabled} onClick={suggest}><Wand2 className="size-4" />{t("promos.field.suggest")}</Button>
            </div>
            <p className="mt-1.5 flex items-center gap-1.5 text-xs">
              {code.length < 3 ? <span className="text-slate-500">{t("promos.field.codeHint")}</span>
                : checking || !check || check.code !== code ? <span className="text-slate-400">{t("promos.field.checking")}</span>
                : !check.valid ? <><CircleX className="size-3.5 text-red-600" /><span className="text-red-700">{t("promos.need.code")}</span></>
                : check.available ? <><CircleCheck className="size-3.5 text-emerald-600" /><span className="text-emerald-700">{t("promos.field.free")}</span></>
                : <><CircleX className="size-3.5 text-red-600" /><span className="text-red-700">{t("promos.need.codeTaken")}</span></>}
            </p>
          </div>
        )}
        {form.mode === "unique" && (
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className={labelCls}>{t("promos.field.prefix")}</span>
              <input className={cx(inputCls, "font-mono uppercase tracking-wider")} value={form.code_prefix} maxLength={12} disabled={disabled || !!detail?.codes_total} placeholder="VIP"
                onChange={(e) => set("code_prefix", e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ""))} />
              <span className="mt-1 block font-mono text-xs text-slate-500">{t("promos.field.looksLike", { code: `${form.code_prefix ? `${form.code_prefix}-` : ""}7KQ2-XD9P` })}</span>
            </label>
            <label className="block">
              <span className={labelCls}>{t("promos.field.count")}</span>
              {detail?.codes_total
                ? <p className="py-2 text-sm text-slate-600">{t("promos.field.countMade", { count: detail.codes_total })}</p>
                : <NumberInput label={t("promos.field.count")} value={form.code_count} min={1} step="1" disabled={disabled} onChange={(v) => set("code_count", Math.min(10000, Math.max(0, Math.round(v ?? 0))))} />}
            </label>
          </div>
        )}
        {form.mode === "auto" && <p className="mt-4 rounded-xl bg-slate-50 px-3 py-2.5 text-sm text-slate-600">{t("promos.modeNote.auto")}</p>}
      </Section>
      <Section title={t("promos.shop.title")} hint={t("promos.shop.hint", { max })}>
        <Check label={t("promos.shop.show")} hint={form.mode === "unique" ? t("promos.shop.notUnique") : form.mode === "auto" ? t("promos.shop.showAuto") : t("promos.shop.showCode")}
          checked={form.mode !== "unique" && form.in_shop} disabled={disabled || form.mode === "unique"} onChange={(v) => set("in_shop", v)} />
        {form.mode !== "unique" && form.in_shop && (
          <div className="mt-4 space-y-3">
            <label className="block">
              <span className={labelCls}>{t("promos.shop.terms")} <span className="font-normal text-slate-400">{t("promos.optional")}</span></span>
              <textarea className={cx(inputCls, "min-h-[72px]")} value={form.terms} maxLength={4000} disabled={disabled} placeholder={t("promos.shop.termsPh")} onChange={(e) => set("terms", e.target.value)} />
            </label>
            <p className="rounded-xl bg-slate-50 px-3 py-2.5 text-sm text-slate-600">{t("promos.shop.note", { max })}</p>
          </div>
        )}
      </Section>
    </>
  );
}

function sampleBundle(ctx: PromotionsOut) {
  for (const c of ctx.catalogues) {
    if (c.status !== "active") continue;
    const b = c.bundles.find((x) => x.is_active && x.price != null);
    if (b) return { c, b };
  }
  return null;
}

function OfferStep({ form, set, disabled, ctx, currency }: StepProps & { ctx: PromotionsOut; currency?: string | null }) {
  const t = useT();
  const offerText = useOfferText();
  const s = sampleBundle(ctx);
  const suffix = form.offer === "percent" ? "%" : form.offer === "bonus_data" ? t("promos.offer.pctData") : currency ?? "";
  let example: ReactNode = null;
  if (s && form.value != null && s.b.price != null) {
    const price = s.b.price;
    let d = 0;
    if (form.offer === "percent") d = Math.min(price * form.value / 100, form.max_discount ?? Infinity);
    else if (form.offer === "amount") d = form.value;
    else if (form.offer === "price") d = price - form.value;
    d = Math.max(0, Math.min(price, Math.round(d * 100) / 100));
    const label = `${s.c.name} · ${sizeLabel(s.b, t("catalogues.unlimited"))} · ${t("catalogues.days", { count: s.b.validity_days })}`;
    example = form.offer === "bonus_data" ? (
      <span>{label}: <b>{sizeLabel(s.b, t("catalogues.unlimited"))}</b> → <b className="text-emerald-700">{sizeLabel({ data_amount: s.b.data_amount * (1 + form.value / 100), data_unit: s.b.data_unit, data_unlimited: s.b.data_unlimited }, t("catalogues.unlimited"))}</b> {t("promos.offer.samePrice", { price: money(price, currency) })}</span>
    ) : (
      <span>{label}: <s className="text-slate-400">{money(price, currency)}</s> → <b className="text-emerald-700">{money(price - d, currency)}</b></span>
    );
  }
  return (
    <Section title={t("promos.offer.title")} hint={t("promos.offer.hint")}>
      <div className="grid gap-2 sm:grid-cols-2" role="radiogroup">
        {OFFERS.map((o) => <OptionCard key={o} on={form.offer === o} disabled={disabled} onClick={() => set("offer", o)} icon={OFFER_ICON[o]} title={t(`promos.offer.${o}`)} hint={t(`promos.offerHint.${o}`)} color={form.color} />)}
      </div>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className={labelCls}>{t(`promos.offer.valueLabel.${form.offer}`)}</span>
          <NumberInput label={t(`promos.offer.valueLabel.${form.offer}`)} value={form.value} min={0} disabled={disabled} suffix={suffix} onChange={(v) => set("value", v)} />
        </label>
        {form.offer === "percent" && (
          <label className="block">
            <span className={labelCls}>{t("promos.offer.cap")} <span className="font-normal text-slate-400">{t("promos.optional")}</span></span>
            <NumberInput label={t("promos.offer.cap")} value={form.max_discount} min={0} disabled={disabled} suffix={currency ?? ""} placeholder={t("promos.offer.noCap")} onChange={(v) => set("max_discount", v || null)} />
          </label>
        )}
      </div>
      {form.offer === "percent" && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {[5, 10, 15, 20, 25, 50].map((n) => (
            <button key={n} type="button" disabled={disabled} onClick={() => set("value", n)}
              className={cx("rounded-full px-3 py-1 text-xs font-medium ring-1 transition", form.value === n ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-600 ring-slate-200 hover:ring-slate-300")}>{n}%</button>
          ))}
        </div>
      )}
      {example && form.value != null && (
        <div className="mt-5 rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-700 ring-1 ring-slate-200/70">
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-400">{t("promos.offer.example")} · {offerText({ offer: form.offer, value: form.value, max_discount: form.max_discount }, currency)}</p>
          {example}
        </div>
      )}
    </Section>
  );
}

function AppliesStep({ form, set, disabled, ctx, items, totals, currency, loading }: StepProps & {
  ctx: PromotionsOut; items: PromoItem[]; totals: PromoTotals | null; currency?: string | null; loading: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState<Set<string>>(() => new Set(form.bundle_ids.length ? ctx.catalogues.filter((c) => c.bundles.some((b) => form.bundle_ids.includes(b.id))).map((c) => c.id) : []));
  const cats = new Set(form.catalogue_ids);
  const bundles = new Set(form.bundle_ids);
  const toggleCat = (id: string, bundleIds: string[]) => {
    if (cats.has(id)) set("catalogue_ids", form.catalogue_ids.filter((x) => x !== id));
    else { set("catalogue_ids", [...form.catalogue_ids, id]); set("bundle_ids", form.bundle_ids.filter((x) => !bundleIds.includes(x))); }
  };
  const toggleBundle = (id: string) => set("bundle_ids", bundles.has(id) ? form.bundle_ids.filter((x) => x !== id) : [...form.bundle_ids, id]);
  const covered = new Set(items.map((i) => i.bundle_id));
  const sorted = [...ctx.catalogues].sort((a, b) => Number(b.status === "active") - Number(a.status === "active"));
  return (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <Section title={t("promos.applies.title")} hint={t("promos.applies.hint")}>
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup">
            <OptionCard on={form.scope === "all"} disabled={disabled} onClick={() => set("scope", "all")} icon={CheckIcon} title={t("promos.scope.all")} hint={t("promos.scope.allHint")} color={form.color} />
            <OptionCard on={form.scope === "selected"} disabled={disabled} onClick={() => set("scope", "selected")} icon={Plus} title={t("promos.scope.selected")} hint={t("promos.scope.selectedHint")} color={form.color} />
          </div>
          {form.scope === "selected" && (
            <ul className="mt-4 divide-y divide-slate-100 overflow-hidden rounded-xl ring-1 ring-slate-200">
              {sorted.map((c) => {
                const Icon = catIcon(c.icon);
                const whole = cats.has(c.id);
                const picked = c.bundles.filter((b) => bundles.has(b.id)).length;
                const isOpen = open.has(c.id);
                const off = c.status !== "active";
                return (
                  <li key={c.id} className={cx(off && "bg-slate-50/60")}>
                    <div className="flex items-center gap-3 px-3 py-2.5">
                      <input type="checkbox" className="size-4 accent-[var(--brand-primary)]" checked={whole} disabled={disabled} aria-label={c.name} onChange={() => toggleCat(c.id, c.bundles.map((b) => b.id))} />
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600"><Icon className="size-4" /></span>
                      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen((s) => { const n = new Set(s); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n; })}>
                        <span className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-slate-900">{c.name}</span>
                          {off && <span className="shrink-0 rounded bg-slate-200/70 px-1.5 text-[10px] font-semibold uppercase text-slate-500">{t(`catalogues.status.${c.status}`)}</span>}
                        </span>
                        <span className="flex items-center gap-1 text-xs text-slate-500">
                          {c.countries.slice(0, 5).map((iso) => <Flag key={iso} iso2={iso} className="h-2.5 w-3.5 rounded-[1px]" />)}
                          <span className="ml-1">{t("promos.applies.bundlesIn", { count: c.bundles.length })}{whole ? ` · ${t("promos.applies.all")}` : picked ? ` · ${t("promos.applies.picked", { count: picked })}` : ""}</span>
                        </span>
                      </button>
                      <ChevronDown className={cx("size-4 text-slate-400 transition", isOpen && "rotate-180")} />
                    </div>
                    {isOpen && (
                      <ul className="border-t border-slate-100 bg-slate-50/70 px-3 py-1.5">
                        {c.bundles.map((b) => (
                          <li key={b.id} className="flex items-center gap-3 py-1.5 pl-7 text-sm">
                            <input type="checkbox" className="size-4 accent-[var(--brand-primary)]" checked={whole || bundles.has(b.id)} disabled={disabled || whole} aria-label={sizeLabel(b, t("catalogues.unlimited"))} onChange={() => toggleBundle(b.id)} />
                            <span className="min-w-0 flex-1 truncate">
                              <b className="font-medium text-slate-800">{sizeLabel(b, t("catalogues.unlimited"))}</b>
                              <span className="text-slate-500"> · {t("catalogues.days", { count: b.validity_days })}{b.service === "full" ? ` · ${t("catalogues.service.full")}` : ""}{b.name ? ` · ${b.name}` : ""}</span>
                            </span>
                            {!b.is_active && <span className="text-[11px] text-slate-400">{t("promos.applies.offSale")}</span>}
                            <span className="tabular-nums text-slate-700">{money(b.price, currency)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
              {sorted.length === 0 && <li className="px-3 py-6 text-center text-sm text-slate-500">{t("promos.applies.none")}</li>}
            </ul>
          )}
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <div>
              <span className={labelCls}>{t("promos.applies.service")}</span>
              <Segmented size="sm" value={form.service} onChange={(v) => !disabled && set("service", v)} options={[["", t("promos.applies.anyService")], ["data", t("catalogues.service.data")], ["full", t("catalogues.service.full")]]} />
            </div>
            <label className="block">
              <span className={labelCls}>{t("promos.applies.minPrice")} <span className="font-normal text-slate-400">{t("promos.optional")}</span></span>
              <NumberInput label={t("promos.applies.minPrice")} value={form.min_price} min={0} disabled={disabled} suffix={currency ?? ""} onChange={(v) => set("min_price", v)} />
            </label>
          </div>
        </Section>
        <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start"><ImpactCard totals={totals} currency={currency} loading={loading} /></aside>
      </div>
      <ImpactTable items={items} currency={currency} covered={covered} />
    </div>
  );
}

function weekdayNames(): string[] {
  // 1 Jan 2024 was a Monday; the server counts 0 = Monday.
  return Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleDateString(getLanguage(), { weekday: "short" }));
}

function WhenStep({ form, set, disabled }: StepProps) {
  const t = useT();
  const days = useMemo(weekdayNames, []);
  const today = new Date();
  const starts = [
    [t("promos.when.now"), new Date()],
    [t("promos.when.tomorrow"), startOfDay(addDays(today, 1))],
    [t("promos.when.nextMonday"), startOfDay(addDays(today, ((8 - today.getDay()) % 7) || 7))],
  ] as const;
  const base = form.starts_at ? new Date(form.starts_at) : today;
  const ends = [
    [t("promos.when.noEnd"), null], [t("promos.when.week"), 7], [t("promos.when.twoWeeks"), 14], [t("promos.when.month"), 30], [t("promos.when.quarter"), 90],
  ] as const;
  return (
    <>
      <Section title={t("promos.when.title")} hint={t("promos.when.hint")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="block">
              <span className={labelCls}>{t("promos.when.starts")}</span>
              <input type="datetime-local" className={inputCls} value={form.starts_at} disabled={disabled} onChange={(e) => set("starts_at", e.target.value)} />
            </label>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {starts.map(([label, d]) => <Chip key={label} disabled={disabled} onClick={() => set("starts_at", toLocal(d.toISOString()))}>{label}</Chip>)}
            </div>
          </div>
          <div>
            <label className="block">
              <span className={labelCls}>{t("promos.when.ends")}</span>
              <input type="datetime-local" className={inputCls} value={form.ends_at} disabled={disabled} onChange={(e) => set("ends_at", e.target.value)} />
            </label>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {ends.map(([label, n]) => <Chip key={label} disabled={disabled} on={n == null && !form.ends_at} onClick={() => set("ends_at", n == null ? "" : toLocal(endOfDay(addDays(base, n)).toISOString()))}>{label}</Chip>)}
            </div>
          </div>
        </div>
        <div className="mt-5">
          <span className={labelCls}>{t("promos.when.days")}</span>
          <div className="flex flex-wrap gap-1.5">
            <Chip on={!form.weekdays.length} disabled={disabled} onClick={() => set("weekdays", [])}>{t("promos.when.everyDay")}</Chip>
            {days.map((d, i) => (
              <Chip key={i} on={form.weekdays.includes(i)} disabled={disabled}
                onClick={() => set("weekdays", form.weekdays.includes(i) ? form.weekdays.filter((x) => x !== i) : [...form.weekdays, i].sort())}>{d}</Chip>
            ))}
            <Chip disabled={disabled} onClick={() => set("weekdays", [5, 6])}>{t("promos.when.weekends")}</Chip>
          </div>
          <p className="mt-1.5 text-xs text-slate-500">{t("promos.when.utc")}</p>
        </div>
      </Section>
      <Section title={t("promos.limits.title")} hint={t("promos.limits.hint")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className={labelCls}>{t("promos.limits.total")}</span>
            <NumberInput label={t("promos.limits.total")} value={form.usage_limit} min={1} step="1" disabled={disabled} placeholder={t("promos.limits.unlimited")} onChange={(v) => set("usage_limit", v ? Math.round(v) : null)} />
          </label>
          {form.mode !== "unique" ? (
            <label className="block">
              <span className={labelCls}>{t("promos.limits.perCustomer")}</span>
              <NumberInput label={t("promos.limits.perCustomer")} value={form.per_customer} min={1} step="1" disabled={disabled} placeholder={t("promos.limits.unlimited")} onChange={(v) => set("per_customer", v ? Math.round(v) : null)} />
            </label>
          ) : <p className="self-end pb-2 text-sm text-slate-500">{t("promos.limits.uniqueOnce")}</p>}
          <div className="sm:col-span-2">
            <Check label={t("promos.limits.newCustomers")} hint={t("promos.limits.newCustomersHint")} checked={form.new_customers} disabled={disabled} onChange={(v) => set("new_customers", v)} />
          </div>
        </div>
      </Section>
    </>
  );
}

function Chip({ on, onClick, disabled, children }: { on?: boolean; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} aria-pressed={on}
      className={cx("rounded-full px-3 py-1 text-xs font-medium ring-1 transition disabled:opacity-50", on ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-600 ring-slate-200 hover:ring-slate-300")}>
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- impact

function ImpactCard({ totals, currency, loading, error }: { totals: PromoTotals | null; currency?: string | null; loading?: boolean; error?: string }) {
  const t = useT();
  return (
    <Card>
      <div className="-mt-1 mb-3 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-900">{t("promos.impact.title")}</h3>
        {loading && <Spinner className="size-3.5" />}
      </div>
      {error ? <p className="text-xs text-amber-700">{error}</p> : !totals ? <p className="text-sm text-slate-500">—</p> : (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-3 text-sm">
          <Stat label={t("promos.impact.bundles")} value={String(totals.bundles)} sub={t("promos.impact.inCatalogues", { count: totals.catalogues })} />
          <Stat label={t("promos.impact.avgOff")} value={totals.avg_discount_pct != null ? `${totals.avg_discount_pct.toFixed(1)}%` : "—"} sub={totals.lowest_final != null ? t("promos.impact.from", { price: money(totals.lowest_final, currency) }) : undefined} />
          <div className="col-span-2">
            <dt className="text-xs text-slate-500">{t("promos.impact.margin")}</dt>
            <dd className="mt-1 flex items-center gap-2"><MarginChip m={totals.avg_margin_before} /><ArrowRight className="size-3.5 text-slate-400" /><MarginChip m={totals.avg_margin} /></dd>
          </div>
          {totals.below_cost > 0 && (
            <div className="col-span-2 flex items-start gap-2 rounded-lg bg-red-50 px-2.5 py-2 text-xs text-red-800 ring-1 ring-red-200">
              <AlertTriangle className="mt-px size-3.5 shrink-0" />{t("promos.impact.below", { count: totals.below_cost })}
            </div>
          )}
          {totals.bundles === 0 && <p className="col-span-2 text-xs text-amber-700">{t("promos.impact.none")}</p>}
        </dl>
      )}
    </Card>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums text-slate-900">{value}</dd>
      {sub && <dd className="text-[11px] text-slate-500">{sub}</dd>}
    </div>
  );
}

function ImpactTable({ items, currency, covered }: { items: PromoItem[]; currency?: string | null; covered?: Set<string> }) {
  const t = useT();
  void covered;
  if (!items.length) return null;
  return (
    <Card title={t("promos.impact.tableTitle", { count: items.length })}>
      <div className="-mx-5 overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="border-b border-slate-100 text-left text-[11px] uppercase tracking-wide text-slate-400">
              <th className="px-5 py-2 font-medium">{t("promos.impact.bundle")}</th>
              <th className="px-3 py-2 text-right font-medium">{t("promos.impact.price")}</th>
              <th className="px-3 py-2 text-right font-medium">{t("promos.impact.off")}</th>
              <th className="px-3 py-2 text-right font-medium">{t("promos.impact.after")}</th>
              <th className="px-3 py-2 text-right font-medium">{t("promos.impact.cost")}</th>
              <th className="px-5 py-2 text-right font-medium">{t("promos.impact.marginCol")}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.bundle_id} className={cx("border-b border-slate-50 last:border-0", i.below_cost && "bg-red-50/50")}>
                <td className="px-5 py-2">
                  <span className="font-medium text-slate-800">{sizeLabel(i, t("catalogues.unlimited"))}</span>
                  {i.extra_mb > 0 && <span className="ml-1 text-xs font-medium text-emerald-700">+{sizeLabel({ data_amount: i.data_unit === "GB" ? i.extra_mb / 1024 : i.extra_mb, data_unit: i.data_unit })}</span>}
                  <span className="text-slate-500"> · {t("catalogues.days", { count: i.validity_days })}</span>
                  <span className="block text-xs text-slate-400">{i.catalogue_name}</span>
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-slate-500">{money(i.price, currency)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-emerald-700">{i.discount ? `−${money(i.discount)}` : "—"}</td>
                <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-900">{money(i.final, currency)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-slate-500">{money(i.cost)}</td>
                <td className="px-5 py-2 text-right">
                  <span className="inline-flex items-center gap-1"><span className="text-xs text-slate-400">{fmtMargin(i.margin_before)}</span><ArrowRight className="size-3 text-slate-300" /><MarginChip m={i.margin} /></span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- review

function ReviewStep({ form, detail, ticket, items, totals, currency, problems, onEdit, tenantId, dirty, onDetail }: {
  form: Form; detail?: PromoDetail; ticket: Parameters<typeof PromoTicket>[0]["p"]; items: PromoItem[]; totals: PromoTotals | null; currency?: string | null;
  problems: (string | null)[]; onEdit: (i: number) => void; tenantId: string; dirty: boolean; onDetail: (p: PromoDetail) => void;
}) {
  const t = useT();
  const offer = useOfferText();
  const when = useWhenText();
  const days = useMemo(weekdayNames, []);
  const scope = form.scope === "all" ? t("promos.scope.all")
    : [form.catalogue_ids.length && t("promos.scope.catalogues", { count: form.catalogue_ids.length }), form.bundle_ids.length && t("promos.scope.bundles", { count: form.bundle_ids.length })].filter(Boolean).join(" + ");
  const rows: [number, string, ReactNode][] = [
    [0, t("promos.review.name"), <>{form.name}{form.badge && <span className="text-slate-500"> · {form.badge}</span>}</>],
    [0, t("promos.review.how"), form.mode === "code" ? <span className="font-mono font-semibold tracking-wider">{form.code.toUpperCase()}</span> : form.mode === "unique" ? t("promos.codesN", { count: detail?.codes_total ?? form.code_count }) : t("promos.mode.auto")],
    [1, t("promos.review.offer"), offer({ offer: form.offer, value: form.value ?? 0, max_discount: form.max_discount }, currency)],
    [2, t("promos.review.appliesTo"), <>{scope}{form.service && <span className="text-slate-500"> · {t(`catalogues.service.${form.service}`)}</span>}{form.min_price != null && <span className="text-slate-500"> · {t("promos.review.minPrice", { price: money(form.min_price, currency) })}</span>}</>],
    [3, t("promos.review.when"), <>{when({ starts_at: fromLocal(form.starts_at) ?? "", ends_at: fromLocal(form.ends_at) })}{form.weekdays.length > 0 && <span className="text-slate-500"> · {form.weekdays.map((d) => days[d]).join(", ")}</span>}</>],
    [3, t("promos.review.limits"), [
      form.usage_limit ? t("promos.review.total", { count: form.usage_limit }) : t("promos.review.noTotal"),
      form.mode !== "unique" && form.per_customer ? t("promos.review.perCustomer", { count: form.per_customer }) : null,
      form.new_customers ? t("promos.firstOnly") : null,
    ].filter(Boolean).join(" · ")],
    [0, t("promos.review.shop"), form.mode !== "unique" && form.in_shop ? t("promos.review.inShop") : t("promos.review.notInShop")],
  ];
  const open = problems.filter(Boolean);
  return (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-5">
          {open.length > 0 && <Alert tone="info">{open.join(" ")}</Alert>}
          <Card>
            <div className="-mt-1 mb-2 flex items-center justify-between">
              <h2 className="font-semibold text-slate-900">{t("promos.review.title")}</h2>
            </div>
            <dl className="divide-y divide-slate-100">
              {rows.map(([s, label, value]) => (
                <div key={label} className="flex items-baseline gap-4 py-2.5 text-sm">
                  <dt className="w-32 shrink-0 text-slate-500">{label}</dt>
                  <dd className="min-w-0 flex-1 text-slate-900">{value}</dd>
                  <button type="button" onClick={() => onEdit(s)} className="text-xs font-medium text-brand hover:underline">{t("promos.review.edit")}</button>
                </div>
              ))}
            </dl>
          </Card>
          {detail && <UsageCard detail={detail} currency={currency} />}
        </div>
        <aside className="space-y-4">
          <PromoTicket p={ticket} currency={currency} />
          <ImpactCard totals={totals} currency={currency} />
          {detail && !dirty && <TryIt detail={detail} items={items} tenantId={tenantId} currency={currency} />}
          {detail?.mode === "unique" && <CodesCard detail={detail} onDetail={onDetail} />}
        </aside>
      </div>
      <ImpactTable items={items} currency={currency} />
    </div>
  );
}

function UsageCard({ detail, currency }: { detail: PromoDetail; currency?: string | null }) {
  const t = useT();
  const u = detail.usage;
  const stats = [
    [t("promos.usage.redemptions"), String(u.redemptions)],
    [t("promos.usage.customers"), String(u.customers)],
    [t("promos.usage.discount"), money(u.discount, currency)],
    [t("promos.usage.revenue"), money(u.revenue, currency)],
  ];
  return (
    <Card title={t("promos.usage.title")}>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.map(([label, value]) => (
          <div key={label} className="rounded-xl bg-slate-50 px-3 py-2.5">
            <dt className="text-xs text-slate-500">{label}</dt>
            <dd className="mt-0.5 text-lg font-semibold tabular-nums text-slate-900">{value}</dd>
          </div>
        ))}
      </dl>
      {u.redemptions === 0 && <p className="mt-3 text-xs text-slate-500">{t("promos.usage.none")}</p>}
    </Card>
  );
}

function TryIt({ detail, items, tenantId, currency }: { detail: PromoDetail; items: PromoItem[]; tenantId: string; currency?: string | null }) {
  const t = useT();
  const [bundle, setBundle] = useState(items[0]?.bundle_id ?? "");
  const [code, setCode] = useState(detail.mode === "code" ? detail.code ?? "" : detail.mode === "unique" ? detail.codes.find((c) => !c.used)?.code ?? "" : "");
  const [first, setFirst] = useState(false);
  const run = useMutation({
    mutationFn: () => call(api.POST("/api/v1/promotions/quote", { params: { query: { tenant_id: tenantId } }, body: { code: code || null, bundle_id: bundle, first_purchase: first } })),
  });
  const r = run.data;
  return (
    <Card>
      <div className="-mt-1 mb-3 flex items-center gap-2"><FlaskConical className="size-4 text-slate-500" /><h3 className="text-sm font-semibold text-slate-900">{t("promos.try.title")}</h3></div>
      <p className="mb-3 text-xs text-slate-500">{t("promos.try.hint")}</p>
      <div className="space-y-2.5">
        <select className={inputCls} value={bundle} aria-label={t("promos.try.bundle")} onChange={(e) => setBundle(e.target.value)}>
          {items.map((i) => <option key={i.bundle_id} value={i.bundle_id}>{`${i.catalogue_name} · ${sizeLabel(i, t("catalogues.unlimited"))} · ${t("catalogues.days", { count: i.validity_days })}`}</option>)}
        </select>
        {detail.mode !== "auto" && <input className={cx(inputCls, "font-mono uppercase")} value={code} placeholder={t("promos.field.code")} aria-label={t("promos.field.code")} onChange={(e) => setCode(e.target.value)} />}
        <Check label={t("promos.try.first")} checked={first} onChange={setFirst} />
        <Button variant="secondary" className="w-full" disabled={!bundle} busy={run.isPending} onClick={() => run.mutate()}>{t("promos.try.run")}</Button>
      </div>
      {run.error && <p className="mt-3 text-xs text-red-700">{run.error.message}</p>}
      {r && (
        r.ok && r.item ? (
          <div className="mt-3 rounded-xl bg-emerald-50 px-3 py-2.5 text-sm text-emerald-900 ring-1 ring-emerald-200">
            <p className="flex items-center gap-1.5 font-medium"><CircleCheck className="size-4" />{t("promos.try.ok", { name: r.promotion_name ?? "" })}</p>
            <p className="mt-1 tabular-nums"><s className="text-emerald-700/60">{money(r.item.price, currency)}</s> → <b>{money(r.item.final, currency)}</b>{r.item.extra_mb > 0 && ` · +${Math.round(r.item.extra_mb)} MB`}</p>
          </div>
        ) : (
          <div className="mt-3 flex items-start gap-1.5 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-900 ring-1 ring-amber-200">
            <CircleX className="mt-0.5 size-4 shrink-0" />{t(`promos.reason.${r.reason ?? "unknown_code"}`)}
          </div>
        )
      )}
    </Card>
  );
}

function CodesCard({ detail, onDetail }: { detail: PromoDetail; onDetail: (p: PromoDetail) => void }) {
  const t = useT();
  const [n, setN] = useState<number | null>(100);
  const add = useMutation({
    mutationFn: () => call(api.POST("/api/v1/promotions/{promotion_id}/codes", { params: { path: { promotion_id: detail.id } }, body: { count: n ?? 1 } })),
    onSuccess: onDetail,
  });
  const used = detail.codes_used;
  const pct = detail.codes_total ? (used / detail.codes_total) * 100 : 0;
  return (
    <Card>
      <div className="-mt-1 mb-2 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">{t("promos.codes.title")}</h3>
        <a href={`/api/v1/promotions/${detail.id}/codes.csv`} className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"><Download className="size-3.5" />{t("promos.codes.download")}</a>
      </div>
      <p className="text-xs text-slate-500">{t("promos.codes.used", { used, total: detail.codes_total })}</p>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-brand" style={{ width: `${pct}%` }} /></div>
      <ul className="mt-3 grid max-h-44 grid-cols-2 gap-1 overflow-y-auto">
        {detail.codes.map((c) => (
          <li key={c.code} className={cx("truncate rounded-md px-2 py-1 font-mono text-[11px]", c.used ? "bg-slate-50 text-slate-400 line-through" : "bg-slate-100 text-slate-700")}>{c.code}</li>
        ))}
      </ul>
      {detail.codes_total > detail.codes.length && <p className="mt-1 text-[11px] text-slate-400">{t("promos.codes.more", { count: detail.codes_total - detail.codes.length })}</p>}
      {detail.can_manage && detail.status !== "archived" && (
        <div className="mt-3 flex gap-2">
          <NumberInput label={t("promos.field.count")} value={n} min={1} step="1" onChange={setN} className="w-28" />
          <Button variant="secondary" className="flex-1" busy={add.isPending} disabled={!n} onClick={() => add.mutate()}><Plus className="size-4" />{t("promos.codes.add")}</Button>
        </div>
      )}
      {add.error && <p className="mt-2 text-xs text-red-700">{add.error.message}</p>}
    </Card>
  );
}
