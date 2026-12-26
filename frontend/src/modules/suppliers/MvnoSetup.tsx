import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CardSim, MapPin, Pencil, Plus, Signal } from "lucide-react";
import { useMemo, useState } from "react";
import { api, call, ApiError } from "@/api/client";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { FirmConfirm, Segments, useMvnoChanged } from "@/modules/mvno/mvno";
import { MvnoSupplierPanel } from "@/modules/mvno/PackagesPage";
import { Alert, Button, Select, cx } from "@/ui";
import { supplierKeys, type Supplier } from "./suppliers";

export type RatePart = "travel" | "mvno";

/** Step 4 of a supplier with travel eSIMs and MVNO plans: one part for each. */
export function RateParts({ s, value, onChange, countries }: { s: Supplier; value: RatePart; onChange: (p: RatePart) => void; countries: number }) {
  const t = useT();
  const geo = useCountries();
  const names = useGeoNames();
  const home = geo.data?.find((c) => c.iso2 === s.mvno_country);
  const parts = [
    { key: "travel" as const, icon: CardSim, title: t(s.supply_types?.includes("travel") ? "supply.long.travel" : "supply.long.iot"), text: t("suppliers.parts.travelText"), state: t("suppliers.parts.countries", { count: countries }), ok: countries > 0 },
    { key: "mvno" as const, icon: Signal, title: t("supply.long.local"), text: t("suppliers.parts.mvnoText"), state: home ? names.country(home) : t("suppliers.parts.noCountry"), ok: !!s.mvno_country },
  ];
  return (
    <div role="tablist" aria-label={t("supply.label")} data-tour="wizard-rate-parts" className="flex flex-col gap-3 sm:flex-row">
      {parts.map((p) => (
        <button key={p.key} type="button" role="tab" aria-selected={value === p.key} onClick={() => onChange(p.key)}
          className={cx("flex-1 rounded-2xl border p-4 text-left transition", value === p.key ? "border-brand bg-brand/5 ring-2 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
          <span className="flex items-center gap-2 font-semibold text-slate-900"><p.icon className="h-4 w-4 shrink-0" />{p.title}</span>
          <span className="mt-1 block text-sm text-slate-600">{p.text}</span>
          <span className={cx("mt-2 inline-flex rounded-full px-2 py-0.5 text-xs font-medium", p.ok ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800")}>{p.state}</span>
        </button>
      ))}
    </div>
  );
}

/** The MVNO part: the one country the supplier operates in, then its plans and roaming costs. */
export function MvnoSetup({ s, missing }: { s: Supplier; missing: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const changed = useMvnoChanged();
  const mayRates = !!useMe().data?.permissions.includes("mvno.packages");
  const countries = useCountries();
  const names = useGeoNames();
  const [changing, setChanging] = useState(false);
  const [view, setView] = useState<"packages" | "roaming">("packages");
  const [adding, setAdding] = useState(false);
  const list = useMemo(() => [...(countries.data ?? [])].sort((a, b) => names.country(a).localeCompare(names.country(b))), [countries.data, names]);
  const label = (iso2: string) => { const c = list.find((x) => x.iso2 === iso2); return c ? names.country(c) : iso2; };
  const save = useMutation({
    mutationFn: (x: { iso2: string; confirm: boolean }) => call(api.PUT("/api/v1/suppliers/{supplier_id}/mvno-country", {
      params: { path: { supplier_id: s.id } }, body: { country_iso2: x.iso2, confirm_live: x.confirm },
    })),
    onSuccess: (saved) => {
      qc.setQueryData(supplierKeys.one(saved.id), saved);
      void qc.invalidateQueries({ queryKey: supplierKeys.list });
      changed();
      setChanging(false);
    },
  });
  const firm = save.error instanceof ApiError && save.error.status === 409;
  const wanted = save.variables?.iso2 ?? "";
  const home = s.mvno_country;
  return (
    <div className="space-y-6">
      <section data-tour="wizard-mvno-country">
        <h3 className="text-sm font-semibold text-slate-900">{t("suppliers.mvno.country")}</h3>
        <p className="mb-3 text-xs text-slate-500">{t("suppliers.mvno.countryHint")}</p>
        {home && !changing ? (
          <div className="flex flex-wrap items-center gap-4 rounded-2xl border border-emerald-200 bg-emerald-50/60 px-4 py-3">
            <Flag iso2={home} className="h-7 w-10 rounded" />
            <span className="text-xl font-semibold text-slate-900">{label(home)}</span>
            <button type="button" onClick={() => { save.reset(); setChanging(true); }} className="ml-auto inline-flex items-center gap-1 text-sm font-medium text-brand-ink hover:underline"><Pencil className="h-3.5 w-3.5" /> {t("suppliers.mvno.change")}</button>
          </div>
        ) : (
          <div className="flex flex-wrap items-end gap-3">
            <Select className="w-full sm:w-80" label={t("suppliers.mvno.pick")} name="mvno_country" value={save.isPending ? wanted : home ?? ""} disabled={save.isPending || countries.isPending}
              onChange={(e) => { if (e.target.value && e.target.value !== home) save.mutate({ iso2: e.target.value, confirm: false }); }}
              options={[{ value: "", label: "—" }, ...list.map((c) => ({ value: c.iso2, label: names.country(c) }))]} />
            {changing && <Button type="button" variant="secondary" onClick={() => setChanging(false)}>{t("common.cancel")}</Button>}
          </div>
        )}
        {missing && !home && <div className="mt-3"><Alert>{t("suppliers.mvno.needed")}</Alert></div>}
        {save.error && !firm && <div className="mt-3"><Alert>{save.error.message}</Alert></div>}
      </section>
      {home && mayRates && (
        <section className="space-y-4" data-tour="wizard-mvno-rates">
          <div className="flex flex-wrap items-center gap-3">
            <Segments value={view} onChange={setView} label={t("supply.long.local")}
              options={[{ value: "packages", label: t("mvno.packages.tab") }, { value: "roaming", label: t("mvno.roaming.tab") }]} />
            {view === "packages" && <Button type="button" className="ml-auto" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> {t("mvno.packages.add")}</Button>}
          </div>
          <MvnoSupplierPanel supplierId={s.id} view={view} adding={adding} onAdded={() => setAdding(false)} />
        </section>
      )}
      {!home && <div className="flex items-center gap-3 rounded-xl border border-dashed border-slate-300 p-6 text-sm text-slate-500"><MapPin className="h-5 w-5 shrink-0" />{t("suppliers.mvno.first")}</div>}
      {home && !mayRates && <p className="text-sm text-slate-500">{t("suppliers.mvno.noRight")}</p>}
      {firm && <FirmConfirm title={t("suppliers.mvno.confirmTitle", { country: label(wanted) })} intro={t("suppliers.mvno.confirmIntro", { country: label(wanted) })} name={s.name} go={t("common.save")}
        busy={save.isPending} onConfirm={() => save.mutate({ iso2: wanted, confirm: true })} onClose={() => save.reset()} />}
    </div>
  );
}
