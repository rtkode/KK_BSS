import { Signature } from "@/app/Signature";
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { useAccountLinks, usePartnerScope } from "@/modules/network/scope";
import {
  AlertTriangle, ArrowLeft, ArrowRight, Check as CheckIcon, Copy, Heart, ImageOff, Infinity as InfinityIcon, MessageSquare, Phone, PhoneIncoming, Plus, RefreshCw, Rocket, Save,
  Search, Skull, Star, Trash2, Wand2, Wifi, X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ApiError, api, call } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Card, Modal, Spinner, cx } from "@/ui";
import { TokenPrice, TokenRateProvider } from "@/modules/tokens/tokens";
import { Flag, useGeoNames } from "@/modules/geo/geo";
import { readCell } from "@/modules/network/rates";
import { Segmented } from "./CataloguesPage";
import { SupplyTypePicker, firstSupply } from "@/modules/suppliers/suppliers";
import {
  CAT_ICONS, CatalogueStatus, KINDS, MB_PER_GB, MarginChip, UNLIMITED_GB_PER_DAY, fmtMargin, averages, bundleCost, catIcon, catKeys, marginOf, megabytes, money, priceBy, rate,
  sizeLabel, useBaseRates, useCatalogue, useCatalogues, type Avgs, type CatalogueDetail, type CountryRate, type Kind, type PriceRule,
  type RateKey, type Service,
} from "./catalogues";
import { KillConfirm, killedOn } from "./KillConfirm";
import { LiveConfirm, liveChanges, type LiveKind } from "./LiveConfirm";
import { SupplierCallsCard, SupplierCallsResult, ZoneTag, ZonesContext, useSupplierZones, type SupplierCallsRun } from "./SupplierCalls";

/** Supplier calls made by the last save, handed to the editor that opens under the new id. */
let pendingRun: { id: string; out: SupplierCallsRun } | null = null;

type Form = {
  name: string; description: string; image_url: string; icon: string; is_popular: boolean; is_favorite: boolean;
  kind: Kind; region_id: string | null; supplier_id: string | null; countries: string[]; sort_order: number;
  /** travel, local or iot: picked when the supplier has more than one type ("" until then). */
  supply_type: string;
  /** Regional, global and custom catalogues: the regions or named groups sold, each at its own price. */
  groups: Group[];
};
/** A region (key = region id) with the countries sold in it, or a custom group (key "c…") with a name of its own. */
type Group = { key: string; region_id: string | null; name: string; countries: string[] };
type Row = {
  key: string; id: string | null; name: string; service: Service; data_amount: number; data_unit: "MB" | "GB";
  /** Unlimited data: data_amount/data_unit are then the usage it is priced on ("Priced as"). */
  data_unlimited: boolean;
  voice_minutes: number | null; sms_count: number | null; validity_days: number; price: number | null; rule: PriceRule | null;
  is_active: boolean; saved_cost: number | null;
  /** The supplier's master id of this plan (Roamability package template, Tata addon): links usage in CDRs. */
  supplier_addon_id: string;
  /** Prices typed for one country or region, by its key; the others follow the bundle. */
  fixed: Record<string, number>;
  /** What was saved per country or region (cost and price), to flag changes. */
  saved: Record<string, { cost: number | null; price: number | null }>;
  /** Countries or regions where this bundle is switched off (it stays on sale in the others). */
  off: string[];
  /** Countries or regions it was deleted from (All plans): never sold or shown there. */
  gone: string[];
};
/** A part of the catalogue sold on its own: a country (single), a region, or "" (all of it). */
type Area = { key: string; name: string; countries: string[] };
type AreaCost = { key: string; name: string; cost: number | null; price: number | null; fixed: boolean; off: boolean; gone: boolean };

let seq = 0;
const newKey = () => `n${++seq}`;
const blankForm = (supplier: string | null): Form => ({
  name: "", description: "", image_url: "", icon: "globe", is_popular: false, is_favorite: false, kind: "single",
  region_id: null, supplier_id: supplier, countries: [], sort_order: 0, groups: [], supply_type: "",
});
/** The type a catalogue is for: the one picked when it is one of the supplier's, else the supplier's only type. */
const supplyOf = (form: Form, types: readonly string[] | null | undefined) =>
  form.supply_type && (types ?? []).includes(form.supply_type) ? form.supply_type : firstSupply(types);
const SIZES_GB = [1, 2, 3, 5, 10, 20];
const VALIDITIES = [1, 2, 3, 5, 7, 10, 15, 30];

function fromDetail(c: CatalogueDetail): { form: Form; rows: Row[] } {
  return {
    form: {
      name: c.name, description: c.description ?? "", image_url: c.image_url ?? "", icon: c.icon ?? "globe", is_popular: c.is_popular,
      is_favorite: c.is_favorite, kind: c.kind, region_id: c.region_id ?? null, supplier_id: c.supplier_id ?? "", countries: c.countries,
      sort_order: c.sort_order, supply_type: c.supply_type ?? "travel",
      groups: c.kind !== "single" && c.areas.some((a) => a.key)
        ? c.areas.map((a) => ({ key: a.key, region_id: a.region_id ?? (c.kind === "custom" ? null : a.key), name: a.name ?? "", countries: a.countries }))
        : [],
    },
    rows: c.items.map((b) => ({
      key: b.id, id: b.id, name: b.name ?? "", service: b.service, data_amount: b.data_amount, data_unit: b.data_unit, data_unlimited: !!b.data_unlimited,
      voice_minutes: b.voice_minutes ?? null, sms_count: b.sms_count ?? null, validity_days: b.validity_days, price: b.price ?? null,
      rule: b.price_rule ? { ...b.price_rule } : null, is_active: b.is_active, saved_cost: b.cost ?? null,
      supplier_addon_id: b.supplier_addon_id ?? "",
      fixed: Object.fromEntries((b.areas ?? []).filter((a) => a.fixed && a.price != null).map((a) => [a.key, a.price!])),
      saved: Object.fromEntries((b.areas ?? []).map((a) => [a.key, { cost: a.cost ?? null, price: a.price ?? null }])),
      off: (b.areas ?? []).filter((a) => a.off && !a.gone).map((a) => a.key),
      gone: (b.areas ?? []).filter((a) => a.gone).map((a) => a.key),
    })),
  };
}

/** Partners > Catalogues > (one): details, countries by type, bundles priced on the rate card. */
export function CatalogueEditor() {
  const { catalogueId } = useParams();
  const [params] = useSearchParams();
  const isNew = !catalogueId;
  const one = useCatalogue(catalogueId);
  const scope = usePartnerScope();
  const tenantId = isNew ? scope?.tenantId ?? params.get("tenant") ?? undefined : one.data?.tenant_id;
  const list = useCatalogues(tenantId);

  if ((!isNew && one.isPending) || list.isPending) return <Spinner />;
  if (one.error) return <Alert>{one.error.message}</Alert>;
  if (list.error) return <Alert>{list.error.message}</Alert>;
  if (!tenantId) return <Alert>{"Missing account."}</Alert>;
  return (
    <TokenRateProvider rate={one.data?.tokens ?? list.data.tokens}>
      <Editor key={catalogueId ?? "new"} tenantId={tenantId} detail={one.data} ctx={list.data} />
    </TokenRateProvider>
  );
}

