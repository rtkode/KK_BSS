import { useQuery } from "@tanstack/react-query";
import { Eye, EyeOff } from "lucide-react";
import { useState, type ReactNode } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Badge, cx } from "@/ui";

export type Supplier = Schemas["SupplierDetail"];
export type SupplierSummary = Schemas["SupplierSummary"];

export const supplierKeys = {
  all: ["suppliers"] as const,
  list: ["suppliers", "list"] as const,
  one: (id: string) => ["suppliers", "one", id] as const,
  legacy: ["suppliers", "legacy"] as const,
};

/** What a supplier's SIMs are sold for. A supplier can have more than one; stock, rate cards
 *  and catalogues each carry one. Everything from before types existed is travel. */
export const SUPPLY_TYPES = ["travel", "local", "iot"] as const;
export type SupplyType = (typeof SUPPLY_TYPES)[number];

/** Which type something of this supplier is for. Shown only when the supplier has more than
 *  one type: with one, that type is used and nothing is asked. */
export function SupplyTypePicker({ types, value, onChange, disabled, label }: {
  types: readonly string[] | null | undefined; value: string; onChange: (v: string) => void; disabled?: boolean; label?: string;
}) {
  const t = useT();
  if (!types || types.length < 2) return null;
  return (
    <div className="space-y-1.5" data-tour="supply-type">
      <div className="text-sm font-medium text-slate-700">{label ?? t("supply.label")} <span className="text-rose-500">*</span></div>
      <div role="radiogroup" className="flex flex-wrap gap-1.5">
        {types.map((o) => {
          const on = value === o;
          return (
            <button key={o} type="button" role="radio" aria-checked={on} disabled={disabled} onClick={() => onChange(o)}
              className={cx("rounded-lg px-3 py-1.5 text-sm font-medium ring-1 transition disabled:cursor-not-allowed disabled:opacity-60",
                on ? "bg-brand text-white ring-brand" : "bg-white text-slate-700 ring-slate-200 hover:ring-slate-300")}>
              {t(`supply.long.${o}`)}
            </button>
          );
        })}
      </div>
      {!value && <p className="text-xs text-amber-700">{t("supply.hint")}</p>}
    </div>
  );
}

/** A small label for a type; nothing for travel when the supplier has only travel. */
export function SupplyBadge({ type, show = true }: { type: string | null | undefined; show?: boolean }) {
  const t = useT();
  if (!type || !show) return null;
  const tone = type === "local" ? "bg-violet-50 text-violet-700 ring-violet-200" : type === "iot" ? "bg-teal-50 text-teal-700 ring-teal-200" : "bg-sky-50 text-sky-700 ring-sky-200";
  return <span className={cx("inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ring-1", tone)}>{t(`supply.types.${type}`)}</span>;
}

/** The type that stands for a supplier where none is picked: travel when it has it, else its first. */
export function mainSupply(types: readonly string[] | null | undefined): string {
  return types?.includes("travel") || !types?.length ? "travel" : (types[0] ?? "travel");
}

