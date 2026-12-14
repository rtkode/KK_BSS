import { useQuery } from "@tanstack/react-query";
import { ArrowDownRight, ArrowUpRight, ChevronDown, Download, Minus, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useMe } from "@/app/queries";
import { getLanguage, useT } from "@/i18n";
import { Badge, cx } from "@/ui";

export type RateCard = Schemas["RateCardSummary"];
export type RateCardDetail = Schemas["RateCardDetail"];
export type RateLine = Schemas["RateLineOut"];
export type EffectiveLine = Schemas["EffectiveLine"];
export type ImportResult = Schemas["RateImportResult"];

/** The four rates, in the order they are shown everywhere. */
export const RATE_FIELDS = ["data_per_mb", "sms", "voice_mo", "voice_mt"] as const;
export type RateField = (typeof RATE_FIELDS)[number];
export type RateValues = Partial<Record<RateField, number | null>>;

export const rateKeys = {
  all: ["supplier-rates"] as const,
  effective: (id: string, on: string, type = "") => ["supplier-rates", id, "effective", on, type] as const,
  cards: (id: string) => ["supplier-rates", id, "cards"] as const,
  card: (id: string, cardId: string) => ["supplier-rates", id, "card", cardId] as const,
  history: (id: string, iso2: string) => ["supplier-rates", id, "history", iso2] as const,
  compare: (on: string) => ["supplier-rates", "compare", on] as const,
};

export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function useRateRights() {
  const me = useMe().data;
  return { manage: !!me && me.tenant_type === "platform" && me.permissions.includes("suppliers.rates") };
}

export function useEffectiveRates(supplierId: string | undefined, on: string, supplyType?: string) {
  return useQuery({
    queryKey: rateKeys.effective(supplierId ?? "", on, supplyType ?? ""),
    enabled: !!supplierId,
    queryFn: () => call(api.GET("/api/v1/suppliers/{supplier_id}/rates", { params: { path: { supplier_id: supplierId! }, query: { on, ...(supplyType ? { supply_type: supplyType } : {}) } } })),
  });
}

export function useRateCards(supplierId: string | undefined) {
  return useQuery({
    queryKey: rateKeys.cards(supplierId ?? ""),
    enabled: !!supplierId,
    queryFn: () => call(api.GET("/api/v1/suppliers/{supplier_id}/rate-cards", { params: { path: { supplier_id: supplierId! } } })),
  });
}

export function useRateCard(supplierId: string | undefined, cardId: string | undefined) {
  return useQuery({
    queryKey: rateKeys.card(supplierId ?? "", cardId ?? ""),
    enabled: !!supplierId && !!cardId,
    queryFn: () => call(api.GET("/api/v1/suppliers/{supplier_id}/rate-cards/{card_id}", { params: { path: { supplier_id: supplierId!, card_id: cardId! } } })),
  });
}

