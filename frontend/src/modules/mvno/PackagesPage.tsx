import { useMutation, useQuery } from "@tanstack/react-query";
import { Globe2, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, call, ApiError, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { StatePill, stateCard } from "@/app/CardState";
import { useT } from "@/i18n";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { MarketsPicker } from "@/modules/network/MarketsPicker";
import { Alert, Button, Card, Check, EmptyRow, Field, Modal, Select, Spinner, cx } from "@/ui";
import { Allowance, FirmConfirm, ROAMING, Segments, TERMS, decimals, money, mvnoKeys, termLabel, useMvnoChanged, type Package } from "./mvno";
import { PriceListButton } from "./PriceListImport";

type Supplier = Schemas["MvnoSupplier"];

/** /mvno/packages: what each supplier sells for the MVNO market, and what it charges abroad. */
export function MvnoPackagesPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "roaming" ? "roaming" : "packages";
  const q = useQuery({ queryKey: mvnoKeys.packages, queryFn: () => call(api.GET("/api/v1/mvno/packages")) });
  const [edit, setEdit] = useState<Package | "new" | null>(null);
  const [find, setFind] = useState("");
  const suppliers = q.data?.suppliers ?? [];
  const supplier = params.get("supplier") ?? "";
  const rows = (q.data?.packages ?? []).filter((p) => (!supplier || p.supplier_id === supplier)
    && (!find || `${p.name} ${p.code} ${p.region_name ?? ""}`.toLowerCase().includes(find.toLowerCase())));
  const set = (x: Record<string, string>) => setParams((old) => { const n = new URLSearchParams(old); for (const [k, v] of Object.entries(x)) if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  return (
    <div>
      <PageHeader refresh title={t("mvno.packages.title")} subtitle={t("mvno.packages.subtitle")}
        actions={suppliers.length > 0 ? <><PriceListButton suppliers={suppliers} supplier={supplier} />{view === "packages" && <Button onClick={() => setEdit("new")}><Plus className="size-4" />{t("mvno.packages.add")}</Button>}</> : undefined} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : suppliers.length === 0 ? (
        <Card><div className="space-y-3 text-center text-sm text-slate-600"><p>{t("mvno.packages.noSupplier")}</p>
          <Link to="/suppliers" className="font-medium text-brand">{t("mvno.packages.openSuppliers")}</Link></div></Card>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <div data-tour="mvno-package-views"><Segments value={view} onChange={(v) => set({ view: v === "roaming" ? v : "" })} label={t("mvno.packages.title")}
              options={[{ value: "packages", label: t("mvno.packages.tab") }, { value: "roaming", label: t("mvno.roaming.tab") }]} /></div>
            <select aria-label={t("mvno.supplier")} value={view === "roaming" ? supplier || suppliers[0]!.id : supplier} onChange={(e) => set({ supplier: e.target.value })}
              className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand">
              {view === "packages" && <option value="">{t("mvno.allSuppliers")}</option>}
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            {view === "packages" && (
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
                <input value={find} onChange={(e) => setFind(e.target.value)} placeholder={t("mvno.packages.search")}
                  className="w-56 rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-brand" />
              </div>
            )}
          </div>
          {view === "packages" ? (
            <div data-tour="mvno-packages" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {rows.map((p) => <PackageCard key={p.id} p={p} onEdit={() => setEdit(p)} />)}
              {rows.length === 0 && <p className="col-span-full py-10 text-center text-sm text-slate-500">{t("mvno.packages.none")}</p>}
            </div>
          ) : <RoamingEditor key={supplier || suppliers[0]!.id} supplier={suppliers.find((s) => s.id === supplier) ?? suppliers[0]!} />}
        </div>
      )}
      {edit && <PackageDialog p={edit === "new" ? null : edit} suppliers={suppliers} supplier={supplier} onClose={() => setEdit(null)} />}
    </div>
  );
}

/** One supplier's MVNO side on the supplier's own page (its rate card, MVNO tab): the same packages
 *  and roaming costs as MVNO > Supplier packages, edited here or there. */
export function MvnoSupplierPanel({ supplierId, view, adding, onAdded }: { supplierId: string; view: "packages" | "roaming"; adding: boolean; onAdded: () => void }) {
  const t = useT();
  const q = useQuery({ queryKey: mvnoKeys.packages, queryFn: () => call(api.GET("/api/v1/mvno/packages")) });
  const [edit, setEdit] = useState<Package | null>(null);
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const supplier = q.data.suppliers.find((s) => s.id === supplierId);
  if (!supplier) return <Alert tone="info">{t("mvno.onSupplier.inactive")}</Alert>;
  const rows = q.data.packages.filter((p) => p.supplier_id === supplierId);
  if (view === "roaming") return <RoamingEditor supplier={supplier} />;
  return (
    <>
      <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,19rem),1fr))]">
        {rows.map((p) => <PackageCard key={p.id} p={p} onEdit={() => setEdit(p)} />)}
        {rows.length === 0 && <p className="col-span-full py-10 text-center text-sm text-slate-500">{t("mvno.onSupplier.none")}</p>}
      </div>
      {(edit || adding) && <PackageDialog p={edit} suppliers={[supplier]} supplier={supplierId} onClose={() => { setEdit(null); onAdded(); }} />}
    </>
  );
}

