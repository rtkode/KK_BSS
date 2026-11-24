import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Badge, cx } from "@/ui";
import { MAP_H, MAP_W, useWorldShapes } from "@/modules/network/MarketsPicker";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";

export type S2P = Schemas["S2POut"];
export type Profile = Schemas["ProfileOut"];
export type SupplierOption = Schemas["SupplierOption"];

export const s2pKeys = {
  all: ["s2p"] as const,
  list: ["s2p", "list"] as const,
  one: (id: string) => ["s2p", "one", id] as const,
  suppliers: ["s2p", "suppliers"] as const,
};

/**
 * One colour per supplier in a profile, in ICCID order. The validated categorical order
 * (blue, orange, aqua, yellow, magenta, green, violet, red); a supplier's name is always shown
 * beside its colour, so colour is never the only cue.
 */
export const SUPPLIER_COLORS = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"];
export const colorOf = (slot: number) => SUPPLIER_COLORS[(slot - 1) % SUPPLIER_COLORS.length]!;

export function useS2PList() {
  return useQuery({ queryKey: s2pKeys.list, queryFn: () => call(api.GET("/api/v1/s2p")) });
}

export function useS2P(id: string | undefined) {
  return useQuery({
    queryKey: s2pKeys.one(id ?? ""),
    enabled: !!id && id !== "new",
    queryFn: () => call(api.GET("/api/v1/s2p/{s2p_id}", { params: { path: { s2p_id: id! } } })),
  });
}

export function useSupplierOptions() {
  return useQuery({ queryKey: s2pKeys.suppliers, queryFn: () => call(api.GET("/api/v1/s2p/suppliers")) });
}

export function ContractBadge({ state }: { state: string }) {
  const t = useT();
  if (state === "none") return null;
  const tone = ({ running: "green", ending: "amber", ended: "red", upcoming: "blue" } as const)[state as "running"] ?? "slate";
  return <Badge tone={tone}>{t(`s2p.contract.${state}`)}</Badge>;
}

/** Number of SIMs of a profile, all statuses together. */
export const simCount = (p: Profile) => Object.values(p.sims).reduce((a, b) => a + b, 0);

/** A read-only world map of a profile: each country in the colour of the supplier serving it. */
export function CoverageMap({ profile, compact }: { profile: Profile; compact?: boolean }) {
  const t = useT();
  const countries = useCountries();
  const names = useGeoNames();
  const byNumeric = useMemo(() => {
    const m = new Map<number, string>();
    for (const c of countries.data ?? []) if (c.numeric_code) m.set(Number(c.numeric_code), c.iso2);
    return m;
  }, [countries.data]);
  const shapes = useWorldShapes(byNumeric);
  const owner = useMemo(() => {
    const m = new Map<string, { slot: number; name: string }>();
    for (const p of profile.suppliers) for (const iso of p.countries) m.set(iso, { slot: p.slot, name: p.name });
    return m;
  }, [profile]);
  const byIso = useMemo(() => new Map((countries.data ?? []).map((c) => [c.iso2, c])), [countries.data]);

  return (
    <div className="space-y-2">
      <div className={cx("overflow-hidden rounded-xl bg-gradient-to-b from-sky-50 to-slate-50 ring-1 ring-slate-200", compact && "max-w-xl")}>
        {shapes ? (
          <svg viewBox={`0 0 ${MAP_W} ${MAP_H}`} className="block h-auto w-full" role="img" aria-label={t("s2p.map.coverage")}>
            {shapes.map((s) => {
              const o = owner.get(s.iso);
              const c = byIso.get(s.iso);
              return (
                <path key={s.iso + s.d.length} d={s.d} className={cx("stroke-white [stroke-width:0.5]", !o && "fill-slate-200")} style={o ? { fill: colorOf(o.slot) } : undefined}>
                  <title>{`${c ? names.country(c) : s.iso}${o ? ` · ${o.name}` : ""}`}</title>
                </path>
              );
            })}
          </svg>
        ) : <div className="grid aspect-[96/47] place-items-center text-sm text-slate-400">{t("partners.markets.loadingMap")}</div>}
      </div>
      <SupplierLegend profile={profile} />
    </div>
  );
}

/** Supplier colour key: slot (ICCID position), colour, name and how many countries. */
export function SupplierLegend({ profile }: { profile: Profile }) {
  const t = useT();
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-700">
      {profile.suppliers.map((p) => (
        <li key={p.supplier_id} className="flex items-center gap-1.5">
          <i className="size-2.5 rounded-sm" style={{ background: colorOf(p.slot) }} />
          <span className="font-medium">{p.name}</span>
          <span className="text-slate-500">{t("s2p.iccidN", { n: p.slot })} · {t("s2p.countries", { count: p.countries.length })}</span>
        </li>
      ))}
    </ul>
  );
}

/** A few flags of the countries a supplier serves in a profile. */
export function FlagRow({ countries, max = 10 }: { countries: string[]; max?: number }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {countries.slice(0, max).map((iso) => <Flag key={iso} iso2={iso} className="h-2.5 w-3.5" />)}
      {countries.length > max && <span className="text-xs text-slate-500">+{countries.length - max}</span>}
    </span>
  );
}