function Editor({ tenantId, detail, ctx }: { tenantId: string; detail?: CatalogueDetail; ctx: NonNullable<ReturnType<typeof useCatalogues>["data"]> }) {
  const t = useT();
  const nav = useNavigate();
  const links = useAccountLinks();
  const qc = useQueryClient();
  const names = useGeoNames();
  const initial = useMemo(() => (detail ? fromDetail(detail) : { form: blankForm(ctx.suppliers.find((x) => x.can_use)?.id ?? null), rows: [] as Row[] }), [detail, ctx]);
  const [form, setForm] = useState<Form>(initial.form);
  const [rows, setRows] = useState<Row[]>(initial.rows);
  const [dirty, setDirty] = useState(false);
  const [run, setRun] = useState<SupplierCallsRun | null>(() => {
    const p = pendingRun && pendingRun.id === detail?.id ? pendingRun.out : null;
    pendingRun = null;
    return p;
  });
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | number>(null);
  const [askDelete, setAskDelete] = useState(false);
  // What waits for the firm confirmation before it reaches customers.
  const [ask, setAsk] = useState<LiveKind | null>(null);
  const [params] = useSearchParams();
  const [step, setStep] = useState(() => {
    // An existing catalogue opens on its review: everything it sells, country by country.
    const raw = params.get("step");
    const n = raw == null || raw === "" ? NaN : Number(raw);
    return Number.isInteger(n) && n >= 0 && n <= 4 ? n : detail ? 4 : 0;
  });
  const killed = detail?.status === "killed";
  // A killed catalogue is view only; it can still be copied as a new draft.
  const canManage = detail ? detail.can_manage : ctx.can_manage;
  const manage = canManage && !killed;
  const [askKill, setAskKill] = useState(false);
  const currency = ctx.rate_card?.currency ?? "";

  const rates = useBaseRates(tenantId, form.supplier_id);
  // Zones already made at the supplier, per country: shown as a tag, reused on save. Refreshed
  // after each save (supplier calls may have made new ones).
  const zones = useSupplierZones(tenantId, form.supplier_id, form.kind === "single");
  // The countries the account's other suppliers also sell, so the shop's default can be picked here.
  const others = ctx.suppliers.filter((x) => x.id !== form.supplier_id);
  const otherRates = useQueries({
    queries: others.map((x) => ({
      queryKey: catKeys.rates(tenantId, x.id), staleTime: 60_000,
      queryFn: () => call(api.GET("/api/v1/catalogues/rates", { params: { query: { tenant_id: tenantId, supplier_id: x.id } } })),
    })),
  });
  const shared = useMemo(() => {
    const out = new Map<string, { id: string; name: string }[]>();
    others.forEach((x, i) => {
      for (const c of otherRates[i]?.data?.countries ?? []) {
        const list = out.get(c.iso2) ?? [];
        list.push({ id: x.id, name: x.name || t("catalogues.untied") });
        out.set(c.iso2, list);
      }
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [otherRates.map((q) => q.dataUpdatedAt).join(), form.supplier_id]);
  const [defaults, setDefaults] = useState<Record<string, string>>(ctx.defaults ?? {});
  const pickDefault = useMutation({
    mutationFn: (v: { countries: string[]; supplier: string }) => call(api.PUT("/api/v1/catalogues/defaults", {
      params: { query: { tenant_id: tenantId } }, body: { supplier_id: v.supplier, countries: v.countries },
    })),
    onSuccess: (r) => { setDefaults(r.defaults); void qc.invalidateQueries({ queryKey: catKeys.all }); },
    onError: (e: Error) => setError(e.message),
  });
  const table = useMemo(() => new Map((rates.data?.countries ?? []).map((c) => [c.iso2, c])), [rates.data]);
  // What a full service bundle may include: voice minutes / SMS only where this supplier has a
  // rate for them in the countries picked. A data-only supplier has neither.
  const supplier = ctx.suppliers.find((x) => x.id === form.supplier_id);
  const pickedRates = form.countries.map((i) => table.get(i)?.rates).filter((x) => x != null);
  const extras: Extras = !supplier ? { voice: true, sms: true }
    : !pickedRates.length ? { voice: supplier.voice, sms: supplier.sms }
    : { voice: supplier.voice && pickedRates.some((x) => x.voice_mo != null), sms: supplier.sms && pickedRates.some((x) => x.sms != null) };
  const avg = useMemo(() => (form.countries.length && table.size ? averages(table, form.countries) : null), [table, form.countries]);
  // A regional or global catalogue saved before regions keeps its countries, sold as one.
  const legacy = !!detail && detail.kind !== "single" && detail.kind !== "custom" && form.kind === detail.kind && !form.groups.length && (detail.areas[0]?.key ?? "") === "";
  const byRegion = form.kind !== "single" && !legacy;
  const areas: Area[] = useMemo(() => {
    if (form.kind === "single") return form.countries.map((iso) => ({ key: iso, name: names.country({ iso2: iso, name: table.get(iso)?.name ?? iso }), countries: [iso] }));
    if (!byRegion) return [{ key: "", name: "", countries: form.countries }];
    return form.groups.map((g) => ({ key: g.key, name: g.name || t("catalogues.groups.unnamed"), countries: g.countries }));
  }, [form.kind, form.countries, form.groups, byRegion, names, table, t]);
  const areaAvgs = useMemo(() => areas.map((a) => (a.countries.length && table.size && a.countries.every((i) => table.has(i)) ? averages(table, a.countries) : null)), [areas, table]);
  const multi = areas.length > 0 && areas[0]!.key !== "";

  const set = <K extends keyof Form>(k: K, v: Form[K]) => { setForm((f) => ({ ...f, [k]: v })); setDirty(true); };
  const setRow = (key: string, patch: Partial<Row>) => { setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r))); setDirty(true); };

  // Prices set by a margin follow the cost as countries and sizes change.
  const costed = rows.map((r) => {
    if (!multi) {
      const cost = bundleCost(avg, r);
      const price = r.rule ? priceBy(cost, r.rule) : r.price;
      return { ...r, cost, high: bundleCost(avg, r, "highest"), price, areas: [] as AreaCost[] };
    }
    // Each country or region at its own cost; its price is typed for it, or the bundle's rule, or the bundle's price.
    const per: AreaCost[] = areas.map((a, i) => {
      const cost = bundleCost(areaAvgs[i] ?? null, r);
      const typed = r.fixed[a.key];
      const gone = r.gone.includes(a.key);
      return {
        key: a.key, name: a.name, cost, price: typed != null ? typed : r.rule ? priceBy(cost, r.rule) : r.price, fixed: typed != null,
        off: gone || r.off.includes(a.key), gone,
      };
    });
    const costs = per.map((a) => a.cost).filter((v): v is number => v != null);
    const prices = per.filter((a) => !a.off).map((a) => a.price).filter((v): v is number => v != null);
    const cheapest = (v: number[]) => (v.length ? Math.min(...v) : null);
    return {
      // A country with no rate for this package (say no voice rate) just doesn't sell it.
      ...r, areas: per, cost: cheapest(costs), high: costs.length ? Math.max(...costs) : null,
      price: r.rule ? cheapest(prices) : r.price,
    };
  });

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const body = () => ({
    name: form.name, description: form.description || null, image_url: form.image_url || null, icon: form.icon || null,
    is_popular: form.is_popular, is_favorite: form.is_favorite, kind: form.kind, region_id: form.region_id,
    supplier_id: form.supplier_id ?? "", countries: byRegion ? [] : form.countries, regions: [],
    supply_type: supplyOf(form, supplier?.supply_types) || null,
    areas: byRegion ? form.groups.map((g) => ({ id: g.key, region_id: g.region_id, name: g.name, countries: g.countries })) : null,
    sort_order: form.sort_order, confirm_live: false,
    bundles: costed.map((r, i) => ({
      id: r.id, name: r.name || null, service: r.service, data_amount: r.data_amount, data_unit: r.data_unit, data_unlimited: r.data_unlimited,
      voice_minutes: r.service === "full" ? r.voice_minutes : null, sms_count: r.service === "full" ? r.sms_count : null,
      validity_days: r.validity_days, price: r.price, price_rule: r.rule ? { ...r.rule, charm: !!r.rule.charm } : null, is_active: r.is_active, sort_order: i,
      supplier_addon_id: r.supplier_addon_id.trim(),
      area_prices: multi ? Object.fromEntries(Object.entries(r.fixed).filter(([k]) => areas.some((a) => a.key === k))) : null,
      area_off: multi ? r.off.filter((k) => areas.some((a) => a.key === k)) : null,
    })),
  });

  const after = (c: CatalogueDetail, at?: number) => {
    void qc.invalidateQueries({ queryKey: catKeys.all });
    qc.setQueryData(catKeys.one(c.id), c);
    setDirty(false);
    setError(null);
    if (!detail) nav(links.catalogue(c.id, at ?? step), { replace: true });
    else { const next = fromDetail(c); setForm(next.form); setRows(next.rows); }
  };
  const conflict = (e: Error) => {
    const d = e instanceof ApiError && e.status === 409 && Array.isArray(e.detail) ? (e.detail as unknown[]) : [];
    return typeof d[0] === "string" ? { code: d[0], arg: d[1] } : null;
  };
  // The server refuses a live change that wasn't confirmed (say it went on sale in another tab): ask then.
  const fail = (e: Error) => {
    if (conflict(e)?.code === "confirm_live") { setError(null); setAsk("update"); }
    else { setAsk(null); setError(e.message); }
  };
  const savedId = useRef<string | null>(detail?.id ?? null);
  const saveCall = (live = false) => { const first = !savedId.current; return (savedId.current
    ? call(api.PUT("/api/v1/catalogues/{catalogue_id}", { params: { path: { catalogue_id: savedId.current } }, body: { ...body(), confirm_live: live } }))
    : call(api.POST("/api/v1/catalogues", { params: { query: { tenant_id: tenantId } }, body: body() }))
  ).then((c) => {
    // The supplier calls made on save (Roamability zones and packages): shown in a popup, also
    // after a new catalogue's page opens under its id.
    if (c.supplier_calls) { if (first) pendingRun = { id: c.id, out: c.supplier_calls }; setRun(c.supplier_calls); }
    return c;
  }); };

  const save = useMutation({ mutationFn: (live: boolean) => saveCall(live), onSuccess: (c) => { setAsk(null); after(c); }, onError: fail });
  const isLive = detail?.status === "active";
  const askOrSave = () => (isLive ? setAsk("update") : save.mutate(false));
  // Save (when needed) and change the status in one go, so "Put on sale" works from a new catalogue too.
  const status = useMutation({
    mutationFn: async (v: { status: "active" | "inactive" | "draft"; confirm?: boolean; live?: boolean }) => {
      const to = (id: string) => call(api.POST("/api/v1/catalogues/{catalogue_id}/status", {
        params: { path: { catalogue_id: id } }, body: { status: v.status, confirm_below_cost: !!v.confirm, confirm_live: !!v.live },
      }));
      // Taking it off sale comes first, so unsaved edits are kept as a draft, not published.
      if (v.status !== "active" && isLive && savedId.current) {
        const off = await to(savedId.current);
        return dirty ? saveCall() : off;
      }
      if (!savedId.current || dirty) {
        const c = await saveCall();
        savedId.current = c.id;
        setDirty(false);
      }
      return to(savedId.current!);
    },
    onSuccess: (c) => { setConfirm(null); setAsk(null); after(c, LAST); },
    onError: (e: Error) => {
      const c = conflict(e);
      if (c?.code === "below_cost") { setAsk(null); setConfirm(Number(c.arg ?? 1)); }
      else if (c?.code === "confirm_live") { setError(null); setAsk("publish"); }
      else fail(e);
    },
  });
  const recost = useMutation({
    mutationFn: (live: boolean) => call(api.POST("/api/v1/catalogues/{catalogue_id}/recost", { params: { path: { catalogue_id: detail!.id } }, body: { confirm_live: live } })),
    onSuccess: (r) => { setAsk(null); after(r.catalogue); }, onError: fail,
  });
  const copy = useMutation({
    mutationFn: () => call(api.POST("/api/v1/catalogues/{catalogue_id}/copy", { params: { path: { catalogue_id: detail!.id } } })),
    onSuccess: (c) => { void qc.invalidateQueries({ queryKey: catKeys.all }); nav(links.catalogue(c.id, LAST)); }, onError: fail,
  });
  const kill = useMutation({
    mutationFn: (typed: string) => call(api.POST("/api/v1/catalogues/{catalogue_id}/kill", { params: { path: { catalogue_id: detail!.id } }, body: { name: typed, authorised: true } })),
    onSuccess: (c) => { setAskKill(false); setError(null); setDirty(false); after(c); }, onError: (e: Error) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/catalogues/{catalogue_id}", { params: { path: { catalogue_id: detail!.id } } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: catKeys.all }); nav(links.catalogues(tenantId)); }, onError: fail,
  });

  // sizes in GB; null = unlimited data (priced on UNLIMITED_GB_PER_DAY for each day).
  const addRows = (sizes: (number | null)[], days: number[], service: Service = "data") => {
    const size = (unl: boolean, mb: number) => (unl ? "unl" : String(mb));
    const have = new Set(rows.map((r) => `${r.service}|${size(r.data_unlimited, megabytes(r))}|${r.validity_days}`));
    const extra: Row[] = [];
    for (const s of sizes) for (const d of days) {
      const k = `${service}|${size(s == null, (s ?? 0) * MB_PER_GB)}|${d}`;
      if (have.has(k)) continue;
      extra.push({
        key: newKey(), id: null, name: "", service, data_amount: s ?? UNLIMITED_GB_PER_DAY * d, data_unit: "GB", data_unlimited: s == null, validity_days: d,
        voice_minutes: service === "full" && extras.voice ? 100 : null, sms_count: service === "full" && extras.sms ? 50 : null,
        price: null, rule: { kind: "pct", value: 30, charm: true }, is_active: true, saved_cost: null, supplier_addon_id: "", fixed: {}, saved: {}, off: [], gone: [],
      });
    }
    if (extra.length) { setRows((rs) => [...rs, ...extra]); setDirty(true); }
  };
  const removeRow = (key: string) => { setRows((rs) => rs.filter((r) => r.key !== key)); setDirty(true); };
  const bulk = (rule: PriceRule) => { setRows((rs) => rs.map((r) => ({ ...r, rule: { ...rule }, price: null, fixed: {} }))); setDirty(true); };
  const setFixed = (key: string, area: string, v: number | null) => {
    setRows((rs) => rs.map((r) => {
      if (r.key !== key) return r;
      const fixed = { ...r.fixed };
      if (v == null) delete fixed[area]; else fixed[area] = v;
      return { ...r, fixed };
    }));
    setDirty(true);
  };
  // One plan (a bundle in one country or region) on or off sale; or every plan of a country or region at once.
  const setOff = (key: string | null, area: string, off: boolean) => {
    setRows((rs) => rs.map((r) => {
      if (key != null && r.key !== key) return r;
      const rest = r.off.filter((k) => k !== area);
      return { ...r, off: off ? [...rest, area] : rest };
    }));
    setDirty(true);
  };
  // Take a country (single) or a region / group out of the catalogue: its plans go with it.
  const removeArea = (area: string) => {
    if (form.kind === "single") setForm((f) => ({ ...f, countries: f.countries.filter((i) => i !== area) }));
    else setForm((f) => ({ ...f, groups: f.groups.filter((g) => g.key !== area) }));
    setRows((rs) => rs.map((r) => {
      const fixed = { ...r.fixed };
      delete fixed[area];
      return { ...r, fixed, off: r.off.filter((k) => k !== area) };
    }));
    setFocus((f) => (f === area ? null : f));
    setDirty(true);
  };
  // The country or region shown in the preview: the row clicked last.
  const [focus, setFocus] = useState<string | null>(null);
  const focused = multi ? areas.find((a) => a.key === focus) ?? areas[0] ?? null : null;
  const focusedAvg = focused ? areaAvgs[areas.indexOf(focused)] ?? null : null;

  // What each step needs before the next one makes sense.
  const continents = new Set(form.countries.map((i) => table.get(i)?.continent).filter(Boolean));
  const countryProblem = form.supplier_id == null ? t("catalogues.steps.needSupplier")
    : !supplyOf(form, supplier?.supply_types) ? t("supply.hint")
    : form.kind === "single" ? (form.countries.length < 1 ? t("catalogues.rule.single") : null)
    : byRegion ? groupProblem(t, form)
    : form.kind === "regional" ? (form.countries.length < 2 ? t("catalogues.rule.regional") : null)
    : form.countries.length < 2 || (table.size > 0 && continents.size < 2) ? t("catalogues.rule.global") : null;
  const live = costed.filter((r) => r.is_active);
  // The bundle services the supplier offers: data only, full service, or both.
  const plans: Service[] = (ctx.suppliers.find((x) => x.id === form.supplier_id)?.plan_types as Service[] | undefined) ?? ["data", "full"];
  const problems: (string | null)[] = [
    form.name.trim() ? null : t("catalogues.steps.needName"),
    countryProblem,
    !costed.length ? t("catalogues.steps.needBundle") : costed.some((r) => !plans.includes(r.service)) ? t("catalogues.steps.serviceNotOffered")
      : costed.some((r) => blockedExtras(r, extras)) ? t(extras.voice || extras.sms ? "catalogues.steps.extrasNotOffered" : "catalogues.steps.dataOnlySupplier")
      : costed.some((r) => r.cost == null) ? t("catalogues.steps.needCost") : null,
    live.some((r) => (multi ? r.areas.some((a) => !a.off && a.price == null && a.cost != null) : r.price == null)) ? t(multi ? "catalogues.steps.needAreaPrice" : "catalogues.steps.needPrice")
      : !live.length || (multi && !live.some((r) => r.areas.some((a) => !a.off))) ? t("catalogues.steps.needLive") : null,
    null,
  ];
  const firstBad = problems.findIndex((p) => p != null);
  const reachable = (i: number) => !!detail || firstBad === -1 || i <= firstBad;
  const canSave = problems[0] == null && problems[1] == null;
  const go = (i: number) => { setStep(i); window.scrollTo({ top: 0, behavior: "smooth" }); };

  // Each bundle in each country or region is a plan of its own.
  const plansSold = live.flatMap((r) => (multi ? r.areas.filter((a) => !a.off) : [{ cost: r.cost, price: r.price }]));
  const priced = plansSold.filter((r) => r.price != null && r.cost != null);
  const avgMargin = priced.length ? priced.reduce((a, r) => a + (marginOf(r.cost, r.price) ?? 0), 0) / priced.length : null;
  const below = priced.filter((r) => r.price! < r.cost! - 1e-9).length;
  const summaries = [
    form.name || "—",
    byRegion ? (form.groups.length ? `${t(`catalogues.kind.${form.kind}`)} · ${form.kind === "global" && !form.groups[0]!.region_id ? `${form.groups[0]!.name || "—"} · ${t("catalogues.countries", { count: form.countries.length })}` : t(form.kind === "custom" ? "catalogues.groups.n" : "catalogues.regionsN", { count: form.groups.length })}` : "—")
      : form.countries.length ? `${t(`catalogues.kind.${form.kind}`)} · ${t("catalogues.countries", { count: form.countries.length })}` : "—",
    costed.length ? (multi ? `${t("catalogues.steps.bundlesN", { count: costed.length })} · ${t("catalogues.perArea.plansN", { count: plansSold.length })}` : t("catalogues.steps.bundlesN", { count: costed.length })) : "—",
    avgMargin != null ? t("catalogues.steps.avgMargin", { value: fmtMargin(avgMargin) }) : "—",
    detail ? t(`catalogues.status.${detail.status}`) : t("catalogues.steps.notSaved"),
  ];

  const drift = detail?.cost_changes ?? 0;
  const title = form.name || (detail ? detail.name : t("catalogues.editor.newTitle"));
  const bundlesProps = { rows: costed, avg, currency, plans, extras, disabled: !manage || !form.countries.length, setRow, addRows, removeRow,
    spread: multi ? { areas: areas.length, word: areaWord(form.kind) } : null };
  const areaProps = multi ? {
    rows: costed, areas, kind: form.kind, currency, areaAvgs, focus: focused?.key ?? null, onFocus: setFocus, setFixed, setOff,
    removeArea: areas.length > 1 ? removeArea : null,
  } : null;
  const preview = <PreviewCard form={form} rows={costed} currency={currency} names={names} table={table}
    area={focused} areas={multi ? areas : undefined} onPick={setFocus} />;
  const aside = multi && focused ? (
    <>
      {preview}
      <RatesPanel avg={focusedAvg} countries={focused.countries} table={table} currency={currency} names={names} compact={focused.countries.length < 2} title={focused.name} />
    </>
  ) : preview;

  return (
    <ZonesContext.Provider value={zones}>
    <div className="min-w-0">
      <Link to={links.catalogues(tenantId)} className="mb-3 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="size-4" />{t("catalogues.editor.back", { name: ctx.account.name })}
      </Link>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div className="flex min-w-0 items-center gap-4">
          <CatalogueAvatar icon={form.icon} image={form.image_url} />
          <div className="min-w-0">
            <p className="text-brand-ink mb-1 text-[0.7rem] font-semibold uppercase tracking-[0.16em]">{t("catalogues.title")}</p>
            <h1 className="font-display truncate text-[1.65rem] leading-[1.1] text-slate-900 sm:text-[2rem]"><Signature>{title}</Signature></h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-slate-500">
              {detail && <CatalogueStatus status={detail.status} />}
              <span>{ctx.account.name}</span>
              {ctx.rate_card && <span>· {ctx.rate_card.platform ? t("catalogues.editor.costsFromSuppliers", { currency }) : t("catalogues.editor.costsFrom", { card: `v${ctx.rate_card.version}`, currency })}</span>}
              {dirty && <span className="font-medium text-amber-700">· {t("catalogues.steps.unsaved")}</span>}
            </div>
          </div>
        </div>
        {canManage && detail && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" busy={copy.isPending} onClick={() => copy.mutate()}><Copy className="size-4" />{t("catalogues.editor.copy")}</Button>
            {!killed && detail.status !== "active" && <Button variant="secondary" onClick={() => setAskDelete(true)}><Trash2 className="size-4" />{t("catalogues.editor.delete")}</Button>}
            {!killed && <Button variant="danger" onClick={() => { setError(null); setAskKill(true); }}><Skull className="size-4" />{t("catalogues.kill.button")}</Button>}
          </div>
        )}
      </div>

      <Stepper step={step} summaries={summaries} done={(i) => problems[i] == null && i < LAST} reachable={reachable} onPick={go} />

      {killed && detail && (
        <div className="mb-4 flex items-start gap-3 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-900 ring-1 ring-red-200" data-testid="killed-banner">
          <Skull className="mt-0.5 size-4 shrink-0 text-red-600" />
          <span>{detail.updated_by ? t("catalogues.kill.banner", { who: detail.updated_by, when: killedOn(detail.updated_at) }) : t("catalogues.kill.bannerNoWho", { when: killedOn(detail.updated_at) })}</span>
        </div>
      )}
      {error && !askKill && <div className="mb-4"><Alert>{error}</Alert></div>}
      {!ctx.rate_card && <div className="mb-4"><Alert>{t("catalogues.noCard", { name: ctx.account.name })}</Alert></div>}
      {drift > 0 && !killed && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-sky-50 px-4 py-3 text-sm text-sky-900 ring-1 ring-sky-200">
          <AlertTriangle className="size-4 shrink-0" />
          <span className="flex-1">{t("catalogues.editor.drift", { count: drift })}</span>
          {manage && <Button variant="secondary" busy={recost.isPending} disabled={dirty} onClick={() => (isLive ? setAsk("recost") : recost.mutate(false))}><RefreshCw className="size-4" />{t("catalogues.editor.recost")}</Button>}
        </div>
      )}

      {step === 0 && (
        <TwoCol aside={preview}>
          <DetailsCard form={form} set={set} disabled={!manage} />
        </TwoCol>
      )}
      {step === 1 && (
        <TwoCol aside={<RatesPanel avg={avg} countries={form.countries} table={table} currency={currency} names={names} single={form.kind === "single"} />}>
          <CountriesCard form={form} set={set} setForm={(f) => { setForm(f); setDirty(true); }} ctx={ctx} rates={rates.data} table={table} loading={rates.isFetching && !rates.data} disabled={!manage} names={names} byRegion={byRegion}
            shared={shared} defaults={defaults} pickDefault={(countries) => form.supplier_id != null && pickDefault.mutate({ countries, supplier: form.supplier_id })} picking={pickDefault.isPending} />
        </TwoCol>
      )}
      {step === 2 && (
        <TwoCol aside={<RatesPanel avg={avg} countries={form.countries} table={table} currency={currency} names={names} compact single={form.kind === "single"} />}>
          <BundlesStep {...bundlesProps} />
        </TwoCol>
      )}
      {step === 3 && (
        <TwoCol aside={aside}>
          <PricingStep rows={costed} currency={currency} disabled={!manage} setRow={setRow} bulk={bulk} avgMargin={avgMargin} below={below} sold={plansSold} spread={bundlesProps.spread}
            cheapestOf={multi ? t(form.kind === "single" ? "catalogues.areas.cheapestCountry" : form.kind === "custom" ? "catalogues.areas.cheapestGroup" : "catalogues.areas.cheapestRegion", { count: areas.length }) : null} />
          {/* Every country's own plans, beside the preview of the one clicked. */}
          {areaProps && <div className="mt-5"><AreaPlans {...areaProps} disabled={!manage} n={5} /></div>}
        </TwoCol>
      )}
      {step === 4 && form.kind === "single" && form.supplier_id && (
        <div className="mb-5">
          <SupplierCallsCard body={body} tenantId={tenantId} catalogueId={savedId.current}
            supplier={ctx.suppliers.find((s) => s.id === form.supplier_id)?.name || t("catalogues.untied")} />
        </div>
      )}
      {step === 4 && (
        <ReviewStep form={form} rows={costed} avg={avg} currency={currency} names={names} table={table} problems={problems} aside={aside}
          areaPlans={areaProps ? <AreaPlans {...areaProps} disabled={!manage} /> : null} areas={multi ? areas : null}
          avgMargin={avgMargin} below={below} supplier={ctx.suppliers.find((s) => s.id === form.supplier_id)?.name || t("catalogues.untied")} onEdit={go} />
      )}

      <div className="sticky bottom-0 z-30 -mx-4 mt-6 border-t border-slate-200 bg-white/90 backdrop-blur sm:-mx-6 lg:-mx-8 2xl:-mx-12">
        <div className="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-6 lg:px-8 2xl:px-12">
          <Button variant="secondary" disabled={step === 0} onClick={() => go(step - 1)}><ArrowLeft className="size-4" />{t("catalogues.steps.back")}</Button>
          <p className="hidden flex-1 text-sm text-slate-500 sm:block">
            {problems[step] && step < LAST ? <span className="text-amber-700">{problems[step]}</span> : t("catalogues.steps.of", { n: step + 1, total: STEPS.length, name: t(`catalogues.steps.${STEPS[step]}`) })}
          </p>
          <div className="ml-auto flex flex-wrap gap-2">
            {manage && (dirty || !detail) && (
              <Button variant="secondary" busy={save.isPending} disabled={!canSave} title={!canSave ? t("catalogues.steps.saveNeeds") : undefined} onClick={askOrSave}>
                <Save className="size-4" />{detail ? t("catalogues.editor.save") : t("catalogues.steps.saveDraft")}
              </Button>
            )}
            {step < LAST ? (
              <Button disabled={problems[step] != null} onClick={() => go(step + 1)}>{t("catalogues.steps.next")}<ArrowRight className="size-4" /></Button>
            ) : manage && detail?.status === "active" ? (
              <Button variant="secondary" busy={status.isPending} onClick={() => status.mutate({ status: "inactive" })}>{t("catalogues.editor.deactivate")}</Button>
            ) : manage ? (
              <Button busy={status.isPending} disabled={firstBad !== -1} onClick={() => { setError(null); setAsk("publish"); }}>
                <Rocket className="size-4" />{dirty || !detail ? t("catalogues.steps.saveAndSell") : t("catalogues.editor.activate")}
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      {confirm != null && (
        <Modal title={t("catalogues.editor.belowTitle")} onClose={() => setConfirm(null)}>
          <p className="text-sm text-slate-600">{t("catalogues.editor.belowBody", { count: confirm })}</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirm(null)}>{t("common.cancel")}</Button>
            <Button busy={status.isPending} onClick={() => status.mutate({ status: "active", confirm: true, live: true })}>{t("catalogues.editor.belowGo")}</Button>
          </div>
        </Modal>
      )}
      {ask && (
        <LiveConfirm kind={ask} name={detail?.name ?? form.name.trim()} below={below} drift={drift}
          lines={liveChanges(t, ask, detail, { ...form, regions: form.groups.map((g) => g.key) }, costed, currency, (iso) => names.country({ iso2: iso, name: table.get(iso)?.name ?? iso }))}
          busy={save.isPending || status.isPending || recost.isPending} error={error}
          onClose={() => setAsk(null)}
          onConfirm={() => {
            setError(null);
            if (ask === "recost") recost.mutate(true);
            else if (ask === "publish") status.mutate({ status: "active", confirm: below > 0, live: true });
            else save.mutate(true);
          }} />
      )}
      {run && <SupplierCallsResult out={run} onClose={() => setRun(null)} />}
      {askKill && detail && (
        <KillConfirm id={detail.id} name={detail.name} busy={kill.isPending} error={error}
          onClose={() => { setAskKill(false); setError(null); }} onConfirm={(typed) => { setError(null); kill.mutate(typed); }} />
      )}
      {askDelete && detail && (
        <Modal title={t("catalogues.editor.deleteTitle")} onClose={() => setAskDelete(false)}>
          <p className="text-sm text-slate-600">{t("catalogues.editor.deleteBody", { name: detail.name })}</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAskDelete(false)}>{t("common.cancel")}</Button>
            <Button variant="danger" busy={remove.isPending} onClick={() => remove.mutate()}>{t("catalogues.editor.delete")}</Button>
          </div>
        </Modal>
      )}
    </div>
    </ZonesContext.Provider>
  );
}

