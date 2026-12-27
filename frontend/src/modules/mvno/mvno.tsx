import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, CheckCircle2, Infinity as InfinityIcon, MessageSquare, Phone, Rocket, ShieldAlert, Wifi } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useMe } from "@/app/queries";
import { partnerArea, usePartnerScope } from "@/modules/network/scope";
import { getLanguage, useT } from "@/i18n";
import { Alert, Button, Check, Field, Modal, cx } from "@/ui";

export type Package = Schemas["MvnoPackageOut"];
export type OfferPackage = Schemas["MvnoOfferPackage"];
export type Subscription = Schemas["MvnoSubscriptionOut"];
export type SubscriptionRow = Schemas["MvnoSubscriptionRow"];
export type PortRow = Schemas["MvnoPortOut"];
export type PlansOut = Schemas["MvnoPlansOut"];
export type RateCard = Schemas["MvnoCardOut"];
export type Margin = "percent" | "amount" | "price";
type T = ReturnType<typeof useT>;

export const TERMS = [1, 3, 6, 12] as const;
export type Term = (typeof TERMS)[number];
export const MARGINS: Margin[] = ["percent", "amount", "price"];
export const ROAMING = ["data_mb", "call_out", "call_in", "sms"] as const;

export const mvnoKeys = {
  all: ["mvno"] as const,
  overview: (tenant: string) => ["mvno", "overview", tenant] as const,
  packages: ["mvno", "packages"] as const,
  roaming: (supplier: string) => ["mvno", "roaming", supplier] as const,
  cards: ["mvno", "cards"] as const,
  card: (tenant: string) => ["mvno", "card", tenant] as const,
  plans: (tenant: string) => ["mvno", "plans", tenant] as const,
  rules: (tenant: string) => ["mvno", "rules", tenant] as const,
  customer: (id: string) => ["mvno", "customer", id] as const,
  subscriber: (id: string) => ["mvno", "subscriber", id] as const,
};

export function useMvnoChanged() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: mvnoKeys.all });
    // Rate cards > Partners shows the MVNO cards too.
    void qc.invalidateQueries({ queryKey: ["partner-rates", "overview"] });
  };
}

export const useOverview = (tenant = "", enabled = true) => useQuery({
  enabled,
  queryKey: mvnoKeys.overview(tenant),
  queryFn: () => call(api.GET("/api/v1/mvno/overview", { params: { query: { tenant_id: tenant || undefined } } })),
});

/** Where an account's MVNO pages are: inside the partner for an account below the caller's, the
 *  MVNO menu for its own (or when the caller has no access to the partner pages). */
export function useMvnoLinks() {
  const me = useMe().data;
  const scope = usePartnerScope();
  const inside = (id: string) => id !== me?.tenant_id && !!me?.permissions.includes("tenants.view");
  return {
    inside,
    card: (id: string) => (inside(id) ? partnerArea(id, "mvnoCard") : `/mvno/rate-cards/${id}`),
    plans: (id: string) => (inside(id) ? partnerArea(id, "mvnoPlans") : id === me?.tenant_id ? "/mvno/plans" : `/mvno/plans?tenant=${id}`),
    subscribers: scope ? partnerArea(scope.tenantId, "mvnoSubs") : "/mvno/subscribers",
    subscriber: (id: string) => (scope ? `${scope.base}/subscribers/${id}` : `/mvno/subscribers/${id}`),
  };
}

export const useRateCard = (tenant: string, enabled = true) => useQuery({
  enabled,
  queryKey: mvnoKeys.card(tenant),
  queryFn: () => call(api.GET("/api/v1/mvno/rate-cards/{tenant_id}", { params: { path: { tenant_id: tenant } } })),
});

export const usePlans = (tenant: string) => useQuery({
  queryKey: mvnoKeys.plans(tenant),
  queryFn: () => call(api.GET("/api/v1/mvno/plans", { params: { query: { tenant_id: tenant || undefined } } })),
});

export function money(v: number | string | null | undefined, currency: string | null | undefined, digits = 2) {
  if (v == null || v === "") return "—";
  const n = Number(v);
  try {
    return new Intl.NumberFormat(getLanguage(), { style: "currency", currency: currency || "USD", minimumFractionDigits: 2, maximumFractionDigits: digits }).format(n);
  } catch {
    return `${n.toFixed(2)} ${currency ?? ""}`.trim();
  }
}

