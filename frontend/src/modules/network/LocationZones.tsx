import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, MapPin, RefreshCw, Search, Square, XCircle } from "lucide-react";
import { createContext, useContext, useMemo, useRef, useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Modal, cx, fmtDate } from "@/ui";
import { Flag } from "@/modules/geo/geo";

type Supplier = Schemas["ZoneSupplierOut"];
type Country = Schemas["ZoneCountryOut"];
type Result = Schemas["ZoneResultOut"];

const zoneKeys = (tenantId: string) => ["partner-supplier-zones", tenantId] as const;

/** The Roamability suppliers given to the partner, each with every country it prices and the
 *  location zone made for it under the partner's reseller id. */
export function useLocationZones(tenantId: string) {
  return useQuery({
    queryKey: zoneKeys(tenantId),
    enabled: !!tenantId,
    queryFn: () => call(api.GET("/api/v1/partners/{tenant_id}/supplier-zones", { params: { path: { tenant_id: tenantId } } })),
  });
}

/** "<supplier>|<iso2>" -> zone, for the tags beside the rate card's countries. */
export const ZoneMap = createContext<Map<string, Country>>(new Map());

export function zoneMap(list: Supplier[] | undefined) {
  const out = new Map<string, Country>();
  for (const s of list ?? []) for (const c of s.countries) if (c.zone_id) out.set(`${s.supplier_id}|${c.iso2}`, c);
  return out;
}

/** The small zone tag beside a country on the rate card. */
export function RateZoneTag({ supplierId, iso }: { supplierId: string | null; iso: string }) {
  const t = useT();
  const z = useContext(ZoneMap).get(`${supplierId ?? ""}|${iso}`);
  if (!z) return null;
  return (
    <span title={t("prates.zones.tagHint", { name: z.zone_name ?? z.zone_id ?? "" })} data-testid={`rate-zone-${iso}`}
      className="shrink-0 rounded-full bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-800 ring-1 ring-sky-200">
      {t("catalogues.apiCalls.zoneTag", { id: z.zone_id ?? "" })}
    </span>
  );
}

const nameFrom = (pattern: string, country: string) => pattern.split("{country}").join(country).trim();

/**
 * Location zones of the partner's Roamability suppliers (rajivt 2026-12-14): every country the
 * supplier prices, its zone, and a way to make it, or make it again after a reseller id change,
 * for one country or many, with the zone name given here.
 */
