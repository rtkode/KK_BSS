import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { iconFor } from "@/app/icons";
import { LANGUAGES, useT } from "@/i18n";
import { Alert, Badge, Button, Check, Field, Modal, Select, Spinner, cx } from "@/ui";
import { CONTINENTS, Flag, useCanManageMasters, useCountries, useGeoNames, useRegions, type Country, type Region } from "./geo";

const REGION_ICONS = ["globe", "map", "map-pin", "flag", "plane", "building-2", "star", "layers"];
const KINDS = ["global", "continent", "custom"] as const;

/** Master data > Regions: groups of countries that eSIM packages are sold in. */
export function RegionsPage() {
  const t = useT();
  const names = useGeoNames();
  const canManage = useCanManageMasters();
  const regions = useRegions();
  const countries = useCountries();
  const [editing, setEditing] = useState<Region | "new" | null>(null);

  return (
    <>
      <PageHeader refresh
        title={t("geo.regionsPage.title")}
        subtitle={t("geo.regionsPage.subtitle")}
        actions={canManage && <Button onClick={() => setEditing("new")}><Plus className="h-4 w-4" /> {t("geo.regionsPage.add")}</Button>}
      />
      {(regions.isPending || countries.isPending) && <Spinner />}
      {regions.error && <Alert>{regions.error.message}</Alert>}
      {regions.data && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {regions.data.map((r) => {
            const Icon = iconFor(r.icon);
            return (
              <button key={r.id} type="button" onClick={() => setEditing(r)}
                className={cx("group relative overflow-hidden rounded-2xl border border-slate-200 bg-white p-5 text-left transition hover:-translate-y-0.5 hover:shadow-md", !r.is_active && "opacity-60")}>
                <span className="absolute inset-x-0 top-0 h-1" style={{ background: r.color ?? "#94a3b8" }} />
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white" style={{ background: r.color ?? "#64748b" }}>
                    <Icon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h3 className="truncate font-semibold text-slate-900">{names.region(r)}</h3>
                      {!r.is_active && <Badge>{t("geo.regionsPage.hidden")}</Badge>}
                    </div>
                    <p className="font-mono text-xs text-slate-500">{r.code} · {t(`geo.kinds.${r.kind}`)}</p>
                  </div>
                  <span className="text-right">
                    <span className="block text-2xl font-semibold tabular-nums text-slate-900">{r.countries.length}</span>
                    <span className="block text-[0.65rem] uppercase tracking-wide text-slate-500">{t("geo.stats.countries")}</span>
                  </span>
                </div>
                {r.description && <p className="mt-3 line-clamp-2 text-sm text-slate-600">{r.description}</p>}
                <div className="mt-4 flex flex-wrap gap-1">
                  {r.countries.slice(0, 18).map((iso2) => <Flag key={iso2} iso2={iso2} className="h-3.5 w-5" />)}
                  {r.countries.length > 18 && <span className="text-xs text-slate-400">+{r.countries.length - 18}</span>}
                </div>
              </button>
            );
          })}
        </div>
      )}
      {editing && countries.data && (
        <RegionEditor region={editing === "new" ? null : editing} canManage={canManage} countries={countries.data} onClose={() => setEditing(null)} />
      )}
    </>
  );
}

