import { useQuery } from "@tanstack/react-query";
import { geoNaturalEarth1, geoPath } from "d3-geo";
import { Check, Globe2, Minus, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import { useT } from "@/i18n";
import { cx } from "@/ui";
import { Flag, useCountries, useGeoNames, useRegions, type Country } from "@/modules/geo/geo";

/**
 * Pick the countries a partner sells in: whole regions or the world in one
 * click, single countries on the map or by search.
 */

const W = 960;
const H = 470;

export type Shape = { iso: string; d: string };
export const MAP_W = W;
export const MAP_H = H;
/** A country another owner already has: shown in that owner's colour and can't be picked. */
export type Taken = Map<string, { label: string; color: string }>;

/** The world map, loaded on first use so it stays out of the main bundle. */
export function useWorldShapes(byNumeric: Map<number, string>) {
  const topo = useQuery({
    queryKey: ["world-atlas", "50m"],
    queryFn: async () => (await import("world-atlas/countries-50m.json")).default as unknown as Topology,
    staleTime: Infinity,
  });
  return useMemo(() => {
    if (!topo.data || byNumeric.size === 0) return null;
    const geo = feature(topo.data, topo.data.objects.countries as GeometryCollection);
    const shapes = geo.features.filter((f) => f.id !== "010"); // no Antarctica
    const projection = geoNaturalEarth1().fitExtent([[4, 4], [W - 4, H - 4]], { type: "FeatureCollection", features: shapes });
    const path = geoPath(projection);
    const out: Shape[] = [];
    for (const f of shapes) {
      const iso = byNumeric.get(Number(f.id));
      const d = path(f);
      if (iso && d) out.push({ iso, d });
    }
    return out;
  }, [topo.data, byNumeric]);
}

type Group = { key: string; label: string; members: string[]; global?: boolean };

export function MarketsPicker({ countries, value, onChange, home, taken, color, allowed, notAllowedLabel }: {
  countries: Country[];
  value: string[];
  onChange: (next: string[]) => void;
  home?: string;
  taken?: Taken;
  /** Fill for picked countries (defaults to the brand colour). */
  color?: string;
  /** Only these countries can be picked (e.g. the ones a supplier serves); others are shown faded. */
  allowed?: Set<string>;
  notAllowedLabel?: string;
}) {
  const t = useT();
  const names = useGeoNames();
  const regions = useRegions();
  const [find, setFind] = useState("");
  const [hover, setHover] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const byIso = useMemo(() => new Map(countries.map((c) => [c.iso2, c])), [countries]);
  const byNumeric = useMemo(() => {
    const m = new Map<number, string>();
    for (const c of countries) if (c.numeric_code) m.set(Number(c.numeric_code), c.iso2);
    return m;
  }, [countries]);
  const shapes = useWorldShapes(byNumeric);
  const picked = useMemo(() => new Set(value), [value]);
  const all = useMemo(() => countries.filter((c) => c.is_active && c.continent !== "Antarctica").map((c) => c.iso2), [countries]);

  // Quick picks: the world, then each continent, then the platform's own regions.
  const groups = useMemo<Group[]>(() => {
    const out: Group[] = [{ key: "global", label: t("partners.markets.global"), members: all, global: true }];
    const known = new Set(all);
    for (const r of regions.data ?? []) {
      if (!r.is_active || r.kind === "global") continue;
      const members = r.countries.filter((iso) => known.has(iso));
      if (members.length) out.push({ key: r.id, label: names.region(r), members });
    }
    if (out.length === 1) {
      const byContinent = new Map<string, string[]>();
      for (const iso of all) {
        const c = byIso.get(iso)!;
        byContinent.set(c.continent, [...(byContinent.get(c.continent) ?? []), iso]);
      }
      for (const [k, members] of byContinent) out.push({ key: k, label: names.continent(k), members });
    }
    return out;
  }, [all, regions.data, names, byIso, t]);

  const order = (s: Set<string>) => {
    const list = [...s].sort((a, b) => (a === home ? -1 : b === home ? 1 : 0));
    return list;
  };
  const outside = (iso: string) => !!allowed && !allowed.has(iso);
  const isTaken = (iso: string) => !!taken?.has(iso) || outside(iso);
  const toggle = (iso: string) => {
    if (iso === home || (isTaken(iso) && !picked.has(iso))) return;
    const next = new Set(picked);
    if (next.has(iso)) next.delete(iso); else next.add(iso);
    onChange(order(next));
  };
  const toggleGroup = (g: Group) => {
    const free = g.members.filter((m) => !isTaken(m));
    const full = free.every((m) => picked.has(m));
    const next = new Set(picked);
    for (const m of free) if (full) next.delete(m); else next.add(m);
    if (home) next.add(home);
    onChange(order(next));
  };
  const clear = () => onChange(home ? [home] : []);

  const q = find.trim().toLowerCase();
  const matchGroups = q ? groups.filter((g) => g.label.toLowerCase().includes(q)).slice(0, 3) : [];
  const matchCountries = q
    ? countries.filter((c) => names.country(c).toLowerCase().includes(q) || c.iso2 === q.toUpperCase()).slice(0, 6)
    : [];

  // Selected countries, grouped by continent so a long list stays readable.
  const selected = useMemo(() => {
    const m = new Map<string, Country[]>();
    for (const iso of value) {
      const c = byIso.get(iso);
      if (!c) continue;
      m.set(c.continent, [...(m.get(c.continent) ?? []), c]);
    }
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [value, byIso]);
  const isGlobal = all.length > 0 && all.every((iso) => picked.has(iso));
  const hovered = hover ? byIso.get(hover) : undefined;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-64 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder={t("partners.markets.find")}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              if (matchGroups[0]) toggleGroup(matchGroups[0]);
              else if (matchCountries[0]) toggle(matchCountries[0].iso2);
              setFind("");
            }}
            className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
          {(matchGroups.length > 0 || matchCountries.length > 0) && (
            <ul className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg bg-white py-1 shadow-lg ring-1 ring-slate-200">
              {matchGroups.map((g) => {
                const n = g.members.filter((m) => picked.has(m)).length;
                return (
                  <li key={g.key}>
                    <button type="button" onClick={() => { toggleGroup(g); setFind(""); }}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-slate-50">
                      <Globe2 className="size-4 text-brand" /><span className="font-medium">{g.label}</span>
                      <span className="ml-auto text-xs text-slate-400">
                        {n === g.members.length ? t("partners.markets.removeAll", { count: g.members.length }) : t("partners.markets.addAll", { count: g.members.length })}
                      </span>
                    </button>
                  </li>
                );
              })}
              {matchCountries.map((c) => (
                <li key={c.iso2}>
                  <button type="button" onClick={() => { toggle(c.iso2); setFind(""); }} disabled={c.iso2 === home || isTaken(c.iso2)}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-slate-50 disabled:opacity-50">
                    <Flag iso2={c.iso2} className="h-3.5 w-5 rounded-[2px]" />{names.country(c)}
                    <span className="ml-auto text-xs text-slate-400">{picked.has(c.iso2) ? t("partners.markets.added") : names.continent(c.continent)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex items-center gap-3 text-sm">
          <span className="font-medium text-slate-700">
            {isGlobal ? t("partners.markets.isGlobal") : t("partners.markets.count", { count: value.length, total: all.length })}
          </span>
          {value.length > (home ? 1 : 0) && (
            <button type="button" onClick={clear} className="text-slate-500 underline-offset-2 hover:text-slate-800 hover:underline">{t("partners.markets.clear")}</button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {groups.map((g) => {
          const free = g.members.filter((m) => !isTaken(m));
          if (free.length === 0) return null;
          const n = free.filter((m) => picked.has(m)).length;
          const state = n === 0 ? "none" : n === free.length ? "all" : "some";
          return (
            <button key={g.key} type="button" onClick={() => toggleGroup(g)} aria-pressed={state === "all"}
              title={state === "all" ? t("partners.markets.removeAll", { count: free.length }) : t("partners.markets.addAll", { count: free.length })}
              className={cx("inline-flex items-center gap-1.5 rounded-full py-1.5 pl-2 pr-3 text-sm font-medium ring-1 transition",
                state === "all" ? "bg-brand text-white ring-brand" : state === "some" ? "bg-brand/5 text-brand ring-brand/40" : "bg-white text-slate-700 ring-slate-200 hover:ring-slate-300")}>
              <span className={cx("grid size-4 place-items-center rounded-full",
                state === "all" ? "bg-white/25" : state === "some" ? "bg-brand/15" : "ring-1 ring-slate-300")}>
                {state === "all" ? <Check className="size-3" /> : state === "some" ? <Minus className="size-3" /> : g.global ? <Globe2 className="size-3 text-slate-400" /> : null}
              </span>
              {g.label}
              <span className={cx("text-xs tabular-nums", state === "all" ? "text-white/80" : "text-slate-400")}>
                {state === "some" ? `${n}/${free.length}` : free.length}
              </span>
            </button>
          );
        })}
      </div>

      <div className="relative overflow-hidden rounded-xl bg-gradient-to-b from-sky-50 to-slate-50 ring-1 ring-slate-200">
        {shapes ? (
          <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full select-none" role="img" aria-label={t("partners.markets.map")}>
            {shapes.map((s) => {
              const on = picked.has(s.iso);
              const other = taken?.get(s.iso);
              const off = !other && outside(s.iso) && !on;
              const fill = other ? other.color : on && color ? color : undefined;
              return (
                <path key={s.iso + s.d.length} d={s.d} onClick={() => toggle(s.iso)}
                  onMouseEnter={() => setHover(s.iso)} onMouseLeave={() => setHover((h) => (h === s.iso ? null : h))}
                  style={fill ? { fill, opacity: other ? 0.4 : undefined } : undefined}
                  className={cx("stroke-white transition-colors [stroke-width:0.5]", other || off ? "cursor-not-allowed" : "cursor-pointer",
                    s.iso === home ? "fill-[#f59e0b]" : other ? "" : off ? "fill-slate-100" : on ? "fill-brand hover:opacity-85" : "fill-slate-300 hover:fill-slate-400",
                    hover === s.iso && "[stroke-width:1.2]")}>
                  <title>{byIso.get(s.iso)?.name ?? s.iso}</title>
                </path>
              );
            })}
          </svg>
        ) : (
          <div className="grid aspect-[96/47] place-items-center text-sm text-slate-400">{t("partners.markets.loadingMap")}</div>
        )}
        <div className="pointer-events-none absolute left-3 top-3 rounded-lg bg-white/90 px-2.5 py-1.5 text-xs shadow-sm ring-1 ring-slate-200 backdrop-blur">
          {hovered ? (
            <span className="flex items-center gap-1.5">
              <Flag iso2={hovered.iso2} className="h-3 w-4 rounded-[2px]" />
              <span className="font-medium text-slate-800">{names.country(hovered)}</span>
              <span className="text-slate-400">
                {hovered.iso2 === home ? t("partners.markets.homeTag") : taken?.get(hovered.iso2) ? t("s2p.map.takenBy", { name: taken.get(hovered.iso2)!.label })
                  : outside(hovered.iso2) && !picked.has(hovered.iso2) ? (notAllowedLabel ?? "")
                  : picked.has(hovered.iso2) ? t("partners.markets.clickRemove") : t("partners.markets.clickAdd")}
              </span>
            </span>
          ) : <span className="text-slate-500">{t("partners.markets.mapHint")}</span>}
        </div>
        <div className="pointer-events-none absolute bottom-3 left-3 flex gap-3 rounded-lg bg-white/90 px-2.5 py-1.5 text-xs text-slate-600 ring-1 ring-slate-200">
          {home && <span className="flex items-center gap-1"><i className="size-2.5 rounded-sm bg-[#f59e0b]" />{t("partners.markets.homeTag")}</span>}
          <span className="flex items-center gap-1"><i className={cx("size-2.5 rounded-sm", !color && "bg-brand")} style={color ? { background: color } : undefined} />{t("partners.markets.legendOn")}</span>
          {taken && taken.size > 0 && <span className="flex items-center gap-1"><i className="size-2.5 rounded-sm bg-slate-500/40" />{t("s2p.map.legendTaken")}</span>}
          {allowed && notAllowedLabel && <span className="flex items-center gap-1"><i className="size-2.5 rounded-sm bg-slate-100 ring-1 ring-slate-300" />{notAllowedLabel}</span>}
          <span className="flex items-center gap-1"><i className="size-2.5 rounded-sm bg-slate-300" />{t("partners.markets.legendOff")}</span>
        </div>
      </div>

      {selected.length > 0 && (
        <div className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
          {selected.map(([continent, list]) => {
            const max = 14;
            const shown = open[continent] ? list : list.slice(0, max);
            return (
              <div key={continent} className="flex gap-4 px-4 py-3">
                <div className="w-32 shrink-0 pt-1 text-sm">
                  <div className="font-medium text-slate-800">{names.continent(continent)}</div>
                  <div className="text-xs text-slate-400">{t("partners.markets.inGroup", { count: list.length })}</div>
                </div>
                <div className="flex flex-1 flex-wrap gap-1.5">
                  {shown.map((c) => (
                    <span key={c.iso2} className={cx("inline-flex items-center gap-1 rounded-full py-0.5 pl-1.5 text-xs ring-1",
                      c.iso2 === home ? "bg-brand/5 pr-2 ring-brand/30" : "bg-white pr-0.5 ring-slate-200")}>
                      <Flag iso2={c.iso2} className="h-3 w-4 rounded-[2px]" />{names.country(c)}
                      {c.iso2 !== home && (
                        <button type="button" aria-label={t("common.remove")} onClick={() => toggle(c.iso2)}
                          className="grid size-4 place-items-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="size-2.5" /></button>
                      )}
                    </span>
                  ))}
                  {list.length > max && (
                    <button type="button" onClick={() => setOpen((o) => ({ ...o, [continent]: !o[continent] }))}
                      className="rounded-full px-2 py-0.5 text-xs font-medium text-brand hover:bg-brand/5">
                      {open[continent] ? t("partners.markets.less") : t("partners.markets.more", { count: list.length - max })}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** A short line for a market list: "Global", or the count of countries. */
export function marketsSummary(t: ReturnType<typeof useT>, markets: string[], total: number): string {
  if (total > 0 && markets.length >= total) return t("partners.markets.isGlobal");
  return t("partners.review.countries", { count: markets.length });
}

/** Markets on the partner page: flags when few, a per-continent count when many. */
export function MarketsLine({ markets }: { markets: string[] }) {
  const t = useT();
  const names = useGeoNames();
  const countries = useCountries();
  const list = countries.data ?? [];
  const total = list.filter((c) => c.is_active && c.continent !== "Antarctica").length;
  if (markets.length <= 12) {
    return (
      <span className="flex flex-wrap gap-1">
        {markets.map((m) => <span key={m} title={m} className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-xs"><Flag iso2={m} className="h-2.5 w-3.5 rounded-[1px]" />{m}</span>)}
      </span>
    );
  }
  const byIso = new Map(list.map((c) => [c.iso2, c]));
  const counts = new Map<string, number>();
  for (const m of markets) {
    const c = byIso.get(m);
    if (c) counts.set(c.continent, (counts.get(c.continent) ?? 0) + 1);
  }
  return (
    <span className="block">
      <span className="font-medium">{marketsSummary(t, markets, total)}</span>
      <span className="mt-1 flex flex-wrap gap-1">
        {[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => (
          <span key={k} className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">{names.continent(k)} · {n}</span>
        ))}
      </span>
    </span>
  );
}
