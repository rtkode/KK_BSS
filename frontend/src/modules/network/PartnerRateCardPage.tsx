import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, CheckCircle2, Copy, MapPin, RefreshCw, Rocket, Save, Search, Trash2, Undo2, Wand2, X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ApiError, api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Button, Card, Check, Modal, Spinner, cx, fmtDate } from "@/ui";
import { Flag, useCountries, useGeoNames, useRegions } from "@/modules/geo/geo";
import { DownloadMenu } from "@/modules/suppliers/rates";
import { CardCharges, chargeState, chargesBelowCost, type ChargeEdits } from "./CardCharges";
import { LocationZonesDialog, RateZoneTag, ZoneMap, useLocationZones, zoneMap } from "./LocationZones";
import { partnerKeys, usePartner } from "./partners";
import {
  BANDS, BAND_STYLE, CardStatus, MarkupChip, RATE_FIELDS, bandOf, cardFileUrl, fmtMarkup, fmtNum, markupOf, prKeys, priceOf,
  readCell, roundTo, usePartnerCard, usePartnerRates, type Band, type PartnerCardDetail, type PartnerLine, type RateField, type Rule, type Values,
} from "./rates";

type Line = {
  key: string;
  id: string | null;
  country_iso2: string;
  network: string;
  mccmnc: string;
  supplier_id: string | null;
  cost: Values;
  sell: Values;
  rules: Partial<Record<RateField, Rule>>;
  notes: string | null;
  cost_now: Values | null;
};
type Action = "markup" | "amount" | "price" | "adjust_pct" | "adjust_amount" | "at_cost" | "round" | "stop";
const ACTIONS: Action[] = ["markup", "amount", "price", "adjust_pct", "adjust_amount", "at_cost", "round", "stop"];
const NEEDS_VALUE: Action[] = ["markup", "amount", "price", "adjust_pct", "adjust_amount"];
const PAGE = 150;

const vals = (v: Partial<Record<RateField, number | null | undefined>> | null | undefined): Values => ({
  data_per_mb: v?.data_per_mb ?? null, sms: v?.sms ?? null, voice_mo: v?.voice_mo ?? null, voice_mt: v?.voice_mt ?? null,
});

function toLines(c: PartnerCardDetail): Line[] {
  return c.lines.map((l: PartnerLine) => ({
    key: `${l.country_iso2}|${l.mccmnc}|${l.network.toLowerCase()}`,
    id: l.id, country_iso2: l.country_iso2, network: l.network, mccmnc: l.mccmnc, supplier_id: l.supplier_id ?? null,
    cost: vals(l.cost), sell: vals(l.sell), rules: { ...(l.rules as Partial<Record<RateField, Rule>>) }, notes: l.notes ?? null,
    cost_now: l.cost_now ? vals(l.cost_now) : null,
  }));
}

/** Apply one bulk change to the chosen services of some lines. Pure: returns new lines. */
function applyBulk(lines: Line[], keys: Set<string>, services: RateField[], action: Action, value: number, round: number | null): Line[] {
  return lines.map((ln) => {
    if (!keys.has(ln.key)) return ln;
    const sell = { ...ln.sell };
    const rules = { ...ln.rules };
    for (const s of services) {
      const cost = ln.cost[s];
      const cur = sell[s];
      const r = (x: number) => Math.max(0, roundTo(x, round ?? 6));
      switch (action) {
        case "markup":
        case "amount": {
          if (cost == null) break;
          const rule: Rule = { kind: action === "markup" ? "pct" : "amount", value, round };
          sell[s] = priceOf(cost, rule);
          rules[s] = rule;
          break;
        }
        case "at_cost":
          if (cost == null) break;
          sell[s] = cost;
          rules[s] = { kind: "pct", value: 0, round: null };
          break;
        case "price":
          sell[s] = r(value);
          delete rules[s];
          break;
        case "adjust_pct":
          if (cur == null) break;
          sell[s] = r(cur * (1 + value / 100));
          delete rules[s];
          break;
        case "adjust_amount":
          if (cur == null) break;
          sell[s] = r(cur + value);
          delete rules[s];
          break;
        case "round":
          if (cur == null || round == null) break;
          sell[s] = roundTo(cur, round);
          if (rules[s]) rules[s] = { ...rules[s]!, round };
          break;
        case "stop":
          sell[s] = null;
          delete rules[s];
          break;
      }
    }
    return { ...ln, sell, rules };
  });
}

function stats(lines: Line[], services: readonly RateField[]) {
  const bands: Record<Band, number> = { below: 0, zero: 0, low: 0, mid: 0, good: 0, high: 0, nocost: 0 };
  const marks: number[] = [];
  let priced = 0;
  let changed = 0;
  for (const ln of lines) {
    if (ln.cost_now) changed++;
    for (const s of services) {
      const b = bandOf(ln.cost[s], ln.sell[s]);
      if (!b) continue;
      priced++;
      bands[b]++;
      const m = markupOf(ln.cost[s], ln.sell[s]);
      if (m != null) marks.push(m);
    }
  }
  const belowLines = lines.filter((ln) => services.some((s) => bandOf(ln.cost[s], ln.sell[s]) === "below")).length;
  return {
    bands, priced, changed, belowLines,
    avg: marks.length ? marks.reduce((a, b) => a + b, 0) / marks.length : null,
    min: marks.length ? Math.min(...marks) : null,
    countries: new Set(lines.map((l) => l.country_iso2)).size,
  };
}