/** Tabs for a supplier's types (travel, local, ...): nothing when it has only one. */
export function SupplyTabs({ types, value, onChange }: { types: readonly string[] | null | undefined; value: string; onChange: (v: string) => void }) {
  const t = useT();
  if (!types || types.length < 2) return null;
  return (
    <div role="tablist" aria-label={t("supply.label")} className="mb-4 inline-flex gap-1 rounded-xl bg-slate-100 p-1" data-tour="supply-tabs">
      {types.map((o) => (
        <button key={o} type="button" role="tab" aria-selected={value === o} onClick={() => onChange(o)}
          className={cx("rounded-lg px-3 py-1.5 text-sm font-medium transition", value === o ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900")}>
          {t(`supply.long.${o}`)}
        </button>
      ))}
    </div>
  );
}

/** " · Local (MVNO)" after a title, for a supplier of several types; nothing otherwise. */
export function useSupplyLabel() {
  const t = useT();
  return (types: readonly string[] | null | undefined, type: string | null | undefined) =>
    types && types.length > 1 && type ? ` · ${t(`supply.types.${type}`)}` : "";
}

/** The type a form starts on: the supplier's only type, else nothing (the user picks). */
export function firstSupply(types: readonly string[] | null | undefined): string {
  return types?.length === 1 ? (types[0] ?? "") : "";
}

export const KINDS = ["mno", "mvno", "mvne", "aggregator", "hub", "other"] as const;
export const SERVICES = ["data", "voice", "sms"] as const;
/** The plans a supplier offers: data only, full service (data, voice and SMS), or both. */
export const PLAN_TYPES = ["data", "full"] as const;
export type PlanType = (typeof PLAN_TYPES)[number];
/** SIM service type codes in stock: D data only, F full service. */
export const SIM_SERVICE: Record<PlanType, "D" | "F"> = { data: "D", full: "F" };
export const SIM_TYPES = ["esim", "psim"] as const;
export const TECHNOLOGIES = ["2g", "3g", "4g", "5g", "lte_m", "nb_iot"] as const;
export const CONTACT_ROLES = ["commercial", "technical", "support", "billing", "escalation", "other"] as const;
export const BILLING = ["prepaid", "postpaid", "wallet"] as const;
export const PURPOSES = ["provisioning", "usage", "billing", "esim", "other"] as const;
export const ENVIRONMENTS = ["production", "test"] as const;
export const PROTOCOLS = ["rest", "soap", "graphql", "sftp", "other"] as const;
export const AUTH_TYPES = ["api_key", "token", "oauth2", "basic", "bearer", "hmac", "mtls", "ssh_key", "none"] as const;
export const PORTAL_PURPOSES = ["management", "billing", "support", "reporting", "other"] as const;

/** The setup steps, in order. Numbers match the server's setup_step. */
export const STEPS = ["company", "contacts", "services", "coverage", "api", "portals", "review"] as const;
export type StepKey = (typeof STEPS)[number];

export function useSuppliers() {
  return useQuery({ queryKey: supplierKeys.list, queryFn: () => call(api.GET("/api/v1/suppliers")) });
}

export function useSupplier(id: string | undefined) {
  return useQuery({
    queryKey: supplierKeys.one(id ?? ""),
    enabled: !!id,
    queryFn: () => call(api.GET("/api/v1/suppliers/{supplier_id}", { params: { path: { supplier_id: id! } } })),
  });
}

/** Suppliers belong to the platform; partners never see them. */
export function useSupplierRights() {
  const me = useMe().data;
  const platform = !!me && me.tenant_type === "platform";
  return {
    manage: platform && !!me?.permissions.includes("suppliers.manage"),
    secrets: platform && !!me?.permissions.includes("suppliers.secrets"),
  };
}

export function StatusBadge({ status }: { status: string }) {
  const t = useT();
  const tone = ({ active: "green", draft: "amber", suspended: "red", inactive: "slate" } as const)[status as "active"] ?? "slate";
  return <Badge tone={tone}>{t(`suppliers.status.${status}`)}</Badge>;
}

/** "Data only", "Full service" or both, with the parts of full service when it isn't all three. */
export function useServiceLabel() {
  const t = useT();
  return (services: string[], plans: string[] = []) => {
    if (!services.length) return "—";
    const full = plans.length ? plans.includes("full") : services.some((s) => s !== "data");
    const data = plans.length ? plans.includes("data") : !full;
    const fullLabel = services.length === 3 ? t("suppliers.services.full")
      : `${t("suppliers.services.full")} (${services.map((s) => t(`suppliers.service.${s}`)).join(" + ")})`;
    if (full && data) return t("suppliers.services.both", { full: fullLabel });
    return full ? fullLabel : t("suppliers.services.dataOnly");
  };
}

/** Toggle chips for a small set of options. */
export function Chips<T extends string>({ options, value, onChange, label, disabled, locked = [] }: {
  options: readonly T[]; value: string[]; onChange: (v: T[]) => void; label: (o: T) => string; disabled?: boolean; locked?: readonly string[];
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = value.includes(o);
        const isLocked = locked.includes(o);
        return (
          <button key={o} type="button" aria-pressed={on} disabled={disabled || isLocked}
            onClick={() => onChange((on ? value.filter((x) => x !== o) : [...value, o]).filter((x): x is T => options.includes(x as T)))}
            className={cx("rounded-full px-3 py-1 text-xs font-medium ring-1 transition disabled:cursor-not-allowed",
              on ? "bg-brand/10 text-brand-ink ring-brand/40" : "bg-white text-slate-600 ring-slate-200 hover:ring-slate-300",
              isLocked && "opacity-80")}>
            {label(o)}
          </button>
        );
      })}
    </div>
  );
}

/** A secret that is saved: masked, with Show for those allowed (each Show is audited). */
export function MaskedSecret({ set, hint, onReveal }: { set: boolean; hint: string | null | undefined; onReveal?: () => Promise<string> }) {
  const t = useT();
  const [shown, setShown] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!set) return <span className="text-slate-400">{t("suppliers.secret.notSet")}</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700">{shown ?? `••••••••${hint ?? ""}`}</code>
      {onReveal && (
        <button type="button" className="inline-flex items-center gap-1 text-xs font-medium text-brand-ink hover:underline" disabled={busy}
          onClick={async () => {
            if (shown) return setShown(null);
            setBusy(true);
            setError(null);
            try {
              setShown(await onReveal());
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}>
          {shown ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          {shown ? t("suppliers.secret.hide") : t("suppliers.secret.show")}
        </button>
      )}
      {error && <span className="text-xs text-red-700">{error}</span>}
    </span>
  );
}

export function revealer(supplierId: string, kind: "connection" | "callback" | "portal" | "private_key", itemId: string) {
  return async () =>
    (await call(api.POST("/api/v1/suppliers/{supplier_id}/reveal", { params: { path: { supplier_id: supplierId } }, body: { kind, item_id: itemId } }))).value;
}

/** Label / value rows used on the summary. */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      {rows.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{k}</dt>
          <dd className="mt-0.5 break-words text-slate-900">{v === null || v === undefined || v === "" ? "—" : v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** "Vodafone 26202, O2" <-> [{name: "Vodafone", mccmnc: "26202"}, {name: "O2"}] */
export const networksToText = (n: { name: string; mccmnc?: string | null }[]) => n.map((x) => (x.mccmnc ? `${x.name} ${x.mccmnc}` : x.name)).join(", ");
export const textToNetworks = (s: string) =>
  s.split(",").map((x) => x.trim()).filter(Boolean).map((x) => {
    const m = x.match(/^(.*?)\s*\(?(\d{5,6})\)?$/);
    return m && m[1] ? { name: m[1].trim(), mccmnc: m[2]! } : { name: x, mccmnc: null };
  });

export const splitList = (s: string) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