function Places({ codes, region }: { codes: string[]; region: string | null }) {
  const names = useGeoNames();
  const countries = useCountries();
  const byIso = new Map((countries.data ?? []).map((c) => [c.iso2, c]));
  const one = codes.length === 1 ? byIso.get(codes[0]!) : undefined;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5" title={codes.map((c) => { const x = byIso.get(c); return x ? names.country(x) : c; }).join(", ")}>
      {codes.slice(0, 3).map((c) => <Flag key={c} iso2={c} className="h-3 w-4 shrink-0 rounded-[2px]" />)}
      <span className="truncate">{region || (one ? names.country(one) : codes.join(", "))}{codes.length > 1 && ` · ${codes.length}`}</span>
    </span>
  );
}
export { Places as PackagePlaces };

function PackageCard({ p, onEdit }: { p: Package; onEdit: () => void }) {
  const t = useT();
  const st = p.active ? "live" : "off";
  return (
    <article className={cx("flex flex-col rounded-2xl bg-white p-4 ring-1 ring-slate-200/80", stateCard(st))}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-slate-900">{p.name}</h3>
          <p className="flex items-center gap-1 truncate text-xs text-slate-500"><Places codes={p.countries} region={p.region_name} /></p>
        </div>
        <StatePill state={st}>{t(p.active ? "mvno.onSale" : "mvno.switchedOff")}</StatePill>
      </div>
      <p className="mt-3 text-3xl font-semibold tabular-nums text-slate-900">{money(p.costs["1"] ?? Object.values(p.costs)[0], p.currency)}
        <span className="ml-1 text-sm font-normal text-slate-500">{t("mvno.packages.costFor", { term: termLabel(t, Number(p.costs["1"] ? 1 : Object.keys(p.costs)[0])) })}</span></p>
      <Allowance x={p} className="mt-3" />
      <div className="mt-3 flex items-center justify-between gap-2 text-xs text-slate-500">
        <span className="truncate"><Link to={`/suppliers/${p.supplier_id}/rates?type=local`} className="hover:text-slate-800 hover:underline">{p.supplier_name}</Link> · {t("mvno.packages.used", { cards: p.on_cards, subs: p.subscribers })}</span>
        <button type="button" onClick={onEdit} className="inline-flex shrink-0 items-center gap-1 font-medium text-brand"><Pencil className="size-3.5" />{t("common.edit")}</button>
      </div>
    </article>
  );
}

type Amount = { value: string; unlimited: boolean };

function AmountField({ label, a, onChange, suffix }: { label: string; a: Amount; onChange: (a: Amount) => void; suffix?: string }) {
  const t = useT();
  return (
    <div className="space-y-2">
      <Field label={suffix ? `${label} (${suffix})` : label} inputMode="decimal" value={a.unlimited ? "" : a.value} disabled={a.unlimited} placeholder={a.unlimited ? t("mvno.unlimited") : "0"}
        onChange={(e) => onChange({ ...a, value: decimals(e.target.value) })} />
      <Check label={t("mvno.unlimited")} checked={a.unlimited} onChange={(v) => onChange({ ...a, unlimited: v })} />
    </div>
  );
}