export const day = (s: string | null | undefined) => (s ? new Date(s).toLocaleDateString(getLanguage(), { day: "numeric", month: "short", year: "numeric" }) : "—");
/** Only what makes a positive number. */
export const decimals = (s: string) => s.replace(",", ".").replace(/[^\d.]/g, "");

/** The price a margin gives on a cost (null while it can't be worked out). */
export function priceWith(cost: number | string | null | undefined, type: Margin, value: string): number | null {
  if (cost == null || value.trim() === "" || Number.isNaN(Number(value))) return null;
  const c = Number(cost);
  const v = Number(value);
  const p = type === "percent" ? c * (1 + v / 100) : type === "amount" ? c + v : v;
  return Math.round((p + Number.EPSILON) * 100) / 100;
}

export const termLabel = (t: T, n: number) => t(n === 12 ? "mvno.term.year" : "mvno.term.months", { count: n });

export type Facts = {
  data_mb?: number | null; data_unlimited: boolean; voice_minutes?: number | null; voice_unlimited: boolean;
  sms_count?: number | null; sms_unlimited: boolean;
};

export function dataLabel(t: T, mb: number | null | undefined, unlimited: boolean) {
  if (unlimited) return t("mvno.unlimited");
  if (!mb) return "—";
  return mb >= 1024 ? `${+(mb / 1024).toFixed(2)} GB` : `${mb} MB`;
}

/** What a plan gives each month: data, minutes and SMS as three small figures. */
export function Allowance({ x, className }: { x: Facts; className?: string }) {
  const t = useT();
  const items: [typeof Wifi, string, string, boolean][] = [
    [Wifi, dataLabel(t, x.data_mb, x.data_unlimited), t("mvno.data"), x.data_unlimited],
    [Phone, x.voice_unlimited ? t("mvno.unlimited") : x.voice_minutes ? t("mvno.min", { count: x.voice_minutes }) : "—", t("mvno.voice"), x.voice_unlimited],
    [MessageSquare, x.sms_unlimited ? t("mvno.unlimited") : x.sms_count ? String(x.sms_count) : "—", t("mvno.sms"), x.sms_unlimited],
  ];
  return (
    <div className={cx("grid grid-cols-3 gap-2", className)}>
      {items.map(([Icon, value, label, inf]) => (
        <div key={label} className="min-w-0 rounded-xl bg-slate-50 px-2.5 py-2 ring-1 ring-slate-200/60">
          <p className="flex items-center gap-1 text-[11px] text-slate-500"><Icon className="size-3 shrink-0" />{label}</p>
          <p className="mt-0.5 flex items-center gap-1 truncate text-sm font-semibold text-slate-900" title={value}>
            {inf && <InfinityIcon className="size-4 shrink-0 text-brand" />}<span className="truncate">{value}</span>
          </p>
        </div>
      ))}
    </div>
  );
}

export function statusTone(s: string): "slate" | "green" | "red" | "amber" | "blue" {
  switch (s) {
    case "active": case "live": case "paid": case "completed": case "available": return "green";
    case "shipping": case "assigned": case "submitted": case "scheduled": return "blue";
    case "awaiting_sim": case "pending_kyc": case "past_due": case "requested": case "open": case "draft": return "amber";
    case "suspended": case "rejected": return "red";
    default: return "slate";
  }
}

export function PortKind({ kind }: { kind: string }) {
  const t = useT();
  return <span className="inline-flex items-center gap-1 whitespace-nowrap"><ArrowLeftRight className="size-3.5 text-slate-400" />{t(`mvno.port.${kind}`)}</span>;
}