export function LocationZonesDialog({ tenantId, suppliers, manage, onClose }: {
  tenantId: string; suppliers: Supplier[]; manage: boolean; onClose: () => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [sid, setSid] = useState(suppliers[0]?.supplier_id ?? "");
  const s = suppliers.find((x) => x.supplier_id === sid) ?? suppliers[0];
  const [pattern, setPattern] = useState("{country}");
  const [names, setNames] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<"all" | "none" | "made">("all");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [ask, setAsk] = useState<string[] | null>(null);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [suffix, setSuffix] = useState("");
  const [progress, setProgress] = useState<{ total: number; done: number; made: number; failed: number; current: string; finished?: boolean } | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const stopRef = useRef(false);

  const base = (c: Country) => names[c.iso2] ?? nameFrom(pattern, c.name);
  const tail = suffix.trim();
  /** The name sent: the row's name, plus "_<suffix>" when the suffix box has text. */
  const nameOf = (c: Country) => { const b = base(c); return b && tail ? `${b}_${tail}` : b; };
  const running = progress != null && !progress.finished;
  const q = search.trim().toLowerCase();
  const rows = useMemo(() => (s?.countries ?? []).filter((c) =>
    (!q || c.name.toLowerCase().includes(q) || c.iso2.toLowerCase() === q)
    && (show === "all" || (show === "none" ? !c.zone_id : !!c.zone_id))), [s, q, show]);
  const blocked = (s?.problems.length ?? 0) > 0;
  const can = (c: Country) => manage && !blocked && !!c.supplier_ref;
  const made = (s?.countries ?? []).filter((c) => c.zone_id).length;

  // One call per country, in order, so the progress bar can show each one as it goes.
  const go = async (isos: string[]) => {
    const list = isos.map((iso) => s!.countries.find((c) => c.iso2 === iso)!);
    stopRef.current = false;
    setAsk(null);
    setRunError(null);
    let made = 0, failed = 0;
    let i = 0;
    for (const c of list) {
      if (stopRef.current) break;
      setProgress({ total: list.length, done: i, made, failed, current: nameOf(c) });
      try {
        const out = await call(api.POST("/api/v1/partners/{tenant_id}/supplier-zones", {
          params: { path: { tenant_id: tenantId } },
          body: { supplier_id: s!.supplier_id, countries: [{ iso2: c.iso2, name: nameOf(c) }] },
        }));
        for (const r of out) {
          if (r.status === "made") made++; else failed++;
          setResults((all) => ({ ...all, [r.iso2]: r }));
        }
      } catch (e) {
        failed++;
        const msg = (e as Error).message;
        setRunError(msg);
        setResults((all) => ({ ...all, [c.iso2]: { iso2: c.iso2, name: nameOf(c), status: "failed", zone_id: null, previous_zone_id: c.zone_id ?? null, http_status: null, request: null, error: msg } }));
      }
      i++;
      setProgress({ total: list.length, done: i, made, failed, current: nameOf(c) });
    }
    setProgress((p) => p && { ...p, finished: true });
    setPicked(new Set());
    void qc.invalidateQueries({ queryKey: zoneKeys(tenantId) });
    void qc.invalidateQueries({ queryKey: ["catalogues"] });
  };

  const start = (isos: string[]) => {
    const list = isos.filter((iso) => { const c = s?.countries.find((x) => x.iso2 === iso); return c && can(c) && nameOf(c); });
    if (list.length) setAsk(list);
  };
  const toggle = (iso: string) => setPicked((p) => { const n = new Set(p); if (n.has(iso)) n.delete(iso); else n.add(iso); return n; });
  const shownPickable = rows.filter(can).map((c) => c.iso2);
  const allPicked = shownPickable.length > 0 && shownPickable.every((iso) => picked.has(iso));
  const asked = (ask ?? []).map((iso) => s!.countries.find((c) => c.iso2 === iso)!);
  const replacing = asked.filter((c) => c.zone_id).length;

  if (!s) return null;
  return (
    <Modal title={t("prates.zones.title")} onClose={() => { if (!running) onClose(); }} wide="xl">
      <div className="space-y-4" data-testid="location-zones">
        <p className="text-sm text-slate-600">{t("prates.zones.intro")}</p>
        {suppliers.length > 1 && (
          <select value={s.supplier_id} onChange={(e) => { setSid(e.target.value); setPicked(new Set()); setResults({}); }} aria-label={t("prates.editor.supplier")}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
            {suppliers.map((x) => <option key={x.supplier_id} value={x.supplier_id}>{x.supplier_name}</option>)}
          </select>
        )}
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-slate-600">
          <span>{t("prates.zones.supplier")}: <b className="text-slate-900">{s.supplier_name}</b>{s.connection && <span className="text-slate-400"> · {s.connection}</span>}</span>
          <span>{t("prates.zones.reseller")}: <b className="font-mono text-slate-900">{s.reseller_id ?? "—"}</b></span>
          <span>{t("prates.zones.made", { count: s.countries.length, made, total: s.countries.length })}</span>
        </div>
        {s.problems.map((p) => <Alert key={p}>{p}</Alert>)}
        {runError && <Alert>{runError}</Alert>}
        {progress && (
          <div className="rounded-xl bg-white px-4 py-3 ring-1 ring-slate-200" data-testid="zones-progress">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              {running ? <Loader2 className="size-4 animate-spin text-brand" /> : <CheckCircle2 className="size-4 text-emerald-600" />}
              <span className="font-medium text-slate-900">
                {running ? t("prates.zones.progress.calling", { at: progress.done + 1, total: progress.total, name: progress.current })
                  : t("prates.zones.progress.done", { done: progress.done, total: progress.total })}
              </span>
              <span className="text-emerald-700">{t("prates.zones.progress.made", { count: progress.made })}</span>
              <span className={progress.failed ? "text-rose-700" : "text-slate-400"}>{t("prates.zones.progress.failed", { count: progress.failed })}</span>
              <span className="text-slate-500">{t("prates.zones.progress.left", { count: progress.total - progress.done })}</span>
              {running && (
                <Button variant="secondary" className="ml-auto" disabled={stopRef.current} onClick={() => { stopRef.current = true; setProgress((p) => p && { ...p }); }} data-testid="zones-stop">
                  <Square className="size-3.5" />{t(stopRef.current ? "prates.zones.progress.stopping" : "prates.zones.progress.stop")}
                </Button>
              )}
            </div>
            <div className="mt-2 flex h-2.5 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
              <div className="bg-emerald-500 transition-all" style={{ width: `${(progress.made / progress.total) * 100}%` }} />
              <div className="bg-rose-500 transition-all" style={{ width: `${(progress.failed / progress.total) * 100}%` }} />
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-end gap-3">
          <label className="block min-w-[12rem] flex-1 text-sm">
            <span className="mb-1 block font-medium text-slate-700">{t("prates.zones.suffix")}</span>
            <input value={suffix} maxLength={60} onChange={(e) => setSuffix(e.target.value)} disabled={!manage || running} placeholder={t("prates.zones.suffixPlaceholder")} data-testid="zone-suffix"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
            <span className="mt-1 block text-xs text-slate-500">{t("prates.zones.suffixHint")}</span>
          </label>
          <label className="block min-w-[16rem] flex-1 text-sm">
            <span className="mb-1 block font-medium text-slate-700">{t("prates.zones.pattern")}</span>
            <input value={pattern} maxLength={190} onChange={(e) => setPattern(e.target.value)} disabled={!manage} data-testid="zone-pattern"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
            <span className="mt-1 block text-xs text-slate-500">{t("prates.zones.patternHint")}</span>
          </label>
          <label className="relative min-w-[12rem] flex-1 self-start pt-6">
            <Search className="pointer-events-none absolute left-3 top-[calc(50%+12px)] size-4 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("prates.zones.search")} aria-label={t("prates.zones.search")}
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
          </label>
          <div role="group" className="inline-flex self-start rounded-lg bg-slate-100 p-0.5 mt-6">
            {(["all", "none", "made"] as const).map((k) => (
              <button key={k} type="button" aria-pressed={show === k} onClick={() => setShow(k)}
                className={cx("rounded-md px-2.5 py-1.5 text-xs font-medium", show === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800")}>
                {t(`prates.zones.show.${k}`)}
              </button>
            ))}
          </div>
        </div>

        <div className="-mx-6 max-h-[48vh] overflow-auto border-y border-slate-100">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="sticky top-0 z-10 bg-white">
              <tr className="border-b border-slate-100 text-left text-[11px] font-medium uppercase tracking-wide text-slate-400">
                {manage && <th className="w-10 py-2 pl-6"><input type="checkbox" checked={allPicked} disabled={!shownPickable.length} aria-label={t("prates.zones.pickShown")}
                  onChange={() => setPicked(allPicked ? new Set() : new Set(shownPickable))} className="size-4 accent-[var(--brand-primary)]" /></th>}
                <th className={cx("py-2 pr-3", manage ? "pl-2" : "pl-6")}>{t("prates.zones.col.country")}</th>
                <th className="px-3 py-2">{t("prates.zones.col.ref")}</th>
                <th className="px-3 py-2">{t("prates.zones.col.zone")}</th>
                <th className="px-3 py-2">{t("prates.zones.col.name")}</th>
                <th className="px-6 py-2 text-right"><span className="sr-only">{t("prates.zones.col.action")}</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const r = results[c.iso2];
                return (
                  <tr key={c.iso2} className={cx("border-b border-slate-50 align-top last:border-0", picked.has(c.iso2) && "bg-brand/5")} data-testid={`zone-row-${c.iso2}`}>
                    {manage && <td className="py-2.5 pl-6"><input type="checkbox" checked={picked.has(c.iso2)} disabled={!can(c)} aria-label={c.name}
                      onChange={() => toggle(c.iso2)} className="mt-1 size-4 accent-[var(--brand-primary)]" /></td>}
                    <td className={cx("py-2.5 pr-3", manage ? "pl-2" : "pl-6")}>
                      <span className="flex items-center gap-2 font-medium text-slate-900"><Flag iso2={c.iso2} className="h-3.5 w-5 shrink-0 rounded-[2px]" />{c.name}</span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-slate-600">{c.supplier_ref ?? <span className="font-sans text-rose-600">{t("prates.zones.noRef")}</span>}</td>
                    <td className="px-3 py-2.5">
                      {c.zone_id ? (
                        <span className="block">
                          <span className="rounded-full bg-sky-50 px-1.5 py-0.5 font-mono text-[11px] font-medium text-sky-800 ring-1 ring-sky-200">{t("catalogues.apiCalls.zoneTag", { id: c.zone_id })}</span>
                          <span className="mt-1 block text-xs text-slate-500">{c.zone_name}{c.made_at && ` · ${fmtDate(c.made_at)}`}</span>
                        </span>
                      ) : <span className="text-xs text-slate-400">{t("prates.zones.none")}</span>}
                      {r && (
                        <span className={cx("mt-1 flex items-start gap-1 text-xs", r.status === "made" ? "text-emerald-700" : "text-rose-700")}>
                          {r.status === "made" ? <CheckCircle2 className="mt-px size-3.5 shrink-0" /> : <XCircle className="mt-px size-3.5 shrink-0" />}
                          <span>
                            {r.status === "made" ? (r.previous_zone_id ? t("prates.zones.replaced", { from: r.previous_zone_id, to: r.zone_id ?? "" }) : t("prates.zones.madeOne", { id: r.zone_id ?? "" })) : r.error}
                            {r.request && <button type="button" className="ml-1 underline" onClick={() => setOpen(open === c.iso2 ? null : c.iso2)}>{t(open === c.iso2 ? "prates.zones.hideCall" : "prates.zones.showCall")}</button>}
                          </span>
                        </span>
                      )}
                      {r && open === c.iso2 && (
                        <div className="mt-2 space-y-1 text-[11px]">
                          <div className="font-medium text-slate-500">{t("prates.zones.sent")}</div>
                          <pre className="overflow-x-auto rounded-lg bg-slate-950 p-2 leading-relaxed text-slate-100">{JSON.stringify(r.request, null, 2)}</pre>
                          <div className="font-medium text-slate-500">{t("prates.zones.answer", { status: r.http_status ?? "—" })}</div>
                          <pre className="overflow-x-auto rounded-lg bg-slate-100 p-2 leading-relaxed text-slate-800 ring-1 ring-slate-200">{typeof r.response === "string" ? r.response : JSON.stringify(r.response, null, 2)}</pre>
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <input value={base(c)} maxLength={190} disabled={!can(c) || running} aria-label={t("prates.zones.nameOf", { country: c.name })}
                        onChange={(e) => setNames((n) => ({ ...n, [c.iso2]: e.target.value }))}
                        className="w-full min-w-[12rem] rounded-lg border border-slate-300 px-2 py-1.5 font-mono text-xs outline-none focus:border-brand focus:ring-2 focus:ring-brand/30 disabled:bg-slate-50" />
                      {tail && base(c) && <span className="mt-1 block font-mono text-[11px] text-slate-500">{t("prates.zones.sends", { name: nameOf(c) })}</span>}
                    </td>
                    <td className="px-6 py-2.5 text-right">
                      {manage && (
                        <Button variant="secondary" disabled={!can(c) || !nameOf(c) || running} onClick={() => start([c.iso2])} data-testid={`zone-make-${c.iso2}`}>
                          {c.zone_id ? <RefreshCw className="size-4" /> : <MapPin className="size-4" />}{t(c.zone_id ? "prates.zones.refresh" : "prates.zones.create")}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {rows.length === 0 && <tr><td colSpan={6} className="py-10 text-center text-sm text-slate-500">{t("prates.editor.noMatch")}</td></tr>}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          {manage && (
            <>
              <Button variant="secondary" className="mr-auto" disabled={blocked || running || !s.countries.some((c) => !c.zone_id && can(c))}
                onClick={() => start(s.countries.filter((c) => !c.zone_id).map((c) => c.iso2))} data-testid="zones-make-missing">
                <MapPin className="size-4" />{t("prates.zones.makeMissing", { count: s.countries.filter((c) => !c.zone_id && can(c)).length })}
              </Button>
              <Button disabled={!picked.size || running} onClick={() => start([...picked])} data-testid="zones-make-picked">
                <RefreshCw className="size-4" />{t("prates.zones.makePicked", { count: picked.size })}
              </Button>
            </>
          )}
          <Button variant="secondary" disabled={running} onClick={onClose}>{t("prates.zones.close")}</Button>
        </div>
      </div>

      {ask && (
        <Modal title={t("prates.zones.confirmTitle")} onClose={() => setAsk(null)} wide>
          <div className="space-y-4" data-testid="zones-confirm">
            <p className="text-sm text-slate-600">{t("prates.zones.confirmIntro", { count: asked.length, supplier: s.supplier_name, reseller: s.reseller_id ?? "" })}</p>
            {replacing > 0 && <Alert>{t("prates.zones.confirmReplace", { count: replacing })}</Alert>}
            <ul className="max-h-64 space-y-1 overflow-auto rounded-xl border border-slate-200 p-3 text-sm text-slate-700">
              {asked.map((c) => (
                <li key={c.iso2} className="flex items-center gap-2">
                  <Flag iso2={c.iso2} className="h-3 w-4 shrink-0 rounded-[2px]" />
                  <span className="font-medium">{c.name}</span>
                  <span className="font-mono text-xs text-slate-500">{nameOf(c)}</span>
                  {c.zone_id && <span className="ml-auto text-xs text-amber-700">{t("prates.zones.replaces", { id: c.zone_id })}</span>}
                </li>
              ))}
            </ul>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setAsk(null)}>{t("common.cancel")}</Button>
              <Button onClick={() => void go(ask)} data-testid="zones-go"><MapPin className="size-4" />{t("prates.zones.go", { count: asked.length })}</Button>
            </div>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
