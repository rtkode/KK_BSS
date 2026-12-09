import { Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Card, Button, Spinner, fmtDate } from "@/ui";
import { StatusBadge, useSupplierRights } from "@/modules/suppliers/suppliers";
import { ContractBadge, simCount, useS2PList } from "./s2p";

/** Suppliers & Inventory > SIM service providers: SIMs that work on several suppliers' networks. */
export function S2PListPage() {
  const t = useT();
  const nav = useNavigate();
  const rights = useSupplierRights();
  const list = useS2PList();
  const [q, setQ] = useState("");
  const all = list.data ?? [];
  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    return all.filter((s) => !n || [s.name, s.code, s.legal_name, ...s.profiles.map((p) => p.name)].join(" ").toLowerCase().includes(n));
  }, [all, q]);
  const profiles = all.flatMap((s) => s.profiles);
  const stats = [
    { label: t("s2p.stats.providers"), value: all.length },
    { label: t("s2p.stats.profiles"), value: profiles.length },
    { label: t("s2p.stats.active"), value: profiles.filter((p) => p.status === "active").length },
    { label: t("s2p.stats.sims"), value: profiles.reduce((a, p) => a + simCount(p), 0) },
  ];

  return (
    <>
      <PageHeader refresh title={t("s2p.list.title")} subtitle={t("s2p.list.subtitle")}
        actions={rights.manage && <Button onClick={() => nav("/s2p/new")}><Plus className="h-4 w-4" /> {t("s2p.list.add")}</Button>} />
      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="rounded-2xl border border-slate-200 bg-white px-4 py-3">
            <div className="text-2xl font-semibold tabular-nums text-slate-900">{s.value.toLocaleString()}</div>
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{s.label}</div>
          </div>
        ))}
      </div>
      <Card>
        <label className="relative mb-4 block max-w-sm">
          <span className="sr-only">{t("s2p.list.search")}</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("s2p.list.search")}
            className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
        </label>
        {list.isPending && <Spinner />}
        {list.error && <Alert>{list.error.message}</Alert>}
        {list.data && (
          <div className="-mx-2 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-2 py-2">{t("s2p.list.provider")}</th>
                  <th className="px-2 py-2">{t("s2p.list.profiles")}</th>
                  <th className="hidden px-2 py-2 md:table-cell">{t("s2p.list.suppliers")}</th>
                  <th className="hidden px-2 py-2 sm:table-cell">{t("s2p.list.sims")}</th>
                  <th className="hidden px-2 py-2 lg:table-cell">{t("s2p.list.contract")}</th>
                  <th className="px-2 py-2">{t("s2p.list.status")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((s) => {
                  const sups = [...new Set(s.profiles.flatMap((p) => p.suppliers.map((x) => x.name)))];
                  return (
                    <tr key={s.id} className="cursor-pointer hover:bg-slate-50" onClick={() => nav(`/s2p/${s.id}`)}>
                      <td className="px-2 py-2.5">
                        <div className="flex items-center gap-3">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-900 font-mono text-[0.65rem] font-semibold text-white">{s.code.slice(0, 4)}</span>
                          <div className="min-w-0">
                            <div className="truncate font-medium text-slate-900">{s.name}</div>
                            <div className="font-mono text-xs text-slate-500">{s.code}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-2 py-2 text-slate-700">
                        {s.profiles.length === 0 ? <span className="text-slate-400">—</span> : s.profiles.map((p) => p.name).join(", ")}
                      </td>
                      <td className="hidden px-2 py-2 text-slate-700 md:table-cell">{sups.join(", ") || "—"}</td>
                      <td className="hidden px-2 py-2 tabular-nums text-slate-700 sm:table-cell">{s.profiles.reduce((a, p) => a + simCount(p), 0).toLocaleString()}</td>
                      <td className="hidden px-2 py-2 text-xs text-slate-600 lg:table-cell">
                        <ContractBadge state={s.contract_state} />
                        {s.contract_end && <div className="mt-0.5">{t("s2p.contract.until", { date: fmtDate(s.contract_end).split(",")[0] ?? "" })}</div>}
                      </td>
                      <td className="px-2 py-2"><StatusBadge status={s.status} /></td>
                    </tr>
                  );
                })}
                {rows.length === 0 && <tr><td colSpan={6} className="py-10 text-center text-slate-500">{all.length ? t("s2p.list.noMatch") : t("s2p.list.empty")}</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
