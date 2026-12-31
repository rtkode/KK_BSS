import { useQuery } from "@tanstack/react-query";
import { CardSim, Handshake, PackageCheck, QrCode, Search, Smartphone, Store } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Spinner, cx } from "@/ui";

type Show = "all" | "free" | "ready" | "printed" | "promo" | "active" | "other";
type Holder = Schemas["HolderOut"];

const TONE: Record<string, string> = {
  free: "bg-slate-100 text-slate-700", ready: "bg-sky-50 text-sky-700", printed: "bg-violet-50 text-violet-700", promo: "bg-pink-50 text-pink-700", active: "bg-emerald-50 text-emerald-700",
};

/** An account's whole SIM stock: what it holds and what its resellers hold, a card per holder and
 *  the SIMs below, each tagged with who holds it. */
export function HeldSims({ tenantId }: { tenantId: string }) {
  const t = useT();
  const [holder, setHolder] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const size = 50;
  const res = useQuery({
    queryKey: ["partners", tenantId, "sim-stock", holder, show, q, page],
    queryFn: () => call(api.GET("/api/v1/partners/{tenant_id}/sim-stock", { params: { path: { tenant_id: tenantId }, query: { holder: holder || undefined, show, q: q || undefined, page, size } } })),
    placeholderData: (prev) => prev,
  });
  if (res.isPending) return <Spinner />;
  if (res.error) return <Alert>{res.error.message}</Alert>;
  const { holders, items, total } = res.data;
  const own = holders.find((h) => h.own);
  const sellers = holders.filter((h) => !h.own);
  const sum = (k: keyof Holder) => holders.reduce((a, h) => a + (h[k] as number), 0);
  const withResellers = sellers.reduce((a, h) => a + h.total, 0);
  const pages = Math.max(1, Math.ceil(total / size));
  const pick = (h: string) => { setHolder(holder === h ? "" : h); setPage(1); };

  return (
    <div className="space-y-4" data-tour="held-sims">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile icon={<CardSim className="size-4" />} label={t("heldSims.total")} value={sum("total")} />
        <Tile icon={<Store className="size-4" />} label={t("heldSims.withMe")} value={own?.total ?? 0} sub={t("heldSims.freeOf", { count: (own?.free ?? 0) + (own?.ready ?? 0) })} />
        <Tile icon={<Handshake className="size-4" />} label={t("heldSims.withResellers")} value={withResellers} sub={t("heldSims.resellers", { count: sellers.length })} />
        <Tile icon={<Smartphone className="size-4" />} label={t("heldSims.installed")} value={sum("active")} sub={sum("other") ? t("heldSims.otherCount", { count: sum("other") }) : undefined} />
      </div>

      {sellers.length > 0 && (
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("heldSims.byHolder")}</p>
          <div className="flex flex-wrap gap-2">
            {holders.map((h) => {
              const key = h.own ? "own" : h.id;
              return (
                <button key={h.id} type="button" onClick={() => pick(key)} aria-pressed={holder === key}
                  className={cx("min-w-[11rem] rounded-xl border px-3 py-2 text-left text-xs transition", holder === key ? "border-brand bg-brand/5 ring-2 ring-brand/30" : "border-slate-200 bg-white hover:border-slate-300")}>
                  <span className="flex items-center gap-1.5 font-semibold text-slate-900">
                    {h.own ? <Store className="size-3.5 text-slate-400" /> : <Handshake className="size-3.5 text-slate-400" />}
                    <span className="truncate">{h.own ? t("heldSims.ownCard", { name: h.name }) : h.name}</span>
                    <span className="ml-auto tabular-nums">{h.total.toLocaleString()}</span>
                  </span>
                  {h.parent_name && <span className="block text-slate-400">{t("heldSims.via", { name: h.parent_name })}</span>}
                  <span className="mt-1 flex flex-wrap gap-x-2 text-slate-500">
                    <span>{t("heldSims.n.free", { count: h.free })}</span>
                    <span>{t("heldSims.n.ready", { count: h.ready })}</span>
                    {h.printed > 0 && <span>{t("heldSims.n.printed", { count: h.printed })}</span>}
                    {h.promo > 0 && <span className="text-pink-700">{t("heldSims.n.promo", { count: h.promo })}</span>}
                    <span className="text-emerald-700">{t("heldSims.n.active", { count: h.active })}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-end gap-2 border-b border-slate-100 p-3">
          <label className="relative min-w-[12rem] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
            <input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder={t("resellerStock.searchIccid")} inputMode="numeric"
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
          </label>
          {sellers.length > 0 && (
            <select value={holder} onChange={(e) => { setHolder(e.target.value); setPage(1); }} aria-label={t("heldSims.holder")} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="">{t("heldSims.everyone")}</option>
              {holders.map((h) => <option key={h.id} value={h.own ? "own" : h.id}>{h.own ? t("heldSims.ownCard", { name: h.name }) : h.name}</option>)}
            </select>
          )}
          <select value={show} onChange={(e) => { setShow(e.target.value as Show); setPage(1); }} aria-label={t("resellerStock.show")} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
            {(["all", "free", "ready", "printed", "promo", "active"] as const).map((x) => <option key={x} value={x}>{t(`resellerStock.state.${x}`)}</option>)}
            <option value="other">{t("heldSims.other")}</option>
          </select>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2">ICCID</th><th className="px-4 py-2">{t("heldSims.holder")}</th><th className="px-4 py-2">{t("resellerStock.col.supplier")}</th>
                <th className="px-4 py-2">{t("resellerStock.plan")}</th><th className="px-4 py-2">{t("resellerStock.col.state")}</th><th className="px-4 py-2">{t("resellerStock.col.since")}</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500">{t("resellerStock.noSims")}</td></tr>}
              {items.map((s) => (
                <tr key={s.id} className="border-t border-slate-50">
                  <td className="px-4 py-2 font-mono text-xs"><span className="inline-flex items-center gap-1.5">{s.iccid}
                    {s.promo && s.promo_batch_id && <Link to={`/network/${tenantId}/promo-esims/${s.promo_batch_id}`} title={t("promoEsims.markHeld", { name: s.promo })} aria-label={t("promoEsims.markHeld", { name: s.promo })}
                      className="inline-flex size-[1.15rem] items-center justify-center rounded bg-pink-100 text-pink-700 hover:ring-2 hover:ring-brand/40"><QrCode className="size-3.5" /></Link>}</span></td>
                  <td className="px-4 py-2">
                    {s.own
                      ? <span className="text-xs text-slate-500">{t("heldSims.ownTag")}</span>
                      : <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 ring-1 ring-amber-200"><Handshake className="size-3" />{s.holder_name}</span>}
                  </td>
                  <td className="px-4 py-2">{s.supplier_name} <span className="text-xs uppercase text-slate-400">{s.form_factor}</span></td>
                  <td className="px-4 py-2">{s.plan_name ?? <span className="text-slate-400">—</span>}</td>
                  <td className="px-4 py-2"><span className={cx("inline-flex rounded-full px-2 py-0.5 text-xs font-medium", TONE[s.state] ?? "bg-red-50 text-red-700")}>{t(`resellerStock.state.${s.state}`, { defaultValue: s.state })}</span></td>
                  <td className="px-4 py-2 text-xs text-slate-500">{s.since ? new Date(s.since).toLocaleDateString() : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-4 py-2 text-sm text-slate-500">
          <span className="inline-flex items-center gap-1.5"><PackageCheck className="size-4" />{t("heldSims.shown", { count: total })}</span>
          {pages > 1 && (
            <span className="flex items-center gap-2">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t("resellerStock.prev")}</Button>
              <span>{page} / {pages}</span>
              <Button variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>{t("resellerStock.next")}</Button>
            </span>
          )}
        </div>
      </section>
    </div>
  );
}

function Tile({ icon, label, value, sub }: { icon: ReactNode; label: string; value: number; sub?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2.5">
      <p className="flex items-center gap-1.5 text-[0.7rem] font-semibold uppercase tracking-wide text-slate-500"><span className="text-slate-400">{icon}</span>{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums text-slate-900">{value.toLocaleString()}</p>
      {sub && <p className="text-xs text-slate-500">{sub}</p>}
    </div>
  );
}
