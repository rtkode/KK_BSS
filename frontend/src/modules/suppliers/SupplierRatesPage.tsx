import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, FilePlus2, Globe2, Pencil, Plus, Search, Table2, Upload } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Segments } from "@/modules/mvno/mvno";
import { MvnoSupplierPanel } from "@/modules/mvno/PackagesPage";
import { PriceListButton } from "@/modules/mvno/PriceListImport";
import { Alert, Button, Card, Modal, Select, Spinner, cx } from "@/ui";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { AddRatesDialog, servedBy } from "./AddRatesDialog";
import { RateSheetImport } from "./SetupRateImport";
import { RateMap } from "./RateMap";
import {
  DownloadMenu, ModeChoice, supplierTemplateUrl, RATE_FIELDS, Segmented, StateBadge, cardExportUrl, exportUrl, fmtDay, fmtRate, rateKeys, today,
  useEffectiveRates, useRateCards, useRateRights, type EffectiveLine, type RateField, NoDataChip, SupplierRef,
} from "./rates";
import { SupplierCharges } from "./SupplierCharges";
import { StatusBadge, SupplyTabs, SupplyTypePicker, mainSupply, useSupplier, useSupplierRights } from "./suppliers";

/** One supplier's rate card: the rates in force on a day (table or map), and its versions. */
export function SupplierRatesPage() {
  const t = useT();
  const nav = useNavigate();
  const { supplierId } = useParams();
  const [params, setParams] = useSearchParams();
  const on = params.get("on") || today();
  const view = (params.get("view") as "table" | "map") || "table";
  const show = params.get("show") === "gaps" ? "gaps" : "all";
  const set = (k: string, v: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const rights = useRateRights();
  const sup = useSupplier(supplierId);
  // A supplier of several types (travel, local, ...) keeps rates per type: ?type= picks one.
  const types = sup.data?.supply_types ?? [];
  const supply = params.get("type") && types.includes(params.get("type")!) ? params.get("type")! : mainSupply(types);
  // The MVNO tab opens on the supplier's monthly packages and roaming costs (the MVNO module's
  // own); rates per MB for local plans, as every supplier type has them, are its third view.
  const mayMvno = !!useMe().data?.permissions.includes("mvno.packages");
  const mvno = supply === "local" && mayMvno;
  const maySetUp = useSupplierRights().manage;
  const part = !mvno || params.get("mvno") === "usage" ? "usage" : params.get("mvno") === "roaming" ? "roaming" : "packages";
  const [addPackage, setAddPackage] = useState(false);
  const eff = useEffectiveRates(supplierId, on, types.length > 1 ? supply : undefined);
  const allCards = useRateCards(supplierId);
  const cards = { ...allCards, data: allCards.data?.filter((c) => (c.supply_type ?? "travel") === supply) };
  const countries = useCountries();
  const names = useGeoNames();
  const [q, setQ] = useState("");
  const [metric, setMetric] = useState<RateField>("data_per_mb");
  const [importing, setImporting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [adding, setAdding] = useState<EffectiveLine[] | null>(null);
  const [country, setCountry] = useState<string | null>(null);

  const nameOf = (iso2: string) => {
    const c = countries.data?.find((x) => x.iso2 === iso2);
    return c ? names.country(c) : iso2;
  };
  const lines = eff.data?.lines ?? [];
  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    return lines
      .map((l) => ({ ...l, cname: nameOf(l.country_iso2) }))
      .filter((l) => !n || [l.cname, l.country_iso2, l.network, l.mccmnc].join(" ").toLowerCase().includes(n))
      .sort((a, b) => a.cname.localeCompare(b.cname) || a.network.localeCompare(b.network));
  }, [lines, q, countries.data, names]);

  // Map value per country: the country line, else the lowest network line.
  const perCountry = useMemo(() => {
    const m: Record<string, EffectiveLine[]> = {};
    for (const l of lines) (m[l.country_iso2] ??= []).push(l);
    return m;
  }, [lines]);
  const mapValues = useMemo(() => {
    const out: Record<string, number | null> = {};
    for (const [iso2, ls] of Object.entries(perCountry)) {
      const base = ls.find((l) => !l.network && !l.mccmnc);
      const vals = (base?.[metric] != null ? [base[metric]] : ls.map((l) => l[metric])).filter((v): v is number => v != null);
      out[iso2] = vals.length ? Math.min(...vals) : null;
    }
    return out;
  }, [perCountry, metric]);

  // ?edit=AF (Modify on the rate card master): open this supplier's rate change for that
  // country, its current lines filled in, once the rates in force are known.
  const editIso = params.get("edit")?.toUpperCase() ?? null;
  const cameFromMaster = params.get("from") === "master";
  // ?from_day=2026-12-01 (Add rate on CDR usage without a rate): start the rate from that day.
  const [fromDay, setFromDay] = useState<string | null>(null);
  useEffect(() => {
    if (!editIso || !eff.data || !sup.data) return;
    if (rights.manage) {
      const ls = eff.data.lines.filter((l) => l.country_iso2 === editIso);
      setAdding(ls.length ? ls : [{ country_iso2: editIso, network: "", mccmnc: "", notes: null, card_id: "", version: 0, effective_from: on, currency: eff.data.currencies[0] ?? sup.data.currency ?? "USD" }]);
    } else setCountry(editIso);
    const day = params.get("from_day");
    if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) setFromDay(day);
    setParams((p) => { const n = new URLSearchParams(p); n.delete("edit"); n.delete("from_day"); return n; }, { replace: true });
  }, [editIso, eff.data, sup.data, rights.manage]); // eslint-disable-line react-hooks/exhaustive-deps

  if (sup.isPending) return <Spinner />;
  if (sup.error || !sup.data) return <Alert>{sup.error?.message}</Alert>;
  const s = sup.data;
  const currency = eff.data?.currencies[0] ?? s.currency ?? "USD";
  const current = (cards.data ?? []).filter((c) => c.state === "current");
  const latest = current.reduce<(typeof current)[number] | null>((a, c) => (!a || c.effective_from > a.effective_from ? c : a), null);
  const drafts = (cards.data ?? []).filter((c) => c.state === "draft");
  const missing = new Set(eff.data?.coverage_missing ?? []);
  const nets = lines.filter((l) => l.network || l.mccmnc).length;

  const gapsOn = show === "gaps" && missing.size > 0;
  const showGaps = (on: boolean) => setParams((p) => {
    const n = new URLSearchParams(p);
    if (on) { n.set("show", "gaps"); n.delete("view"); } else n.delete("show");
    return n;
  }, { replace: true });
  const gapRows = [...missing].map((iso2) => ({ iso2, cname: nameOf(iso2) }))
    .filter((g) => { const n = q.trim().toLowerCase(); return !n || `${g.cname} ${g.iso2}`.toLowerCase().includes(n); })
    .sort((a, b) => a.cname.localeCompare(b.cname));

  const tiles: { label: string; value: string | number; sub: string | null; warn?: boolean; filter?: "all" | "gaps" }[] = [
    { label: t("suppliers.rates.tiles.countries"), value: Object.keys(perCountry).length, sub: nets ? t("suppliers.rates.tiles.networks", { count: nets }) : null, filter: "all" },
    { label: t("suppliers.rates.tiles.version"), value: latest ? `v${latest.version}` : "—", sub: latest ? t("suppliers.rates.tiles.since", { date: fmtDay(latest.effective_from) }) : null },
    { label: t("suppliers.rates.tiles.next"), value: eff.data?.next_change ? fmtDay(eff.data.next_change.effective_from) : "—", sub: eff.data?.next_change ? `v${eff.data.next_change.version}` : t("suppliers.rates.tiles.noneScheduled") },
    { label: t("suppliers.rates.tiles.gaps"), value: missing.size, sub: t("suppliers.rates.tiles.gapsHint"), warn: missing.size > 0, filter: missing.size > 0 ? "gaps" : undefined },
  ];

  return (
    <>
      <PageHeader refresh back={cameFromMaster ? { to: "/suppliers/rates" } : { to: `/suppliers/${s.id}`, label: s.name }}
        title={t("suppliers.rates.title", { name: s.short_name || s.name })}
        subtitle={t(part === "usage" ? "suppliers.rates.subtitle" : "mvno.onSupplier.subtitle")}
        actions={part !== "usage" ? <><PriceListButton suppliers={[{ id: s.id, name: s.name }]} />{part === "packages" && <Button onClick={() => setAddPackage(true)}><Plus className="h-4 w-4" /> {t("mvno.packages.add")}</Button>}</> : (
          <>
            <DownloadMenu href={exportUrl(s.id, on)} />
            {rights.manage && <Button variant="secondary" onClick={() => setCreating(true)}><FilePlus2 className="h-4 w-4" /> {t("suppliers.rates.newVersion")}</Button>}
            {rights.manage && <DownloadMenu href={supplierTemplateUrl(s.id)} label={t("suppliers.rates.templateButton")} />}
            {rights.manage && <Button variant="secondary" onClick={() => setImporting(true)}><Upload className="h-4 w-4" /> {t("suppliers.rates.import")}</Button>}
            {rights.manage && <Button onClick={() => setAdding([])}><Plus className="h-4 w-4" /> {t("suppliers.rates.add.button")}</Button>}
          </>
        )}
      />
      <SupplyTabs types={types} value={supply} onChange={(v) => set("type", v === mainSupply(types) ? null : v)} />
      {mvno && (
        <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <Segments value={part} onChange={(v) => set("mvno", v === "packages" ? null : v)} label={t("supply.long.local")}
            options={[{ value: "packages", label: t("mvno.packages.tab") }, { value: "roaming", label: t("mvno.roaming.tab") }, { value: "usage", label: t("mvno.onSupplier.usage") }]} />
          <Link to={`/mvno/packages?supplier=${s.id}${part === "roaming" ? "&view=roaming" : ""}`} className="text-sm font-medium text-brand hover:underline">{t("mvno.onSupplier.open")}</Link>
          <span className="ml-auto flex items-center gap-2 text-sm text-slate-700">
            {s.mvno_country ? <><Flag iso2={s.mvno_country} className="h-3.5 w-5 rounded-[2px]" /> {t("suppliers.mvno.operates", { country: nameOf(s.mvno_country) })}</> : t("suppliers.parts.noCountry")}
            {maySetUp && <Link to={`/suppliers/${s.id}/setup?step=coverage&part=mvno`} className="font-medium text-brand hover:underline">{t(s.mvno_country ? "suppliers.mvno.change" : "suppliers.mvno.pick")}</Link>}
          </span>
        </div>
      )}
      <div className="mb-5 flex flex-wrap items-center gap-2 text-sm text-slate-600">
        <StatusBadge status={s.status} />
        <span className="font-mono text-xs text-slate-500">{s.code}</span>
        {part === "usage" && <span className="text-xs text-slate-500">· {t("suppliers.rates.units")}</span>}
      </div>

      {part !== "usage" ? <MvnoSupplierPanel supplierId={s.id} view={part} adding={addPackage} onAdded={() => setAddPackage(false)} /> : <>
      {drafts.length > 0 && rights.manage && (
        <div className="mb-4"><Alert tone="info">
          {t("suppliers.rates.draftsWaiting", { count: drafts.length })}{" "}
          {drafts.map((d) => <Link key={d.id} className="ml-1 font-medium text-brand-ink hover:underline" to={`/suppliers/${s.id}/rates/${d.id}`}>v{d.version}</Link>)}
        </Alert></div>
      )}

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((x) => {
          const body = (
            <>
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{x.label}</div>
              <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{x.value}</div>
              {x.sub && <div className="text-xs text-slate-500">{x.sub}</div>}
            </>
          );
          const box = cx("rounded-2xl border bg-white px-4 py-3 text-left", x.warn ? "border-amber-300" : "border-slate-200");
          if (!x.filter || (x.filter === "all" && !gapsOn)) return <div key={x.label} className={box}>{body}</div>;
          const active = x.filter === "gaps" && gapsOn;
          return (
            <button key={x.label} type="button" aria-pressed={x.filter === "gaps" ? active : undefined}
              title={x.filter === "gaps" && !active ? t("suppliers.rates.tileFilter") : undefined}
              onClick={() => showGaps(x.filter === "gaps" ? !active : false)}
              className={cx(box, "transition hover:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
                x.warn ? "hover:border-amber-400" : "hover:border-slate-300", active && "bg-amber-50 ring-2 ring-amber-300")}>
              {body}
            </button>
          );
        })}
      </div>

      <SupplierCharges supplierId={s.id} supplyType={supply} canManage={rights.manage} />

      <Card>
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <Segmented label={t("suppliers.rates.view")} value={view} onChange={(v) => set("view", v === "table" ? null : v)} options={[
            { value: "table", label: t("suppliers.rates.table"), icon: <Table2 className="h-4 w-4" /> },
            { value: "map", label: t("suppliers.rates.map.title"), icon: <Globe2 className="h-4 w-4" /> },
          ]} />
          <label className="text-sm">
            <span className="mb-1 flex items-center gap-1 font-medium text-slate-700"><CalendarClock className="h-3.5 w-3.5" />{t("suppliers.rates.on")}</span>
            <input type="date" value={on} onChange={(e) => set("on", e.target.value && e.target.value !== today() ? e.target.value : null)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
          </label>
          {view === "map" ? (
            <Select label={t("suppliers.rates.colourBy")} value={metric} onChange={(e) => setMetric(e.target.value as RateField)} className="w-48"
              options={RATE_FIELDS.map((f) => ({ value: f, label: t(`suppliers.rates.field.${f}`) }))} />
          ) : (
            <label className="relative min-w-[12rem] flex-1">
              <span className="sr-only">{t("suppliers.rates.search")}</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("suppliers.rates.search")}
                className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
            </label>
          )}
        </div>

        {gapsOn && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <span>{t("suppliers.rates.gapsShowing", { count: missing.size })}</span>
            <button type="button" onClick={() => showGaps(false)} className="ml-auto font-medium text-brand-ink hover:underline">{t("suppliers.rates.showAll")}</button>
          </div>
        )}
        {eff.isPending && <Spinner />}
        {eff.error && <Alert>{eff.error.message}</Alert>}
        {eff.data && gapsOn && view === "table" && (
          <div className="-mx-2 max-h-[34rem] overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(226,232,240)]">
                <tr>
                  <th className="px-2 py-2">{t("suppliers.rates.country")}</th>
                  <th className="px-2 py-2" colSpan={RATE_FIELDS.length + 1} />
                  {rights.manage && <th className="px-2 py-2" />}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {gapRows.map((g) => (
                  <tr key={g.iso2} className="cursor-pointer hover:bg-slate-50" onClick={() => setCountry(g.iso2)}>
                    <td className="px-2 py-2"><span className="inline-flex items-center gap-2"><Flag iso2={g.iso2} className="h-3 w-4" /><span className="font-medium text-slate-900">{g.cname}</span><span className="font-mono text-xs text-slate-400">{g.iso2}</span></span></td>
                    <td className="px-2 py-2 text-amber-700" colSpan={RATE_FIELDS.length + 1}>{t("suppliers.rates.map.servedNoRate")}</td>
                    {rights.manage && (
                      <td className="px-2 py-2 text-right" onClick={(e) => e.stopPropagation()}>
                        <Button variant="secondary" onClick={() => setAdding([{ country_iso2: g.iso2, network: "", mccmnc: "", notes: null, card_id: "", version: 0, effective_from: on, currency }])}>
                          <Plus className="h-4 w-4" /> {t("suppliers.rates.add.button")}
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
                {gapRows.length === 0 && <tr><td colSpan={RATE_FIELDS.length + 3} className="py-8 text-center text-slate-500">{t("suppliers.rates.noMatch")}</td></tr>}
              </tbody>
            </table>
          </div>
        )}
        {eff.data && !gapsOn && lines.length === 0 && (
          <div className="rounded-xl border border-dashed border-slate-300 px-6 py-10 text-center">
            <p className="font-medium text-slate-800">{t("suppliers.rates.empty")}</p>
            <p className="mt-1 text-sm text-slate-500">{t("suppliers.rates.emptyHint")}</p>
            {rights.manage && (
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <Button onClick={() => setAdding([])}><Plus className="h-4 w-4" /> {t("suppliers.rates.add.button")}</Button>
                <Button variant="secondary" onClick={() => setImporting(true)}><Upload className="h-4 w-4" /> {t("suppliers.rates.import")}</Button>
                <DownloadMenu href={supplierTemplateUrl(s.id)} label={t("suppliers.rates.templateButton")} />
              </div>
            )}
          </div>
        )}
        {eff.data && !gapsOn && lines.length > 0 && view === "table" && (
          <div className="-mx-2 max-h-[34rem] overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 z-10 bg-white text-xs uppercase tracking-wide text-slate-500 shadow-[0_1px_0_rgb(226,232,240)]">
                <tr>
                  <th className="px-2 py-2">{t("suppliers.rates.country")}</th>
                  <th className="px-2 py-2">{t("suppliers.rates.network")}</th>
                  {RATE_FIELDS.map((f) => <th key={f} className="px-2 py-2 text-right">{t(`suppliers.rates.field.${f}`)}</th>)}
                  <th className="hidden px-2 py-2 md:table-cell">{t("suppliers.rates.from")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((l) => (
                  <tr key={`${l.country_iso2}|${l.network}|${l.mccmnc}`} className="cursor-pointer hover:bg-slate-50" onClick={() => setCountry(l.country_iso2)}>
                    <td className="px-2 py-2"><span className="inline-flex items-center gap-2"><Flag iso2={l.country_iso2} className="h-3 w-4" /><span className="font-medium text-slate-900">{l.cname}</span>{l.data_per_mb == null && <NoDataChip />}</span>
                      {l.supplier_ref && <span className="block pl-6"><SupplierRef value={l.supplier_ref} /></span>}</td>
                    <td className="px-2 py-2 text-slate-600">{l.network || (l.mccmnc ? "" : <span className="text-slate-400">{t("suppliers.rates.allNetworks")}</span>)}{l.mccmnc && <span className="ml-1 font-mono text-xs text-slate-500">{l.mccmnc}</span>}</td>
                    {RATE_FIELDS.map((f) => <td key={f} className={cx("px-2 py-2 text-right tabular-nums", l[f] == null ? "text-slate-400" : "text-slate-900")}>{fmtRate(l[f], l.currency)}</td>)}
                    <td className="hidden whitespace-nowrap px-2 py-2 text-xs text-slate-500 md:table-cell">v{l.version} · {fmtDay(l.effective_from)}</td>
                  </tr>
                ))}
                {rows.length === 0 && <tr><td colSpan={7} className="py-8 text-center text-slate-500">{t("suppliers.rates.noMatch")}</td></tr>}
              </tbody>
            </table>
          </div>
        )}
        {eff.data && lines.length > 0 && view === "map" && (
          <RateMap values={mapValues} flagged={missing} selected={country} onSelect={setCountry}
            format={(v) => fmtRate(v, currency)}
            tooltip={(iso2) => {
              const ls = perCountry[iso2];
              return (
                <div>
                  <div className="mb-1 flex items-center gap-2 font-medium text-slate-900"><Flag iso2={iso2} className="h-3 w-4" />{nameOf(iso2)}</div>
                  {!ls && <div className="text-xs text-slate-500">{missing.has(iso2) ? t("suppliers.rates.map.servedNoRate") : t("suppliers.rates.map.noRate")}</div>}
                  {ls && (
                    <dl className="grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5 text-xs">
                      {RATE_FIELDS.map((f) => {
                        const vals = ls.map((l) => l[f]).filter((v): v is number => v != null);
                        return [
                          <dt key={`${f}k`} className={cx("text-slate-500", f === metric && "font-semibold text-slate-800")}>{t(`suppliers.rates.field.${f}`)}</dt>,
                          <dd key={`${f}v`} className="text-right tabular-nums text-slate-900">{vals.length ? fmtRate(Math.min(...vals), ls[0]!.currency) : "—"}</dd>,
                        ];
                      })}
                    </dl>
                  )}
                  {ls && ls.length > 1 && <div className="mt-1 text-[0.7rem] text-slate-500">{t("suppliers.rates.map.lowest", { count: ls.length })}</div>}
                </div>
              );
            }} />
        )}
        {eff.data && (eff.data.coverage_missing.length > 0 || eff.data.not_in_coverage.length > 0) && (
          <div className="mt-4 space-y-1 text-sm">
            {eff.data.coverage_missing.length > 0 && (
              <p className="text-amber-800">{t("suppliers.rates.gaps", { count: eff.data.coverage_missing.length })}: {eff.data.coverage_missing.slice(0, 12).map(nameOf).join(", ")}{eff.data.coverage_missing.length > 12 ? " …" : ""}</p>
            )}
            {eff.data.not_in_coverage.length > 0 && (
              <p className="text-slate-600">{t("suppliers.rates.notCovered", { count: eff.data.not_in_coverage.length })}: {eff.data.not_in_coverage.slice(0, 12).map(nameOf).join(", ")}</p>
            )}
          </div>
        )}
      </Card>

      <div className="mt-6">
        <Card title={t("suppliers.rates.versions")}>
          {cards.isPending && <Spinner />}
          {cards.data?.length === 0 && <p className="text-sm text-slate-500">{t("suppliers.rates.noVersions")}</p>}
          {cards.data && cards.data.length > 0 && (
            <div className="-mx-2 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-2 py-2">{t("suppliers.rates.version")}</th>
                    <th className="px-2 py-2">{t("suppliers.rates.effective")}</th>
                    <th className="hidden px-2 py-2 sm:table-cell">{t("suppliers.rates.kind")}</th>
                    <th className="hidden px-2 py-2 text-right md:table-cell">{t("suppliers.rates.lines")}</th>
                    <th className="hidden px-2 py-2 lg:table-cell">{t("suppliers.rates.source")}</th>
                    <th className="px-2 py-2">{t("suppliers.rates.stateLabel")}</th>
                    <th className="px-2 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {cards.data.map((c) => (
                    <tr key={c.id} className="cursor-pointer hover:bg-slate-50" onClick={() => nav(`/suppliers/${s.id}/rates/${c.id}`)}>
                      <td className="px-2 py-2.5"><span className="font-semibold text-slate-900">v{c.version}</span>{c.name && <span className="ml-2 text-slate-600">{c.name}</span>}</td>
                      <td className="whitespace-nowrap px-2 py-2 text-slate-700">{fmtDay(c.effective_from)}<span className="ml-1 text-xs text-slate-500">{c.currency}</span></td>
                      <td className="hidden px-2 py-2 text-slate-600 sm:table-cell">{t(`suppliers.rates.mode.${c.mode}`)}</td>
                      <td className="hidden px-2 py-2 text-right tabular-nums text-slate-700 md:table-cell">{c.lines}<span className="ml-1 text-xs text-slate-500">({t("suppliers.rates.countriesShort", { count: c.countries })})</span></td>
                      <td className="hidden max-w-[16rem] truncate px-2 py-2 text-xs text-slate-500 lg:table-cell" title={c.source_file ?? undefined}>{t(`suppliers.rates.sourceKind.${c.source}`)}{c.source_file ? ` · ${c.source_file}` : ""}</td>
                      <td className="px-2 py-2"><StateBadge state={c.state} /></td>
                      <td className="px-2 py-2 text-right" onClick={(e) => e.stopPropagation()}>
                        <a className="text-xs font-medium text-brand-ink hover:underline" href={cardExportUrl(s.id, c.id)("xlsx")}>{t("suppliers.rates.excel")}</a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      </>}

      {importing && <RateSheetImport supplier={s} supplyType={supply} onClose={() => setImporting(false)} />}
      {creating && <NewVersionDialog supplierId={s.id} currency={currency} on={on} supplyType={supply} types={types} onClose={() => setCreating(false)} />}
      {country && <CountryHistory supplierId={s.id} iso2={country} name={nameOf(country)} onClose={() => setCountry(null)}
        onChange={rights.manage ? () => {
          const ls = perCountry[country];
          setAdding(ls?.length ? ls : [{ country_iso2: country, network: "", mccmnc: "", notes: null, card_id: "", version: 0, effective_from: on, currency }]);
          setCountry(null);
        } : undefined} />}
      {adding && <AddRatesDialog supplierId={s.id} supplyType={supply} supplierName={s.name} currency={currency} current={lines} start={adding} startDay={fromDay ?? undefined} coverage={servedBy(s)} onClose={() => { setAdding(null); setFromDay(null); }} />}
    </>
  );
}

function NewVersionDialog({ supplierId, currency, on, supplyType, types, onClose }: { supplierId: string; currency: string; on: string; supplyType: string; types: string[]; onClose: () => void }) {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [form, setForm] = useState({ name: "", mode: "full" as "full" | "partial", effective_from: on > today() ? on : today(), currency, copy_from: "current", supply_type: supplyType });
  const create = useMutation({
    mutationFn: () => call(api.POST("/api/v1/suppliers/{supplier_id}/rate-cards", { params: { path: { supplier_id: supplierId } }, body: { ...form, publish: false, confirm_live: false, copy_from: form.mode === "partial" || form.copy_from === "file" ? "none" : form.copy_from } })),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: rateKeys.all });
      nav(`/suppliers/${supplierId}/rates/${c.id}${form.copy_from === "file" ? "?import=1" : ""}`);
    },
  });
  return (
    <Modal title={t("suppliers.rates.newVersion")} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
        <SupplyTypePicker types={types} value={form.supply_type} onChange={(v) => setForm({ ...form, supply_type: v })} />
        <ModeChoice value={form.mode} onChange={(mode) => setForm({ ...form, mode })} />
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.effective")}</span>
            <input type="date" required value={form.effective_from} onChange={(e) => setForm({ ...form, effective_from: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></label>
          <label className="text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.currency")}</span>
            <input value={form.currency} maxLength={3} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm uppercase" /></label>
        </div>
        <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.name")}</span>
          <input value={form.name} maxLength={120} placeholder={t("suppliers.rates.namePlaceholder")} onChange={(e) => setForm({ ...form, name: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></label>
        <Select label={t("suppliers.rates.startFrom")} value={form.mode === "partial" && form.copy_from === "current" ? "none" : form.copy_from} onChange={(e) => setForm({ ...form, copy_from: e.target.value })}
          options={[
            ...(form.mode === "full" ? [{ value: "current", label: t("suppliers.rates.startCurrent") }] : []),
            { value: "none", label: t("suppliers.rates.startEmpty") },
            { value: "file", label: t("suppliers.rates.startFile") },
          ]} />
        {create.error && <Alert>{create.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={create.isPending}>{t(form.copy_from === "file" ? "suppliers.rates.createDraftImport" : "suppliers.rates.createDraft")}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Every version's rates for one country, newest first. */
function CountryHistory({ supplierId, iso2, name, onClose, onChange }: { supplierId: string; iso2: string; name: string; onClose: () => void; onChange?: () => void }) {
  const t = useT();
  const h = useQuery({
    queryKey: rateKeys.history(supplierId, iso2),
    queryFn: () => call(api.GET("/api/v1/suppliers/{supplier_id}/rates/history", { params: { path: { supplier_id: supplierId }, query: { country: iso2 } } })),
  });
  return (
    <Modal title={t("suppliers.rates.historyTitle", { country: name })} onClose={onClose} wide>
      {onChange && <div className="mb-4 flex justify-end"><Button onClick={onChange}><Pencil className="h-4 w-4" /> {t("suppliers.rates.add.changeCountry")}</Button></div>}
      {h.isPending && <Spinner />}
      {h.error && <Alert>{h.error.message}</Alert>}
      {h.data?.length === 0 && <p className="text-sm text-slate-500">{t("suppliers.rates.noHistory")}</p>}
      <ol className="space-y-3">
        {h.data?.map((v) => (
          <li key={v.card_id} className="rounded-xl border border-slate-200 p-3">
            <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              <Link to={`/suppliers/${supplierId}/rates/${v.card_id}`} className="font-semibold text-slate-900 hover:underline">v{v.version}</Link>
              <span className="text-slate-600">{fmtDay(v.effective_from)}</span>
              <StateBadge state={v.state} />
              <span className="text-xs text-slate-500">{t(`suppliers.rates.mode.${v.mode}`)}</span>
            </div>
            {v.lines.length === 0 ? <p className="text-xs text-slate-500">{t("suppliers.rates.notInVersion")}</p> : (
              <table className="w-full text-xs">
                <tbody>
                  {v.lines.map((l) => (
                    <tr key={l.id ?? l.network}>
                      <td className="py-1 pr-2 text-slate-600">{l.network || l.mccmnc || t("suppliers.rates.allNetworks")}</td>
                      {RATE_FIELDS.map((f) => (
                        <td key={f} className="py-1 pl-2 text-right tabular-nums"><span className="block text-[0.65rem] text-slate-400">{t(`suppliers.rates.field.${f}`)}</span>{fmtRate(l[f], v.currency)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </li>
        ))}
      </ol>
    </Modal>
  );
}