/** Segmented buttons for a small set of choices. */
export function Segments<V extends string>({ value, options, onChange, disabled, label }: {
  value: V; options: { value: V; label: ReactNode }[]; onChange: (v: V) => void; disabled?: boolean; label?: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1 text-sm">
      {options.map((o) => (
        <button key={o.value} type="button" disabled={disabled} aria-pressed={value === o.value} onClick={() => onChange(o.value)}
          className={cx("rounded-lg px-3 py-1.5 font-medium", value === o.value ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** How a price is set on a cost: a percentage, an amount on top, or the price itself. */
export function MarginInput({ type, value, currency, onType, onValue, disabled, label }: {
  type: Margin; value: string; currency: string | null | undefined; onType: (t: Margin) => void; onValue: (v: string) => void; disabled?: boolean; label: string;
}) {
  const t = useT();
  return (
    <div className="flex items-stretch overflow-hidden rounded-lg border border-slate-300 bg-white focus-within:border-brand focus-within:ring-4 focus-within:ring-brand/15">
      <input aria-label={label} inputMode="decimal" value={value} disabled={disabled} onChange={(e) => onValue(decimals(e.target.value))}
        className="w-20 min-w-0 flex-1 bg-transparent px-2.5 py-1.5 text-sm tabular-nums outline-none disabled:opacity-60" />
      <select aria-label={t("mvno.margin.how")} value={type} disabled={disabled} onChange={(e) => onType(e.target.value as Margin)}
        className="border-l border-slate-200 bg-slate-50 px-1.5 text-xs font-medium text-slate-600 outline-none">
        {MARGINS.map((m) => <option key={m} value={m}>{m === "percent" ? "%" : t(`mvno.margin.${m}`, { currency: currency ?? "" })}</option>)}
      </select>
    </div>
  );
}

/** The firm confirmation before a change customers or partners feel at once: what changes, the
 *  name typed in, and a tick that the person is authorised. */
export function FirmConfirm({ title, intro, lines, name, go, busy, error, danger, onConfirm, onClose }: {
  title: string; intro: string; lines?: string[]; name: string; go: string; busy: boolean; error?: string | null; danger?: boolean;
  onConfirm: () => void; onClose: () => void;
}) {
  const t = useT();
  const [typed, setTyped] = useState("");
  const [agree, setAgree] = useState(false);
  const nameOk = typed.trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase();
  const submit = (e: FormEvent) => { e.preventDefault(); if (nameOk && agree && !busy) onConfirm(); };
  return (
    <Modal title={title} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={submit}>
        <div className="flex gap-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-amber-600" /><p>{intro}</p>
        </div>
        {!!lines?.length && (
          <ul className="max-h-60 space-y-1 overflow-y-auto rounded-xl border border-slate-200 p-4 text-sm text-slate-700">
            {lines.map((l, i) => <li key={i} className="flex gap-2"><span className="text-slate-400">•</span><span>{l}</span></li>)}
          </ul>
        )}
        <div className="rounded-xl border border-slate-200 p-4">
          <Field label={t("mvno.confirm.type", { name })} name="confirm_name" autoComplete="off" spellCheck={false} value={typed} placeholder={name}
            onChange={(e) => setTyped(e.target.value)} trailing={nameOk ? <CheckCircle2 className="size-4 text-emerald-600" /> : undefined} />
          <div className="mt-3"><Check label={t("mvno.confirm.agree")} checked={agree} onChange={setAgree} /></div>
        </div>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" variant={danger ? "danger" : "primary"} busy={busy} disabled={!nameOk || !agree}>{!danger && <Rocket className="size-4" />}{go}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Costs that moved since prices were set, with one button to move the prices along. */
export function DriftNote({ rows, currency, canEdit, busy, onRefresh }: {
  rows: Schemas["MvnoDrift"][]; currency: string | null; canEdit: boolean; busy?: boolean; onRefresh: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!rows.length) return null;
  return (
    <div className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
      <div className="flex flex-wrap items-center gap-3">
        <ShieldAlert className="size-5 shrink-0 text-amber-600" />
        <p className="min-w-0 flex-1 font-medium">{t("mvno.drift.title", { count: rows.length })}</p>
        <button type="button" onClick={() => setOpen(!open)} className="font-medium underline-offset-2 hover:underline">{t(open ? "mvno.hideDetails" : "mvno.showDetails")}</button>
        {canEdit && <Button variant="secondary" busy={busy} onClick={onRefresh}>{t("mvno.drift.refresh")}</Button>}
      </div>
      {open && (
        <ul className="mt-2 space-y-1">
          {rows.map((d) => (
            <li key={`${d.package_id}-${d.name}-${d.term}`}>
              {t(d.now == null ? "mvno.drift.gone" : "mvno.drift.line", { name: d.name, term: termLabel(t, d.term), was: money(d.was, currency), now: money(d.now, currency), price: money(d.price, currency) })}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The heading of an MVNO area inside a partner's page. */
export function PanelHead({ title, hint, actions }: { title: string; hint?: string; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0"><h2 className="text-lg font-semibold text-slate-900">{title}</h2>{hint && <p className="text-sm text-slate-500">{hint}</p>}</div>
      {actions}
    </div>
  );
}