/** "$0.0045" in the reader's language: at least 2 and at most 6 decimals. */
export function fmtRate(v: number | null | undefined, currency: string) {
  if (v == null) return "—";
  try {
    return new Intl.NumberFormat(getLanguage(), { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(v);
  } catch {
    return `${v} ${currency}`;
  }
}

export const fmtPct = (p: number) => `${p > 0 ? "+" : ""}${(p * 100).toFixed(Math.abs(p) < 0.1 ? 1 : 0)}%`;

/** A plain date (2026-01-31) in the reader's language, without a time. */
export function fmtDay(d: string | null | undefined) {
  if (!d) return "—";
  const [y, m, day] = d.split("-").map(Number);
  return new Date(y!, (m ?? 1) - 1, day ?? 1).toLocaleDateString(getLanguage(), { year: "numeric", month: "short", day: "numeric" });
}

export function StateBadge({ state }: { state: string }) {
  const t = useT();
  const tone = ({ current: "green", scheduled: "blue", draft: "amber", withdrawn: "red", superseded: "slate" } as const)[state as "current"] ?? "slate";
  return <Badge tone={tone}>{t(`suppliers.rates.state.${state}`)}</Badge>;
}

/** New / up / down / removed, as a small coloured chip with an arrow (never colour alone). */
export function ChangeChip({ kind }: { kind: string | null | undefined }) {
  const t = useT();
  if (!kind || kind === "same") return <span className="text-xs text-slate-400">{t("suppliers.rates.change.same")}</span>;
  const style = {
    new: "bg-blue-50 text-blue-700 ring-blue-200",
    up: "bg-red-50 text-red-700 ring-red-200",
    down: "bg-emerald-50 text-emerald-700 ring-emerald-200",
    mixed: "bg-amber-50 text-amber-800 ring-amber-200",
    removed: "bg-slate-100 text-slate-600 ring-slate-300",
  }[kind] ?? "bg-slate-100 text-slate-600";
  const Icon = { new: Plus, up: ArrowUpRight, down: ArrowDownRight, removed: X }[kind] ?? Minus;
  return (
    <span className={cx("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset", style)}>
      <Icon className="h-3 w-3" />{t(`suppliers.rates.change.${kind}`)}
    </span>
  );
}

/** A rate with what it was before and how much it moved. */
export function RateCell({ value, before, pct, currency, changed }: { value: number | null | undefined; before?: number | null; pct?: number | null; currency: string; changed?: boolean }) {
  const moved = changed && before !== undefined && before !== value;
  return (
    <div className="whitespace-nowrap text-right tabular-nums">
      <div className={cx(value == null ? "text-slate-400" : "text-slate-900", moved && "font-medium")}>{fmtRate(value, currency)}</div>
      {moved && (
        <div className="text-[0.7rem] text-slate-500">
          <span className="line-through decoration-slate-300">{fmtRate(before, currency)}</span>
          {pct != null && <span className={cx("ml-1 font-medium", pct > 0 ? "text-red-700" : "text-emerald-700")}>{fmtPct(pct)}</span>}
        </div>
      )}
    </div>
  );
}

/** A button with a small menu of downloads (CSV / Excel). Plain links: the browser saves the file. */
export function DownloadMenu({ href, label }: { href: (format: "csv" | "xlsx") => string; label?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="inline-flex items-center justify-center gap-2 rounded-xl bg-white px-4 py-2 text-sm font-medium text-slate-800 shadow-[0_1px_2px_rgba(20,20,30,0.06)] ring-1 ring-slate-200 hover:bg-slate-50 hover:ring-slate-300">
        <Download className="h-4 w-4" /> {label ?? t("suppliers.rates.download")} <ChevronDown className="h-3.5 w-3.5" />
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-52 overflow-hidden rounded-xl bg-white py-1 text-sm shadow-lg ring-1 ring-slate-200">
          <a className="block px-3 py-2 hover:bg-slate-50" href={href("xlsx")} onClick={() => setOpen(false)}>{t("suppliers.rates.excel")}</a>
          <a className="block px-3 py-2 hover:bg-slate-50" href={href("csv")} onClick={() => setOpen(false)}>{t("suppliers.rates.csv")}</a>
        </div>
      )}
    </div>
  );
}

/** Two-way toggle (Table / Map, etc). */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string; icon?: React.ReactNode }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-xl bg-slate-100 p-1">
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}
          className={cx("inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition",
            value === o.value ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900")}>
          {o.icon}{o.label}
        </button>
      ))}
    </div>
  );
}

export const exportUrl = (supplierId: string, on: string) => (format: "csv" | "xlsx") =>
  `/api/v1/suppliers/${supplierId}/rates/export?format=${format}&on=${on}`;
export const cardExportUrl = (supplierId: string, cardId: string) => (format: "csv" | "xlsx") =>
  `/api/v1/suppliers/${supplierId}/rate-cards/${cardId}/export?format=${format}`;
export const templateUrl = (format: "csv" | "xlsx") => `/api/v1/suppliers/rates/template?format=${format}`;
/** A supplier's own import file: its countries and networks, today's rates already in. */
export const supplierTemplateUrl = (supplierId: string) => (format: "csv" | "xlsx") =>
  `/api/v1/suppliers/${supplierId}/rates/template?format=${format}`;

/** Full price list or changes only: the choice that decides what happens to countries left out. */
export function ModeChoice({ value, onChange }: { value: "full" | "partial"; onChange: (v: "full" | "partial") => void }) {
  const t = useT();
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium text-slate-700">{t("suppliers.rates.kind")}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {(["full", "partial"] as const).map((m) => (
          <label key={m} className={cx("cursor-pointer rounded-xl border p-3 text-sm transition", value === m ? "border-brand bg-brand/5 ring-1 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
            <input type="radio" name="mode" className="sr-only" checked={value === m} onChange={() => onChange(m)} />
            <span className="block font-medium text-slate-900">{t(`suppliers.rates.mode.${m}`)}</span>
            <span className="mt-0.5 block text-xs text-slate-500">{t(`suppliers.rates.modeHint.${m}`)}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A line with no data rate: listed, but no catalogue or data bundle can sell the country. */
export function NoDataChip() {
  const t = useT();
  return <span className="inline-flex items-center rounded-full bg-red-50 px-1.5 py-0.5 text-[0.65rem] font-semibold text-red-700 ring-1 ring-red-200" title={t("suppliers.rates.noDataHint")}>{t("suppliers.rates.noData")}</span>;
}

/** The supplier's own id for the country, shown under its name. */
export function SupplierRef({ value }: { value?: string | null }) {
  const t = useT();
  return value ? <span className="text-[0.7rem] text-slate-500">{t("suppliers.rates.refShort")} <span className="font-mono text-slate-700">{value}</span></span> : null;
}
