import { useQuery } from "@tanstack/react-query";
import { Building2, Network, Store } from "lucide-react";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { cx } from "@/ui";

export type PartnerRow = Schemas["PartnerRow"];
export type Partner = Schemas["PartnerDetail"];
export type Level = "off" | "view" | "full";

export const partnerKeys = {
  all: ["partners"] as const,
  list: ["partners", "list"] as const,
  options: ["partners", "options"] as const,
  one: (id: string) => ["partners", "one", id] as const,
};

export const STEPS = ["basics", "market", "company", "commercial", "contacts", "access", "suppliers", "rates", "review"] as const;
export type StepKey = (typeof STEPS)[number];
export const SEGMENTS = ["mvno", "mvne", "wholesale", "distributor", "retail", "travel", "enterprise", "affiliate"] as const;
export const BILLING = ["prepaid", "postpaid", "wallet"] as const;
export const CONTACT_ROLES = ["commercial", "billing", "technical", "support", "escalation"] as const;
export const LEVELS: Level[] = ["off", "view", "full"];

export function usePartners() {
  return useQuery({ queryKey: partnerKeys.list, queryFn: () => call(api.GET("/api/v1/partners")) });
}

export function usePartner(id: string | undefined) {
  return useQuery({
    queryKey: partnerKeys.one(id ?? ""),
    enabled: !!id,
    queryFn: () => call(api.GET("/api/v1/partners/{tenant_id}", { params: { path: { tenant_id: id! } } })),
  });
}

export function usePartnerOptions() {
  return useQuery({ queryKey: partnerKeys.options, queryFn: () => call(api.GET("/api/v1/partners/options")), staleTime: 60_000 });
}

/** Where an account sits: partner (top level), sub-partner (under a partner) or reseller. */
export function tierOf(type: string, parentType: string | null | undefined): "platform" | "partner" | "sub_partner" | "reseller" {
  if (type === "platform") return "platform";
  if (type === "reseller") return "reseller";
  return parentType === "partner" ? "sub_partner" : "partner";
}

export function TierIcon({ tier, className }: { tier: string; className?: string }) {
  const Icon = tier === "reseller" ? Store : tier === "platform" ? Network : Building2;
  const tone = tier === "reseller" ? "bg-violet-50 text-violet-600" : tier === "sub_partner" ? "bg-sky-50 text-sky-600"
    : tier === "platform" ? "bg-slate-900 text-white" : "bg-brand/10 text-brand";
  return <span className={cx("grid size-8 shrink-0 place-items-center rounded-lg", tone, className)}><Icon className="size-4" /></span>;
}

const STATUS_TONE: Record<string, string> = {
  active: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  onboarding: "bg-amber-50 text-amber-800 ring-amber-200",
  suspended: "bg-red-50 text-red-700 ring-red-200",
};

export function PartnerStatus({ status }: { status: string }) {
  const t = useT();
  return (
    <span className={cx("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1", STATUS_TONE[status] ?? "bg-slate-50 text-slate-600 ring-slate-200")}>
      <span className={cx("size-1.5 rounded-full", status === "active" ? "bg-emerald-500" : status === "onboarding" ? "bg-amber-500" : "bg-red-500")} />
      {t(`partners.status.${status}`)}
    </span>
  );
}

export function LevelPicker({ value, ceiling, onChange, disabled, locked }: { value: Level; ceiling: Level; onChange: (l: Level) => void; disabled?: boolean; locked?: Level[] }) {
  const t = useT();
  const rank = { off: 0, view: 1, full: 2 } as const;
  return (
    <div role="radiogroup" className="inline-flex rounded-lg bg-slate-100 p-0.5">
      {LEVELS.map((l) => {
        const blocked = disabled || rank[l] > rank[ceiling] || locked?.includes(l);
        return (
          <button key={l} type="button" role="radio" aria-checked={value === l} disabled={blocked} onClick={() => onChange(l)}
            className={cx("rounded-md px-2.5 py-1 text-xs font-medium transition",
              value === l ? (l === "off" ? "bg-white text-slate-700 shadow-sm" : l === "view" ? "bg-white text-sky-700 shadow-sm" : "bg-white text-emerald-700 shadow-sm")
                : "text-slate-500 hover:text-slate-800", blocked && value !== l && "cursor-not-allowed opacity-40")}>
            {t(`partners.level.${l}`)}
          </button>
        );
      })}
    </div>
  );
}

export const v = (x: string | number | null | undefined) => (x == null ? "" : String(x));
export const nul = (s: string) => (s.trim() === "" ? null : s.trim());
