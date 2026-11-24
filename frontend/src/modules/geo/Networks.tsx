import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, RadioTower, Trash2, X } from "lucide-react";
import { useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Field, Spinner, cx } from "@/ui";

export type Network = Schemas["NetworkOut"];
const TECHS = ["2G", "3G", "4G", "5G", "LTE-M", "NB-IoT"] as const;

export const networkKeys = {
  all: ["geo", "networks"] as const,
  country: (iso2: string) => ["geo", "networks", iso2] as const,
};

/** The mobile networks of one country (Jio, Airtel, ...), for pickers and the country page. */
export function useNetworks(iso2: string | null | undefined) {
  return useQuery({
    queryKey: networkKeys.country(iso2 ?? ""),
    enabled: !!iso2,
    staleTime: 60_000,
    queryFn: () => call(api.GET("/api/v1/geo/networks", { params: { query: { country: iso2! } } })),
  });
}

/** Every network, grouped by country, for rate card editors that cover many countries. */
export function useAllNetworks() {
  const q = useQuery({ queryKey: networkKeys.all, staleTime: 60_000, queryFn: () => call(api.GET("/api/v1/geo/networks")) });
  const byCountry = new Map<string, Network[]>();
  for (const n of q.data ?? []) if (n.is_active) byCountry.set(n.country_iso2, [...(byCountry.get(n.country_iso2) ?? []), n]);
  return byCountry;
}

/** A datalist of a country's networks for a free-text network field (new names are kept). */
export function NetworkOptions({ id, networks }: { id: string; networks: Network[] | undefined }) {
  return (
    <datalist id={id}>
      {(networks ?? []).map((n) => <option key={n.id} value={n.name}>{n.mccmnc.join(", ")}</option>)}
    </datalist>
  );
}

type Draft = { id?: string; name: string; mccmnc: string; technologies: string[]; is_active: boolean };
const blank: Draft = { name: "", mccmnc: "", technologies: [], is_active: true };