/** One partner rate card: every line's cost, selling price and margin, with fast bulk changes
 * while it is a draft, and activation. */
export function PartnerRateCardPage() {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { tenantId = "", cardId = "" } = useParams();
  const partner = usePartner(tenantId);
  const list = usePartnerRates(tenantId);
  const q = usePartnerCard(tenantId, cardId);
  const countries = useCountries();
  const regions = useRegions();
  const names = useGeoNames();

  const [lines, setLines] = useState<Line[]>([]);
  const [history, setHistory] = useState<Line[][]>([]);
  const [dirty, setDirty] = useState(false);
  const [meta, setMeta] = useState({ name: "", notes: "" });
  const [charges, setCharges] = useState<ChargeEdits>({});
  const [focus, setFocus] = useState<"all" | RateField>("all");
  const [search, setSearch] = useState("");
  const [region, setRegion] = useState("");
  const [band, setBand] = useState<"" | Band | "changed">("");
  const [supplier, setSupplier] = useState("");
  const [sort, setSort] = useState<"country" | "margin">("country");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(PAGE);
  const [activating, setActivating] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [zonesOpen, setZonesOpen] = useState(false);
  const zones = useLocationZones(tenantId);
  const zoneTags = useMemo(() => zoneMap(zones.data), [zones.data]);
  const linesRef = useRef<HTMLDivElement>(null);
  const chargesRef = useRef<HTMLDivElement>(null);

  const c = q.data;
  useEffect(() => {
    if (c) { setLines(toLines(c)); setHistory([]); setDirty(false); setMeta({ name: c.name ?? "", notes: c.notes ?? "" }); setCharges(chargeState(c.charges ?? [])); setSelected(new Set()); }
  }, [c]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const countryOf = useMemo(() => new Map((countries.data ?? []).map((x) => [x.iso2, x])), [countries.data]);
  const nameOf = (iso2: string) => { const x = countryOf.get(iso2); return x ? names.country(x) : iso2; };
  const supplierNames = useMemo(() => new Map((list.data?.suppliers ?? []).map((s) => [s.id, s.name])), [list.data]);
  const services: readonly RateField[] = focus === "all" ? RATE_FIELDS : [focus];

  const done = (x: PartnerCardDetail) => {
    qc.setQueryData(prKeys.card(tenantId, x.id), x);
    void qc.invalidateQueries({ queryKey: prKeys.list(tenantId) });
    void qc.invalidateQueries({ queryKey: partnerKeys.all });
  };
  const path = { tenant_id: tenantId, card_id: cardId };
  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/partners/{tenant_id}/rate-cards/{card_id}", {
      params: { path },
      body: {
        name: meta.name.trim() || null, notes: meta.notes.trim() || null,
        lines: lines.map((l) => ({ country_iso2: l.country_iso2, network: l.network, mccmnc: l.mccmnc, sell: l.sell, rules: l.rules, notes: l.notes })),
        charges,
      },
    })),
    onSuccess: (x) => { done(x); setNotice(t("prates.editor.saved")); },
  });
  const refresh = useMutation({
    mutationFn: () => call(api.POST("/api/v1/partners/{tenant_id}/rate-cards/{card_id}/refresh-costs", { params: { path } })),
    onSuccess: (r) => { done(r.card); setNotice(t("prates.editor.refreshed", { changed: r.changed, repriced: r.repriced, lost: r.lost_cost })); },
  });
  const copy = useMutation({
    mutationFn: () => call(api.POST("/api/v1/partners/{tenant_id}/rate-cards/{card_id}/copy", { params: { path }, body: { refresh_costs: true } })),
    onSuccess: (x) => { done(x); nav(`/network/${tenantId}/rate-cards/${x.id}`); },
  });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/partners/{tenant_id}/rate-cards/{card_id}", { params: { path } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: prKeys.all }); nav(`/network/${tenantId}?tab=rates`); },
  });

  const all = useMemo(() => stats(lines, RATE_FIELDS), [lines]);
  const view = useMemo(() => stats(lines, services), [lines, services]);
  const regionCountries = useMemo(() => {
    if (!region) return null;
    const r = regions.data?.find((x) => String(x.id) === region);
    return r ? new Set(r.countries) : null;
  }, [region, regions.data]);
  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    const out = lines.filter((ln) => {
      if (term && !(nameOf(ln.country_iso2).toLowerCase().includes(term) || ln.country_iso2.toLowerCase() === term
        || ln.network.toLowerCase().includes(term) || ln.mccmnc.includes(term))) return false;
      if (regionCountries && !regionCountries.has(ln.country_iso2)) return false;
      if (supplier && ln.supplier_id !== supplier) return false;
      if (band === "changed") return !!ln.cost_now;
      if (band) return services.some((s) => bandOf(ln.cost[s], ln.sell[s]) === band);
      return true;
    });
    const minMark = (ln: Line) => Math.min(...services.map((s) => {
      const b = bandOf(ln.cost[s], ln.sell[s]);
      return b == null || b === "nocost" ? Infinity : markupOf(ln.cost[s], ln.sell[s]) ?? Infinity;
    }));
    return out.sort((a, b) => sort === "margin" ? minMark(a) - minMark(b) || nameOf(a.country_iso2).localeCompare(nameOf(b.country_iso2))
      : nameOf(a.country_iso2).localeCompare(nameOf(b.country_iso2)) || a.network.localeCompare(b.network));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, search, regionCountries, supplier, band, services, sort, countryOf]);

  if (q.isPending || partner.isPending) return <Spinner />;
  if (q.error || !c) return <Alert>{q.error?.message ?? ""}</Alert>;
  const p = partner.data;
  const editable = c.editable && !!list.data?.can_manage;
  const manage = !!list.data?.can_manage;
  const active = list.data?.cards.find((x) => x.status === "active" && x.id !== c.id);

  // Lines the server says moved (charges make up the rest of cost_changes, some of them
  // possibly not on the card yet, so they show under Fixed charges or after Change prices).
  const movedLines = c.lines.filter((l) => l.cost_now).length;
  const movedCharges = Math.max(0, c.cost_changes - movedLines - c.new_lines);
  const showChanged = () => {
    if (movedLines > 0) { setSearch(""); setRegion(""); setSupplier(""); setBand("changed"); setLimit(PAGE); }
    const el = (movedLines > 0 ? linesRef : chargesRef).current;
    requestAnimationFrame(() => el?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  const change = (next: Line[]) => { setHistory((h) => [...h.slice(-29), lines]); setLines(next); setDirty(true); setNotice(null); };
  const undo = () => { const prev = history[history.length - 1]; if (prev) { setLines(prev); setHistory(history.slice(0, -1)); setDirty(history.length > 1 || dirty); } };
  const setCell = (key: string, s: RateField, text: string) => {
    const parsed = readCell(text);
    if (!parsed) return false;
    change(lines.map((ln) => {
      if (ln.key !== key) return ln;
      const sell = { ...ln.sell };
      const rules = { ...ln.rules };
      if (parsed.kind === "none") { sell[s] = null; delete rules[s]; }
      else if (parsed.kind === "price") { sell[s] = roundTo(parsed.value, 6); delete rules[s]; }
      else {
        if (ln.cost[s] == null) return ln;
        const rule: Rule = { kind: parsed.kind, value: parsed.value, round: rules[s]?.round ?? null };
        sell[s] = priceOf(ln.cost[s], rule);
        rules[s] = rule;
      }
      return { ...ln, sell, rules };
    }));
    return true;
  };
  const shownKeys = rows.map((r) => r.key);
  const allShownSelected = rows.length > 0 && shownKeys.every((k) => selected.has(k));
  const toggleAll = () => setSelected(allShownSelected ? new Set([...selected].filter((k) => !shownKeys.includes(k))) : new Set([...selected, ...shownKeys]));
  const toggle = (k: string) => { const n = new Set(selected); if (n.has(k)) n.delete(k); else n.add(k); setSelected(n); };
  const error = save.error ?? refresh.error ?? copy.error ?? remove.error;
  const multiSupplier = new Set(lines.map((l) => l.supplier_id).filter(Boolean)).size > 1;

  return (
    <>
      <PageHeader back={{ to: `/network/${tenantId}?tab=rates`, label: t("partners.tabs.rates"), fixed: true }}
        title={`${t("prates.editor.title")} v${c.version}${c.name ? ` · ${c.name}` : ""}`}
        subtitle={t("prates.editor.subtitle", { partner: p?.name ?? "", currency: c.currency, date: c.costs_on ?? "—" })}
        actions={
          <div className="flex flex-wrap gap-2">
            {(zones.data?.length ?? 0) > 0 && (
              <Button variant="secondary" onClick={() => setZonesOpen(true)} data-testid="open-location-zones"><MapPin className="size-4" />{t("prates.zones.open")}</Button>
            )}
            <DownloadMenu href={cardFileUrl(tenantId, c.id)} />
            {manage && c.status === "draft" && !c.activated_at && (
              confirmDelete
                ? <Button variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>{t("prates.editor.confirmDelete")}</Button>
                : <Button variant="secondary" onClick={() => setConfirmDelete(true)}><Trash2 className="size-4" />{t("prates.editor.delete")}</Button>
            )}
            {manage && c.status !== "draft" && <Button variant="secondary" busy={copy.isPending} onClick={() => copy.mutate()}><Copy className="size-4" />{t("prates.editor.copy")}</Button>}
            {editable && <Button variant="secondary" busy={refresh.isPending} disabled={dirty} title={dirty ? t("prates.editor.saveFirst") : undefined} onClick={() => refresh.mutate()}><RefreshCw className="size-4" />{t("prates.editor.refresh")}</Button>}
            {editable && <Button variant={dirty ? "primary" : "secondary"} disabled={!dirty} busy={save.isPending} onClick={() => save.mutate()}><Save className="size-4" />{t("prates.editor.save")}</Button>}
            {manage && c.status !== "active" && (
              <Button disabled={dirty} title={dirty ? t("prates.editor.saveFirst") : undefined} onClick={() => setActivating(true)}><Rocket className="size-4" />{t("prates.editor.activate")}</Button>
            )}
          </div>
        }
      />
      <div data-tour="prc-status" className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <CardStatus status={c.status} />
        <span className="text-xs text-slate-500">
          {c.status === "active" ? t("prates.editor.activeNote", { date: fmtDate(c.activated_at), who: c.activated_by ?? "" })
            : c.status === "inactive" ? t("prates.editor.inactiveNote", { date: fmtDate(c.retired_at) })
              : t("prates.editor.draftNote")}
        </span>
        {dirty && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">{t("prates.editor.unsaved")}</span>}
      </div>
      {error && <div className="mb-4"><Alert>{error.message}</Alert></div>}
      {notice && <div className="mb-4"><Alert tone="success">{notice}</Alert></div>}
      {c.cost_changes > 0 && (
        <div data-tour="prc-costs" className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-sky-50 px-4 py-3 text-sm text-sky-900 ring-1 ring-sky-200">
          <AlertTriangle className="size-4 shrink-0" />
          <span className="flex-1">
            {movedLines > 0 && (c.status === "draft" ? t("prates.editor.costsMovedDraft", { count: movedLines }) : t("prates.editor.costsMovedActive", { count: movedLines }))}
            {movedCharges > 0 && <>{movedLines > 0 && " "}{t(movedLines > 0 ? "prates.editor.chargesMovedToo" : "prates.editor.chargesMovedOnly", { count: movedCharges })}</>}
            {c.new_lines > 0 && <>{(movedLines > 0 || movedCharges > 0) && " "}{t("prates.editor.newLines", { count: c.new_lines })}</>}
          </span>
          {movedLines > 0 && band === "changed" ? (
            <button type="button" className="text-xs font-medium underline" onClick={() => setBand("")}>{t("prates.editor.showAllLines")}</button>
          ) : (
            <button type="button" className="text-xs font-medium underline" onClick={showChanged}>{t("prates.editor.showThem")}</button>
          )}
        </div>
      )}

      <div data-tour="prc-margins"><MarginOverview all={all} view={view} focus={focus} band={band} onBand={(b) => setBand(band === b ? "" : b)} currency={c.currency} /></div>

      <div ref={chargesRef} className="scroll-mt-4"><CardCharges groups={c.charges ?? []} edits={charges} editable={editable}
        onChange={(k, ch, v) => { setCharges((cur) => ({ ...cur, [k]: { ...cur[k], [ch]: v } })); setDirty(true); }} /></div>

      {editable && (
        <BulkBar selected={selected} shown={rows.map((r) => r.key)} focus={focus} lines={lines} currency={c.currency}
          onApply={(keys, svc, action, value, round) => change(applyBulk(lines, keys, svc, action, value, round))}
          onUndo={history.length ? undo : undefined} onClear={() => setSelected(new Set())} />
      )}

      <div data-tour="prc-lines" ref={linesRef} className="scroll-mt-4"><Card>
        <div className="-mt-1 mb-4 flex flex-wrap items-center gap-2">
          <label className="relative min-w-[13rem] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={(e) => { setSearch(e.target.value); setLimit(PAGE); }} placeholder={t("prates.editor.search")}
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
          </label>
          <select value={region} onChange={(e) => { setRegion(e.target.value); setLimit(PAGE); }} aria-label={t("prates.editor.region")} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
            <option value="">{t("prates.editor.allRegions")}</option>
            {(regions.data ?? []).map((r) => <option key={r.id} value={r.id}>{names.region(r)}</option>)}
          </select>
          {multiSupplier && (
            <select value={supplier} onChange={(e) => setSupplier(e.target.value)} aria-label={t("prates.editor.supplier")} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
              <option value="">{t("prates.editor.allSuppliers")}</option>
              {[...supplierNames].map(([id, n]) => <option key={id} value={id}>{n}</option>)}
            </select>
          )}
          <select value={band} onChange={(e) => setBand(e.target.value as Band | "changed" | "")} aria-label={t("prates.editor.marginFilter")} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
            <option value="">{t("prates.editor.anyMargin")}</option>
            {BANDS.map((b) => <option key={b} value={b}>{t(`prates.band.${b}`)}</option>)}
            <option value="changed">{t("prates.editor.costChanged")}</option>
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value as "country" | "margin")} aria-label={t("prates.editor.sort")} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
            <option value="country">{t("prates.editor.sortCountry")}</option>
            <option value="margin">{t("prates.editor.sortMargin")}</option>
          </select>
          <div role="group" aria-label={t("prates.editor.services")} className="inline-flex rounded-lg bg-slate-100 p-0.5">
            {(["all", ...RATE_FIELDS] as const).map((f) => (
              <button key={f} type="button" aria-pressed={focus === f} onClick={() => setFocus(f)}
                className={cx("rounded-md px-2.5 py-1.5 text-xs font-medium", focus === f ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
                {f === "all" ? t("prates.editor.allServices") : t(`prates.svc.${f}`)}
              </button>
            ))}
          </div>
        </div>
        {editable && <p className="mb-3 text-xs text-slate-500">{t("prates.editor.typeHint")}</p>}

        <div className="-mx-6 overflow-x-auto">
          <ZoneMap.Provider value={zoneTags}>
          <table className="w-full min-w-[900px] text-sm">
            <thead>
              <tr className="border-y border-slate-100 bg-slate-50/60 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                {editable && <th className="w-10 py-2 pl-6"><input type="checkbox" aria-label={t("prates.editor.selectShown")} checked={allShownSelected} onChange={toggleAll} className="size-4 accent-[var(--brand-primary)]" /></th>}
                <th className={cx("py-2 pr-3", editable ? "pl-2" : "pl-6")}>{t("prates.editor.col.where")}</th>
                {multiSupplier && <th className="px-3 py-2">{t("prates.editor.col.supplier")}</th>}
                {focus === "all" ? RATE_FIELDS.map((f) => <th key={f} className="px-3 py-2 text-right">{t(`prates.svc.${f}`)}</th>) : (
                  <>
                    <th className="px-3 py-2 text-right">{t("prates.editor.col.cost")}</th>
                    <th className="px-3 py-2 text-right">{t("prates.editor.col.sell")}</th>
                    <th className="px-3 py-2 text-right">{t("prates.editor.col.margin")}</th>
                    <th className="px-3 py-2 text-right">{t("prates.editor.col.markup")}</th>
                    <th className="px-3 py-2 pr-6">{t("prates.editor.col.how")}</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((ln) => (
                <tr key={ln.key} className={cx("border-b border-slate-100 last:border-0", selected.has(ln.key) ? "bg-brand/5" : "hover:bg-slate-50/60")}>
                  {editable && <td className="py-2 pl-6 align-top"><input type="checkbox" aria-label={nameOf(ln.country_iso2)} checked={selected.has(ln.key)} onChange={() => toggle(ln.key)} className="mt-1 size-4 accent-[var(--brand-primary)]" /></td>}
                  <td className={cx("py-2 pr-3 align-top", editable ? "pl-2" : "pl-6")}>
                    <span className="flex items-center gap-2">
                      <Flag iso2={ln.country_iso2} className="h-3.5 w-5 shrink-0 rounded-[2px]" />
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5"><span className="truncate font-medium text-slate-900">{nameOf(ln.country_iso2)}</span><RateZoneTag supplierId={ln.supplier_id} iso={ln.country_iso2} /></span>
                        <span className="block truncate text-xs text-slate-500">{ln.network ? `${ln.network}${ln.mccmnc ? ` · ${ln.mccmnc}` : ""}` : t("prates.editor.wholeCountry")}</span>
                      </span>
                    </span>
                  </td>
                  {multiSupplier && <td className="px-3 py-2 align-top text-xs text-slate-600">{ln.supplier_id ? supplierNames.get(ln.supplier_id) ?? "" : "—"}</td>}
                  {focus === "all" ? RATE_FIELDS.map((f) => (
                    <td key={f} className="px-3 py-2 text-right align-top">
                      <PriceCell line={ln} field={f} editable={editable} onSet={setCell} compact />
                    </td>
                  )) : (
                    <FocusCells line={ln} field={focus} editable={editable} onSet={setCell} currency={c.currency} />
                  )}
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={8} className="py-10 text-center text-sm text-slate-500">{t("prates.editor.noMatch")}</td></tr>}
            </tbody>
          </table>
          </ZoneMap.Provider>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>{t("prates.editor.showing", { shown: Math.min(limit, rows.length), total: rows.length, all: lines.length })}</span>
          {rows.length > limit && <button type="button" className="font-medium text-brand hover:underline" onClick={() => setLimit(rows.length)}>{t("prates.editor.showAll", { count: rows.length })}</button>}
        </div>
      </Card></div>

      {editable && (
        <Card title={t("prates.editor.details")} className="mt-4">
          <div className="grid gap-4 md:grid-cols-2">
            <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{t("prates.build.name")}</span>
              <input value={meta.name} maxLength={120} onChange={(e) => { setMeta({ ...meta, name: e.target.value }); setDirty(true); }} className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
            </label>
            <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{t("prates.editor.notes")}</span>
              <input value={meta.notes} maxLength={2000} onChange={(e) => { setMeta({ ...meta, notes: e.target.value }); setDirty(true); }} className="w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
            </label>
          </div>
        </Card>
      )}

      {zonesOpen && zones.data && (
        <LocationZonesDialog tenantId={tenantId} suppliers={zones.data} manage={manage} onClose={() => setZonesOpen(false)} />
      )}
      {activating && (
        <ActivateDialog c={c} stats={all} replaces={active ? `v${active.version}${active.name ? ` · ${active.name}` : ""}` : null}
          partnerStatus={p?.status ?? "active"} tenantId={tenantId} onClose={() => setActivating(false)}
          onDone={(x) => { done(x); setActivating(false); setNotice(t("prates.editor.activated")); }} />
      )}
    </>
  );
}

// ---------------------------------------------------------------- the margin picture

function MarginOverview({ all, view, focus, band, onBand, currency }: {
  all: ReturnType<typeof stats>; view: ReturnType<typeof stats>; focus: "all" | RateField; band: string; onBand: (b: Band | "changed") => void; currency: string;
}) {
  const t = useT();
  const tiles: { label: string; value: string; sub?: string; tone?: string; click?: Band | "changed" }[] = [
    { label: t("prates.stat.prices"), value: String(view.priced), sub: t("prates.stat.pricesIn", { count: all.countries, currency }) },
    { label: t("prates.stat.avg"), value: fmtMarkup(view.avg) },
    { label: t("prates.stat.min"), value: fmtMarkup(view.min), tone: view.min != null && view.min < 0 ? "text-red-700" : undefined },
    { label: t("prates.stat.below"), value: String(view.bands.below), tone: view.bands.below ? "text-red-700" : undefined, click: "below" },
    { label: t("prates.stat.atCost"), value: String(view.bands.zero), tone: view.bands.zero ? "text-orange-700" : undefined, click: "zero" },
    { label: t("prates.stat.noCost"), value: String(view.bands.nocost), click: "nocost" },
    ...(all.changed ? [{ label: t("prates.stat.changed"), value: String(all.changed), tone: "text-sky-700", click: "changed" as const }] : []),
  ];
  const total = Object.values(view.bands).reduce((a, b) => a + b, 0) || 1;
  return (
    <Card className="mb-4">
      <div className="-mt-1 flex items-center justify-between gap-3">
        <h2 className="text-[0.95rem] font-semibold tracking-tight text-slate-900">{t("prates.overview.title")}</h2>
        <span className="text-xs text-slate-500">{focus === "all" ? t("prates.overview.allServices") : t("prates.overview.oneService", { name: t(`prates.svc.${focus}`) })}</span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
        {tiles.map((x) => (
          <button key={x.label} type="button" disabled={!x.click} onClick={() => x.click && onBand(x.click)}
            className={cx("rounded-xl bg-slate-50/80 px-3 py-2 text-left ring-1 ring-slate-200/70 transition", x.click && "hover:ring-slate-300", x.click && band === x.click && "ring-2 ring-brand/40")}>
            <div className="text-xs text-slate-500">{x.label}</div>
            <div className={cx("text-xl font-semibold tabular-nums text-slate-900", x.tone)}>{x.value}</div>
            {x.sub && <div className="text-[11px] text-slate-500">{x.sub}</div>}
          </button>
        ))}
      </div>
      <div className="mt-4">
        <div className="flex h-3 overflow-hidden rounded-full bg-slate-100" role="img" aria-label={t("prates.overview.bar")}>
          {BANDS.map((b) => view.bands[b] ? <span key={b} className={cx("h-full", BAND_STYLE[b].bar)} style={{ width: `${(view.bands[b] / total) * 100}%` }} title={`${t(`prates.band.${b}`)}: ${view.bands[b]}`} /> : null)}
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {BANDS.map((b) => (
            <button key={b} type="button" onClick={() => onBand(b)} aria-pressed={band === b}
              className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ring-1 transition", band === b ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-600 ring-slate-200 hover:ring-slate-300")}>
              <span className={cx("size-2 rounded-full", BAND_STYLE[b].bar)} />{t(`prates.band.${b}`)}<span className="tabular-nums opacity-70">{view.bands[b]}</span>
            </button>
          ))}
        </div>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- cells

function ruleText(t: ReturnType<typeof useT>, rule: Rule | undefined, sell: number | null) {
  if (sell == null) return t("prates.how.notSold");
  if (!rule) return t("prates.how.typed");
  return rule.kind === "pct" ? t("prates.how.pct", { value: String(rule.value) }) : t("prates.how.amount", { value: String(rule.value) });
}

function PriceInput({ line, field, onSet, wide }: { line: Line; field: RateField; onSet: (key: string, f: RateField, text: string) => boolean; wide?: boolean }) {
  const t = useT();
  const value = line.sell[field];
  const [text, setText] = useState(fmtNum(value));
  const [bad, setBad] = useState(false);
  useEffect(() => { setText(fmtNum(value)); setBad(false); }, [value]);
  const commit = () => {
    if (text === fmtNum(value)) return;
    const ok = onSet(line.key, field, text);
    setBad(!ok);
    if (ok && readCell(text)?.kind !== "price" && readCell(text)?.kind !== "none" && line.cost[field] == null) setBad(true);
  };
  return (
    <input value={text} inputMode="decimal" aria-label={t(`prates.svc.${field}`)} placeholder={line.cost[field] == null ? "—" : t("prates.editor.notSoldPh")}
      onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { setText(fmtNum(value)); setBad(false); } }}
      className={cx("rounded-md border bg-white px-2 py-1 text-right text-sm tabular-nums outline-none focus:border-brand focus:ring-2 focus:ring-brand/30",
        wide ? "w-32" : "w-24", bad ? "border-red-400 ring-1 ring-red-300" : "border-slate-200 hover:border-slate-300")} />
  );
}

function PriceCell({ line, field, editable, onSet }: { line: Line; field: RateField; editable: boolean; onSet: (key: string, f: RateField, text: string) => boolean; compact?: boolean }) {
  const t = useT();
  const cost = line.cost[field];
  const sell = line.sell[field];
  const moved = line.cost_now && line.cost_now[field] !== cost && cost != null;
  if (cost == null && sell == null) return <span className="text-slate-300">—</span>;
  return (
    <div className="inline-flex flex-col items-end gap-0.5">
      {editable ? <PriceInput line={line} field={field} onSet={onSet} /> : <span className={cx("tabular-nums", sell == null ? "text-slate-400" : "font-medium text-slate-900")}>{sell == null ? t("prates.how.notSold") : fmtNum(sell)}</span>}
      <span className="flex items-center gap-1 text-[11px] text-slate-500">
        <span className="tabular-nums" title={t("prates.editor.col.cost")}>{cost == null ? t("prates.noCostShort") : fmtNum(cost)}</span>
        {sell != null && cost != null && <MarkupChip cost={cost} sell={sell} />}
      </span>
      {moved && <span className="text-[10.5px] font-medium text-sky-700" title={t("prates.editor.costNowHint")}>{(line.cost_now![field] == null ? t("prates.editor.costGone") : t("prates.editor.costNow", { value: fmtNum(line.cost_now![field]) }))}</span>}
    </div>
  );
}

function FocusCells({ line, field, editable, onSet, currency }: { line: Line; field: RateField; editable: boolean; onSet: (key: string, f: RateField, text: string) => boolean; currency: string }) {
  const t = useT();
  const cost = line.cost[field];
  const sell = line.sell[field];
  const margin = cost != null && sell != null ? roundTo(sell - cost, 6) : null;
  const moved = line.cost_now && line.cost_now[field] !== cost && cost != null;
  return (
    <>
      <td className="px-3 py-2 text-right align-top tabular-nums text-slate-600">
        {cost == null ? <span className="text-slate-400">{t("prates.noCostShort")}</span> : fmtNum(cost)}
        {moved && <span className="block text-[10.5px] font-medium text-sky-700">{(line.cost_now![field] == null ? t("prates.editor.costGone") : t("prates.editor.costNow", { value: fmtNum(line.cost_now![field]) }))}</span>}
      </td>
      <td className="px-3 py-2 text-right align-top">
        {editable ? <PriceInput line={line} field={field} onSet={onSet} wide /> : <span className="font-medium tabular-nums">{sell == null ? "—" : fmtNum(sell)}</span>}
      </td>
      <td className={cx("px-3 py-2 text-right align-top tabular-nums", margin != null && margin < 0 ? "font-medium text-red-700" : "text-slate-700")}>
        {margin == null ? "—" : `${margin > 0 ? "+" : ""}${fmtNum(margin)}`}<span className="ml-1 text-[10px] text-slate-400">{margin == null ? "" : currency}</span>
      </td>
      <td className="px-3 py-2 text-right align-top">{sell != null ? <MarkupChip cost={cost} sell={sell} /> : <span className="text-slate-300">—</span>}</td>
      <td className="px-3 py-2 pr-6 align-top text-xs text-slate-500">{ruleText(t, line.rules[field], sell)}</td>
    </>
  );
}

// ---------------------------------------------------------------- bulk changes

function BulkBar({ selected, shown, focus, lines, currency, onApply, onUndo, onClear }: {
  selected: Set<string>; shown: string[]; focus: "all" | RateField; lines: Line[]; currency: string;
  onApply: (keys: Set<string>, services: RateField[], action: Action, value: number, round: number | null) => void;
  onUndo?: () => void; onClear: () => void;
}) {
  const t = useT();
  const [services, setServices] = useState<Set<RateField>>(new Set(RATE_FIELDS));
  const [action, setAction] = useState<Action>("markup");
  const [value, setValue] = useState("20");
  const [round, setRound] = useState("");
  useEffect(() => { setServices(new Set(focus === "all" ? RATE_FIELDS : [focus])); }, [focus]);
  const useSelection = selected.size > 0;
  const keys = useMemo(() => (useSelection ? selected : new Set(shown)), [useSelection, selected, shown]);
  const num = Number(value.replace(",", "."));
  const needsValue = NEEDS_VALUE.includes(action);
  const valid = (!needsValue || (value.trim() !== "" && Number.isFinite(num))) && services.size > 0 && (action !== "round" || round !== "") && keys.size > 0;
  const svc = RATE_FIELDS.filter((f) => services.has(f));
  const preview = useMemo(() => {
    if (!valid) return null;
    const target = lines.filter((l) => keys.has(l.key));
    const after = applyBulk(target, keys, svc, action, needsValue ? num : 0, round === "" ? null : Number(round));
    let changes = 0;
    after.forEach((a, i) => svc.forEach((s) => { if (a.sell[s] !== target[i]!.sell[s]) changes++; }));
    return { changes, before: stats(target, svc), after: stats(after, svc) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valid, lines, keys, action, value, round, services]);
  const unit = action === "markup" || action === "adjust_pct" ? "%" : currency;

  return (
    <div data-tour="prc-bulk" className="sticky top-2 z-20 mb-4 rounded-2xl border border-slate-200 bg-white/95 p-4 shadow-card backdrop-blur">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <span className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Wand2 className="size-4 text-brand" />{t("prates.bulk.title")}</span>
        <span className="text-sm text-slate-600">
          {useSelection ? t("prates.bulk.selected", { count: selected.size }) : t("prates.bulk.shown", { count: shown.length })}
          {useSelection && <button type="button" onClick={onClear} className="ml-1.5 inline-flex items-center text-xs text-slate-400 hover:text-slate-700"><X className="size-3" />{t("prates.bulk.clear")}</button>}
        </span>
        <div className="flex flex-wrap gap-1" role="group" aria-label={t("prates.editor.services")}>
          {RATE_FIELDS.map((f) => (
            <button key={f} type="button" aria-pressed={services.has(f)} onClick={() => { const n = new Set(services); if (n.has(f)) n.delete(f); else n.add(f); setServices(n); }}
              className={cx("rounded-full px-2.5 py-1 text-xs font-medium ring-1", services.has(f) ? "bg-brand/10 text-brand ring-brand/30" : "bg-white text-slate-500 ring-slate-200")}>
              {t(`prates.svc.${f}`)}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select value={action} onChange={(e) => setAction(e.target.value as Action)} aria-label={t("prates.bulk.action")} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
          {ACTIONS.map((a) => <option key={a} value={a}>{t(`prates.bulk.do.${a}`)}</option>)}
        </select>
        {needsValue && (
          <span className="relative">
            <input value={value} inputMode="decimal" onChange={(e) => setValue(e.target.value)} aria-label={t("prates.build.value")}
              className="w-28 rounded-lg border border-slate-300 px-3 py-2 pr-9 text-right text-sm tabular-nums outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400">{unit}</span>
          </span>
        )}
        {action !== "stop" && action !== "at_cost" && (
          <select value={round} onChange={(e) => setRound(e.target.value)} aria-label={t("prates.build.round")} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
            <option value="">{action === "round" ? t("prates.round.pick") : t("prates.round.none")}</option>
            {[2, 3, 4, 5].map((n) => <option key={n} value={n}>{t("prates.round.n", { count: n })}</option>)}
          </select>
        )}
        <Button disabled={!valid || !preview?.changes} onClick={() => onApply(keys, svc, action, needsValue ? num : 0, round === "" ? null : Number(round))}>
          {t("prates.bulk.apply")}
        </Button>
        {onUndo && <Button variant="secondary" onClick={onUndo}><Undo2 className="size-4" />{t("prates.bulk.undo")}</Button>}
        {preview && (
          <span className="text-xs text-slate-500">
            {preview.changes ? t("prates.bulk.preview", { count: preview.changes, before: fmtMarkup(preview.before.avg), after: fmtMarkup(preview.after.avg) }) : t("prates.bulk.nothing")}
            {preview.after.bands.below > preview.before.bands.below && <span className="ml-1 font-medium text-red-700">{t("prates.bulk.belowWarn", { count: preview.after.bands.below })}</span>}
          </span>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- activation

function ActivateDialog({ c, stats: s, replaces, partnerStatus, tenantId, onClose, onDone }: {
  c: PartnerCardDetail; stats: ReturnType<typeof stats>; replaces: string | null; partnerStatus: string; tenantId: string;
  onClose: () => void; onDone: (c: PartnerCardDetail) => void;
}) {
  const t = useT();
  const [accept, setAccept] = useState(false);
  const below = c.health.below_cost + chargesBelowCost(c.charges ?? []);
  const go = useMutation({
    mutationFn: () => call(api.POST("/api/v1/partners/{tenant_id}/rate-cards/{card_id}/activate", { params: { path: { tenant_id: tenantId, card_id: c.id } }, body: { accept_below_cost: accept } })),
    onSuccess: onDone,
  });
  const err = go.error instanceof ApiError && Array.isArray(go.error.detail) && String(go.error.detail[0]).startsWith("below_cost:") ? t("prates.activate.belowErr") : go.error?.message;
  const rows: [string, ReactNode][] = [
    [t("prates.stat.lines"), `${c.health.lines} · ${t("prates.stat.countries", { count: c.health.countries })}`],
    [t("prates.stat.avg"), fmtMarkup(s.avg)],
    [t("prates.stat.min"), fmtMarkup(s.min)],
    [t("prates.stat.noCost"), String(c.health.no_cost)],
  ];
  return (
    <Modal title={t("prates.activate.title", { version: c.version })} onClose={onClose}>
      <div className="space-y-4 text-sm">
        <p className="text-slate-600">{replaces ? t("prates.activate.replaces", { card: replaces }) : partnerStatus === "onboarding" ? t("prates.activate.firstOnboarding") : t("prates.activate.first")}</p>
        <dl className="grid grid-cols-2 gap-2">
          {rows.map(([k, v]) => <div key={k} className="rounded-lg bg-slate-50 px-3 py-2"><dt className="text-xs text-slate-500">{k}</dt><dd className="font-semibold tabular-nums text-slate-900">{v}</dd></div>)}
        </dl>
        {below > 0 && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-red-800">
            <p className="flex items-center gap-1.5 font-medium"><AlertTriangle className="size-4" />{t("prates.activate.below", { count: below })}</p>
            <div className="mt-2"><Check label={t("prates.activate.accept", { count: below })} checked={accept} onChange={setAccept} /></div>
          </div>
        )}
        {below === 0 && <p className="flex items-center gap-1.5 text-emerald-700"><CheckCircle2 className="size-4" />{t("prates.activate.allAbove")}</p>}
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button busy={go.isPending} disabled={below > 0 && !accept} onClick={() => go.mutate()}><Rocket className="size-4" />{t("prates.activate.go")}</Button>
        </div>
      </div>
    </Modal>
  );
}
