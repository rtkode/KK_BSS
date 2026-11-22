import "flag-icons/css/flag-icons.min.css";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useMe } from "@/app/queries";
import { useI18n } from "@/i18n";
import { cx } from "@/ui";

export type Country = Schemas["CountryOut"];
export type CountryDetail = Schemas["CountryDetail"];
export type Region = Schemas["RegionOut"];

export const geoKeys = {
  countries: ["geo", "countries"] as const,
  country: (iso2: string) => ["geo", "countries", iso2] as const,
  regions: ["geo", "regions"] as const,
  timezones: ["geo", "timezones"] as const,
  legacy: ["geo", "legacy"] as const,
};

export const CONTINENTS = ["Africa", "Asia", "Europe", "North America", "South America", "Oceania", "Antarctica"];

export function useCountries() {
  return useQuery({ queryKey: geoKeys.countries, queryFn: () => call(api.GET("/api/v1/geo/countries")), staleTime: 5 * 60_000 });
}

export function useRegions() {
  return useQuery({ queryKey: geoKeys.regions, queryFn: () => call(api.GET("/api/v1/geo/regions")), staleTime: 5 * 60_000 });
}

/** Master data is shared by every account, so only the platform's own admins change it. */
export function useCanManageMasters(): boolean {
  const me = useMe().data;
  return !!me && me.tenant_type === "platform" && me.permissions.includes("masters.manage");
}

/**
 * Names on screen: English shows the stored name (admins may have edited it); other languages
 * use the browser's own country names, which exist for every language.
 */
export function useGeoNames() {
  const { lang, t } = useI18n();
  return useMemo(() => {
    let display: Intl.DisplayNames | null = null;
    try {
      display = lang === "en" ? null : new Intl.DisplayNames([lang], { type: "region" });
    } catch {
      display = null;
    }
    const country = (c: { iso2: string; name: string }) => {
      try {
        return display?.of(c.iso2) ?? c.name;
      } catch {
        return c.name;
      }
    };
    const region = (r: { name: string; translations: Record<string, string> }) => r.translations[lang] ?? r.name;
    const continent = (name: string) => t(`geo.continents.${name.replace(/\s+/g, "")}`);
    return { country, region, continent };
  }, [lang, t]);
}

/** Country flag (SVG, works offline). Unknown codes show a neutral box. */
export function Flag({ iso2, className, square }: { iso2: string; className?: string; square?: boolean }) {
  return (
    <span
      aria-hidden
      className={cx("fi inline-block shrink-0 rounded-[3px] bg-slate-100 shadow-[0_0_0_1px_rgba(15,23,42,0.08)]", square && "fis", `fi-${iso2.toLowerCase()}`, className)}
      style={{ backgroundSize: "cover" }}
    />
  );
}

/** The local time in a time zone, e.g. "14:05". */
export function localTime(zone: string, lang: string): string {
  try {
    return new Intl.DateTimeFormat(lang, { timeZone: zone, hour: "2-digit", minute: "2-digit" }).format(new Date());
  } catch {
    return "—";
  }
}

/** OpenStreetMap view of a country, framed on its bounding box. */
export function mapUrl(c: Pick<CountryDetail, "bbox" | "latitude" | "longitude">): string | null {
  let [w, s, e, n] = c.bbox ?? [];
  if (w === undefined || s === undefined || e === undefined || n === undefined) {
    if (c.latitude == null || c.longitude == null) return null;
    [w, s, e, n] = [c.longitude - 4, c.latitude - 3, c.longitude + 4, c.latitude + 3];
  }
  // Crossing the 180° line (Russia, Fiji, the US with Alaska): centre on the main point instead.
  if (e < w || e - w > 120) {
    if (c.latitude == null || c.longitude == null) return null;
    const span = 25;
    [w, e] = [c.longitude - span, c.longitude + span];
    [s, n] = [Math.max(-85, c.latitude - span / 2), Math.min(85, c.latitude + span / 2)];
  }
  const pad = Math.max(0.3, (e - w) * 0.08);
  const box = [w - pad, s - pad, e + pad, n + pad].map((v) => v.toFixed(4)).join(",");
  const marker = c.latitude != null && c.longitude != null ? `&marker=${c.latitude}%2C${c.longitude}` : "";
  return `https://www.openstreetmap.org/export/embed.html?bbox=${box}&layer=mapnik${marker}`;
}

/** "a, b , c" -> ["a","b","c"] */
export const splitList = (s: string) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
