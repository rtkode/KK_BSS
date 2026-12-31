import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { CardSim, Layers } from "lucide-react";
import { api, call, type Schemas } from "@/api/client";
import { useMe } from "@/app/queries";
import { getLanguage, useT } from "@/i18n";
import { cx } from "@/ui";

export type Sim = Schemas["SimOut"];
export type SimDetail = Schemas["SimDetail"];
export type SimPage = Schemas["SimPage"];
export type Batch = Schemas["BatchOut"];
export type ImportCheck = Schemas["ImportCheck"];
export type StockSummary = Schemas["StockSummary"];
export type StockRow = Schemas["StockRow"];
export type Options = Schemas["InventoryOptions"];

export const STATUSES = ["available", "reserved", "assigned", "active", "suspended", "faulty", "terminated"] as const;
export type SimStatus = (typeof STATUSES)[number];
export const FORMS = ["esim", "psim"] as const;
export type Form = (typeof FORMS)[number];
export const SERVICES = ["F", "D"] as const;

export const invKeys = {
  all: ["inventory"] as const,
  options: ["inventory", "options"] as const,
  summary: ["inventory", "summary"] as const,
  sims: (f: SimFilters, page: number, sort: string) => ["inventory", "sims", f, page, sort] as const,
  sim: (id: string) => ["inventory", "sim", id] as const,
  imports: (supplierId?: string) => ["inventory", "imports", supplierId ?? ""] as const,
};

export type SimFilters = {
  q?: string; supplier_id?: string; status?: SimStatus[]; form_factor?: Form; service_type?: "F" | "D";
  batch_id?: string; tenant_id?: string; expiring?: boolean; lot?: string; partner_id?: string;
  /** "s2p": SIMs of SIM service providers; "direct": suppliers' own SIMs. */
  source?: "s2p" | "direct";
  /** travel, local or iot. */
  supply_type?: string;
  /** Given to a brand as a promotion (Promo eSIMs). */
  promo?: boolean;
};

export function useInventoryRights() {
  const me = useMe().data;
  const platform = !!me && me.tenant_type === "platform";
  return {
    /** A partner or reseller: sees only the SIMs allocated to it, read-only. */
    partner: !!me && !platform,
    manage: platform && !!me?.permissions.includes("inventory.manage"),
    secrets: platform && !!me?.permissions.includes("inventory.secrets"),
    /** Can take stock back from accounts below (the platform: inventory.manage; others: tenants.manage). */
    withdraw: platform ? !!me?.permissions.includes("inventory.manage") : !!me?.permissions.includes("tenants.manage"),
    /** Sees the Withdraw stock tab: can withdraw, or a partner (stock may be withdrawn from it). */
    withdrawals: !!me && (!platform || !!me.permissions.includes("inventory.manage")),
  };
}

export function useOptions() {
  return useQuery({ queryKey: invKeys.options, queryFn: () => call(api.GET("/api/v1/inventory/options")), staleTime: 60_000 });
}

export function useSummary() {
  return useQuery({ queryKey: invKeys.summary, queryFn: () => call(api.GET("/api/v1/inventory/summary")) });
}

/** Filters as query parameters (blank ones left out). */
export function filterQuery(f: SimFilters) {
  const q: Record<string, string | string[] | boolean> = {};
  for (const [k, v] of Object.entries(f)) {
    if (v === undefined || v === "" || v === false || (Array.isArray(v) && !v.length)) continue;
    q[k] = v as string | string[] | boolean;
  }
  return q;
}

export function useSims(f: SimFilters, page: number, size: number, sort: string) {
  return useQuery({
    queryKey: invKeys.sims(f, page, sort),
    placeholderData: (prev) => prev,
    queryFn: () => call(api.GET("/api/v1/inventory/sims", { params: { query: { ...filterQuery(f), page, size, sort } as never } })),
  });
}

export function useSim(id: string | undefined) {
  return useQuery({
    queryKey: invKeys.sim(id ?? ""),
    enabled: !!id,
    queryFn: () => call(api.GET("/api/v1/inventory/sims/{sim_id}", { params: { path: { sim_id: id! } } })),
  });
}

export function useImports(supplierId?: string) {
  return useQuery({
    queryKey: invKeys.imports(supplierId),
    queryFn: () => call(api.GET("/api/v1/inventory/imports", { params: { query: supplierId ? { supplier_id: supplierId } : {} } })),
  });
}

