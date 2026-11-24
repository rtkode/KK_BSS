import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowLeft, ArrowUp, Lock, Plus, Wand2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Button, Card, Spinner, cx } from "@/ui";
import { useCountries } from "@/modules/geo/geo";
import { MarketsPicker, type Taken } from "@/modules/network/MarketsPicker";
import { supplierKeys } from "@/modules/suppliers/suppliers";
import { colorOf, s2pKeys, simCount, useS2P, useSupplierOptions } from "./s2p";

type Part = { supplier_id: string; countries: string[] };

/**
 * A profile's services: the suppliers it uses (their order is the order of the ICCIDs on each
 * SIM) and, on the map, the countries each one serves. A country has one supplier only.
 */
export function ProfileEditor() {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { s2pId, profileId } = useParams();
  const q = useS2P(s2pId);
  const options = useSupplierOptions();
  const countries = useCountries();
  const profile = q.data?.profiles.find((p) => p.id === profileId);
  const [parts, setParts] = useState<Part[] | null>(null);
  const [active, setActive] = useState(0);
  const [adding, setAdding] = useState("");

  const current: Part[] = parts ?? profile?.suppliers.map((x) => ({ supplier_id: x.supplier_id, countries: x.countries })) ?? [];
  const dirty = parts !== null;
  const locked = !!profile && simCount(profile) > 0;
  const byId = useMemo(() => new Map((options.data ?? []).map((o) => [o.id, o])), [options.data]);
  const nameOf = (id: string) => byId.get(id)?.name ?? profile?.suppliers.find((x) => x.supplier_id === id)?.name ?? id;
  const sel = current[Math.min(active, current.length - 1)];
  const selIndex = sel ? current.indexOf(sel) : -1;

  const taken = useMemo<Taken>(() => {
    const m: Taken = new Map();
    current.forEach((p, i) => {
      if (i === selIndex) return;
      for (const iso of p.countries) m.set(iso, { label: nameOf(p.supplier_id), color: colorOf(i + 1) });
    });
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, selIndex, byId]);

  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/s2p/{s2p_id}/profiles/{profile_id}/services", {
      params: { path: { s2p_id: s2pId!, profile_id: profileId! } }, body: { suppliers: current },
    })),
    onSuccess: (saved) => {
      qc.setQueryData(s2pKeys.one(saved.id), saved);
      void qc.invalidateQueries({ queryKey: s2pKeys.list });
      void qc.invalidateQueries({ queryKey: supplierKeys.all });
      setParts(null);
    },
  });

  if (q.isPending || options.isPending) return <Spinner />;
  if (q.error || !q.data || !profile) return <Alert>{q.error?.message ?? t("errors.not_found")}</Alert>;
  const s2p = q.data;
  const edit = (next: Part[]) => setParts(next);
  const move = (i: number, d: -1 | 1) => {
    const next = [...current];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    edit(next);
    setActive(i + d);
  };
  const free = (options.data ?? []).filter((o) => !current.some((p) => p.supplier_id === o.id));
  const assigned = current.reduce((a, p) => a + p.countries.length, 0);
  const own = sel ? byId.get(sel.supplier_id)?.coverage ?? [] : [];
  const allowed = new Set(own);
  const outside = sel ? sel.countries.filter((iso) => !own.includes(iso)) : [];
  const fromCoverage = own.filter((iso) => !taken.has(iso) && !sel?.countries.includes(iso));

  return (
    <>
      <PageHeader title={t("s2p.editor.title", { name: profile.name })} subtitle={s2p.name} actions={(
        <Button variant="secondary" onClick={() => nav(`/s2p/${s2p.id}`)}><ArrowLeft className="h-4 w-4" /> {t("s2p.editor.back")}</Button>
      )} />
      <p className="mb-4 max-w-3xl text-sm text-slate-600">{t("s2p.editor.intro")}</p>
      {locked && <div className="mb-4"><Alert tone="info"><span className="inline-flex items-center gap-1.5"><Lock className="h-4 w-4" />{t("s2p.editor.locked")}</span></Alert></div>}

      <div className="grid gap-5 lg:grid-cols-[19rem_minmax(0,1fr)]">
        <Card title={t("s2p.editor.suppliers")}>
          <ol className="space-y-2">
            {current.map((p, i) => {
              const o = byId.get(p.supplier_id);
              return (
                <li key={p.supplier_id}>
                  <div role="button" tabIndex={0} aria-pressed={i === selIndex}
                    onClick={() => setActive(i)} onKeyDown={(e) => { if (e.key === "Enter") setActive(i); }}
                    className={cx("flex cursor-pointer items-center gap-2 rounded-xl px-3 py-2 ring-1 transition",
                      i === selIndex ? "bg-brand/5 ring-brand/50" : "ring-slate-200 hover:ring-slate-300")}>
                    <span className="size-3 shrink-0 rounded-sm" style={{ background: colorOf(i + 1) }} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-slate-900">{nameOf(p.supplier_id)}</div>
                      <div className="text-xs text-slate-500">{t("s2p.iccidN", { n: i + 1 })} · {t("s2p.countries", { count: p.countries.length })}
                        {o && o.status !== "active" && <> · {t(`suppliers.status.${o.status}`)}</>}</div>
                    </div>
                    {!locked && (
                      <span className="flex shrink-0 items-center">
                        <button type="button" aria-label={t("s2p.editor.up")} disabled={i === 0} onClick={(e) => { e.stopPropagation(); move(i, -1); }}
                          className="rounded p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30"><ArrowUp className="h-3.5 w-3.5" /></button>
                        <button type="button" aria-label={t("s2p.editor.down")} disabled={i === current.length - 1} onClick={(e) => { e.stopPropagation(); move(i, 1); }}
                          className="rounded p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30"><ArrowDown className="h-3.5 w-3.5" /></button>
                        <button type="button" aria-label={t("common.remove")} onClick={(e) => { e.stopPropagation(); edit(current.filter((_, j) => j !== i)); setActive(0); }}
                          className="rounded p-0.5 text-slate-400 hover:text-red-600"><X className="h-3.5 w-3.5" /></button>
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
          {current.length === 0 && <p className="text-sm text-slate-500">{t("s2p.editor.noneYet")}</p>}
          {!locked && current.length < 8 && (
            <div className="mt-3">
              <label className="sr-only" htmlFor="add-supplier">{t("s2p.editor.add")}</label>
              <select id="add-supplier" value={adding} className="w-full rounded-lg border border-slate-300 px-2 py-2 text-sm"
                onChange={(e) => {
                  const id = e.target.value;
                  if (!id) return;
                  edit([...current, { supplier_id: id, countries: [] }]);
                  setActive(current.length);
                  setAdding("");
                }}>
                <option value="">+ {t("s2p.editor.add")}</option>
                {free.map((o) => <option key={o.id} value={o.id}>{o.name} ({o.code}) · {t("s2p.countries", { count: o.coverage.length })}</option>)}
              </select>
            </div>
          )}
          <p className="mt-4 text-xs text-slate-500">{t("s2p.editor.orderHint")}</p>
          <div className="mt-4 border-t border-slate-100 pt-3 text-sm text-slate-700">{t("s2p.editor.total", { count: assigned })}</div>
        </Card>

        <Card title={sel ? t("s2p.editor.countriesOf", { name: nameOf(sel.supplier_id) }) : t("s2p.editor.map")}
          actions={sel && fromCoverage.length > 0 && (
            <Button variant="secondary" onClick={() => edit(current.map((p, i) => (i === selIndex ? { ...p, countries: [...p.countries, ...fromCoverage] } : p)))}>
              <Wand2 className="h-4 w-4" /> {t("s2p.editor.fromCoverage", { count: fromCoverage.length })}
            </Button>
          )}>
          {sel ? (
            <MarketsPicker countries={countries.data ?? []} value={sel.countries} taken={taken} color={colorOf(selIndex + 1)}
              allowed={allowed} notAllowedLabel={t("s2p.map.notServed", { name: nameOf(sel.supplier_id) })}
              onChange={(next) => edit(current.map((p, i) => (i === selIndex ? { ...p, countries: next } : p)))} />
          ) : (
            <div className="grid place-items-center rounded-xl border border-dashed border-slate-300 py-16 text-sm text-slate-500">
              <Plus className="mb-2 h-5 w-5" />{t("s2p.editor.pickFirst")}
            </div>
          )}
          {sel && own.length === 0 && <div className="mt-3"><Alert tone="info">{t("s2p.editor.noCoverage", { name: nameOf(sel.supplier_id) })}</Alert></div>}
          {outside.length > 0 && <div className="mt-3"><Alert>{t("s2p.editor.outside", { list: outside.slice(0, 12).join(", "), count: outside.length })}</Alert></div>}
        </Card>
      </div>

      {save.error && <div className="mt-4"><Alert>{save.error.message}</Alert></div>}
      {save.isSuccess && !dirty && <div className="mt-4"><Alert tone="success">{t("s2p.editor.saved")} <Link className="font-medium underline" to={`/suppliers/${profile.id}/rates`}>{t("s2p.editor.nextRates")}</Link></Alert></div>}
      <div className="sticky bottom-0 mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-paper/95 py-3 backdrop-blur">
        {dirty && <span className="mr-auto text-sm text-amber-700">{t("s2p.editor.unsaved")}</span>}
        <Button variant="secondary" disabled={!dirty} onClick={() => setParts(null)}>{t("s2p.editor.undo")}</Button>
        <Button busy={save.isPending} disabled={!dirty || current.length === 0} onClick={() => save.mutate()}>{t("common.save")}</Button>
      </div>
    </>
  );
}