/** Country page: its networks, with add / edit / remove for master data managers. */
export function NetworksSection({ iso2, canManage }: { iso2: string; canManage: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const q = useNetworks(iso2);
  const [draft, setDraft] = useState<Draft | null>(null);
  const done = () => {
    setDraft(null);
    void qc.invalidateQueries({ queryKey: networkKeys.all });
  };
  const save = useMutation({
    mutationFn: (d: Draft) => {
      const body = {
        country_iso2: iso2, name: d.name, technologies: d.technologies, is_active: d.is_active,
        mccmnc: d.mccmnc.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean),
      };
      return d.id
        ? call(api.PUT("/api/v1/geo/networks/{network_id}", { params: { path: { network_id: d.id } }, body }))
        : call(api.POST("/api/v1/geo/networks", { body }));
    },
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: (id: string) => call(api.DELETE("/api/v1/geo/networks/{network_id}", { params: { path: { network_id: id } } })),
    onSuccess: done,
  });

  return (
    <section>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
          <RadioTower className="h-3.5 w-3.5" /> {t("geo.networks.title")}
        </h3>
        {canManage && !draft && (
          <button type="button" onClick={() => { save.reset(); setDraft(blank); }} className="inline-flex items-center gap-1 text-xs font-medium text-brand-ink hover:underline">
            <Plus className="h-3.5 w-3.5" /> {t("geo.networks.add")}
          </button>
        )}
      </div>
      {q.isPending && <Spinner />}
      {q.data && q.data.length === 0 && !draft && <p className="text-sm text-slate-500">{t("geo.networks.none")}</p>}
      <ul className="grid gap-1.5 sm:grid-cols-2">
        {q.data?.map((n) => (
          <li key={n.id} className={cx("flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm", !n.is_active && "opacity-60")}>
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium text-slate-800">{n.name}</div>
              <div className="flex flex-wrap gap-1 text-xs text-slate-500">
                {n.mccmnc.length > 0 && <span className="font-mono">{n.mccmnc.join(" · ")}</span>}
                {n.technologies.map((x) => <Badge key={x}>{x}</Badge>)}
                {!n.is_active && <span>{t("geo.networks.off")}</span>}
              </div>
            </div>
            {canManage && (
              <>
                <button type="button" aria-label={t("common.edit")} className="rounded p-1 text-slate-400 hover:bg-white hover:text-slate-700"
                  onClick={() => { save.reset(); setDraft({ id: n.id, name: n.name, mccmnc: n.mccmnc.join(", "), technologies: n.technologies, is_active: n.is_active }); }}>
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button type="button" aria-label={t("common.remove")} className="rounded p-1 text-slate-400 hover:bg-white hover:text-red-700"
                  onClick={() => remove.mutate(n.id)}><Trash2 className="h-3.5 w-3.5" /></button>
              </>
            )}
          </li>
        ))}
      </ul>
      {draft && (
        <form className="mt-3 space-y-3 rounded-xl border border-slate-200 p-3"
          onSubmit={(e) => { e.preventDefault(); save.mutate(draft); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("geo.networks.name")} value={draft.name} required autoFocus placeholder="Jio"
              onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            <Field label={t("geo.networks.mccmnc")} hint={t("geo.networks.mccmncHint")} value={draft.mccmnc} placeholder="40405, 40410"
              onChange={(e) => setDraft({ ...draft, mccmnc: e.target.value })} />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {TECHS.map((x) => {
              const on = draft.technologies.includes(x);
              return (
                <button key={x} type="button" aria-pressed={on}
                  onClick={() => setDraft({ ...draft, technologies: on ? draft.technologies.filter((y) => y !== x) : [...draft.technologies, x] })}
                  className={cx("rounded-full px-2.5 py-0.5 text-xs font-medium ring-1", on ? "bg-brand/10 text-brand-ink ring-brand/40" : "bg-white text-slate-600 ring-slate-200")}>
                  {x}
                </button>
              );
            })}
            <label className="ml-auto flex items-center gap-1.5 text-xs text-slate-600">
              <input type="checkbox" checked={draft.is_active} onChange={(e) => setDraft({ ...draft, is_active: e.target.checked })} />
              {t("geo.networks.inUse")}
            </label>
          </div>
          {save.error && <Alert>{save.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setDraft(null)}><X className="h-4 w-4" /> {t("common.cancel")}</Button>
            <Button type="submit" busy={save.isPending}>{t("common.save")}</Button>
          </div>
        </form>
      )}
      {remove.error && <div className="mt-2"><Alert>{remove.error.message}</Alert></div>}
    </section>
  );
}

/**
 * A rate line's network: free text with the country's known networks offered. Picking a known
 * network also fills its MCC-MNC when it has just one and none is typed yet.
 */
export function NetworkInput({ iso2, value, mccmnc, networks, onChange, className, placeholder }: {
  iso2: string; value: string; mccmnc: string; networks: Map<string, Network[]>;
  onChange: (patch: { network: string; mccmnc?: string }) => void; className?: string; placeholder?: string;
}) {
  const list = networks.get(iso2) ?? [];
  const id = `nets-${iso2 || "none"}`;
  return (
    <>
      <input value={value} maxLength={80} placeholder={placeholder} list={list.length ? id : undefined} className={className}
        onChange={(e) => {
          const name = e.target.value;
          const known = list.find((n) => n.name.toLowerCase() === name.trim().toLowerCase());
          onChange(known && !mccmnc && known.mccmnc.length === 1 ? { network: name, mccmnc: known.mccmnc[0] } : { network: name });
        }} />
      {list.length > 0 && <NetworkOptions id={id} networks={list} />}
    </>
  );
}

/** The first of a country's known networks not used yet (`used`: lower-case names, "" = all). */
export function nextNetwork(list: Network[], used: Set<string>): Network | undefined {
  return list.find((n) => !used.has(n.name.toLowerCase()));
}

/**
 * A rate line's network as a drop-down of the country's known networks, leaving out the ones
 * other lines of the same country already price (`taken`, lower-case names; "" is "all
 * networks"), with "Other…" to type one that isn't listed. A country with no known networks
 * gets the free-text box.
 */
export function NetworkSelect({ iso2, value, mccmnc, networks, taken, onChange, className }: {
  iso2: string; value: string; mccmnc: string; networks: Map<string, Network[]>; taken: Set<string>;
  onChange: (patch: { network: string; mccmnc: string }) => void; className?: string;
}) {
  const t = useT();
  const list = networks.get(iso2) ?? [];
  const known = list.find((n) => n.name.toLowerCase() === value.trim().toLowerCase());
  const [typing, setTyping] = useState(false);
  if (!list.length || typing || (value.trim() !== "" && !known)) {
    return (
      <div className="flex items-center gap-1">
        <NetworkInput iso2={iso2} value={value} mccmnc={mccmnc} networks={networks} placeholder={t("suppliers.rates.allNetworks")}
          onChange={(p) => onChange({ mccmnc, ...p })} className={className} />
        {list.length > 0 && (
          <button type="button" aria-label={t("suppliers.rates.pickNetwork")} title={t("suppliers.rates.pickNetwork")}
            onClick={() => { setTyping(false); onChange({ network: "", mccmnc: "" }); }}
            className="shrink-0 rounded p-1 text-slate-400 hover:text-slate-700"><X className="h-3.5 w-3.5" /></button>
        )}
      </div>
    );
  }
  const free = (name: string) => name.toLowerCase() === value.trim().toLowerCase() || !taken.has(name.toLowerCase());
  return (
    <select value={known?.name ?? ""} aria-label={t("suppliers.rates.network")} className={className}
      onChange={(e) => {
        const v = e.target.value;
        if (v === "__other") { setTyping(true); onChange({ network: "", mccmnc: "" }); return; }
        const n = list.find((x) => x.name === v);
        onChange({ network: v, mccmnc: n?.mccmnc.length === 1 ? n.mccmnc[0]! : "" });
      }}>
      {free("") && <option value="">{t("suppliers.rates.allNetworks")}</option>}
      {list.filter((n) => free(n.name)).map((n) => <option key={n.id} value={n.name}>{n.name}</option>)}
      <option value="__other">{t("suppliers.rates.otherNetwork")}</option>
    </select>
  );
}