function RegionEditor({ region, canManage, countries, onClose }: { region: Region | null; canManage: boolean; countries: Country[]; onClose: () => void }) {
  const t = useT();
  const names = useGeoNames();
  const qc = useQueryClient();
  const others = LANGUAGES.filter((l) => l.code !== "en");
  const [f, setF] = useState({
    code: region?.code ?? "", name: region?.name ?? "", translations: { ...(region?.translations ?? {}) } as Record<string, string>,
    kind: region?.kind ?? "custom", description: region?.description ?? "", icon: region?.icon ?? "map",
    color: region?.color ?? "#2563eb", is_active: region?.is_active ?? true,
  });
  const [picked, setPicked] = useState<Set<string>>(() => new Set(region?.countries ?? []));
  const [q, setQ] = useState("");
  const [onlyPicked, setOnlyPicked] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));

  const done = () => {
    void qc.invalidateQueries({ queryKey: ["geo"] });
    onClose();
  };
  const save = useMutation({
    mutationFn: () => {
      const body: Schemas["RegionForm"] = { ...f, countries: [...picked] };
      return region
        ? call(api.PUT("/api/v1/geo/regions/{region_id}", { params: { path: { region_id: region.id } }, body }))
        : call(api.POST("/api/v1/geo/regions", { body }));
    },
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/geo/regions/{region_id}", { params: { path: { region_id: region!.id } } })),
    onSuccess: done,
  });

  const grouped = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = countries
      .filter((c) => !onlyPicked || picked.has(c.iso2))
      .filter((c) => !needle || `${c.name} ${names.country(c)} ${c.iso2} ${c.iso3}`.toLowerCase().includes(needle));
    return CONTINENTS.map((ct) => ({ continent: ct, list: list.filter((c) => c.continent === ct).sort((a, b) => names.country(a).localeCompare(names.country(b))) }))
      .filter((g) => g.list.length > 0);
  }, [countries, q, onlyPicked, picked, names]);

  const toggle = (iso2: string) => setPicked((s) => { const n = new Set(s); if (n.has(iso2)) n.delete(iso2); else n.add(iso2); return n; });
  const addMany = (list: Country[], on: boolean) => setPicked((s) => { const n = new Set(s); list.forEach((c) => (on ? n.add(c.iso2) : n.delete(c.iso2))); return n; });
  const readOnly = !canManage;
  const title = region ? names.region(region) : t("geo.regionsPage.add");

  return (
    <Modal title={title} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <fieldset disabled={readOnly} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("geo.regionsPage.name")} value={f.name} required onChange={(e) => set("name", e.target.value)} />
            <Field label={t("geo.regionsPage.code")} hint={t("geo.regionsPage.codeHint")} value={f.code} required onChange={(e) => set("code", e.target.value.toUpperCase())} />
            {others.map((l) => (
              <Field key={l.code} label={t("geo.regionsPage.nameIn", { language: l.name })} value={f.translations[l.code] ?? ""}
                onChange={(e) => set("translations", { ...f.translations, [l.code]: e.target.value })} />
            ))}
            <Select label={t("geo.regionsPage.kind")} value={f.kind} onChange={(e) => set("kind", e.target.value)}
              options={KINDS.map((k) => ({ value: k, label: t(`geo.kinds.${k}`) }))} />
          </div>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("geo.regionsPage.description")}</span>
            <textarea value={f.description} rows={2} onChange={(e) => set("description", e.target.value)}
              className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
          </label>
          <div className="flex flex-wrap items-end gap-5">
            <div>
              <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("geo.regionsPage.icon")}</span>
              <div className="flex gap-1">
                {REGION_ICONS.map((name) => {
                  const Icon = iconFor(name);
                  return (
                    <button key={name} type="button" aria-label={name} aria-pressed={f.icon === name} onClick={() => set("icon", name)}
                      className={cx("flex h-9 w-9 items-center justify-center rounded-lg border", f.icon === name ? "border-brand bg-brand/10" : "border-slate-200 hover:border-slate-300")}>
                      <Icon className="h-4 w-4" />
                    </button>
                  );
                })}
              </div>
            </div>
            <label>
              <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("geo.regionsPage.color")}</span>
              <input type="color" value={f.color} onChange={(e) => set("color", e.target.value)} className="h-9 w-14 cursor-pointer rounded-lg border border-slate-200 bg-white p-1" />
            </label>
            <Check label={t("geo.regionsPage.active")} hint={t("geo.regionsPage.activeHint")} checked={f.is_active} onChange={(v) => set("is_active", v)} disabled={readOnly} />
          </div>
        </fieldset>

        <section className="rounded-xl border border-slate-200">
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3">
            <span className="text-sm font-medium text-slate-800">{t("geo.regionsPage.countriesPicked", { count: picked.size })}</span>
            <label className="relative ml-auto">
              <span className="sr-only">{t("geo.countries.search")}</span>
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("geo.countries.search")}
                className="w-44 rounded-lg border border-slate-300 py-1.5 pl-8 pr-2 text-sm outline-none focus:border-brand" />
            </label>
            <Check label={t("geo.regionsPage.onlyPicked")} checked={onlyPicked} onChange={setOnlyPicked} />
          </div>
          <div className="max-h-80 space-y-3 overflow-y-auto p-3">
            {grouped.map((g) => {
              const allOn = g.list.every((c) => picked.has(c.iso2));
              return (
                <div key={g.continent}>
                  <div className="mb-1 flex items-center justify-between">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{names.continent(g.continent)}</h4>
                    {!readOnly && (
                      <button type="button" className="text-xs font-medium text-brand-ink hover:underline" onClick={() => addMany(g.list, !allOn)}>
                        {allOn ? t("geo.regionsPage.removeAll") : t("geo.regionsPage.addAll")}
                      </button>
                    )}
                  </div>
                  <div className="grid gap-x-3 gap-y-0.5 sm:grid-cols-2 lg:grid-cols-3">
                    {g.list.map((c) => (
                      <label key={c.iso2} className={cx("flex items-center gap-2 rounded px-1.5 py-1 text-sm", !readOnly && "cursor-pointer hover:bg-slate-50")}>
                        <input type="checkbox" className="h-3.5 w-3.5 accent-[var(--brand-primary)]" checked={picked.has(c.iso2)} disabled={readOnly} onChange={() => toggle(c.iso2)} />
                        <Flag iso2={c.iso2} className="h-3 w-4" />
                        <span className="truncate">{names.country(c)}</span>
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
            {grouped.length === 0 && <p className="py-4 text-center text-sm text-slate-500">{t("geo.countries.none")}</p>}
          </div>
        </section>

        {(save.error || remove.error) && <Alert>{(save.error ?? remove.error)!.message}</Alert>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {region && canManage && (
            confirmDelete
              ? <Button type="button" variant="danger" busy={remove.isPending} onClick={() => remove.mutate()} className="mr-auto">{t("geo.regionsPage.confirmDelete")}</Button>
              : <Button type="button" variant="secondary" onClick={() => setConfirmDelete(true)} className="mr-auto"><Trash2 className="h-4 w-4" /> {t("common.delete")}</Button>
          )}
          <Button type="button" variant="secondary" onClick={onClose}>{readOnly ? t("common.close") : t("common.cancel")}</Button>
          {!readOnly && <Button type="submit" busy={save.isPending}>{region ? t("common.saveChanges") : t("common.create")}</Button>}
        </div>
      </form>
    </Modal>
  );
}