export const exportUrl = (f: SimFilters, secrets = false) => (format: "csv" | "xlsx") => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(filterQuery(f))) (Array.isArray(v) ? v : [v]).forEach((x) => p.append(k, String(x)));
  p.set("format", format);
  if (secrets) p.set("include_secrets", "true");
  return `/api/v1/inventory/sims/export?${p}`;
};
export const templateUrl = (supplierId: string | undefined, form: Form) => (format: "csv" | "xlsx") =>
  `/api/v1/inventory/template?format=${format}&form_factor=${form}${supplierId ? `&supplier_id=${supplierId}` : ""}`;

const STATUS_STYLE: Record<string, { dot: string; chip: string; bar: string }> = {
  available: { dot: "bg-emerald-500", chip: "bg-emerald-50 text-emerald-800 ring-emerald-600/20", bar: "#10b981" },
  reserved: { dot: "bg-sky-500", chip: "bg-sky-50 text-sky-800 ring-sky-600/20", bar: "#0ea5e9" },
  assigned: { dot: "bg-indigo-500", chip: "bg-indigo-50 text-indigo-800 ring-indigo-600/20", bar: "#6366f1" },
  active: { dot: "bg-violet-500", chip: "bg-violet-50 text-violet-800 ring-violet-600/20", bar: "#8b5cf6" },
  suspended: { dot: "bg-amber-500", chip: "bg-amber-50 text-amber-800 ring-amber-600/20", bar: "#f59e0b" },
  faulty: { dot: "bg-rose-500", chip: "bg-rose-50 text-rose-800 ring-rose-600/20", bar: "#f43f5e" },
  terminated: { dot: "bg-slate-400", chip: "bg-slate-100 text-slate-600 ring-slate-500/20", bar: "#94a3b8" },
};
export const statusColor = (s: string) => STATUS_STYLE[s]?.bar ?? "#94a3b8";

export function SimStatusBadge({ status }: { status: string }) {
  const t = useT();
  const s = STATUS_STYLE[status] ?? STATUS_STYLE.terminated!;
  return (
    <span className={cx("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset", s.chip)}>
      <span className={cx("h-1.5 w-1.5 rounded-full", s.dot)} />{t(`inventory.status.${status}`)}
    </span>
  );
}

export function FormChip({ form }: { form: string }) {
  const t = useT();
  return (
    <span className={cx("inline-flex rounded-md px-1.5 py-0.5 text-[0.7rem] font-semibold ring-1 ring-inset",
      form === "esim" ? "bg-cyan-50 text-cyan-800 ring-cyan-600/20" : "bg-orange-50 text-orange-800 ring-orange-600/20")}>
      {t(`inventory.form.${form}`)}
    </span>
  );
}

/** The SIM service types a supplier's stock may hold, from the plans it offers (D data only,
 *  F full service). A supplier whose plans aren't set up yet takes either. */
export function offeredServices(s?: { plan_types?: string[] } | null): ("D" | "F")[] {
  const plans = s?.plan_types ?? [];
  if (!plans.length) return ["D", "F"];
  return (["D", "F"] as const).filter((c) => plans.includes(c === "D" ? "data" : "full"));
}

export function useServiceName() {
  const t = useT();
  return (s: string) => (s === "F" || s === "D" ? t(`inventory.service.${s}`) : s);
}

/** An ICCID in groups of four, so it can be read aloud and compared. */
/** Marks a SIM of a SIM service provider (several ICCIDs, one per supplier). */
export function S2PMark({ name }: { name?: string | null }) {
  const t = useT();
  const label = t("inventory.s2p.mark", { name: name ?? "" });
  return (
    <span title={label} aria-label={label} className="inline-flex size-4 shrink-0 items-center justify-center rounded bg-violet-100 text-violet-700">
      <Layers className="h-3 w-3" />
    </span>
  );
}

/**
 * An S2P SIM's other ICCIDs as "+N"; hovering (or focusing) it lists every ICCID with its
 * supplier and IMSIs.
 */
