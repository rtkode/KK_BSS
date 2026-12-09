import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, DatabaseZap, ExternalLink, MapPin, Pencil, Plus, Search, Star } from "lucide-react";
import { useMemo, useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useI18n, useT } from "@/i18n";
import { NetworksSection } from "./Networks";
import { Alert, Badge, Button, Card, Check, Field, Modal, Select, Spinner, cx, fmtDate } from "@/ui";
import { CONTINENTS, Flag, geoKeys, localTime, mapUrl, splitList, useCanManageMasters, useCountries, useGeoNames, useRegions, type Country, type CountryDetail, type Region } from "./geo";

type Status = "" | "active" | "inactive" | "popular";

/** Master data > Countries: every country with codes, time zones, map and regions. */
export function CountriesPage() {
  const t = useT();
  const names = useGeoNames();
  const canManage = useCanManageMasters();
  const countries = useCountries();
  const regions = useRegions();
  const [q, setQ] = useState("");
  const [continent, setContinent] = useState("");
  const [region, setRegion] = useState("");
  const [status, setStatus] = useState<Status>("");
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);

  const regionById = useMemo(() => new Map((regions.data ?? []).map((r) => [r.id, r])), [regions.data]);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (countries.data ?? [])
      .filter((c) => !continent || c.continent === continent)
      .filter((c) => !region || c.region_ids.includes(region))
      .filter((c) => (status === "active" ? c.is_active : status === "inactive" ? !c.is_active : status === "popular" ? c.is_popular : true))
      .filter((c) => {
        if (!needle) return true;
        const hay = [c.name, names.country(c), c.iso2, c.iso3, ...c.calling_codes, ...c.currencies.map((x) => x.code)].join(" ").toLowerCase();
        return hay.includes(needle) || (needle.startsWith("+") && c.calling_codes.some((x) => x.startsWith(needle)));
      })
      .sort((a, b) => Number(b.is_popular) - Number(a.is_popular) || names.country(a).localeCompare(names.country(b)));
  }, [countries.data, q, continent, region, status, names]);

  const all = countries.data ?? [];
  const stats = [
    { label: t("geo.stats.countries"), value: all.length },
    { label: t("geo.stats.forSale"), value: all.filter((c) => c.is_active).length },
    { label: t("geo.stats.popular"), value: all.filter((c) => c.is_popular).length },
    { label: t("geo.stats.regions"), value: regions.data?.length ?? 0 },
  ];

  return (
    <>
      <PageHeader refresh
        title={t("geo.countries.title")}
        subtitle={t("geo.countries.subtitle")}
        actions={canManage && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setImporting(true)}><DatabaseZap className="h-4 w-4" /> {t("geo.import.button")}</Button>
            <Button onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> {t("geo.countries.add")}</Button>
          </div>
        )}
      />

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="rounded-2xl border border-slate-200 bg-white px-4 py-3">
            <div className="text-2xl font-semibold tabular-nums text-slate-900">{s.value}</div>
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{s.label}</div>
          </div>
        ))}
      </div>

      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))]">
          <label className="relative block">
            <span className="sr-only">{t("geo.countries.search")}</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("geo.countries.search")}
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
          </label>
          <FilterSelect label={t("geo.continent")} value={continent} onChange={setContinent}
            options={[{ value: "", label: t("geo.filter.allContinents") }, ...CONTINENTS.map((c) => ({ value: c, label: names.continent(c) }))]} />
          <FilterSelect label={t("geo.region")} value={region} onChange={setRegion}
            options={[{ value: "", label: t("geo.filter.allRegions") }, ...(regions.data ?? []).map((r) => ({ value: r.id, label: names.region(r) }))]} />
          <FilterSelect label={t("geo.status")} value={status} onChange={(v) => setStatus(v as Status)}
            options={[{ value: "", label: t("geo.filter.anyStatus") }, { value: "active", label: t("geo.forSale") }, { value: "inactive", label: t("geo.notForSale") }, { value: "popular", label: t("geo.popular") }]} />
        </div>

        {countries.isPending && <Spinner />}
        {countries.error && <Alert>{countries.error.message}</Alert>}
        {countries.data && (
          <div className="-mx-2 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-2 py-2">{t("geo.country")}</th>
                  <th className="px-2 py-2">ISO</th>
                  <th className="hidden px-2 py-2 md:table-cell">{t("geo.callingCode")}</th>
                  <th className="hidden px-2 py-2 md:table-cell">{t("geo.currency")}</th>
                  <th className="hidden px-2 py-2 lg:table-cell">{t("geo.timezone")}</th>
                  <th className="hidden px-2 py-2 xl:table-cell">{t("geo.regions")}</th>
                  <th className="px-2 py-2">{t("geo.status")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((c) => (
                  <tr key={c.iso2} className="cursor-pointer hover:bg-slate-50" onClick={() => setOpen(c.iso2)}>
                    <td className="px-2 py-2">
                      <div className="flex items-center gap-3">
                        <Flag iso2={c.iso2} className="h-4 w-6" />
                        <span className="font-medium text-slate-900">{names.country(c)}</span>
                        {c.is_popular && <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-label={t("geo.popular")} />}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 font-mono text-xs text-slate-600">{c.iso2} · {c.iso3}</td>
                    <td className="hidden whitespace-nowrap px-2 py-2 text-slate-700 md:table-cell">{c.calling_codes.join(", ") || "—"}</td>
                    <td className="hidden px-2 py-2 text-slate-700 md:table-cell">{c.currencies.map((x) => x.code).join(", ") || "—"}</td>
                    <td className="hidden px-2 py-2 text-slate-600 lg:table-cell">
                      {c.timezones[0] ? <>{c.timezones[0]}{c.timezones.length > 1 && <span className="text-slate-400"> +{c.timezones.length - 1}</span>}</> : "—"}
                    </td>
                    <td className="hidden px-2 py-2 xl:table-cell"><RegionDots ids={c.region_ids} byId={regionById} /></td>
                    <td className="whitespace-nowrap px-2 py-2">{c.is_active ? <Badge tone="green">{t("geo.forSale")}</Badge> : <Badge>{t("geo.notForSale")}</Badge>}</td>
                  </tr>
                ))}
                {rows.length === 0 && <tr><td colSpan={7} className="py-8 text-center text-slate-500">{t("geo.countries.none")}</td></tr>}
              </tbody>
            </table>
            <p className="mt-3 px-2 text-xs text-slate-500">{t("geo.countries.showing", { shown: rows.length, total: all.length })}</p>
          </div>
        )}
      </Card>

      {open && <CountryDialog iso2={open} canManage={canManage} regions={regions.data ?? []} onClose={() => setOpen(null)} onOpen={setOpen} />}
      {adding && <CountryEditor regions={regions.data ?? []} onClose={() => setAdding(false)} onSaved={(c) => { setAdding(false); setOpen(c.iso2); }} />}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
    </>
  );
}

function FilterSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}
      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30">
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

function RegionDots({ ids, byId }: { ids: string[]; byId: Map<string, Region> }) {
  const names = useGeoNames();
  const list = ids.map((id) => byId.get(id)).filter((r): r is Region => !!r && r.code !== "GLOBAL");
  return (
    <div className="flex flex-wrap gap-1">
      {list.slice(0, 3).map((r) => (
        <span key={r.id} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: r.color ?? "#94a3b8" }} />{names.region(r)}
        </span>
      ))}
      {list.length > 3 && <span className="text-xs text-slate-400">+{list.length - 3}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- one country

function CountryDialog({ iso2, canManage, regions, onClose, onOpen }: { iso2: string; canManage: boolean; regions: Region[]; onClose: () => void; onOpen: (iso2: string) => void }) {
  const t = useT();
  const { lang } = useI18n();
  const names = useGeoNames();
  const [editing, setEditing] = useState(false);
  const q = useQuery({ queryKey: geoKeys.country(iso2), queryFn: () => call(api.GET("/api/v1/geo/countries/{iso2}", { params: { path: { iso2 } } })) });
  const c = q.data;

  if (editing && c) return <CountryEditor country={c} regions={regions} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} />;
  const title = c ? names.country(c) : iso2;
  const map = c ? mapUrl(c) : null;
  const fmtNum = (n: number | null | undefined) => (n == null ? "—" : new Intl.NumberFormat(lang).format(n));

  return (
    <Modal title={title} onClose={onClose} wide>
      {q.isPending && <Spinner />}
      {q.error && <Alert>{q.error.message}</Alert>}
      {c && (
        <div className="space-y-5">
          <div className="flex items-start gap-4">
            <Flag iso2={c.iso2} className="h-12 w-16 rounded-md" />
            <div className="min-w-0 flex-1">
              <p className="text-sm text-slate-600">{c.official_name}</p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {c.is_active ? <Badge tone="green">{t("geo.forSale")}</Badge> : <Badge>{t("geo.notForSale")}</Badge>}
                {c.is_popular && <Badge tone="amber">{t("geo.popular")}</Badge>}
                <Badge tone="blue">{names.continent(c.continent)}</Badge>
                {c.subregion && <Badge>{c.subregion}</Badge>}
              </div>
            </div>
            {canManage && <Button variant="secondary" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> {t("common.edit")}</Button>}
          </div>

          {map && (
            <div className="overflow-hidden rounded-xl border border-slate-200">
              <iframe title={t("geo.mapOf", { name: title })} src={map} className="h-64 w-full" loading="lazy" referrerPolicy="no-referrer" />
              {c.latitude != null && c.longitude != null && (
                <a className="flex items-center gap-1 border-t border-slate-100 px-3 py-1.5 text-xs text-slate-600 hover:text-slate-900" target="_blank" rel="noreferrer"
                  href={`https://www.openstreetmap.org/?mlat=${c.latitude}&mlon=${c.longitude}#map=5/${c.latitude}/${c.longitude}`}>
                  <MapPin className="h-3.5 w-3.5" /> {c.latitude.toFixed(2)}, {c.longitude.toFixed(2)} <ExternalLink className="ml-auto h-3.5 w-3.5" />
                </a>
              )}
            </div>
          )}

          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
            <Fact label={t("geo.codes")} value={<span className="font-mono">{c.iso2} · {c.iso3}{c.numeric_code ? ` · ${c.numeric_code}` : ""}</span>} />
            <Fact label={t("geo.capital")} value={c.capital} />
            <Fact label={t("geo.callingCode")} value={c.calling_codes.join(", ")} />
            <Fact label={t("geo.currency")} value={c.currencies.map((x) => `${x.code}${x.symbol ? ` (${x.symbol})` : ""}`).join(", ")} />
            <Fact label={t("geo.languages")} value={c.languages.map((x) => x.name).join(", ")} />
            <Fact label={t("geo.area")} value={c.area_km2 ? `${fmtNum(c.area_km2)} km²` : null} />
            <Fact label={t("geo.mcc")} value={c.mcc_codes.join(", ")} />
            <Fact label={t("geo.tld")} value={c.tlds.join(", ")} />
            <Fact label={t("geo.legacyId")} value={c.legacy_id && <span className="font-mono text-xs">{c.legacy_id}</span>} />
          </dl>

          <section>
            <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500"><Clock className="h-3.5 w-3.5" /> {t("geo.timezones")}</h3>
            {c.timezone_info.length === 0 ? <p className="text-sm text-slate-500">—</p> : (
              <ul className="grid gap-1.5 sm:grid-cols-2">
                {c.timezone_info.map((z) => (
                  <li key={z.name} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-1.5 text-sm">
                    <span className="truncate text-slate-700">{z.name.replace(/_/g, " ")}</span>
                    <span className="ml-2 shrink-0 tabular-nums text-slate-500">UTC{z.utc_offset} · <span className="font-medium text-slate-800">{localTime(z.name, lang)}</span></span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("geo.regions")}</h3>
            <div className="flex flex-wrap gap-1.5">
              {c.regions.length === 0 && <span className="text-sm text-slate-500">{t("geo.noRegions")}</span>}
              {c.regions.map((r) => (
                <span key={r.id} className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 px-2.5 py-0.5 text-xs text-slate-700">
                  <span className="h-2 w-2 rounded-full" style={{ background: r.color ?? "#94a3b8" }} />{names.region(r)}
                </span>
              ))}
            </div>
          </section>

          <NetworksSection iso2={c.iso2} canManage={canManage} />

          {c.borders.length > 0 && (
            <section>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("geo.borders")}</h3>
              <div className="flex flex-wrap gap-1.5">
                {c.borders.map((b) => (
                  <button key={b} type="button" onClick={() => onOpen(b)} className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2 py-0.5 text-xs hover:bg-slate-50">
                    <Flag iso2={b} className="h-3 w-4" />{names.country({ iso2: b, name: b })}
                  </button>
                ))}
              </div>
            </section>
          )}

          {c.notes && <p className="whitespace-pre-wrap rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{c.notes}</p>}
          <p className="text-xs text-slate-400">{t("geo.updated", { when: fmtDate(c.updated_at) })}</p>
        </div>
      )}
    </Modal>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-words text-slate-800">{value || "—"}</dd>
    </div>
  );
}

// ---------------------------------------------------------------- edit or add

function CountryEditor({ country, regions, onClose, onSaved }: { country?: CountryDetail; regions: Region[]; onClose: () => void; onSaved: (c: CountryDetail) => void }) {
  const t = useT();
  const names = useGeoNames();
  const qc = useQueryClient();
  const zones = useQuery({ queryKey: geoKeys.timezones, queryFn: () => call(api.GET("/api/v1/geo/timezones")), staleTime: Infinity });
  const c = country;
  const [f, setF] = useState({
    iso2: c?.iso2 ?? "", iso3: c?.iso3 ?? "", numeric_code: c?.numeric_code ?? "",
    name: c?.name ?? "", official_name: c?.official_name ?? "", capital: c?.capital ?? "",
    continent: c?.continent ?? "Europe", subregion: c?.subregion ?? "",
    latitude: c?.latitude?.toString() ?? "", longitude: c?.longitude?.toString() ?? "",
    calling_codes: c?.calling_codes.join(", ") ?? "", currencies: c?.currencies.map((x) => x.code).join(", ") ?? "",
    timezones: c?.timezones.join(", ") ?? "", mcc_codes: c?.mcc_codes.join(", ") ?? "",
    is_active: c?.is_active ?? true, is_popular: c?.is_popular ?? false, notes: c?.notes ?? "",
    region_ids: c?.region_ids ?? [],
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));

  const save = useMutation({
    mutationFn: () => {
      const known = new Map((c?.currencies ?? []).map((x) => [x.code, x]));
      const num = (s: string) => (s.trim() === "" ? null : Number(s));
      const body: Schemas["CountryForm"] = {
        name: f.name, official_name: f.official_name, capital: f.capital, continent: f.continent, subregion: f.subregion,
        latitude: num(f.latitude), longitude: num(f.longitude),
        calling_codes: splitList(f.calling_codes),
        currencies: splitList(f.currencies).map((code) => known.get(code.toUpperCase()) ?? { code }),
        timezones: splitList(f.timezones), mcc_codes: splitList(f.mcc_codes),
        is_active: f.is_active, is_popular: f.is_popular, notes: f.notes, region_ids: f.region_ids,
      };
      return c
        ? call(api.PUT("/api/v1/geo/countries/{iso2}", { params: { path: { iso2: c.iso2 } }, body }))
        : call(api.POST("/api/v1/geo/countries", { body: { ...body, iso2: f.iso2, iso3: f.iso3, numeric_code: f.numeric_code || null } }));
    },
    onSuccess: (saved) => {
      qc.setQueryData(geoKeys.country(saved.iso2), saved);
      void qc.invalidateQueries({ queryKey: geoKeys.countries, exact: true });
      void qc.invalidateQueries({ queryKey: geoKeys.regions });
      onSaved(saved);
    },
  });

  const toggleRegion = (id: string) => set("region_ids", f.region_ids.includes(id) ? f.region_ids.filter((x) => x !== id) : [...f.region_ids, id]);

  return (
    <Modal title={c ? t("geo.editor.editTitle", { name: names.country(c) }) : t("geo.countries.add")} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {!c && (
          <div className="grid grid-cols-3 gap-3">
            <Field label={t("geo.editor.iso2")} value={f.iso2} maxLength={2} required onChange={(e) => set("iso2", e.target.value.toUpperCase())} />
            <Field label={t("geo.editor.iso3")} value={f.iso3} maxLength={3} required onChange={(e) => set("iso3", e.target.value.toUpperCase())} />
            <Field label={t("geo.editor.numeric")} value={f.numeric_code} maxLength={3} onChange={(e) => set("numeric_code", e.target.value)} />
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("geo.editor.name")} value={f.name} required onChange={(e) => set("name", e.target.value)} />
          <Field label={t("geo.editor.officialName")} value={f.official_name} onChange={(e) => set("official_name", e.target.value)} />
          <Field label={t("geo.capital")} value={f.capital} onChange={(e) => set("capital", e.target.value)} />
          <Select label={t("geo.continent")} value={f.continent} onChange={(e) => set("continent", e.target.value)}
            options={CONTINENTS.map((x) => ({ value: x, label: names.continent(x) }))} />
          <Field label={t("geo.editor.subregion")} value={f.subregion} onChange={(e) => set("subregion", e.target.value)} />
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("geo.editor.latitude")} value={f.latitude} inputMode="decimal" onChange={(e) => set("latitude", e.target.value)} />
            <Field label={t("geo.editor.longitude")} value={f.longitude} inputMode="decimal" onChange={(e) => set("longitude", e.target.value)} />
          </div>
          <Field label={t("geo.callingCode")} hint={t("geo.editor.listHint", { example: "+44, +1 268" })} value={f.calling_codes} onChange={(e) => set("calling_codes", e.target.value)} />
          <Field label={t("geo.currency")} hint={t("geo.editor.listHint", { example: "EUR, USD" })} value={f.currencies} onChange={(e) => set("currencies", e.target.value)} />
          <Field label={t("geo.timezones")} hint={t("geo.editor.zoneHint")} list="kk-timezones" value={f.timezones} onChange={(e) => set("timezones", e.target.value)} />
          <Field label={t("geo.mcc")} hint={t("geo.editor.listHint", { example: "234, 235" })} value={f.mcc_codes} onChange={(e) => set("mcc_codes", e.target.value)} />
        </div>
        <datalist id="kk-timezones">{(zones.data ?? []).map((z) => <option key={z} value={z} />)}</datalist>

        <div className="flex flex-wrap gap-6">
          <Check label={t("geo.forSale")} hint={t("geo.editor.forSaleHint")} checked={f.is_active} onChange={(v) => set("is_active", v)} />
          <Check label={t("geo.popular")} hint={t("geo.editor.popularHint")} checked={f.is_popular} onChange={(v) => set("is_popular", v)} />
        </div>

        <fieldset>
          <legend className="mb-2 text-sm font-medium text-slate-700">{t("geo.regions")}</legend>
          <div className="flex flex-wrap gap-2">
            {regions.map((r) => {
              const on = f.region_ids.includes(r.id);
              return (
                <button key={r.id} type="button" onClick={() => toggleRegion(r.id)} aria-pressed={on}
                  className={cx("inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition", on ? "border-brand bg-brand/10 text-slate-900" : "border-slate-200 text-slate-600 hover:border-slate-300")}>
                  <span className="h-2 w-2 rounded-full" style={{ background: r.color ?? "#94a3b8" }} />{names.region(r)}
                </button>
              );
            })}
          </div>
        </fieldset>

        <label className="block">
          <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("geo.editor.notes")}</span>
          <textarea value={f.notes} onChange={(e) => set("notes", e.target.value)} rows={3}
            className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
        </label>

        {save.error && <Alert>{save.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={save.isPending}>{c ? t("common.saveChanges") : t("common.create")}</Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- import from the old system

function ImportDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const status = useQuery({ queryKey: geoKeys.legacy, queryFn: () => call(api.GET("/api/v1/geo/legacy")) });
  const run = useMutation({
    mutationFn: (apply: boolean) => call(api.POST("/api/v1/geo/legacy/import", { params: { query: { apply } } })),
    onSuccess: (r) => {
      if (r.applied) void qc.invalidateQueries({ queryKey: ["geo"] });
    },
  });
  const r = run.data;

  return (
    <Modal title={t("geo.import.title")} onClose={onClose} wide>
      <div className="space-y-4 text-sm">
        <p className="text-slate-600">{t("geo.import.intro")}</p>
        {status.isPending && <Spinner />}
        {status.data && !status.data.configured && (
          <Alert tone="info">
            <p>{t("geo.import.notConfigured")}</p>
            <pre className="mt-2 overflow-x-auto rounded bg-white/70 p-2 text-xs">{"LEGACY_DB_HOST=\nLEGACY_DB_PORT=3306\nLEGACY_DB_USER=\nLEGACY_DB_PASSWORD=\nLEGACY_DB_NAME="}</pre>
          </Alert>
        )}
        {status.data?.configured && (
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-slate-700">
            {t("geo.import.source", { database: status.data.database ?? "", host: status.data.host ?? "" })}
          </p>
        )}
        {run.error && <Alert>{run.error.message}</Alert>}
        {r && (
          <div className="space-y-3">
            <Alert tone={r.applied ? "success" : "info"}>{r.applied ? t("geo.import.done") : t("geo.import.previewNote")}</Alert>
            <ul className="grid gap-2 sm:grid-cols-2">
              <Result label={t("geo.import.matched")} value={r.countries_matched} />
              <Result label={t("geo.import.switchedOff")} value={r.countries_switched_off.length} detail={r.countries_switched_off.join(", ")} />
              <Result label={t("geo.import.mcc")} value={r.mcc_countries} />
              <Result label={t("geo.import.callingCodes")} value={r.calling_codes_filled} />
              <Result label={t("geo.import.regionsNew")} value={r.regions_created.length} detail={r.regions_created.join(", ")} />
              <Result label={t("geo.import.regionsUpdated")} value={r.regions_updated.length} detail={r.regions_updated.join(", ")} />
              <Result label={t("geo.import.membersAdded")} value={r.region_countries_added} />
              <Result label={t("geo.import.unmatched")} value={r.countries_unmatched.length} detail={r.countries_unmatched.join(", ")} warn={r.countries_unmatched.length > 0} />
            </ul>
            {r.warnings.length > 0 && <Alert tone="info">{t("geo.import.missingTables", { tables: r.warnings.map((w) => w.replace("missing_table:", "")).join(", ") })}</Alert>}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.close")}</Button>
          {status.data?.configured && (
            r && !r.applied
              ? <Button busy={run.isPending} onClick={() => run.mutate(true)}>{t("geo.import.apply")}</Button>
              : <Button variant={r?.applied ? "secondary" : "primary"} busy={run.isPending} onClick={() => run.mutate(false)}>{t("geo.import.preview")}</Button>
          )}
        </div>
      </div>
    </Modal>
  );
}

function Result({ label, value, detail, warn }: { label: string; value: number; detail?: string; warn?: boolean }) {
  return (
    <li className={cx("rounded-lg border px-3 py-2", warn ? "border-amber-200 bg-amber-50" : "border-slate-200")}>
      <div className="flex items-baseline justify-between gap-2"><span className="text-slate-600">{label}</span><span className="text-lg font-semibold tabular-nums">{value}</span></div>
      {detail && <p className="mt-0.5 line-clamp-3 text-xs text-slate-500">{detail}</p>}
    </li>
  );
}

export type { Country };
