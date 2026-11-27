import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, ImagePlus, Network, Store, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, cx } from "@/ui";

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

/** Up to two letters from the name: "Nova Mobile" -> "NM", "acme" -> "AC". */
export function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]+/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  const pick = words.length > 1 ? words[0]![0]! + words[1]![0]! : words[0]!.slice(0, 2);
  return pick.toUpperCase();
}

// Soft colour pairs for the initials, picked from the name so a partner keeps its colour.
const TONES = [
  "bg-sky-100 text-sky-700", "bg-violet-100 text-violet-700", "bg-emerald-100 text-emerald-700", "bg-amber-100 text-amber-800",
  "bg-rose-100 text-rose-700", "bg-indigo-100 text-indigo-700", "bg-teal-100 text-teal-700", "bg-orange-100 text-orange-700",
];
function toneOf(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TONES[h % TONES.length]!;
}

/** A partner's logo, or its initials on a coloured tile when it has none (or it fails to load). */
export function PartnerLogo({ name, url, className, tier }: { name: string; url?: string | null; className?: string; tier?: string }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [url]);
  const base = "grid size-8 shrink-0 place-items-center overflow-hidden rounded-lg";
  if (tier === "platform" && !url) return <TierIcon tier="platform" className={className} />;
  if (url && !broken) {
    return (
      <span className={cx(base, "bg-white ring-1 ring-slate-200", className)}>
        <img src={url} alt="" className="size-full object-contain p-0.5" onError={() => setBroken(true)} />
      </span>
    );
  }
  return (
    <span aria-hidden className={cx(base, "select-none text-[0.7rem] font-semibold tracking-wide", toneOf(name), className)}>
      {initials(name)}
    </span>
  );
}

const ACCEPT = "image/png,image/jpeg,image/webp";

/**
 * Logo picker for the partner form. For a partner that exists, the logo is saved straight away;
 * for a new one (no partner yet) the picked file is handed back to be uploaded after creation.
 */
export function PartnerLogoField({ p, name, pending, onPending }: {
  p?: Partner; name: string; pending?: File | null; onPending?: (f: File | null) => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!pending) { setPreview(null); return; }
    const u = URL.createObjectURL(pending);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [pending]);
  const done = (x: Partner) => { qc.setQueryData(partnerKeys.one(x.id), x); void qc.invalidateQueries({ queryKey: partnerKeys.list }); };
  const upload = useMutation({ mutationFn: (f: File) => uploadPartnerLogo(p!.id, f), onSuccess: done });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/partners/{tenant_id}/logo", { params: { path: { tenant_id: p!.id } } })),
    onSuccess: done,
  });
  const url = p ? p.logo_url : preview;
  const pick = (f: File) => { if (p) upload.mutate(f); else onPending?.(f); };
  const clear = () => { if (p) remove.mutate(); else onPending?.(null); };
  return (
    <div className="flex flex-wrap items-center gap-4">
      <PartnerLogo name={name || "?"} url={url} className="size-16 rounded-2xl text-lg" />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-slate-800">{t("partners.logo.label")}</div>
        <p className="text-xs text-slate-500">{t("partners.logo.hint")}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <input ref={input} type="file" accept={ACCEPT} className="hidden" aria-label={t("partners.logo.label")}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) pick(f); e.target.value = ""; }} />
          <Button type="button" variant="secondary" className="!px-3 !py-1.5" busy={upload.isPending} onClick={() => input.current?.click()}>
            <ImagePlus className="size-4" />{url ? t("partners.logo.change") : t("partners.logo.upload")}
          </Button>
          {url && (
            <Button type="button" variant="secondary" className="!px-3 !py-1.5" busy={remove.isPending} onClick={clear}>
              <Trash2 className="size-4" />{t("partners.logo.remove")}
            </Button>
          )}
        </div>
        {(upload.error ?? remove.error) && <div className="mt-2"><Alert>{(upload.error ?? remove.error)!.message}</Alert></div>}
      </div>
    </div>
  );
}

export function uploadPartnerLogo(id: string, f: File): Promise<Partner> {
  const body = new FormData();
  body.append("file", f);
  return call(api.POST("/api/v1/partners/{tenant_id}/logo", {
    params: { path: { tenant_id: id } }, body: body as never, bodySerializer: (b) => b as unknown as FormData,
  }));
}