export function MoreIccids({ iccids }: { iccids: { slot: number; supplier_name: string; iccid: string; imsis?: string[] }[] }) {
  const t = useT();
  // Fixed position, so the list isn't cut off by the scrolling table around it.
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  if (iccids.length < 2) return null;
  const show = (e: { currentTarget: HTMLElement }) => {
    const r = e.currentTarget.getBoundingClientRect();
    setAt({ x: r.left, y: r.bottom + 6 });
  };
  const label = t("inventory.s2p.more", { count: iccids.length });
  return (
    <span className="inline-flex" onClick={(e) => e.stopPropagation()}>
      <button type="button" aria-label={label} onMouseEnter={show} onFocus={show} onMouseLeave={() => setAt(null)} onBlur={() => setAt(null)}
        className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-1.5 py-px text-[0.68rem] font-semibold tabular-nums text-violet-700 ring-1 ring-inset ring-violet-200 hover:bg-violet-100">
        <CardSim className="h-3 w-3" />{iccids.length}
      </button>
      {at && createPortal(
        <span role="tooltip" style={{ left: at.x, top: at.y }}
          className="pointer-events-none fixed z-50 w-max max-w-[30rem] rounded-xl bg-slate-900 p-3 text-left text-xs text-white shadow-lg">
          <span className="mb-1.5 block font-semibold text-white/80">{label}</span>
          {iccids.map((x) => (
            <span key={x.slot} className="flex items-baseline gap-2 py-0.5">
              <span className="w-4 tabular-nums text-white/50">{x.slot}</span>
              <span className="font-mono tabular-nums">{x.iccid.replace(/(\d{4})(?=\d)/g, "$1 ")}</span>
              <span className="text-white/70">{x.supplier_name}</span>
              {!!x.imsis?.length && <span className="text-white/50">· {t("inventory.s2p.imsis", { count: x.imsis.length })}</span>}
            </span>
          ))}
        </span>,
        document.body,
      )}
    </span>
  );
}

export function Iccid({ value, className }: { value: string; className?: string }) {
  return <span className={cx("font-mono tabular-nums tracking-tight", className)}>{value.replace(/(\d{4})(?=\d)/g, "$1 ")}</span>;
}

export const fmtNum = (n: number) => n.toLocaleString(getLanguage());

export function fmtMoney(v: number, currency: string) {
  try {
    return new Intl.NumberFormat(getLanguage(), { style: "currency", currency, maximumFractionDigits: 2 }).format(v);
  } catch {
    return `${v.toFixed(2)} ${currency}`;
  }
}

/** The server's row messages (English) in the reader's language, for the common ones. */
export function useRowMessage() {
  const t = useT();
  return (m: string) => {
    let x: RegExpMatchArray | null;
    if ((x = m.match(/^Same ICCID as row (\d+)\.$/))) return t("inventory.rowMsg.repeat", { row: x[1]! });
    if ((x = m.match(/^Already in stock from (.+)\.$/))) return t("inventory.rowMsg.otherSupplier", { name: x[1]! });
    if ((x = m.match(/^ICCID has (\d+) digits/))) return t("inventory.rowMsg.iccidLength", { count: x[1]! });
    if ((x = m.match(/^Provider in the file is “(.+)”, not (.+)\.$/))) return t("inventory.rowMsg.provider", { found: x[1]!, name: x[2]! });
    if ((x = m.match(/^Already in stock and (\w+): left as it is\.$/))) return t("inventory.rowMsg.keptAs", { status: t(`inventory.status.${x[1]}`) });
    const fixed: Record<string, string> = {
      "Already in stock: skipped.": "skipped",
      "ICCID is missing.": "iccidMissing",
      "ICCID can only have digits.": "iccidDigits",
      "No Service Type: add the column or pick one for the whole file.": "noService",
      "ICCID check digit doesn't match: please check it for typos.": "checkDigit",
      "ICCID doesn't start with 89, as SIM card numbers do.": "prefix89",
      "Loaded as terminated: it can't be used.": "terminated",
      "Activation Code on a pSIM row: is this an eSIM?": "codeOnPsim",
      "Activation Code isn't in the usual LPA:1$address$code form.": "codeForm",
    };
    if (fixed[m]) return t(`inventory.rowMsg.${fixed[m]}`);
    if (m.startsWith("ICCID is stored as a number") || m.startsWith("ICCID is in scientific")) return t("inventory.rowMsg.excelNumber");
    return m;
  };
}