function PackageDialog({ p, suppliers, supplier, onClose }: { p: Package | null; suppliers: Supplier[]; supplier: string; onClose: () => void }) {
  const t = useT();
  const changed = useMvnoChanged();
  const countries = useCountries();
  const first = suppliers.find((s) => s.id === (p?.supplier_id ?? supplier)) ?? suppliers[0]!;
  const amt = (v: number | null | undefined, u: boolean, div = 1): Amount => ({ value: v ? String(+(v / div).toFixed(3)) : "", unlimited: u });
  const [f, setF] = useState({
    supplier_id: first.id, code: p?.code ?? "", name: p?.name ?? "", currency: p?.currency ?? first.currency ?? "USD", active: p?.active ?? true,
  });
  // Every package is for the country its supplier operates in; the first one says which.
  const names = useGeoNames();
  const [picked, setPicked] = useState(p?.countries.length === 1 ? p.countries[0]! : "");
  const from = suppliers.find((s) => s.id === f.supplier_id) ?? first;
  const country = from.country ?? picked;
  const list = useMemo(() => [...(countries.data ?? [])].sort((a, b) => names.country(a).localeCompare(names.country(b))), [countries.data, names]);
  const home = list.find((c) => c.iso2 === country);
  const gb = !p?.data_mb || p.data_mb >= 1024;
  const [unit, setUnit] = useState<"GB" | "MB">(gb ? "GB" : "MB");
  const [data, setData] = useState(amt(p?.data_mb, p?.data_unlimited ?? false, gb ? 1024 : 1));
  const [voice, setVoice] = useState(amt(p?.voice_minutes, p?.voice_unlimited ?? false));
  const [sms, setSms] = useState(amt(p?.sms_count, p?.sms_unlimited ?? false));
  const [costs, setCosts] = useState<Record<string, string>>(() => Object.fromEntries(TERMS.map((n) => [n, p?.costs[n] ? String(Number(p.costs[n])) : ""])));
  const [firm, setFirm] = useState(false);
  const set = (x: Partial<typeof f>) => setF((o) => ({ ...o, ...x }));
  const save = useMutation({
    mutationFn: (confirm: boolean) => {
      const body: Schemas["MvnoPackageIn"] = {
        ...f, countries: country ? [country] : [],
        costs: Object.fromEntries(TERMS.map((n) => [n, costs[n]?.trim() || null])),
        data_mb: data.unlimited || !data.value ? null : Math.round(Number(data.value) * (unit === "GB" ? 1024 : 1)), data_unlimited: data.unlimited,
        voice_minutes: voice.unlimited || !voice.value ? null : Math.round(Number(voice.value)), voice_unlimited: voice.unlimited,
        sms_count: sms.unlimited || !sms.value ? null : Math.round(Number(sms.value)), sms_unlimited: sms.unlimited, confirm_live: confirm,
      };
      return p ? call(api.PUT("/api/v1/mvno/packages/{package_id}", { params: { path: { package_id: p.id } }, body })) : call(api.POST("/api/v1/mvno/packages", { body }));
    },
    onSuccess: () => { changed(); onClose(); },
    onError: (e) => { if (e instanceof ApiError && e.status === 409) setFirm(true); else setFirm(false); },
  });
  const del = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/mvno/packages/{package_id}", { params: { path: { package_id: p!.id } } })),
    onSuccess: () => { changed(); onClose(); },
  });
  const err = save.error && !(save.error instanceof ApiError && save.error.status === 409) ? save.error : del.error;
  if (firm && p) {
    return <FirmConfirm title={t("mvno.packages.confirmTitle")} intro={t("mvno.packages.confirmIntro", { name: p.name, cards: p.on_cards, subs: p.subscribers })} name={p.name} go={t("common.save")}
      busy={save.isPending} error={err?.message} onConfirm={() => save.mutate(true)} onClose={() => setFirm(false)} />;
  }
  return (
    <Modal title={p ? p.name : t("mvno.packages.add")} onClose={onClose} wide="xl">
      <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); save.mutate(false); }}>
        <div className="grid gap-4 sm:grid-cols-4">
          <Select label={t("mvno.supplier")} name="supplier" value={f.supplier_id} disabled={!!p && (p.on_cards > 0 || p.subscribers > 0)}
            onChange={(e) => set({ supplier_id: e.target.value, currency: p ? f.currency : suppliers.find((s) => s.id === e.target.value)?.currency ?? f.currency })} options={suppliers.map((s) => ({ value: s.id, label: s.name }))} />
          <Field label={t("mvno.packages.name")} name="name" required maxLength={120} value={f.name} onChange={(e) => set({ name: e.target.value })} />
          <Field label={t("mvno.packages.code")} name="code" required maxLength={40} value={f.code} onChange={(e) => set({ code: e.target.value })} hint={t("mvno.packages.codeHint")} />
          <Field label={t("mvno.currency")} name="currency" required maxLength={3} value={f.currency} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />
        </div>
        <section>
          <h3 className="mb-3 text-sm font-semibold text-slate-800">{t("mvno.packages.gives")}</h3>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="relative">
              <AmountField label={t("mvno.data")} suffix={unit} a={data} onChange={setData} />
              <span className="absolute right-0 top-0 flex gap-1 text-xs">
                {(["GB", "MB"] as const).map((u) => <button key={u} type="button" onClick={() => setUnit(u)} className={cx("rounded px-1.5 py-0.5", unit === u ? "bg-slate-900 text-white" : "text-slate-500")}>{u}</button>)}
              </span>
            </div>
            <AmountField label={t("mvno.voice")} suffix={t("mvno.minutes")} a={voice} onChange={setVoice} />
            <AmountField label={t("mvno.sms")} a={sms} onChange={setSms} />
          </div>
        </section>
        <section>
          <h3 className="mb-1 text-sm font-semibold text-slate-800">{t("mvno.packages.costs")}</h3>
          <p className="mb-3 text-xs text-slate-500">{t("mvno.packages.costsHint")}</p>
          <div className="grid gap-4 sm:grid-cols-4">
            {TERMS.map((n) => <Field key={n} label={`${termLabel(t, n)} (${f.currency})`} name={`cost_${n}`} inputMode="decimal" value={costs[n] ?? ""} onChange={(e) => setCosts((c) => ({ ...c, [n]: decimals(e.target.value) }))}
              hint={n > 1 && Number(costs[n]) > 0 ? t("mvno.perMonth", { price: money(Number(costs[n]) / n, f.currency) }) : undefined} />)}
          </div>
        </section>
        <section className="space-y-2" data-tour="mvno-package-country">
          <h3 className="text-sm font-semibold text-slate-800">{t("mvno.packages.where")}</h3>
          {from.country ? (
            <p className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
              <Flag iso2={from.country} className="h-4 w-6 rounded-[2px]" /><span className="font-medium text-slate-900">{home ? names.country(home) : from.country}</span>
              <span className="text-xs text-slate-500">{t("mvno.packages.countryFixed", { supplier: from.name })}</span>
            </p>
          ) : (
            <Select className="sm:w-80" label={t("mvno.packages.country")} name="country" value={picked} onChange={(e) => setPicked(e.target.value)}
              options={[{ value: "", label: "—" }, ...list.map((c) => ({ value: c.iso2, label: names.country(c) }))]} />
          )}
          {!from.country && <p className="text-xs text-slate-500">{t("mvno.packages.countryFirst", { supplier: from.name })}</p>}
        </section>
        <Check label={t("mvno.packages.active")} hint={t("mvno.packages.activeHint")} checked={f.active} onChange={(v) => set({ active: v })} />
        {err && <Alert>{err.message}</Alert>}
        <div className="flex items-center gap-2">
          {p && p.on_cards === 0 && p.subscribers === 0 && <Button type="button" variant="danger" busy={del.isPending} onClick={() => del.mutate()}><Trash2 className="size-4" />{t("common.delete")}</Button>}
          <span className="flex-1" />
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={save.isPending} disabled={!country}>{t("common.save")}</Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- roaming costs