const STEPS = ["details", "countries", "bundles", "pricing", "review"] as const;
const LAST = STEPS.length - 1;

function TwoCol({ children, aside }: { children: ReactNode; aside: ReactNode }) {
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0">{children}</div>
      <aside className="space-y-5 lg:sticky lg:top-6 lg:self-start">{aside}</aside>
    </div>
  );
}

function Stepper({ step, summaries, done, reachable, onPick }: { step: number; summaries: string[]; done: (i: number) => boolean; reachable: (i: number) => boolean; onPick: (i: number) => void }) {
  const t = useT();
  return (
    <ol className="mb-6 grid grid-cols-5 gap-1 rounded-2xl bg-white p-1.5 ring-1 ring-slate-200/80">
      {STEPS.map((k, i) => {
        const on = i === step;
        const ok = done(i) && !on;
        const can = reachable(i);
        return (
          <li key={k} className="min-w-0">
            <button type="button" disabled={!can} onClick={() => onPick(i)} aria-current={on ? "step" : undefined}
              className={cx("flex w-full min-w-0 items-center gap-2.5 rounded-xl px-2 py-2 text-left transition sm:px-3",
                on ? "bg-brand/10 ring-1 ring-brand/30" : can ? "hover:bg-slate-50" : "cursor-not-allowed opacity-50")}>
              <span className={cx("flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                on ? "bg-brand text-white" : ok ? "bg-emerald-500 text-white" : "bg-slate-100 text-slate-500")}>
                {ok ? <CheckIcon className="size-4" /> : i + 1}
              </span>
              <span className="hidden min-w-0 md:block">
                <span className={cx("block truncate text-sm font-medium", on ? "text-brand" : "text-slate-800")}>{t(`catalogues.steps.${k}`)}</span>
                <span className="block truncate text-[11px] text-slate-500">{summaries[i]}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function CatalogueAvatar({ icon, image }: { icon: string; image: string }) {
  const Icon = catIcon(icon);
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [image]);
  return (
    <span className="brand-tile relative hidden size-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl text-white sm:flex">
      {image && !broken ? <img src={image} alt="" className="absolute inset-0 size-full object-cover" onError={() => setBroken(true)} /> : <Icon className="size-6" strokeWidth={1.9} />}
    </span>
  );
}

function Section({ n, title, hint, children, aside }: { n?: number; title: string; hint?: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <Card>
      <div className="-mt-1 mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          {n != null && <span className="mt-0.5 flex size-6 items-center justify-center rounded-full bg-brand/10 text-xs font-semibold text-brand">{n}</span>}
          <div>
            <h2 className="font-semibold text-slate-900">{title}</h2>
            {hint && <p className="mt-0.5 text-sm text-slate-500">{hint}</p>}
          </div>
        </div>
        {aside}
      </div>
      {children}
    </Card>
  );
}

const inputCls = "w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20 disabled:bg-slate-50 disabled:text-slate-500";

function DetailsCard({ form, set, disabled }: { form: Form; set: <K extends keyof Form>(k: K, v: Form[K]) => void; disabled: boolean }) {
  const t = useT();
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [form.image_url]);
  return (
    <Section n={1} title={t("catalogues.editor.details")} hint={t("catalogues.editor.detailsHint")}>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block sm:col-span-2">
          <span className="mb-1 block text-sm font-medium text-slate-700">{t("catalogues.field.name")}</span>
          <input className={inputCls} value={form.name} maxLength={120} disabled={disabled} placeholder={t("catalogues.field.namePh")} onChange={(e) => set("name", e.target.value)} />
        </label>
        <div className="sm:col-span-2">
          <span className="mb-1 block text-sm font-medium text-slate-700">{t("catalogues.field.image")}</span>
          <div className="flex gap-3">
            <div className="flex h-[42px] w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-slate-100 ring-1 ring-slate-200">
              {form.image_url && !broken ? <img src={form.image_url} alt="" className="size-full object-cover" onError={() => setBroken(true)} /> : <ImageOff className="size-4 text-slate-400" />}
            </div>
            <input className={inputCls} value={form.image_url} maxLength={1000} disabled={disabled} placeholder="https://…" aria-label={t("catalogues.field.image")} onChange={(e) => set("image_url", e.target.value)} />
          </div>
          {broken && form.image_url && <p className="mt-1 text-xs text-amber-700">{t("catalogues.field.imageBroken")}</p>}
        </div>
        <div className="sm:col-span-2">
          <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("catalogues.field.icon")}</span>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(CAT_ICONS).map(([k, Icon]) => (
              <button key={k} type="button" disabled={disabled} title={k} aria-label={k} aria-pressed={form.icon === k} onClick={() => set("icon", k)}
                className={cx("flex size-9 items-center justify-center rounded-lg ring-1 transition", form.icon === k ? "bg-brand text-white ring-brand" : "bg-white text-slate-600 ring-slate-200 hover:ring-slate-300")}>
                <Icon className="size-4" />
              </button>
            ))}
          </div>
        </div>
        <div className="sm:col-span-2">
          <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("catalogues.field.tags")}</span>
          <div className="flex flex-wrap gap-2">
            <Toggle on={form.is_popular} disabled={disabled} onClick={() => set("is_popular", !form.is_popular)} icon={<Star className={cx("size-4", form.is_popular && "fill-amber-400 text-amber-500")} />} label={t("catalogues.popular")} />
            <Toggle on={form.is_favorite} disabled={disabled} onClick={() => set("is_favorite", !form.is_favorite)} icon={<Heart className={cx("size-4", form.is_favorite && "fill-rose-400 text-rose-500")} />} label={t("catalogues.favorite")} />
          </div>
        </div>
        <label className="block sm:col-span-2">
          <span className="mb-1 block text-sm font-medium text-slate-700">{t("catalogues.field.description")}</span>
          <textarea className={cx(inputCls, "min-h-[72px]")} value={form.description} maxLength={4000} disabled={disabled} onChange={(e) => set("description", e.target.value)} />
        </label>
      </div>
    </Section>
  );
}

function Toggle({ on, onClick, icon, label, disabled }: { on: boolean; onClick: () => void; icon: ReactNode; label: string; disabled?: boolean }) {
  return (
    <button type="button" aria-pressed={on} disabled={disabled} onClick={onClick}
      className={cx("inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium ring-1 transition", on ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-600 ring-slate-200 hover:ring-slate-300")}>
      {icon}{label}
    </button>
  );
}

type Region = NonNullable<ReturnType<typeof useBaseRates>["data"]>["regions"][number];

const areaWord = (kind: Kind): "single" | "group" | "region" => (kind === "single" ? "single" : kind === "custom" ? "group" : "region");
const newGroupKey = () => `c${Array.from({ length: 12 }, () => "0123456789abcdefghijklmnopqrstuvwxyz"[Math.floor(Math.random() * 36)]).join("")}`;

/** What stops a regional, global or custom catalogue's countries from being saved. */
function groupProblem(t: ReturnType<typeof useT>, form: Form): string | null {
  if (form.groups.length < 1) return t(`catalogues.rule.${form.kind === "custom" ? "custom" : form.kind === "global" ? "global" : "regional"}Regions`);
  if ((form.kind === "custom" || form.kind === "global") && form.groups.some((g) => !g.region_id && !g.name.trim()))
    return t(form.kind === "global" ? "catalogues.kinds.globalNeedName" : "catalogues.groups.needName");
  const empty = form.groups.find((g) => !g.countries.length);
  return empty ? t("catalogues.groups.needCountry", { name: empty.name || t("catalogues.groups.unnamed") }) : null;
}

/** The regions (regional, global) or named groups (custom) of a catalogue, each with its own list of countries. */
/** English country name from the browser, for countries not in the rates table (no data rate). */
function englishName(iso: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(iso) ?? iso;
  } catch {
    return iso;
  }
}

function GroupsEditor({ form, setGroups, regions, all, nameOf, table, disabled, problem }: {
  form: Form; setGroups: (g: Group[]) => void; regions: Region[]; all: CountryRate[]; nameOf: (iso: string) => string;
  table: Map<string, CountryRate>; disabled: boolean; problem: string | null;
}) {
  const t = useT();
  const custom = form.kind === "custom";
  // Custom groups and a global catalogue's list carry a name of their own (Global, World...).
  const named = custom || form.kind === "global";
  const change = (key: string, patch: Partial<Group>) => setGroups(form.groups.map((g) => (g.key === key ? { ...g, ...patch } : g)));
  const add = () => setGroups([...form.groups, { key: newGroupKey(), region_id: null, name: "", countries: [] }]);
  return (
    <div className="mt-4 space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium uppercase tracking-wide text-slate-500">
          {t(custom ? "catalogues.groups.title" : "catalogues.editor.covered", { count: custom ? form.groups.length : form.countries.length })}
        </span>
        {custom && !disabled && <Button variant="secondary" onClick={add}><Plus className="size-4" />{t("catalogues.groups.add")}</Button>}
      </div>
      {form.groups.length === 0 && (
        <p className="rounded-xl bg-slate-50 px-3 py-3 text-sm text-slate-500">{t(custom ? "catalogues.groups.empty" : "catalogues.groups.pickAbove")}</p>
      )}
      {form.groups.map((g) => (
        <GroupCard key={g.key} g={g} custom={named && !g.region_id} global={form.kind === "global"} region={regions.find((r) => r.id === g.region_id)} regions={regions} all={all} nameOf={nameOf}
          table={table} disabled={disabled} change={(p) => change(g.key, p)} remove={form.kind === "global" ? null : () => setGroups(form.groups.filter((x) => x.key !== g.key))} />
      ))}
      {problem && form.groups.length > 0 && <p className="text-xs font-medium text-amber-700">{problem}</p>}
    </div>
  );
}

function GroupCard({ g, custom, global, region, regions, all, nameOf, table, disabled, change, remove }: {
  g: Group; custom: boolean; global?: boolean; region?: Region; regions: Region[]; all: CountryRate[]; nameOf: (iso: string) => string;
  table: Map<string, CountryRate>; disabled: boolean; change: (p: Partial<Group>) => void; remove: (() => void) | null;
}) {
  const t = useT();
  const [find, setFind] = useState("");
  const inGroup = new Set(g.countries);
  const drop = (iso: string) => change({ countries: g.countries.filter((x) => x !== iso) });
  const addIsos = (isos: string[]) => change({ countries: [...g.countries, ...isos.filter((i) => !inGroup.has(i))] });
  // A region's countries left out of it, to add back.
  const out = custom ? [] : (region?.countries ?? []).filter((i) => !inGroup.has(i));
  const q = find.trim().toLowerCase();
  const avg = avgPerGb(table, g.countries);
  const matches = custom && q ? all.filter((c) => !inGroup.has(c.iso2) && (nameOf(c.iso2).toLowerCase().includes(q) || c.iso2.toLowerCase() === q)).slice(0, 8) : [];
  return (
    <div className="rounded-xl bg-white p-3 ring-1 ring-slate-200">
      <div className="mb-2 flex items-center gap-2">
        {custom ? (
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            {global && <span className="text-xs font-medium text-slate-600">{t("catalogues.kinds.globalName")}</span>}
            <input className={inputCls} value={g.name} disabled={disabled} maxLength={80} placeholder={t(global ? "catalogues.kinds.globalNamePh" : "catalogues.groups.namePlaceholder")}
              aria-label={t(global ? "catalogues.kinds.globalName" : "catalogues.groups.name")} onChange={(e) => change({ name: e.target.value })} />
          </label>
        ) : (
          <span className="flex min-w-0 flex-1 items-center gap-2">
            {region?.color && <span className="size-2.5 shrink-0 rounded-full" style={{ background: region.color }} />}
            <span className="truncate text-sm font-semibold text-slate-800">{g.name}</span>
            <span className="text-xs text-slate-500">{t("catalogues.groups.selling", { count: g.countries.length, total: region?.countries.length ?? g.countries.length })}</span>
          </span>
        )}
        <span className="shrink-0 rounded-lg bg-brand/5 px-2 py-1 text-right text-xs ring-1 ring-brand/15" data-testid="group-avg">
          <span className="block text-[10px] uppercase tracking-wide text-slate-500">{t(g.countries.length > 1 ? "catalogues.kinds.avgRate" : "catalogues.kinds.rate")}</span>
          <span className="font-semibold tabular-nums text-slate-900">{avg != null ? `${money(avg)} / GB` : "—"}</span>
        </span>
        {!disabled && remove && (
          <button type="button" aria-label={t("catalogues.editor.remove")} onClick={remove} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-red-700"><Trash2 className="size-4" /></button>
        )}
      </div>
      {global && !disabled && g.countries.length < all.length && (
        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
          <span>{t("catalogues.kinds.globalCount", { count: g.countries.length, total: all.length })}</span>
          <button type="button" className="font-semibold text-brand hover:underline" onClick={() => addIsos(all.map((c) => c.iso2))}>{t("catalogues.editor.selectAll", { count: all.length })}</button>
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        {g.countries.map((iso) => (
          <span key={iso} className="inline-flex items-center gap-1.5 rounded-lg bg-white py-1 pl-1.5 pr-1 text-xs ring-1 ring-slate-200">
            <Flag iso2={iso} className="h-3 w-4 rounded-[2px]" />
            <span className="font-medium text-slate-800">{nameOf(iso)}</span>
            <span className="tabular-nums text-slate-400">{rate(table.get(iso)?.rates.data_per_mb)}</span>
            {!disabled && <button type="button" aria-label={t("catalogues.editor.remove")} className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" onClick={() => drop(iso)}><X className="size-3" /></button>}
          </span>
        ))}
        {out.map((iso) => (
          <button key={iso} type="button" disabled={disabled} onClick={() => addIsos([iso])} title={t("catalogues.groups.addBack")}
            className="inline-flex items-center gap-1 rounded-lg border border-dashed border-slate-300 px-1.5 py-1 text-xs text-slate-500 hover:border-slate-400 hover:text-slate-700">
            <Plus className="size-3" /><Flag iso2={iso} className="h-3 w-4 rounded-[2px] opacity-60" />{nameOf(iso)}
          </button>
        ))}
      </div>
      {custom && !disabled && (
        <div className="mt-2 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
            <input className={cx(inputCls, "pl-9")} value={find} onChange={(e) => setFind(e.target.value)} placeholder={t("catalogues.groups.addCountry")} aria-label={t("catalogues.groups.addCountry")} />
            {matches.length > 0 && (
              <div className="absolute inset-x-0 top-full z-10 mt-1 overflow-hidden rounded-xl bg-white shadow-lg ring-1 ring-slate-200">
                {matches.map((c) => (
                  <button key={c.iso2} type="button" onClick={() => { addIsos([c.iso2]); setFind(""); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-slate-50">
                    <Flag iso2={c.iso2} className="h-3 w-4 rounded-[2px]" /><span className="flex-1 truncate">{nameOf(c.iso2)}</span>
                    <span className="tabular-nums text-xs text-slate-400">{rate(c.rates.data_per_mb)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <select className={inputCls} value="" aria-label={t("catalogues.groups.addRegion")} onChange={(e) => { const r = regions.find((x) => x.id === e.target.value); if (r) addIsos(r.countries); }}>
            <option value="">{t("catalogues.groups.addRegion")}</option>
            {regions.map((r) => <option key={r.id} value={r.id}>{r.name} · {t("catalogues.countries", { count: r.countries.length })}</option>)}
          </select>
        </div>
      )}
    </div>
  );
}

type GeoNames = ReturnType<typeof useGeoNames>;

/** The average data rate per GB over some countries (from the rate card), or null. */
function avgPerGb(table: Map<string, CountryRate>, isos: string[]): number | null {
  const v = isos.map((i) => table.get(i)?.rates.data_per_mb).filter((x): x is number => x != null);
  return v.length ? (v.reduce((a, b) => a + b, 0) / v.length) * MB_PER_GB : null;
}

function CountriesCard({ form, set, setForm, ctx, rates, table, loading, disabled, names, byRegion, shared, defaults, pickDefault, picking }: {
  form: Form; set: <K extends keyof Form>(k: K, v: Form[K]) => void; setForm: (f: Form) => void;
  ctx: NonNullable<ReturnType<typeof useCatalogues>["data"]>; rates: ReturnType<typeof useBaseRates>["data"]; table: Map<string, CountryRate>;
  loading: boolean; disabled: boolean; names: GeoNames; byRegion: boolean;
  shared: Map<string, { id: string; name: string }[]>; defaults: Record<string, string>; pickDefault: (countries: string[]) => void; picking: boolean;
}) {
  const t = useT();
  const [search, setSearch] = useState("");
  const all = rates?.countries ?? [];
  const chosen = new Set(form.countries);
  const nameOf = (iso: string) => names.country({ iso2: iso, name: table.get(iso)?.name ?? englishName(iso) });
  const matches = (iso: string) => !search || nameOf(iso).toLowerCase().includes(search.toLowerCase()) || iso.toLowerCase() === search.toLowerCase();
  const shown = all.filter((c) => matches(c.iso2));
  // On the rate card without a data rate: listed (greyed), never selectable.
  const noData = (rates?.no_data_rate ?? []).filter(matches);
  const regions = (rates?.regions ?? []).filter((g) => g.countries.length > 0 && (
    form.kind === "custom" ? true
      : byRegion ? (form.kind === "global") === (g.kind === "global") : form.kind === "global" ? true : g.kind !== "global" && g.code !== "GLOBAL"));
  const continents = new Set(form.countries.map((i) => table.get(i)?.continent).filter(Boolean));

  const toggle = (iso: string) => set("countries", chosen.has(iso) ? form.countries.filter((x) => x !== iso) : [...form.countries, iso]);
  // A single-country catalogue keeps its countries; regional and global ones start again with regions.
  // Single country: every country the supplier sells starts ticked (untick the ones to leave
  // out). Global: one list under a name of its own, every country in it to start with.
  const allIsos = all.map((c) => c.iso2);
  const changeKind = (k: Kind) => {
    if (k === "single") return setForm({ ...form, kind: k, region_id: null, groups: [], countries: form.countries.length && form.kind === "single" ? form.countries : allIsos });
    if (k === "global") return setForm({ ...form, kind: k, region_id: null, countries: allIsos, groups: [{ key: newGroupKey(), region_id: null, name: t("catalogues.kind.global"), countries: allIsos }] });
    setForm({ ...form, kind: k, region_id: null, groups: [], countries: [] });
  };
  // A new single-country catalogue loads with all its countries ticked, once the rates arrive.
  const loaded = useRef(form.countries.length > 0 || form.groups.length > 0);
  useEffect(() => {
    if (loaded.current || disabled || !all.length) return;
    loaded.current = true;
    if (form.kind === "single" && !form.countries.length) setForm({ ...form, countries: allIsos });
    if (form.kind === "global" && !form.groups.length) setForm({ ...form, countries: allIsos, groups: [{ key: newGroupKey(), region_id: null, name: t("catalogues.kind.global"), countries: allIsos }] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all.length]);
  const addRegion = (id: string, isos: string[]) => setForm({ ...form, region_id: id, countries: form.kind === "regional" && !form.countries.length ? isos : [...new Set([...form.countries, ...isos])] });
  // Sold by region or group: each is one area; the catalogue's countries are all of theirs.
  const setGroups = (groups: Group[]) => setForm({
    ...form, groups, region_id: groups.find((g) => g.region_id)?.region_id ?? null, countries: [...new Set(groups.flatMap((g) => g.countries))],
  });
  const toggleRegion = (id: string) => {
    const g = regions.find((x) => x.id === id);
    setGroups(form.groups.some((x) => x.key === id) ? form.groups.filter((x) => x.key !== id)
      : g ? [...form.groups, { key: id, region_id: id, name: g.name, countries: g.countries }] : form.groups);
  };
  const addShown = () => set("countries", [...new Set([...form.countries, ...shown.map((c) => c.iso2)])]);

  // One catalogue, one supplier: only suppliers given to this account (and tied to a supplier).
  const usable = ctx.suppliers.filter((s) => s.can_use);
  const problem = form.kind === "single" ? (form.countries.length < 1 ? t("catalogues.rule.single") : null)
    : byRegion ? groupProblem(t, form)
    : form.kind === "regional" ? (form.countries.length < 2 ? t("catalogues.rule.regional") : null)
    : form.countries.length < 2 || continents.size < 2 ? t("catalogues.rule.global") : null;

  return (
    <Section n={2} title={t("catalogues.editor.countries")} hint={t("catalogues.editor.countriesHint")}>
      <div className="grid gap-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-end">
        <div>
          <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("catalogues.field.kind")}</span>
          <Segmented value={form.kind} onChange={(k) => !disabled && changeKind(k)} options={KINDS.map((k) => [k, t(`catalogues.kind.${k}`)] as [Kind, string])} />
        </div>
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-slate-700">{t("catalogues.field.supplier")}</span>
          <select className={inputCls} disabled={disabled} value={form.supplier_id ?? ""} onChange={(e) => setForm({ ...form, supplier_id: e.target.value, countries: [], region_id: null })}>
            {!usable.some((s) => s.id === form.supplier_id) && <option value={form.supplier_id ?? ""} disabled>{t("catalogues.steps.needSupplier")}</option>}
            {usable.map((s) => <option key={s.id} value={s.id}>{s.name} · {t("catalogues.countries", { count: s.countries })}{s.plan_types.includes("full") ? "" : ` · ${t("catalogues.supplierDataOnly")}`}</option>)}
          </select>
          <span className="mt-1 block text-xs text-slate-500">{t("catalogues.oneSupplierHint")}</span>
        </label>
      </div>
      <div className="mt-3">
        <SupplyTypePicker types={usable.find((s) => s.id === form.supplier_id)?.supply_types} disabled={disabled}
          value={supplyOf(form, usable.find((s) => s.id === form.supplier_id)?.supply_types)} onChange={(v) => setForm({ ...form, supply_type: v })} />
      </div>
      <p className="mt-2 text-xs text-slate-500">{t(byRegion ? `catalogues.kindHint.${form.kind}Regions` : `catalogues.kindHint.${form.kind}`)}</p>

      {byRegion && form.kind === "regional" && (
        <div className="mt-4">
          <span className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-slate-500">{t("catalogues.editor.pickRegions")}</span>
          {loading ? <Spinner /> : regions.length === 0 ? (
            <p className="rounded-xl bg-slate-50 px-3 py-3 text-sm text-slate-500">{t("catalogues.editor.noRegions")}</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {regions.map((g) => {
                const on = form.groups.some((x) => x.key === g.id);
                return (
                  <button key={g.id} type="button" disabled={disabled} aria-pressed={on} onClick={() => toggleRegion(g.id)}
                    className={cx("flex items-center gap-3 rounded-xl px-3 py-2.5 text-left ring-1 transition", on ? "bg-brand/5 ring-brand/40" : "bg-white ring-slate-200 hover:ring-slate-300")}>
                    <span className={cx("flex size-4 shrink-0 items-center justify-center rounded border", on ? "border-brand bg-brand text-white" : "border-slate-300 bg-white")}>{on && <CheckIcon className="size-3" />}</span>
                    {g.color && <span className="size-2.5 shrink-0 rounded-full" style={{ background: g.color }} />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-slate-800">{g.name}</span>
                      <span className="block text-xs text-slate-500">{t("catalogues.editor.regionCountries", { count: g.countries.length, total: g.total })}</span>
                    </span>
                    <span className="shrink-0 text-right text-xs tabular-nums text-slate-600">
                      <span className="block text-[10px] uppercase tracking-wide text-slate-400">{t("catalogues.kinds.avgRate")}</span>
                      {(() => { const v = avgPerGb(table, g.countries); return v != null ? `${money(v)}/GB` : "—"; })()}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {!byRegion && regions.length > 0 && (
        <div className="mt-4">
          <span className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-slate-500">{t(form.kind === "single" ? "catalogues.editor.addRegionCountries" : "catalogues.editor.addRegion")}</span>
          <div className="flex flex-wrap gap-1.5">
            {form.kind === "global" && (
              <button type="button" disabled={disabled} onClick={() => setForm({ ...form, countries: all.map((c) => c.iso2) })}
                className="rounded-full bg-slate-900 px-3 py-1 text-xs font-medium text-white hover:bg-slate-800">{t("catalogues.editor.allCovered", { count: all.length })}</button>
            )}
            {regions.map((g) => {
              const allIn = g.countries.every((i) => chosen.has(i));
              return (
                <button key={g.id} type="button" disabled={disabled} onClick={() => addRegion(g.id, g.countries)}
                  className={cx("inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ring-1 transition", allIn ? "bg-brand/10 text-brand ring-brand/30" : "bg-white text-slate-700 ring-slate-200 hover:ring-slate-300")}>
                  {g.color && <span className="size-2 rounded-full" style={{ background: g.color }} />}
                  {g.name}
                  <span className="tabular-nums text-slate-400">{g.countries.length}/{g.total}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {byRegion && (
        <GroupsEditor form={form} setGroups={setGroups} regions={regions} all={all} nameOf={nameOf} table={table} disabled={disabled} problem={problem} />
      )}

      {!byRegion && <div className="mt-4">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-xs font-medium uppercase tracking-wide text-slate-500">{t(byRegion ? "catalogues.editor.covered" : "catalogues.editor.selected", { count: form.countries.length })}</span>
          <span className="flex items-center gap-3">
            {form.kind === "single" && !disabled && all.length > 0 && form.countries.length < all.length && (
              <button type="button" className="text-xs font-semibold text-brand hover:underline" onClick={() => set("countries", all.map((c) => c.iso2))}>
                {t("catalogues.editor.selectAll", { count: all.length })}
              </button>
            )}
            {form.countries.length > 0 && !byRegion && !disabled && (
              <button type="button" className="text-xs font-medium text-slate-500 hover:text-red-700" onClick={() => setForm({ ...form, countries: [], region_id: null })}>{t("catalogues.editor.clear")}</button>
            )}
          </span>
        </div>
        {form.countries.length === 0 ? (
          <p className="rounded-xl bg-slate-50 px-3 py-3 text-sm text-slate-500">{t("catalogues.editor.noneSelected")}</p>
        ) : (
          <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
            {form.countries.map((iso) => (
              <span key={iso} className="inline-flex items-center gap-1.5 rounded-lg bg-white py-1 pl-1.5 pr-1 text-xs ring-1 ring-slate-200">
                <Flag iso2={iso} className="h-3 w-4 rounded-[2px]" />
                <span className="font-medium text-slate-800">{nameOf(iso)}</span>
                {!byRegion && <ZoneTag iso={iso} />}
                <span className="tabular-nums text-slate-400">{rate(table.get(iso)?.rates.data_per_mb)}</span>
                {!disabled && !byRegion && <button type="button" aria-label={t("catalogues.editor.remove")} className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" onClick={() => toggle(iso)}><X className="size-3" /></button>}
              </span>
            ))}
          </div>
        )}
        {problem && form.countries.length > 0 && <p className="mt-2 text-xs font-medium text-amber-700">{problem}</p>}
      </div>}

      {!byRegion && <div className="mt-4 overflow-hidden rounded-xl ring-1 ring-slate-200">
        <div className="relative border-b border-slate-100 bg-slate-50/70">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("catalogues.editor.searchCountry")} aria-label={t("catalogues.editor.searchCountry")}
            className="w-full bg-transparent py-2.5 pl-9 pr-3 text-sm focus:outline-none" />
          {form.kind === "single" && !disabled && shown.length > 0 && (
            <button type="button" onClick={addShown} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg bg-white px-2 py-1 text-xs font-medium text-brand ring-1 ring-slate-200 hover:ring-slate-300">
              {search ? t("catalogues.editor.addShown", { count: shown.length }) : t("catalogues.editor.allCovered", { count: shown.length })}
            </button>
          )}
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_72px_64px_120px] gap-x-2 border-b border-slate-100 px-3 py-1.5 text-[11px] font-medium uppercase tracking-wide text-slate-400">
          <span>{t("catalogues.col.country")}</span><span className="text-right">{t("catalogues.col.perMb")}</span><span className="text-right">{t("catalogues.col.perGb")}</span><span className="text-right">{t("catalogues.col.voiceSms")}</span>
        </div>
        <div className="max-h-72 overflow-y-auto">
          {loading ? <div className="p-4"><Spinner /></div> : shown.length === 0 ? <p className="px-3 py-4 text-sm text-slate-500">{t("catalogues.noMatch")}</p> : shown.map((c) => {
            const on = chosen.has(c.iso2);
            return (
              <button key={c.iso2} type="button" disabled={disabled} onClick={() => toggle(c.iso2)}
                className={cx("grid w-full grid-cols-[minmax(0,1fr)_72px_64px_120px] items-center gap-x-2 border-b border-slate-50 px-3 py-2 text-left text-sm last:border-0", on ? "bg-brand/5" : "hover:bg-slate-50")}>
                <span className="flex min-w-0 items-center gap-2">
                  <span className={cx("flex size-4 shrink-0 items-center justify-center rounded border", on ? "border-brand bg-brand text-white" : "border-slate-300 bg-white")}>{on && <CheckIcon className="size-3" />}</span>
                  <Flag iso2={c.iso2} className="h-3 w-4 shrink-0 rounded-[2px]" />
                  <span className="truncate text-slate-800">{nameOf(c.iso2)}</span>
                  {!byRegion && <ZoneTag iso={c.iso2} />}
                  {c.networks > 0 && <span className="shrink-0 text-[11px] text-slate-400">{t("catalogues.networksAvg", { count: c.networks })}</span>}
                  {shared.has(c.iso2) && <span className="shrink-0 rounded-full bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 ring-1 ring-amber-200">{t("catalogues.shared.also", { list: shared.get(c.iso2)!.map((x) => x.name).join(", ") })}</span>}
                </span>
                <span className="text-right tabular-nums text-slate-700">{rate(c.rates.data_per_mb)}</span>
                <span className="text-right tabular-nums text-slate-500">{money(c.rates.data_per_mb != null ? c.rates.data_per_mb * MB_PER_GB : null)}</span>
                <span className="text-right text-xs tabular-nums text-slate-500">{c.rates.voice_mo != null || c.rates.sms != null ? `${rate(c.rates.voice_mo)} / ${rate(c.rates.sms)}` : "—"}</span>
              </button>
            );
          })}
          {!loading && noData.map((iso) => (
            <div key={iso} aria-disabled="true" title={t("catalogues.noDataHint")}
              className="grid w-full cursor-not-allowed grid-cols-[minmax(0,1fr)_72px_64px_120px] items-center gap-x-2 border-b border-slate-50 bg-slate-50/60 px-3 py-2 text-left text-sm last:border-0">
              <span className="flex min-w-0 items-center gap-2">
                <span className="flex size-4 shrink-0 rounded border border-slate-200 bg-slate-100" />
                <Flag iso2={iso} className="h-3 w-4 shrink-0 rounded-[2px] opacity-60" />
                <span className="truncate text-slate-500">{nameOf(iso)}</span>
                <span className="shrink-0 rounded-full bg-red-50 px-1.5 py-0.5 text-[11px] font-semibold text-red-700 ring-1 ring-red-200">{t("catalogues.noData")}</span>
              </span>
              <span className="text-right text-slate-400">—</span><span className="text-right text-slate-400">—</span><span className="text-right text-xs text-slate-400">{t("catalogues.noDataShort")}</span>
            </div>
          ))}
        </div>
      </div>}
      {!byRegion && noData.length > 0 && <p className="mt-2 text-xs text-slate-500">{t("catalogues.noDataNote", { count: (rates?.no_data_rate ?? []).length })}</p>}
      <SharedDefaults countries={form.countries} supplier={form.supplier_id ?? ""} supplierName={ctx.suppliers.find((x) => x.id === form.supplier_id)?.name || t("catalogues.untied")}
        shared={shared} defaults={defaults} nameOf={nameOf} disabled={disabled} busy={picking} pick={pickDefault} />
    </Section>
  );
}

/** Countries this supplier shares with the account's other suppliers: the shop shows one
 *  supplier's plans per country, so the default is picked here, one by one or all at once. */
function SharedDefaults({ countries, supplier, supplierName, shared, defaults, nameOf, disabled, busy, pick }: {
  countries: string[]; supplier: string; supplierName: string; shared: Map<string, { id: string; name: string }[]>;
  defaults: Record<string, string>; nameOf: (iso: string) => string; disabled: boolean; busy: boolean; pick: (countries: string[]) => void;
}) {
  const t = useT();
  const list = countries.filter((i) => shared.has(i));
  if (!list.length) return null;
  const notMine = list.filter((i) => defaults[i] !== supplier);
  const open = list.filter((i) => !defaults[i]).length;
  const names = [...new Set(list.flatMap((i) => shared.get(i)!.map((x) => x.name)))].join(", ");
  return (
    <div className="mt-4 rounded-xl bg-amber-50/70 p-4 ring-1 ring-amber-200" data-testid="shared-defaults">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-amber-900"><Star className="size-4 text-amber-500" />{t("catalogues.shared.title", { count: list.length, list: names })}</p>
          <p className="mt-0.5 text-xs text-amber-800">{t("catalogues.shared.hint")}{open > 0 && ` ${t("catalogues.shared.open", { count: open })}`}</p>
        </div>
        {!disabled && notMine.length > 0 && (
          <Button variant="secondary" busy={busy} onClick={() => pick(notMine)}>{t("catalogues.shared.allMine", { name: supplierName, count: notMine.length })}</Button>
        )}
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {list.map((iso) => {
          const d = defaults[iso];
          const mine = d === supplier;
          const other = d && !mine ? shared.get(iso)!.find((x) => x.id === d)?.name : null;
          return (
            <button key={iso} type="button" disabled={disabled || busy || mine} onClick={() => pick([iso])}
              title={mine ? t("catalogues.shared.isDefault", { name: supplierName }) : t("catalogues.shared.makeDefault", { name: supplierName })}
              className={cx("inline-flex items-center gap-1.5 rounded-lg py-1 pl-1.5 pr-2 text-xs ring-1 transition",
                mine ? "bg-white font-medium text-amber-900 ring-amber-300" : "bg-white/70 text-slate-700 ring-amber-200 hover:ring-amber-400")}>
              <Star className={cx("size-3.5", mine ? "fill-amber-400 text-amber-500" : "text-slate-300")} />
              <Flag iso2={iso} className="h-3 w-4 rounded-[2px]" />
              {nameOf(iso)}
              <span className="text-[11px] text-slate-500">{mine ? t("catalogues.shared.default") : other ? t("catalogues.shared.defaultIs", { name: other }) : t("catalogues.shared.none")}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

type Costed = Row & { cost: number | null; high: number | null; areas: AreaCost[] };

type BundlesProps = {
  rows: Costed[]; avg: Avgs | null; currency: string; plans: Service[]; extras: Extras; disabled: boolean;
  setRow: (key: string, p: Partial<Row>) => void; addRows: (sizes: (number | null)[], days: number[], service?: Service) => void;
  removeRow: (key: string) => void;
  /** Sold per country or region: every bundle is a plan in each of them. */
  spread: Spread | null;
};
type Spread = { areas: number; word: "single" | "region" | "group" };

function BundlesStep({ rows, avg, currency, plans, extras, disabled, setRow, addRows, removeRow, spread }: BundlesProps) {
  const t = useT();
  const [sizes, setSizes] = useState<number[]>([1, 3, 5]);
  const [unl, setUnl] = useState(false);
  const [days, setDays] = useState<number[]>([7, 30]);
  const [picked, setServices] = useState<Service[]>(["data"]);
  // Quick add only offers what the supplier sells; data and voice plans can be added together.
  const services = picked.filter((p) => plans.includes(p)).length ? picked.filter((p) => plans.includes(p)) : [plans[0] ?? "data"];
  const flip = (list: number[], v: number) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v].sort((a, b) => a - b));
  const sizeChips = [...new Set([...SIZES_GB, ...sizes])].sort((a, b) => a - b);
  const dayChips = [...new Set([...VALIDITIES, ...days])].sort((a, b) => a - b);
  const count = (sizes.length + (unl ? 1 : 0)) * days.length * services.length;

  return (
    <Section n={3} title={t("catalogues.editor.bundles")} hint={t(spread ? `catalogues.perArea.bundlesHint.${spread.word}` : "catalogues.steps.bundlesHint")}>
      {spread && rows.length > 0 && (
        <p className="mb-4 rounded-xl bg-brand/5 px-3 py-2 text-sm text-slate-700 ring-1 ring-brand/20" data-testid="plans-spread">
          {t(`catalogues.perArea.spread.${spread.word}`, { bundles: rows.length, areas: spread.areas, plans: rows.length * spread.areas })}
        </p>
      )}
      {avg && !spread && (
        <div className="mb-4 flex flex-wrap gap-x-5 gap-y-1 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-500">
          <span>{t("catalogues.editor.costsAt")}</span>
          <span><Wifi className="mr-1 inline size-3.5 text-slate-400" /><b className="font-semibold tabular-nums text-slate-800">{money(avg.data_per_mb.value != null ? avg.data_per_mb.value * MB_PER_GB : null, currency)}</b> / GB</span>
          <span><Phone className="mr-1 inline size-3.5 text-slate-400" /><b className="font-semibold tabular-nums text-slate-800">{rate(avg.voice_mo.value)}</b> / min</span>
          <span><MessageSquare className="mr-1 inline size-3.5 text-slate-400" /><b className="font-semibold tabular-nums text-slate-800">{rate(avg.sms.value)}</b> / SMS</span>
        </div>
      )}
      <div className="rounded-xl p-4 ring-1 ring-slate-200">
        <p className="mb-3 text-sm font-medium text-slate-800">{t("catalogues.editor.quickAdd")}</p>
        <div className="space-y-3">
          <QuickRow label={t("catalogues.col.service")}>
            {plans.map((p) => (
              <Chip key={p} on={services.includes(p)} onClick={() => setServices(services.includes(p) ? services.filter((x) => x !== p) : [...services, p])}>{t(`catalogues.service.${p}`)}</Chip>
            ))}
            {plans.length === 1 && <span className="text-xs text-slate-500">{t("catalogues.steps.onlyService", { service: t(`catalogues.service.${plans[0] ?? "data"}`) })}</span>}
          </QuickRow>
          <QuickRow label={t("catalogues.col.data")}>
            {sizeChips.map((s) => <Chip key={s} on={sizes.includes(s)} onClick={() => setSizes(flip(sizes, s))}>{s} GB</Chip>)}
            <Chip on={unl} onClick={() => setUnl(!unl)}><InfinityIcon className="mr-1 inline size-3.5" />{t("catalogues.unlimited")}</Chip>
            <AddValue label={t("catalogues.editor.otherSize")} unit="GB" onAdd={(v) => !sizes.includes(v) && setSizes(flip(sizes, v))} />
          </QuickRow>
          {unl && <p className="-mt-1 text-xs text-slate-500" data-testid="unlimited-hint">{t("catalogues.unlimitedHint", { gb: UNLIMITED_GB_PER_DAY })}</p>}
          <QuickRow label={t("catalogues.col.validity")}>
            {dayChips.map((d) => <Chip key={d} on={days.includes(d)} onClick={() => setDays(flip(days, d))}>{t("catalogues.days", { count: d })}</Chip>)}
            <AddValue label={t("catalogues.editor.otherDays")} unit={t("catalogues.daysShort")} whole onAdd={(v) => !days.includes(v) && setDays(flip(days, v))} />
          </QuickRow>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button disabled={disabled || !count} onClick={() => services.forEach((sv) => addRows(unl ? [...sizes, null] : sizes, days, sv))}>
            <Plus className="size-4" />{t("catalogues.editor.addN", { count })}
          </Button>
          <Button variant="secondary" disabled={disabled} onClick={() => addRows([1], [7], services[0] ?? "data")}><Plus className="size-4" />{t("catalogues.editor.addOne")}</Button>
          {services.includes("full") && <span className="text-xs text-slate-500">{t("catalogues.steps.fullDefaults")}</span>}
        </div>
      </div>

      <div className="-mx-6 mt-5 overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="border-y border-slate-100 bg-slate-50/60 text-left text-[11px] font-medium uppercase tracking-wide text-slate-500">
              <th className="py-2 pl-6 pr-2">{t("catalogues.col.service")}</th>
              <th className="px-2 py-2">{t("catalogues.col.data")}</th>
              <th className="px-2 py-2">{t("catalogues.col.voiceSmsInc")}</th>
              <th className="px-2 py-2">{t("catalogues.col.validity")}</th>
              <th className="px-2 py-2 text-right">{t("catalogues.col.cost")}</th>
              <th className="px-2 py-2 text-center">{t("catalogues.col.onSale")}</th>
              <th className="py-2 pl-2 pr-6" />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={7} className="px-6 py-10 text-center text-sm text-slate-500">{t("catalogues.editor.noBundles")}</td></tr>
            ) : rows.map((r) => (
              <StructureRow key={r.key} r={r} avg={avg} plans={plans} extras={extras} disabled={disabled} set={(p) => setRow(r.key, p)} remove={() => removeRow(r.key)} />
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

function QuickRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span className="w-20 shrink-0 text-xs font-medium uppercase tracking-wide text-slate-500">{label}</span>
      <div className="flex flex-wrap items-center gap-1.5">{children}</div>
    </div>
  );
}

/** A value that isn't among the chips: typed, then added as a chip of its own. */
function AddValue({ label, unit, whole, onAdd }: { label: string; unit: string; whole?: boolean; onAdd: (v: number) => void }) {
  const [text, setText] = useState("");
  const add = () => {
    const v = Number(text.replace(",", "."));
    if (Number.isFinite(v) && v > 0 && (!whole || Number.isInteger(v))) { onAdd(v); setText(""); }
  };
  return (
    <span className="inline-flex items-center rounded-lg ring-1 ring-dashed ring-slate-300">
      <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
        inputMode="decimal" aria-label={label} placeholder={label} className="w-16 bg-transparent px-2 py-1 text-xs focus:outline-none" />
      <span className="pr-1 text-[11px] text-slate-400">{unit}</span>
      <button type="button" onClick={add} aria-label={label} className="rounded-r-lg px-1.5 py-1 text-slate-500 hover:bg-slate-100"><Plus className="size-3" /></button>
    </span>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={cx("rounded-lg px-2.5 py-1 text-xs font-medium ring-1 transition", on ? "bg-brand text-white ring-brand" : "bg-white text-slate-600 ring-slate-200 hover:ring-slate-300")}>
      {children}
    </button>
  );
}

const cellCls = "rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm tabular-nums focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20 disabled:bg-slate-50";

type Extras = { voice: boolean; sms: boolean };

/** A bundle with voice minutes or SMS the supplier has no rate for. */
function blockedExtras(r: { service: Service; voice_minutes: number | null; sms_count: number | null }, extras: Extras) {
  return r.service === "full" && ((!!r.voice_minutes && !extras.voice) || (!!r.sms_count && !extras.sms));
}

function StructureRow({ r, avg, plans, extras, disabled, set, remove }: { r: Costed; avg: Avgs | null; plans: Service[]; extras: Extras; disabled: boolean; set: (p: Partial<Row>) => void; remove: () => void }) {
  const t = useT();
  const cannot = avg && r.cost == null;
  return (
    <tr className={cx("border-b border-slate-100 align-top last:border-0", !r.is_active && "opacity-55")}>
      <td className="py-2 pl-6 pr-2">
        <select className={cx(cellCls, "w-[124px]")} value={r.service} disabled={disabled} aria-label={t("catalogues.col.service")}
          onChange={(e) => { const s = e.target.value as Service; set({ service: s, voice_minutes: s === "full" && extras.voice ? r.voice_minutes ?? 100 : null, sms_count: s === "full" && extras.sms ? r.sms_count ?? 50 : null }); }}>
          {(["data", "full"] as const).filter((x) => plans.includes(x) || x === r.service).map((x) => <option key={x} value={x}>{t(`catalogues.service.${x}`)}</option>)}
        </select>
        {!plans.includes(r.service) && <span className="mt-1 block text-xs text-rose-600">{t("catalogues.steps.notOffered")}</span>}
      </td>
      <td className="px-2 py-2">
        {r.data_unlimited ? (
          <div className="w-[146px]">
            <select className={cx(cellCls, "w-full")} value="UNL" disabled={disabled} aria-label={t("catalogues.col.unit")} onChange={(e) => set({ data_unlimited: false, data_unit: e.target.value as "MB" | "GB" })}>
              <option value="MB">MB</option><option value="GB">GB</option><option value="UNL">{t("catalogues.unlimited")}</option>
            </select>
            <label className="mt-1 flex items-center gap-1 text-[11px] text-slate-500" title={t("catalogues.pricedAsHint")}>
              {t("catalogues.pricedAs")}
              <input className={cx(cellCls, "w-14 py-0.5 text-right text-xs")} type="number" min={0} step="any" value={r.data_amount} disabled={disabled} aria-label={t("catalogues.pricedAs")}
                onChange={(e) => set({ data_amount: Number(e.target.value) })} />
              {r.data_unit}
            </label>
          </div>
        ) : (
          <div className="flex items-center gap-1">
            <input className={cx(cellCls, "w-16 text-right")} type="number" min={0} step="any" value={r.data_amount} disabled={disabled} aria-label={t("catalogues.col.data")}
              onChange={(e) => set({ data_amount: Number(e.target.value) })} />
            <select className={cx(cellCls, "w-[62px]")} value={r.data_unit} disabled={disabled} aria-label={t("catalogues.col.unit")}
              onChange={(e) => set(e.target.value === "UNL" ? { data_unlimited: true, data_unit: "GB", data_amount: UNLIMITED_GB_PER_DAY * r.validity_days } : { data_unit: e.target.value as "MB" | "GB" })}>
              <option value="MB">MB</option><option value="GB">GB</option><option value="UNL">{t("catalogues.unlimited")}</option>
            </select>
          </div>
        )}
      </td>
      <td className="px-2 py-2">
        {r.service === "full" ? (
          <div className="flex items-center gap-1">
            <Phone className="size-3.5 shrink-0 text-slate-400" />
            <input className={cx(cellCls, "w-16 text-right")} type="number" min={0} value={r.voice_minutes ?? ""} disabled={disabled || (!extras.voice && !r.voice_minutes)} aria-label={t("catalogues.col.minutes")} placeholder="min"
              title={extras.voice ? undefined : t("catalogues.steps.noVoiceRate")}
              onChange={(e) => set({ voice_minutes: e.target.value === "" ? null : Math.max(0, Math.round(Number(e.target.value))) })} />
            <MessageSquare className="ml-1 size-3.5 shrink-0 text-slate-400" />
            <input className={cx(cellCls, "w-16 text-right")} type="number" min={0} value={r.sms_count ?? ""} disabled={disabled || (!extras.sms && !r.sms_count)} aria-label={t("catalogues.col.sms")} placeholder="SMS"
              title={extras.sms ? undefined : t("catalogues.steps.noSmsRate")}
              onChange={(e) => set({ sms_count: e.target.value === "" ? null : Math.max(0, Math.round(Number(e.target.value))) })} />
          </div>
        ) : <span className="inline-block py-1.5 text-slate-300">—</span>}
        {blockedExtras(r, extras) && <span className="mt-1 block text-xs text-rose-600">{t(extras.voice || extras.sms ? "catalogues.steps.extrasNotOffered" : "catalogues.steps.dataOnlySupplier")}</span>}
      </td>
      <td className="px-2 py-2">
        <div className="flex items-center gap-1">
          <input className={cx(cellCls, "w-16 text-right")} type="number" min={1} value={r.validity_days} disabled={disabled} aria-label={t("catalogues.col.validity")}
            onChange={(e) => {
              const d = Math.max(1, Math.round(Number(e.target.value)));
              // Unlimited still on the default allowance (1 GB a day): it follows the days.
              const follow = r.data_unlimited && r.data_unit === "GB" && r.data_amount === UNLIMITED_GB_PER_DAY * r.validity_days;
              set(follow ? { validity_days: d, data_amount: UNLIMITED_GB_PER_DAY * d } : { validity_days: d });
            }} />
          <span className="text-xs text-slate-500">{t("catalogues.daysShort")}</span>
        </div>
      </td>
      <td className="px-2 py-2 text-right">
        <div className="py-1.5 font-medium tabular-nums text-slate-800">{cannot ? <span className="text-xs text-red-700">{t("catalogues.editor.noRate")}</span> : money(r.cost)}</div>
        {r.high != null && r.cost != null && r.high > r.cost + 1e-9 && <div className="text-[11px] tabular-nums text-slate-400" title={t("catalogues.editor.dearestHint")}>{t("catalogues.editor.dearest", { value: money(r.high) })}</div>}
      </td>
      <td className="px-2 py-2 text-center">
        <input type="checkbox" className="mt-2 rounded border-slate-300 text-brand focus:ring-brand" checked={r.is_active} disabled={disabled} aria-label={t("catalogues.col.onSale")} onChange={(e) => set({ is_active: e.target.checked })} />
      </td>
      <td className="py-2 pl-2 pr-6 text-right">
        {!disabled && <button type="button" aria-label={t("catalogues.editor.removeBundle")} onClick={remove} className="mt-1 rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700"><Trash2 className="size-4" /></button>}
      </td>
    </tr>
  );
}

function bundleTitle(t: ReturnType<typeof useT>, r: Row) {
  return `${sizeLabel(r, t("catalogues.unlimited"))} · ${t("catalogues.days", { count: r.validity_days })}`;
}

function PricingStep({ rows, currency, disabled, setRow, bulk, avgMargin, below, cheapestOf, sold, spread }: {
  rows: Costed[]; currency: string; disabled: boolean; setRow: (key: string, p: Partial<Row>) => void; bulk: (rule: PriceRule) => void;
  avgMargin: number | null; below: number; cheapestOf?: string | null;
  /** Every plan on sale: each bundle in each country or region (one area: the bundles). */
  sold: { cost: number | null; price: number | null }[]; spread: Spread | null;
}) {
  const t = useT();
  const [margin, setMargin] = useState("30");
  const [charm, setCharm] = useState(true);
  const lowest = Math.min(...sold.map((r) => r.price ?? Infinity));
  const profit = sold.reduce((a, r) => a + (r.price != null && r.cost != null ? r.price - r.cost : 0), 0);
  const tiles: [string, ReactNode, boolean?][] = [
    ...(spread ? [[t("catalogues.perArea.plansTile"), String(sold.length)] as [string, ReactNode]] : []),
    [t("catalogues.editor.avgMargin"), <MarginChip key="m" m={avgMargin} className="text-base" />],
    [t("catalogues.steps.lowestPrice"), money(Number.isFinite(lowest) ? lowest : null, currency)],
    [t("catalogues.steps.profitAll"), money(profit, currency)],
    [t("catalogues.kpi.below"), String(below), below > 0],
  ];
  return (
    <Section n={4} title={t("catalogues.steps.pricing")} hint={t(spread ? `catalogues.perArea.pricingHint.${spread.word}` : "catalogues.steps.pricingHint")}>
      <dl className={cx("mb-4 grid grid-cols-2 gap-2", spread ? "sm:grid-cols-5" : "sm:grid-cols-4")}>
        {tiles.map(([k, v, bad]) => (
          <div key={k} className="rounded-xl bg-slate-50 px-3 py-2">
            <dt className="text-[11px] text-slate-500">{k}</dt>
            <dd className={cx("mt-0.5 text-lg font-semibold tabular-nums", bad ? "text-red-700" : "text-slate-900")}>{v}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-2 rounded-xl p-3 text-sm ring-1 ring-slate-200">
        <Wand2 className="size-4 text-brand" />
        <span className="font-medium text-slate-700">{t("catalogues.editor.priceAll")}</span>
        <div className="relative">
          <input value={margin} onChange={(e) => setMargin(e.target.value)} inputMode="decimal" aria-label={t("catalogues.editor.marginPct")}
            className="w-20 rounded-lg border border-slate-200 bg-white py-1.5 pl-2 pr-6 text-right text-sm tabular-nums focus:border-brand focus:outline-none" />
          <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-slate-400">%</span>
        </div>
        <span className="text-slate-500">{t("catalogues.steps.onCost")}</span>
        <label className="inline-flex items-center gap-1.5 text-slate-600">
          <input type="checkbox" checked={charm} onChange={(e) => setCharm(e.target.checked)} className="rounded border-slate-300 text-brand focus:ring-brand" />
          {t("catalogues.editor.charm")}
        </label>
        <Button variant="secondary" disabled={disabled || !Number.isFinite(Number(margin)) || margin.trim() === ""} onClick={() => bulk({ kind: "pct", value: Number(margin), charm, round: charm ? null : 2 })}>
          {t("catalogues.editor.apply")}
        </Button>
      </div>
      <div className="-mx-6 mt-4 overflow-x-auto">
        <table className="w-full min-w-[600px] text-sm">
          <thead>
            <tr className="border-y border-slate-100 bg-slate-50/60 text-left text-[11px] font-medium uppercase tracking-wide text-slate-500">
              <th className="py-2 pl-6 pr-2">{t(spread ? "catalogues.perArea.bundleRule" : "catalogues.steps.bundle")}</th>
              <th className="px-2 py-2 text-right">{t("catalogues.col.cost")}</th>
              <th className="px-2 py-2">{t("catalogues.col.price")}</th>
              <th className="px-2 py-2 text-right">{t("catalogues.col.margin")}</th>
              <th className="py-2 pl-2 pr-6 text-right">{t("catalogues.col.pricePerGb")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => <PriceRow key={r.key} r={r} disabled={disabled} set={(p) => setRow(r.key, p)} />)}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-slate-500">{t("catalogues.editor.cellHelp")}</p>
      {cheapestOf && <p className="mt-1 text-xs font-medium text-slate-600">{cheapestOf}</p>}
    </Section>
  );
}

function PriceRow({ r, disabled, set }: { r: Costed; disabled: boolean; set: (p: Partial<Row>) => void }) {
  const t = useT();
  const [text, setText] = useState<string | null>(null);
  // Sold per country or region: the cost spans them, and the margin is their average.
  const on = r.areas.filter((a) => !a.off);
  const multi = r.areas.length > 0;
  const margins = on.map((a) => marginOf(a.cost, a.price)).filter((x): x is number => x != null);
  const m = multi ? (margins.length ? margins.reduce((a, b) => a + b, 0) / margins.length : null) : marginOf(r.cost, r.price);
  const gb = megabytes(r) / MB_PER_GB;
  const commit = () => {
    if (text == null) return;
    const v = readCell(text);
    setText(null);
    if (!v) return;
    if (v.kind === "none") set({ price: null, rule: null });
    else if (v.kind === "price") set({ price: Math.round(v.value * 1e6) / 1e6, rule: null });
    else set({ rule: { kind: v.kind, value: v.value, round: 2 }, price: null });
  };
  const ruleText = r.rule ? (r.rule.kind === "pct" ? t("catalogues.rule.pct", { value: r.rule.value }) : t("catalogues.rule.amount", { value: r.rule.value })) + (r.rule.charm ? " · .99" : "") : r.price != null ? t("catalogues.rule.typed") : "";
  return (
    <tr className={cx("border-b border-slate-100 align-top last:border-0", !r.is_active && "opacity-50")}>
      <td className="py-2.5 pl-6 pr-2">
        <div className="font-medium text-slate-900">{bundleTitle(t, r)}</div>
        <div className="text-xs text-slate-500">
          {t(`catalogues.service.${r.service}`)}{r.service === "full" ? ` · ${r.voice_minutes ?? 0} min · ${r.sms_count ?? 0} SMS` : ""}{!r.is_active ? ` · ${t("catalogues.steps.offSale")}` : ""}
        </div>
      </td>
      <td className="px-2 py-2.5 text-right">
        <div className="font-medium tabular-nums text-slate-800">{money(r.cost)}</div>
        {r.high != null && r.cost != null && r.high > r.cost + 1e-9 && <div className="text-[11px] tabular-nums text-slate-400" title={t("catalogues.editor.dearestHint")}>{t(multi ? "catalogues.perArea.upTo" : "catalogues.editor.dearest", { value: money(r.high) })}</div>}
        {!multi && r.saved_cost != null && r.cost != null && Math.abs(r.saved_cost - r.cost) > 1e-6 && <div className="text-[11px] text-sky-700">{t("catalogues.editor.was", { value: money(r.saved_cost) })}</div>}
      </td>
      <td className="px-2 py-2">
        <input className={cx(cellCls, "w-28 text-right font-medium", !multi && r.price != null && r.cost != null && r.price < r.cost && "border-red-300 bg-red-50/50 text-red-800")}
          value={text ?? (r.price != null ? r.price.toFixed(2) : "")} placeholder={t("catalogues.editor.pricePh")} disabled={disabled} aria-label={t("catalogues.col.price")}
          onFocus={() => setText(r.price != null ? String(r.price) : "")} onChange={(e) => setText(e.target.value)} onBlur={commit}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setText(null); }} />
        {ruleText && <div className="mt-0.5 text-[11px] text-slate-400">{ruleText}</div>}
        <TokenPrice price={r.price} className="mt-0.5 flex" />
      </td>
      <td className="px-2 py-2.5 text-right"><MarginChip m={m} />
        {multi ? <div className="mt-0.5 text-[11px] text-slate-400">{t("catalogues.perArea.avgOver", { count: on.length })}</div>
          : r.price != null && r.cost != null && <div className="mt-0.5 text-[11px] tabular-nums text-slate-400">{money(r.price - r.cost)}</div>}</td>
      <td className="py-2.5 pl-2 pr-6 text-right tabular-nums text-slate-600">{r.price != null && gb > 0 && !r.data_unlimited ? money(r.price / gb) : "—"}</td>
    </tr>
  );
}

const AREA_PAGE = 20;
type AreaFilter = "all" | "below" | "typed" | "off";

/** Every country (single) or region / group the catalogue sells, each with its own plans: one per
 *  bundle, at that country's own cost. A price can be typed for any one plan (an empty one
 *  follows the bundle's margin), any plan or whole country can be switched off, and a country can
 *  be taken out. Clicking a country shows its plans and rates in the preview. */
function AreaPlans({ rows, areas, kind, currency, areaAvgs, focus, onFocus, disabled, setFixed, setOff, removeArea, n }: {
  rows: Costed[]; areas: Area[]; kind: Kind; currency: string; areaAvgs: (Avgs | null)[];
  focus: string | null; onFocus: (key: string) => void; disabled: boolean;
  setFixed: (row: string, area: string, v: number | null) => void; setOff: (row: string | null, area: string, off: boolean) => void;
  removeArea: ((area: string) => void) | null; n?: number;
}) {
  const t = useT();
  const [search, setSearch] = useState("");
  const [only, setOnly] = useState<AreaFilter>("all");
  const [page, setPage] = useState(0);
  const [askRemove, setAskRemove] = useState<Area | null>(null);
  const word = areaWord(kind);
  const cell = (r: Costed, key: string) => r.areas.find((x) => x.key === key);
  const isBelow = (a?: AreaCost) => !!a && !a.off && a.price != null && a.cost != null && a.price < a.cost - 1e-9;
  const onIn = (key: string) => rows.filter((r) => r.is_active && !cell(r, key)?.off).length;
  const q = search.trim().toLowerCase();
  const shown = areas.filter((a) => (!q || a.name.toLowerCase().includes(q) || a.key.toLowerCase() === q)
    && (only === "all" || rows.some((r) => {
      const c = cell(r, a.key);
      return only === "below" ? r.is_active && isBelow(c) : only === "typed" ? !!c?.fixed : !!c?.off && !c.gone;
    })));
  const pages = Math.max(1, Math.ceil(shown.length / AREA_PAGE));
  const at = Math.min(page, pages - 1);
  const slice = shown.slice(at * AREA_PAGE, (at + 1) * AREA_PAGE);
  const live = rows.filter((r) => r.is_active).length;
  const onSale = rows.reduce((a, r) => a + (r.is_active ? r.areas.filter((x) => !x.off).length : 0), 0);
  const areasOn = areas.filter((a) => onIn(a.key) > 0).length;
  return (
    <Section n={n} title={t(`catalogues.grid.title.${word}`)}
      hint={t(`catalogues.perArea.tableHint.${word}`, { plans: onSale, areas: areas.length, on: areasOn, bundles: live })}>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div className="relative min-w-[14rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} placeholder={t("catalogues.areas.find")} aria-label={t("catalogues.areas.find")}
            className="w-full rounded-xl border border-slate-200 py-2 pl-9 pr-3 text-sm focus:border-brand focus:outline-none" />
        </div>
        <Segmented size="sm" value={only} onChange={(v) => { setOnly(v); setPage(0); }}
          options={[["all", t("catalogues.grid.all", { count: areas.length })], ["below", t("catalogues.grid.below")], ["typed", t("catalogues.grid.typed")], ["off", t("catalogues.perArea.offFilter")]]} />
      </div>
      <div className="-mx-6 overflow-x-auto border-y border-slate-100">
        <table className="w-full min-w-[640px] text-sm" data-testid="area-plans">
          <thead>
            <tr className="bg-slate-50/80 text-left text-[11px] font-medium uppercase tracking-wide text-slate-500">
              <th className="py-2 pl-6 pr-2">{t(kind === "single" ? "catalogues.perArea.countryPlan" : "catalogues.perArea.areaPlan")}</th>
              <th className="px-2 py-2 text-right">{t("catalogues.col.cost")}</th>
              <th className="px-2 py-2 text-right">{t("catalogues.col.price")}</th>
              <th className="px-2 py-2 text-right">{t("catalogues.col.margin")}</th>
              <th className="py-2 pl-2 pr-6 text-right">{t("catalogues.col.onSale")}</th>
            </tr>
          </thead>
          {slice.length === 0 && <tbody><tr><td colSpan={5} className="px-6 py-8 text-center text-slate-500">{t("catalogues.noMatch")}</td></tr></tbody>}
          {slice.map((a) => {
            const avg = areaAvgs[areas.indexOf(a)] ?? null;
            const on = onIn(a.key);
            const sel = focus === a.key;
            const anyOn = rows.some((r) => !cell(r, a.key)?.off);
            const plans = rows.filter((r) => !cell(r, a.key)?.gone);
            return (
              <tbody key={a.key} onClick={() => onFocus(a.key)} className={cx("cursor-pointer border-t border-slate-200", sel && "bg-brand/[0.04]")} data-testid={`area-${a.key}`}>
                <tr className={cx(sel ? "bg-brand/10" : "bg-slate-50/70")}>
                  <th scope="rowgroup" colSpan={4} className={cx("py-2 pl-6 pr-2 text-left font-normal", sel && "shadow-[inset_3px_0_0_var(--color-brand,#4f46e5)]")}>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                      <span className="flex items-center gap-2 font-semibold text-slate-900">
                        {kind === "single" && <Flag iso2={a.key} className="h-3 w-4 shrink-0 rounded-[2px]" />}
                        {a.name}
                        {kind === "single" && <ZoneTag iso={a.key} />}
                      </span>
                      {kind !== "single" && <span className="text-xs text-slate-500">{t("catalogues.countries", { count: a.countries.length })}</span>}
                      <span className="text-xs tabular-nums text-slate-500">
                        <Wifi className="mr-1 inline size-3 text-slate-400" />
                        {avg?.data_per_mb.value != null ? `${money(avg.data_per_mb.value * MB_PER_GB, currency)} / GB` : t("catalogues.editor.noRate")}
                        {kind !== "single" && avg?.data_per_mb.value != null ? ` · ${t("catalogues.perArea.avgShort")}` : ""}
                      </span>
                      <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-medium", on === 0 ? "bg-slate-200 text-slate-600" : on < live ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800")}>
                        {on === 0 ? t("catalogues.perArea.areaOff") : t("catalogues.perArea.onOf", { on, total: live })}
                      </span>
                    </span>
                  </th>
                  <td className="py-2 pl-2 pr-6 text-right">
                    <span className="inline-flex items-center gap-1">
                      <Switch on={anyOn} disabled={disabled} label={t(`catalogues.perArea.areaSwitch.${word}`, { name: a.name })} onChange={(v) => setOff(null, a.key, !v)} />
                      {removeArea && !disabled && (
                        <button type="button" aria-label={t(`catalogues.perArea.remove.${word}`, { name: a.name })} title={t(`catalogues.perArea.remove.${word}`, { name: a.name })}
                          onClick={() => setAskRemove(a)} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700"><Trash2 className="size-4" /></button>
                      )}
                    </span>
                  </td>
                </tr>
                {plans.map((r) => {
                  const c = cell(r, a.key);
                  if (!c) return null;
                  const m = marginOf(c.cost, c.price);
                  const dim = !r.is_active || c.off;
                  return (
                    <tr key={r.key} className="border-t border-slate-100">
                      <td className={cx("py-1.5 pl-10 pr-2", dim && "opacity-50")}>
                        <span className="font-medium text-slate-800">{bundleTitle(t, r)}</span>
                        <span className="ml-2 text-xs text-slate-500">{t(`catalogues.service.${r.service}`)}{!r.is_active ? ` · ${t("catalogues.perArea.bundleOff")}` : ""}</span>
                      </td>
                      <td className={cx("px-2 py-1.5 text-right tabular-nums text-slate-600", dim && "opacity-50")}>
                        {c.cost == null ? <span className="text-xs text-red-700">{t("catalogues.editor.noRate")}</span> : money(c.cost)}
                      </td>
                      <td className={cx("px-2 py-1 text-right", dim && "opacity-50")}>
                        <AreaPriceInput r={r} a={c} disabled={disabled} set={(v) => setFixed(r.key, a.key, v)} onFocus={() => onFocus(a.key)} />
                      </td>
                      <td className={cx("px-2 py-1.5 text-right", dim && "opacity-50")}>
                        <MarginChip m={m} />
                      </td>
                      <td className="py-1.5 pl-2 pr-6 text-right">
                        <input type="checkbox" className="rounded border-slate-300 text-brand focus:ring-brand" checked={!c.off} disabled={disabled}
                          aria-label={t("catalogues.perArea.planSwitch", { bundle: bundleTitle(t, r), name: a.name })} onChange={(e) => setOff(r.key, a.key, !e.target.checked)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            );
          })}
        </table>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <span>{t("catalogues.perArea.help")}</span>
        {pages > 1 && (
          <span className="flex items-center gap-2">
            <Button variant="secondary" disabled={at === 0} onClick={() => setPage(at - 1)} aria-label={t("catalogues.steps.back")}><ArrowLeft className="size-4" /></Button>
            {t("catalogues.grid.page", { from: at * AREA_PAGE + 1, to: Math.min(shown.length, (at + 1) * AREA_PAGE), total: shown.length })}
            <Button variant="secondary" disabled={at >= pages - 1} onClick={() => setPage(at + 1)} aria-label={t("catalogues.steps.next")}><ArrowRight className="size-4" /></Button>
          </span>
        )}
      </div>
      {askRemove && removeArea && (
        <Modal title={t(`catalogues.perArea.remove.${word}`, { name: askRemove.name })} onClose={() => setAskRemove(null)}>
          <p className="text-sm text-slate-600">{t(`catalogues.perArea.removeBody.${word}`, { name: askRemove.name, count: rows.length })}</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAskRemove(null)}>{t("common.cancel")}</Button>
            <Button variant="danger" onClick={() => { removeArea(askRemove.key); setAskRemove(null); }}><Trash2 className="size-4" />{t("catalogues.perArea.removeGo")}</Button>
          </div>
        </Modal>
      )}
    </Section>
  );
}

function Switch({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} title={label} disabled={disabled} onClick={() => onChange(!on)}
      className={cx("relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:opacity-50", on ? "bg-emerald-500" : "bg-slate-300")}>
      <span className={cx("inline-block size-4 rounded-full bg-white shadow transition", on ? "translate-x-[18px]" : "translate-x-0.5")} />
    </button>
  );
}

function AreaPriceInput({ r, a, disabled, set, onFocus }: { r: Costed; a: AreaCost; disabled: boolean; set: (v: number | null) => void; onFocus: () => void }) {
  const t = useT();
  const [text, setText] = useState<string | null>(null);
  const follows = r.rule ? priceBy(a.cost, r.rule) : r.price;
  const below = a.price != null && a.cost != null && a.price < a.cost - 1e-9;
  const commit = () => {
    if (text == null) return;
    const raw = text.trim().replace(",", ".");
    setText(null);
    if (raw === "") return set(null);
    const v = Number(raw);
    if (Number.isFinite(v) && v >= 0) set(Math.round(v * 100) / 100);
  };
  return (
    <span className="inline-flex items-center gap-1">
      {a.fixed && !disabled && <button type="button" className="text-xs text-brand hover:underline" onClick={() => set(null)} title={t("catalogues.areas.reset")} aria-label={t("catalogues.areas.reset")}>↺</button>}
      <input className={cx(cellCls, "w-24 text-right font-medium", a.fixed && "border-amber-300 bg-amber-50/60", below && "border-red-300 bg-red-50/50 text-red-800")}
        value={text ?? (a.price != null ? a.price.toFixed(2) : "")} placeholder={follows != null ? follows.toFixed(2) : "—"} disabled={disabled}
        aria-label={t("catalogues.grid.cell", { bundle: bundleTitle(t, r), name: a.name })} inputMode="decimal" title={a.fixed ? t("catalogues.areas.typed") : t("catalogues.areas.follows")}
        onFocus={() => { onFocus(); setText(a.fixed && a.price != null ? String(a.price) : ""); }} onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setText(null); }} />
    </span>
  );
}

function ReviewStep({ form, rows, avg, currency, names, table, problems, avgMargin, below, supplier, onEdit, aside, areaPlans, areas }: {
  form: Form; rows: Costed[]; avg: Avgs | null; currency: string; names: GeoNames; table: Map<string, CountryRate>;
  problems: (string | null)[]; avgMargin: number | null; below: number; supplier: string; onEdit: (i: number) => void;
  aside: ReactNode; areaPlans: ReactNode; areas: Area[] | null;
}) {
  const t = useT();
  const live = rows.filter((r) => r.is_active);
  const checks: [string, boolean, string?][] = [
    [t("catalogues.steps.checkDetails"), problems[0] == null, problems[0] ?? undefined],
    [t("catalogues.steps.checkCountries"), problems[1] == null, problems[1] ?? undefined],
    [t("catalogues.steps.checkBundles"), problems[2] == null, problems[2] ?? undefined],
    [t("catalogues.steps.checkPrices"), problems[3] == null, problems[3] ?? undefined],
  ];
  const Edit = ({ i }: { i: number }) => <button type="button" onClick={() => onEdit(i)} className="text-sm font-medium text-brand hover:underline">{t("catalogues.steps.edit")}</button>;
  return (
    <TwoCol aside={
      <>
        {aside}
        <Card>
          <p className="-mt-1 mb-3 text-xs font-medium uppercase tracking-wide text-slate-500">{t("catalogues.steps.checks")}</p>
          <ul className="space-y-2.5">
            {checks.map(([label, ok, why]) => (
              <li key={label} className="flex items-start gap-2 text-sm">
                <span className={cx("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full", ok ? "bg-emerald-500 text-white" : "bg-amber-400 text-white")}>{ok ? <CheckIcon className="size-3" /> : <X className="size-3" />}</span>
                <span><span className="text-slate-800">{label}</span>{!ok && why && <span className="block text-xs text-amber-700">{why}</span>}</span>
              </li>
            ))}
            {below > 0 && <li className="flex items-start gap-2 text-sm text-red-700"><AlertTriangle className="mt-0.5 size-4 shrink-0" />{t("catalogues.belowCount", { count: below })}</li>}
          </ul>
        </Card>
      </>
    }>
      <div className="space-y-5">
        <Card>
          <div className="-mt-1 flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <CatalogueAvatar icon={form.icon} image={form.image_url} />
              <div className="min-w-0">
                <p className="truncate font-semibold text-slate-900">{form.name || "—"}</p>
                <p className="text-sm text-slate-500">{[form.is_popular && t("catalogues.popular"), form.is_favorite && t("catalogues.favorite")].filter(Boolean).join(" · ") || t("catalogues.steps.noTags")}</p>
                {form.description && <p className="mt-1 line-clamp-2 text-sm text-slate-600">{form.description}</p>}
              </div>
            </div>
            <Edit i={0} />
          </div>
        </Card>
        <Card>
          <div className="-mt-1 mb-3 flex items-start justify-between gap-3">
            <div>
              <p className="font-semibold text-slate-900">{t(`catalogues.kind.${form.kind}`)} · {areas && form.kind !== "single" ? `${t(form.kind === "custom" ? "catalogues.groups.n" : "catalogues.regionsN", { count: areas.length })} · ` : ""}{t("catalogues.countries", { count: form.countries.length })}</p>
              {areas && <p className="text-sm text-slate-600">{t(`catalogues.perArea.spread.${areaWord(form.kind)}`, { bundles: live.length, areas: areas.length, plans: live.reduce((n, r) => n + r.areas.filter((x) => !x.off).length, 0) })}</p>}
              <p className="text-sm text-slate-500">{supplier}</p>
            </div>
            <Edit i={1} />
          </div>
          {areas ? (
            // Each country (or region) is sold on its own: listed with the plans on sale there.
            <div className="flex max-h-60 flex-wrap gap-1.5 overflow-y-auto" data-testid="review-areas">
              {areas.map((a) => {
                const on = live.filter((r) => r.areas.some((x) => x.key === a.key && !x.off)).length;
                return (
                  <span key={a.key} className={cx("inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs ring-1", on ? "bg-slate-50 ring-slate-200" : "bg-slate-100 text-slate-400 ring-slate-200 line-through")}>
                    {form.kind === "single" && <Flag iso2={a.key} className="h-3 w-4 rounded-[2px]" />}{a.name}
                    {form.kind === "single" && <ZoneTag iso={a.key} />}
                    <span className={cx("rounded-full px-1.5 text-[10px] font-semibold tabular-nums", on ? "bg-brand/10 text-brand" : "bg-slate-200 text-slate-500")}>{t("catalogues.perArea.plansN", { count: on })}</span>
                  </span>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {form.countries.map((iso) => (
                <span key={iso} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-50 px-2 py-1 text-xs ring-1 ring-slate-200">
                  <Flag iso2={iso} className="h-3 w-4 rounded-[2px]" />{names.country({ iso2: iso, name: table.get(iso)?.name ?? iso })}
                </span>
              ))}
            </div>
          )}
          {avg && !areas && (
            <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {([["dataPerGb", avg.data_per_mb.value != null ? money(avg.data_per_mb.value * MB_PER_GB, currency) : "—"], ["voice_mo", rate(avg.voice_mo.value)], ["voice_mt", rate(avg.voice_mt.value)], ["sms", rate(avg.sms.value)]] as const).map(([k, v]) => (
                <div key={k} className="rounded-xl bg-slate-50 px-3 py-2"><dt className="text-[11px] text-slate-500">{t(`catalogues.rates.${k}`)}</dt><dd className="font-semibold tabular-nums text-slate-900">{v}</dd></div>
              ))}
            </dl>
          )}
        </Card>
        <Card>
          <div className="-mt-1 mb-3 flex items-start justify-between gap-3">
            <div>
              <p className="font-semibold text-slate-900">{t("catalogues.steps.bundlesN", { count: rows.length })} · {t("catalogues.bundlesOnSale", { count: live.length })}</p>
              <p className="text-sm text-slate-500">{t("catalogues.editor.avgMargin")} {fmtMargin(avgMargin)}</p>
            </div>
            <div className="flex gap-3"><Edit i={2} /><button type="button" onClick={() => onEdit(3)} className="text-sm font-medium text-brand hover:underline">{t("catalogues.steps.editPrices")}</button></div>
          </div>
          <div className="-mx-6 overflow-x-auto">
            <table className="w-full min-w-[520px] text-sm">
              <thead>
                <tr className="border-y border-slate-100 bg-slate-50/60 text-left text-[11px] font-medium uppercase tracking-wide text-slate-500">
                  <th className="py-2 pl-6 pr-2">{t("catalogues.steps.bundle")}</th>
                  {areas && <th className="px-2 py-2 text-right">{t(`catalogues.perArea.soldIn.${areaWord(form.kind)}`)}</th>}
                  <th className="px-2 py-2 text-right">{t("catalogues.col.cost")}</th>
                  <th className="px-2 py-2 text-right">{t("catalogues.col.price")}</th>
                  <th className="py-2 pl-2 pr-6 text-right">{t("catalogues.col.margin")}</th>
                </tr>
              </thead>
              <tbody>
                {areas && rows.map((r) => {
                  const on = r.areas.filter((x) => !x.off);
                  const range = (v: (number | null)[], cur?: string) => {
                    const n = v.filter((x): x is number => x != null);
                    if (!n.length) return "—";
                    const lo = Math.min(...n), hi = Math.max(...n);
                    return hi > lo + 1e-9 ? `${money(lo)} – ${money(hi, cur)}` : money(lo, cur);
                  };
                  const ms = on.map((x) => marginOf(x.cost, x.price)).filter((x): x is number => x != null);
                  return (
                    <tr key={r.key} className={cx("border-b border-slate-100 last:border-0", !r.is_active && "opacity-50")}>
                      <td className="py-2 pl-6 pr-2"><span className="font-medium text-slate-900">{bundleTitle(t, r)}</span><span className="ml-2 text-xs text-slate-500">{t(`catalogues.service.${r.service}`)}</span></td>
                      <td className="px-2 py-2 text-right tabular-nums text-slate-600">{on.length} / {r.areas.filter((x) => !x.gone).length}</td>
                      <td className="px-2 py-2 text-right tabular-nums text-slate-600">{range(on.map((x) => x.cost))}</td>
                      <td className="px-2 py-2 text-right font-semibold tabular-nums text-slate-900">{range(on.map((x) => x.price), currency)}</td>
                      <td className="py-2 pl-2 pr-6 text-right"><MarginChip m={ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : null} /></td>
                    </tr>
                  );
                })}
                {!areas && rows.map((r) => (
                  <tr key={r.key} className={cx("border-b border-slate-100 last:border-0", !r.is_active && "opacity-50")}>
                    <td className="py-2 pl-6 pr-2"><span className="font-medium text-slate-900">{bundleTitle(t, r)}</span><span className="ml-2 text-xs text-slate-500">{t(`catalogues.service.${r.service}`)}</span></td>
                    <td className="px-2 py-2 text-right tabular-nums text-slate-600">{money(r.cost)}</td>
                    <td className="px-2 py-2 text-right font-semibold tabular-nums text-slate-900">{money(r.price, currency)}</td>
                    <td className="py-2 pl-2 pr-6 text-right"><MarginChip m={marginOf(r.cost, r.price)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        {areaPlans}
      </div>
    </TwoCol>
  );
}

const RATE_ICON: Record<RateKey, typeof Wifi> = { data_per_mb: Wifi, voice_mo: Phone, voice_mt: PhoneIncoming, sms: MessageSquare };

function RatesPanel({ avg, countries, table, currency, names, compact, single, title }: {
  avg: Avgs | null; countries: string[]; table: Map<string, CountryRate>; currency: string; names: GeoNames; compact?: boolean;
  /** Single-country catalogue: each country sells on its own rate, the average is only a guide. */
  single?: boolean;
  /** The one country or region shown (the preview's). */
  title?: string;
}) {
  const t = useT();
  const order: RateKey[] = ["data_per_mb", "voice_mo", "voice_mt", "sms"];
  const list = countries.map((iso) => ({ iso, v: table.get(iso)?.rates.data_per_mb ?? null })).sort((a, b) => (b.v ?? 0) - (a.v ?? 0));
  const top = Math.max(...list.map((x) => x.v ?? 0), 0);
  return (
    <Card>
      <div className="-mt-1 mb-3">
        <h2 className="font-semibold text-slate-900">{title ? t("catalogues.perArea.ratesIn", { name: title }) : t("catalogues.rates.title")}</h2>
        <p className="text-xs text-slate-500">{countries.length > 1 ? t(single ? "catalogues.perArea.eachOwn" : "catalogues.rates.avgOf", { count: countries.length }) : t("catalogues.rates.single")}</p>
      </div>
      {!avg ? (
        <p className="rounded-xl bg-slate-50 px-3 py-4 text-center text-sm text-slate-500">{t("catalogues.rates.empty")}</p>
      ) : (
        <>
          <div className="rounded-xl bg-gradient-to-br from-brand/10 to-white p-3 ring-1 ring-brand/20">
            <p className="text-xs text-slate-500">{t("catalogues.rates.dataPerGb")}</p>
            <p className="text-2xl font-semibold tabular-nums text-slate-900">{money(avg.data_per_mb.value != null ? avg.data_per_mb.value * MB_PER_GB : null, currency)}</p>
            <p className="text-xs tabular-nums text-slate-500">{rate(avg.data_per_mb.value)} / MB</p>
          </div>
          <dl className="mt-3 divide-y divide-slate-100">
            {order.map((k) => {
              const a = avg[k];
              const Icon = RATE_ICON[k];
              return (
                <div key={k} className="flex items-start justify-between gap-3 py-2">
                  <dt className="flex items-center gap-2 text-sm text-slate-600"><Icon className="size-3.5 text-slate-400" />{t(`catalogues.rates.${k}`)}</dt>
                  <dd className="text-right">
                    <span className="text-sm font-semibold tabular-nums text-slate-900">{rate(a.value)}</span>
                    {a.priced > 1 && a.lowest !== a.highest && <span className="block text-[11px] tabular-nums text-slate-400">{rate(a.lowest)} – {rate(a.highest)}</span>}
                    {a.missing.length > 0 && a.priced > 0 && <span className="block text-[11px] text-amber-700">{t("catalogues.rates.missing", { count: a.missing.length })}</span>}
                  </dd>
                </div>
              );
            })}
          </dl>
          {list.length > 1 && !compact && (
            <div className="mt-3 border-t border-slate-100 pt-3">
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">{t("catalogues.rates.byCountry")}</p>
              <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                {list.map(({ iso, v }) => (
                  <div key={iso} className="grid grid-cols-[16px_minmax(0,1fr)_64px] items-center gap-2 text-xs">
                    <Flag iso2={iso} className="h-3 w-4 rounded-[2px]" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5"><span className="truncate text-slate-700">{names.country({ iso2: iso, name: table.get(iso)?.name ?? iso })}</span>{single && <ZoneTag iso={iso} />}</div>
                      <div className="mt-0.5 h-1 rounded-full bg-slate-100"><div className={cx("h-1 rounded-full", v === top ? "bg-amber-400" : "bg-brand/60")} style={{ width: `${top ? ((v ?? 0) / top) * 100 : 0}%` }} /></div>
                    </div>
                    <span className="text-right tabular-nums text-slate-600">{rate(v)}</span>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-[11px] text-slate-500">{t("catalogues.rates.note")}</p>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function PreviewCard({ form, rows, currency, names, table, area, areas, onPick }: {
  form: Form; rows: Costed[]; currency: string; names: GeoNames; table: Map<string, CountryRate>;
  /** Sold per country or region: what a customer sees in this one (its own plans and prices). */
  area?: Area | null; areas?: Area[]; onPick?: (key: string) => void;
}) {
  const t = useT();
  const Icon = catIcon(form.icon);
  const live = (area
    ? rows.filter((r) => r.is_active).flatMap((r) => {
      const a = r.areas.find((x) => x.key === area.key);
      return a && !a.off && a.price != null ? [{ ...r, price: a.price }] : [];
    })
    : rows.filter((r) => r.is_active && r.price != null)).sort((a, b) => (a.price ?? 0) - (b.price ?? 0));
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [form.image_url]);
  return (
    <Card>
      <div className="-mt-1 mb-3 flex items-center justify-between gap-2">
        <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{t("catalogues.preview.title")}</p>
        {area && areas && areas.length > 1 && onPick && (
          <select value={area.key} onChange={(e) => onPick(e.target.value)} aria-label={t("catalogues.perArea.previewIn")} data-testid="preview-area"
            className="max-w-[11rem] truncate rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs focus:border-brand focus:outline-none">
            {areas.map((a) => <option key={a.key} value={a.key}>{a.name}</option>)}
          </select>
        )}
      </div>
      <div className="overflow-hidden rounded-2xl ring-1 ring-slate-200">
        <div className="relative h-28 bg-gradient-to-br from-brand/20 via-slate-100 to-white">
          {form.image_url && !broken && <img src={form.image_url} alt="" className="absolute inset-0 size-full object-cover" onError={() => setBroken(true)} />}
          <div className="absolute inset-0 bg-gradient-to-t from-black/40 to-transparent" />
          <span className="absolute bottom-3 left-3 flex size-10 items-center justify-center rounded-xl bg-white/95 text-brand"><Icon className="size-5" /></span>
          <div className="absolute right-2 top-2 flex gap-1">
            {form.is_popular && <span className="rounded-full bg-white/95 px-2 py-0.5 text-[10px] font-semibold text-amber-700">★ {t("catalogues.popular")}</span>}
            {form.is_favorite && <span className="rounded-full bg-white/95 px-2 py-0.5 text-[10px] font-semibold text-rose-700">♥ {t("catalogues.favorite")}</span>}
          </div>
        </div>
        <div className="p-3">
          <p className="font-semibold text-slate-900">{form.name || t("catalogues.preview.unnamed")}</p>
          {area ? (
            <p className="flex items-center gap-1.5 text-xs text-slate-500" data-testid="preview-area-name">
              {form.kind === "single" && <Flag iso2={area.key} className="h-3 w-4 rounded-[2px]" />}
              <span className="font-medium text-slate-700">{area.name}</span>
              {form.kind !== "single" && <span>· {t("catalogues.countries", { count: area.countries.length })}</span>}
              <span>· {t(`catalogues.kind.${form.kind}`)}</span>
            </p>
          ) : <p className="text-xs text-slate-500">
            {form.countries.length === 1 ? names.country({ iso2: form.countries[0] ?? "", name: table.get(form.countries[0] ?? "")?.name ?? form.countries[0] ?? "" }) : t("catalogues.countries", { count: form.countries.length })} · {t(`catalogues.kind.${form.kind}`)}
          </p>}
          <div className="mt-3 space-y-1.5">
            {live.slice(0, area ? 12 : 5).map((r) => (
              <div key={r.key} className="flex items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs">
                <span className="text-slate-700">
                  <span className="font-semibold">{sizeLabel(r, t("catalogues.unlimited"))}</span> · {t("catalogues.days", { count: r.validity_days })}
                  {r.service === "full" && <span className="text-slate-500"> · {r.voice_minutes ?? 0} min · {r.sms_count ?? 0} SMS</span>}
                </span>
                <span className="text-right"><span className="block font-semibold tabular-nums text-slate-900">{money(r.price, currency)}</span><TokenPrice price={r.price} /></span>
              </div>
            ))}
            {live.length === 0 && <p className="text-xs text-slate-400">{t("catalogues.preview.noPrices")}</p>}
            {live.length > (area ? 12 : 5) && <p className="text-[11px] text-slate-400">{t("catalogues.preview.more", { count: live.length - (area ? 12 : 5) })}</p>}
          </div>
        </div>
      </div>
    </Card>
  );
}
