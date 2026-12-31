import { ChevronLeft, ChevronRight, ClipboardPaste, QrCode, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useT } from "@/i18n";
import { Alert, Button, Card, Spinner, cx } from "@/ui";
import { DownloadMenu, fmtDay } from "@/modules/suppliers/rates";
import { SUPPLY_TYPES, SupplyBadge } from "@/modules/suppliers/suppliers";
import { PromoMark } from "@/modules/promo-esims/promoEsims";
import { BulkDialog } from "./SimDialogs";
import {
  FormChip, Iccid, MoreIccids, S2PMark, STATUSES, SimStatusBadge, exportUrl, fmtNum, useInventoryRights, useOptions, useServiceName, useSims,
  type Form, type SimFilters, type SimStatus,
} from "./inventory";

const SIZE = 50;
const FILTER_KEYS = ["q", "supplier_id", "status", "form_factor", "service_type", "batch_id", "tenant_id", "expiring", "lot", "partner_id", "source", "supply_type", "promo"] as const;
const SOURCES = ["", "direct", "s2p"] as const;

/** Every SIM, with search, filters, selection for bulk changes, and downloads. */
export function SimsTab() {
  const t = useT();
  const nav = useNavigate();
  const rights = useInventoryRights();
  const options = useOptions();
  const serviceName = useServiceName();
  const [params, setParams] = useSearchParams();
  const filters: SimFilters = useMemo(() => ({
    q: params.get("q") ?? undefined, supplier_id: params.get("supplier_id") ?? undefined,
    status: params.getAll("status") as SimStatus[], form_factor: (params.get("form_factor") as Form) || undefined,
    service_type: (params.get("service_type") as "F" | "D") || undefined, batch_id: params.get("batch_id") ?? undefined,
    tenant_id: params.get("tenant_id") ?? undefined, expiring: params.get("expiring") === "1", lot: params.get("lot") ?? undefined,
    partner_id: params.get("partner_id") ?? undefined,
    source: (params.get("source") as "s2p" | "direct") || undefined,
    supply_type: params.get("supply_type") ?? undefined, promo: params.get("promo") === "1",
  }), [params]);
  // The type filter and labels only matter once a supplier has more than one type.
  const supplyTypes = [...new Set((options.data?.suppliers ?? []).flatMap((s) => s.supply_types ?? []))];
  const typed = (options.data?.suppliers ?? []).some((s) => (s.supply_types ?? []).length > 1);
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState("received");
  const [q, setQ] = useState(filters.q ?? "");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState<"selected" | "paste" | null>(null);
  const list = useSims(filters, page, SIZE, sort);

  useEffect(() => { setPage(1); setPicked(new Set()); }, [filters, sort]);
  useEffect(() => {
    const h = setTimeout(() => { if ((filters.q ?? "") !== q.trim()) set({ q: q.trim() || null }); }, 350);
    return () => clearTimeout(h);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  function set(patch: Record<string, string | string[] | null>) {
    const next = new URLSearchParams(params);
    next.set("tab", "sims");
    for (const [k, v] of Object.entries(patch)) {
      next.delete(k);
      if (Array.isArray(v)) v.forEach((x) => next.append(k, x));
      else if (v) next.set(k, v);
    }
    setParams(next, { replace: true });
  }
  const toggleStatus = (s: SimStatus) => {
    const cur = new Set(filters.status);
    if (cur.has(s)) cur.delete(s); else cur.add(s);
    set({ status: [...cur] });
  };
  const active = FILTER_KEYS.filter((k) => k !== "q" && k !== "status" && k !== "source" && params.get(k));
  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / SIZE)) : 1;
  const allHere = !!data?.items.length && data.items.every((s) => picked.has(s.id));
  const supplierName = (id: string) => options.data?.suppliers.find((s) => s.id === id)?.name ?? id;
  const sel = "rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30";

  return (
    <Card>
      <div className="mb-3 inline-flex rounded-lg bg-slate-100 p-0.5" role="group" aria-label={t("inventory.s2p.source")}>
        {SOURCES.map((x) => (
          <button key={x || "all"} type="button" aria-pressed={(filters.source ?? "") === x} onClick={() => set({ source: x || null })}
            className={cx("inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition",
              (filters.source ?? "") === x ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900")}>
            {x === "s2p" && <S2PMark />}{t(`inventory.s2p.sources.${x || "all"}`)}
          </button>
        ))}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="relative min-w-[16rem] flex-1">
          <span className="sr-only">{t("inventory.sims.search")}</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("inventory.sims.search")}
            className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
        </label>
        <select aria-label={t("inventory.sims.supplier")} value={filters.supplier_id ?? ""} onChange={(e) => set({ supplier_id: e.target.value || null })} className={sel}>
          <option value="">{t("inventory.sims.allSuppliers")}</option>
          {options.data?.suppliers.map((s) => <option key={s.id} value={s.id}>{s.kind === "s2p_profile" ? `S2P · ${s.name}` : s.name}</option>)}
        </select>
        <select aria-label={t("inventory.sims.type")} value={filters.form_factor ?? ""} onChange={(e) => set({ form_factor: e.target.value || null })} className={sel}>
          <option value="">{t("inventory.sims.allTypes")}</option>
          <option value="esim">{t("inventory.form.esim")}</option><option value="psim">{t("inventory.form.psim")}</option>
        </select>
        <select aria-label={t("inventory.sims.service")} value={filters.service_type ?? ""} onChange={(e) => set({ service_type: e.target.value || null })} className={sel}>
          <option value="">{t("inventory.sims.allServices")}</option>
          <option value="F">{serviceName("F")}</option><option value="D">{serviceName("D")}</option>
        </select>
        {typed && (
          <select aria-label={t("supply.label")} value={filters.supply_type ?? ""} onChange={(e) => set({ supply_type: e.target.value || null })} className={sel}>
            <option value="">{t("supply.all")}</option>
            {SUPPLY_TYPES.filter((x) => supplyTypes.includes(x)).map((x) => <option key={x} value={x}>{t(`supply.types.${x}`)}</option>)}
          </select>
        )}
        <select aria-label={t("inventory.sims.sort")} value={sort} onChange={(e) => setSort(e.target.value)} className={sel}>
          {["received", "iccid", "status", "updated", "expires"].map((s) => <option key={s} value={s}>{t(`inventory.sims.sortBy.${s}`)}</option>)}
        </select>
        <DownloadMenu href={exportUrl(filters)} />
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label={t("inventory.sims.status")}>
        {STATUSES.map((s) => {
          const on = filters.status?.includes(s);
          const n = data?.counts[s] ?? 0;
          return (
            <button key={s} type="button" aria-pressed={on} onClick={() => toggleStatus(s)}
              className={cx("inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ring-1 transition",
                on ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-600 ring-slate-200 hover:ring-slate-300", !n && !on && "opacity-50")}>
              {t(`inventory.status.${s}`)} <span className={cx("tabular-nums", on ? "text-white/70" : "text-slate-400")}>{fmtNum(n)}</span>
            </button>
          );
        })}
        <button type="button" aria-pressed={filters.expiring} onClick={() => set({ expiring: filters.expiring ? null : "1" })}
          className={cx("rounded-full px-3 py-1 text-xs font-medium ring-1", filters.expiring ? "bg-amber-600 text-white ring-amber-600" : "bg-white text-amber-700 ring-amber-200")}>
          {t("inventory.sims.expiring")}
        </button>
        <button type="button" aria-pressed={!!filters.promo} onClick={() => set({ promo: filters.promo ? null : "1" })}
          className={cx("inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium ring-1", filters.promo ? "bg-pink-600 text-white ring-pink-600" : "bg-white text-pink-700 ring-pink-200")}>
          <QrCode className="size-3.5" />{t("promoEsims.filter")}
        </button>
        {active.map((k) => (
          <span key={k} className="inline-flex items-center gap-1 rounded-full bg-brand/10 px-2.5 py-1 text-xs font-medium text-brand-ink">
            {k === "supplier_id" ? supplierName(params.get(k)!) : k === "batch_id" ? t("inventory.sims.oneLoad") :
             k === "form_factor" ? t(`inventory.form.${params.get(k)}`) : k === "service_type" ? serviceName(params.get(k)!) :
             k === "expiring" ? t("inventory.sims.expiring") : k === "promo" ? t("promoEsims.filter") : k === "supply_type" ? t(`supply.types.${params.get(k)}`) :
             k === "partner_id" ? `${t("inventory.sims.filter.partner_id")}: ${list.data?.items[0]?.partner_name ?? "…"}` : `${t(`inventory.sims.filter.${k}`)}: ${params.get(k)}`}
            <button type="button" aria-label={t("inventory.sims.clearFilter")} onClick={() => set({ [k]: null })}><X className="h-3 w-3" /></button>
          </span>
        ))}
        {rights.manage && (
          <Button variant="secondary" className="ml-auto !py-1 text-xs" onClick={() => setBulk("paste")}><ClipboardPaste className="h-3.5 w-3.5" /> {t("inventory.bulk.paste")}</Button>
        )}
      </div>

      {picked.size > 0 && rights.manage && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl bg-slate-900 px-4 py-2.5 text-sm text-white">
          <span className="font-medium">{t("inventory.bulk.selected", { count: picked.size })}</span>
          <Button className="!bg-white !py-1 text-xs !text-slate-900" onClick={() => setBulk("selected")}>{t("inventory.bulk.change")}</Button>
          <button type="button" className="ml-auto text-xs text-white/70 hover:text-white" onClick={() => setPicked(new Set())}>{t("inventory.bulk.clear")}</button>
        </div>
      )}

      {list.isPending && <Spinner />}
      {list.error && <Alert>{list.error.message}</Alert>}
      {data && (
        <>
          <div className="-mx-2 overflow-x-auto">
            <table className="w-full min-w-[60rem] text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  {rights.manage && <th className="w-8 px-2 py-2"><input type="checkbox" aria-label={t("inventory.bulk.all")} checked={allHere}
                    onChange={() => setPicked(allHere ? new Set() : new Set([...picked, ...data.items.map((s) => s.id)]))} /></th>}
                  <th className="px-2 py-2">ICCID</th>
                  <th className="px-2 py-2">{t("inventory.sims.supplier")}</th>
                  <th className="px-2 py-2">MSISDN</th>
                  <th className="hidden px-2 py-2 lg:table-cell">{t("inventory.sims.subscription")}</th>
                  <th className="px-2 py-2">{t("inventory.sims.status")}</th>
                  <th className="hidden px-2 py-2 md:table-cell">{t("inventory.sims.assignedTo")}</th>
                  <th className="hidden px-2 py-2 xl:table-cell">{t("inventory.sims.received")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((s) => (
                  <tr key={s.id} className={cx("cursor-pointer hover:bg-slate-50", picked.has(s.id) && "bg-brand/5")} onClick={() => nav(`/inventory/sims/${s.id}`)}>
                    {rights.manage && (
                      <td className="px-2 py-2" onClick={(e) => e.stopPropagation()}>
                        <input type="checkbox" aria-label={s.iccid} checked={picked.has(s.id)}
                          onChange={() => { const n = new Set(picked); if (n.has(s.id)) n.delete(s.id); else n.add(s.id); setPicked(n); }} />
                      </td>
                    )}
                    <td className="px-2 py-2">
                      <div className="flex items-center gap-1.5">
                        {s.s2p_name && <S2PMark name={s.s2p_name} />}
                        <Iccid value={s.iccid} className="text-[0.82rem] text-slate-900" />
                        {s.promo && <PromoMark promo={s.promo} />}
                        <MoreIccids iccids={s.iccids} />
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5"><FormChip form={s.form_factor} /><span className="text-[0.7rem] text-slate-500">{serviceName(s.service_type)}</span>
                        <SupplyBadge type={s.supply_type} show={typed} />
                        {s.secret_fields.includes("activation_code") && <span className="text-[0.7rem] text-slate-400">· QR</span>}</div>
                    </td>
                    <td className="px-2 py-2">
                      {s.s2p_name ? <><div className="text-slate-800">{s.s2p_name}</div><div className="text-[0.7rem] text-slate-500">{s.supplier_name.replace(`${s.s2p_name} · `, "")} · {t("inventory.s2p.suppliers", { count: s.iccids.length })}</div></>
                        : <><div className="text-slate-800">{s.supplier_name}</div><div className="font-mono text-[0.7rem] text-slate-500">{s.lot ?? s.supplier_code}</div></>}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 font-mono text-[0.8rem] text-slate-700">{s.msisdn ?? "—"}</td>
                    <td className="hidden px-2 py-2 font-mono text-[0.75rem] text-slate-600 lg:table-cell">{s.subscription_id ?? "—"}</td>
                    <td className="px-2 py-2"><SimStatusBadge status={s.status} /></td>
                    <td className="hidden max-w-[14rem] px-2 py-2 md:table-cell">
                      <div className="truncate text-slate-800">{s.tenant_name ?? s.assigned_to ?? "—"}</div>
                      {s.tenant_name && s.assigned_to && <div className="truncate text-xs text-slate-500">{s.assigned_to}</div>}
                      {s.partner_name && !s.tenant_name && <div className="truncate text-xs text-slate-500">{t("inventory.sims.stockOf", { name: s.partner_name })}</div>}
                    </td>
                    <td className="hidden whitespace-nowrap px-2 py-2 text-xs text-slate-500 xl:table-cell">
                      {fmtDay(s.received_on)}
                      {s.expires_on && <div className="text-amber-700">{t("inventory.sims.expires", { date: fmtDay(s.expires_on) })}</div>}
                    </td>
                  </tr>
                ))}
                {data.items.length === 0 && <tr><td colSpan={8} className="py-12 text-center text-slate-500">{t("inventory.sims.none")}</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex items-center justify-between text-sm text-slate-600">
            <span>{t("inventory.sims.showing", { from: fmtNum(data.total ? (page - 1) * SIZE + 1 : 0), to: fmtNum(Math.min(page * SIZE, data.total)), total: fmtNum(data.total) })}</span>
            <div className="flex items-center gap-1">
              <button type="button" aria-label={t("inventory.sims.prev")} disabled={page <= 1} onClick={() => setPage(page - 1)} className="rounded-lg p-1.5 hover:bg-slate-100 disabled:opacity-30"><ChevronLeft className="h-4 w-4" /></button>
              <span className="tabular-nums">{page} / {pages}</span>
              <button type="button" aria-label={t("inventory.sims.next")} disabled={page >= pages} onClick={() => setPage(page + 1)} className="rounded-lg p-1.5 hover:bg-slate-100 disabled:opacity-30"><ChevronRight className="h-4 w-4" /></button>
            </div>
          </div>
        </>
      )}
      {bulk && <BulkDialog ids={bulk === "selected" ? [...picked] : []} paste={bulk === "paste"} onClose={(done) => { setBulk(null); if (done) setPicked(new Set()); }} />}
    </Card>
  );
}