type Rates = Record<(typeof ROAMING)[number], string>;

function RoamingEditor({ supplier }: { supplier: Supplier }) {
  const q = useQuery({
    queryKey: mvnoKeys.roaming(supplier.id),
    queryFn: () => call(api.GET("/api/v1/mvno/suppliers/{supplier_id}/roaming", { params: { path: { supplier_id: supplier.id } } })),
  });
  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  return <RoamingForm key={q.dataUpdatedAt} supplier={supplier} d={q.data} />;
}

function RoamingForm({ supplier, d }: { supplier: Supplier; d: Schemas["MvnoRoamingOut"] }) {
  const t = useT();
  const changed = useMvnoChanged();
  const names = useGeoNames();
  const countries = useCountries();
  const byIso = useMemo(() => new Map((countries.data ?? []).map((c) => [c.iso2, c])), [countries.data]);
  const [currency, setCurrency] = useState(d.currency ?? supplier.currency ?? "USD");
  const [rows, setRows] = useState<Record<string, Rates>>(() => Object.fromEntries(d.rows.map((r) => [r.country_iso2,
    Object.fromEntries(ROAMING.map((k) => [k, r[k] != null ? String(r[k]) : ""])) as Rates])));
  const [picking, setPicking] = useState(false);
  const [firm, setFirm] = useState(false);
  const [all, setAll] = useState<Rates>({ data_mb: "", call_out: "", call_in: "", sms: "" });
  const [dirty, setDirty] = useState(false);
  const codes = Object.keys(rows).sort((a, b) => (byIso.get(a)?.name ?? a).localeCompare(byIso.get(b)?.name ?? b));
  const edit = (next: Record<string, Rates>) => { setRows(next); setDirty(true); };
  const save = useMutation({
    mutationFn: (confirm: boolean) => call(api.PUT("/api/v1/mvno/suppliers/{supplier_id}/roaming", {
      params: { path: { supplier_id: supplier.id } },
      body: { currency, confirm_live: confirm, rows: codes.map((c) => ({ country_iso2: c, ...Object.fromEntries(ROAMING.map((k) => [k, rows[c]![k].trim() || null])) })) },
    })),
    onSuccess: () => { setFirm(false); changed(); },
    onError: (e) => setFirm(e instanceof ApiError && e.status === 409),
  });
  const err = save.error && !(save.error instanceof ApiError && save.error.status === 409) ? save.error.message : null;
  const cell = "w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm tabular-nums outline-none focus:border-brand";
  return (
    <div data-tour="mvno-roaming"><Card title={t("mvno.roaming.title", { supplier: supplier.name })} actions={
      <div className="flex items-center gap-2">
        <Button variant="secondary" onClick={() => setPicking(true)}><Globe2 className="size-4" />{t("mvno.roaming.countries")}</Button>
        <Button disabled={!dirty} busy={save.isPending} onClick={() => save.mutate(false)}>{t("common.save")}</Button>
      </div>}>
      <p className="mb-4 text-sm text-slate-600">{t("mvno.roaming.hint")}</p>
      {err && <div className="mb-3"><Alert>{err}</Alert></div>}
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field className="w-24" label={t("mvno.currency")} name="roaming_currency" maxLength={3} value={currency} onChange={(e) => { setCurrency(e.target.value.toUpperCase()); setDirty(true); }} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[42rem] text-sm">
          <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
            <tr><th className="py-2 pr-3">{t("mvno.country")}</th>{ROAMING.map((k) => <th key={k} className="px-2 py-2">{t(`mvno.roaming.${k}`)}</th>)}<th /></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {codes.length > 1 && (
              <tr className="bg-slate-50/70">
                <td className="py-2 pr-3 text-xs font-medium text-slate-600">{t("mvno.roaming.all")}</td>
                {ROAMING.map((k) => <td key={k} className="px-2 py-2"><input aria-label={`${t("mvno.roaming.all")} ${t(`mvno.roaming.${k}`)}`} inputMode="decimal" className={cell} value={all[k]} onChange={(e) => setAll({ ...all, [k]: decimals(e.target.value) })} /></td>)}
                <td className="py-2 pl-2"><button type="button" className="text-xs font-medium text-brand" onClick={() => edit(Object.fromEntries(codes.map((c) => [c, Object.fromEntries(ROAMING.map((k) => [k, all[k].trim() || rows[c]![k]])) as Rates])))}>{t("mvno.roaming.fill")}</button></td>
              </tr>
            )}
            {codes.length === 0 ? <EmptyRow cols={6}>{t("mvno.roaming.none")}</EmptyRow> : codes.map((c) => (
              <tr key={c}>
                <td className="py-2 pr-3"><span className="flex items-center gap-2 font-medium text-slate-800"><Flag iso2={c} className="h-3.5 w-5 rounded-[2px]" />{byIso.get(c) ? names.country(byIso.get(c)!) : c}</span></td>
                {ROAMING.map((k) => <td key={k} className="px-2 py-2"><input aria-label={`${c} ${t(`mvno.roaming.${k}`)}`} inputMode="decimal" className={cell} value={rows[c]![k]} onChange={(e) => edit({ ...rows, [c]: { ...rows[c]!, [k]: decimals(e.target.value) } })} /></td>)}
                <td className="py-2 pl-2 text-right"><button type="button" aria-label={t("common.remove")} className="text-slate-400 hover:text-red-600" onClick={() => { const n = { ...rows }; delete n[c]; edit(n); }}><Trash2 className="size-4" /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {picking && countries.data && (
        <Modal title={t("mvno.roaming.countries")} wide="xl" onClose={() => setPicking(false)}>
          <MarketsPicker countries={countries.data} value={codes} onChange={(next) => edit(Object.fromEntries(next.map((c) => [c, rows[c] ?? { data_mb: "", call_out: "", call_in: "", sms: "" }])))} />
          <div className="mt-4 flex justify-end"><Button onClick={() => setPicking(false)}>{t("common.done")}</Button></div>
        </Modal>
      )}
      {firm && <FirmConfirm title={t("mvno.roaming.confirmTitle")} intro={t("mvno.roaming.confirmIntro")} name={supplier.name} go={t("common.save")} busy={save.isPending} onConfirm={() => save.mutate(true)} onClose={() => setFirm(false)} />}
    </Card></div>
  );
}
