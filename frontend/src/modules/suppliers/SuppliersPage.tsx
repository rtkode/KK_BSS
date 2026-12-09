import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DatabaseZap, Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Button, Card, Modal, Spinner, cx, fmtDate } from "@/ui";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { STEPS, StatusBadge, supplierKeys, useServiceLabel, useSupplierRights, useSuppliers } from "./suppliers";

const FILTERS = ["", "active", "draft", "suspended", "inactive"] as const;

/** Suppliers & Inventory > Suppliers: every network provider, with its setup progress. */
export function SuppliersPage() {
  const t = useT();
  const nav = useNavigate();
  const rights = useSupplierRights();
  const list = useSuppliers();
  const countries = useCountries();
  const names = useGeoNames();
  const serviceLabel = useServiceLabel();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<(typeof FILTERS)[number]>("");
  const [importing, setImporting] = useState(false);

  // S2P profiles are suppliers too (stock, rate cards), but are set up on the S2P pages.
  const all = (list.data ?? []).filter((s) => s.kind !== "s2p_profile");
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return all
      .filter((s) => !status || s.status === status)
      .filter((s) => !needle || [s.name, s.short_name, s.code, s.email, s.primary_contact].join(" ").toLowerCase().includes(needle));
  }, [all, q, status]);
  const countryName = (iso2: string) => {
    const c = countries.data?.find((x) => x.iso2 === iso2);
    return c ? names.country(c) : iso2;
  };
  const stats = [
    { label: t("suppliers.stats.total"), value: all.length },
    { label: t("suppliers.stats.active"), value: all.filter((s) => s.status === "active").length },
    { label: t("suppliers.stats.draft"), value: all.filter((s) => s.status === "draft").length },
    { label: t("suppliers.stats.paused"), value: all.filter((s) => s.status === "suspended" || s.status === "inactive").length },
  ];

  return (
    <>
      <PageHeader refresh
        title={t("suppliers.list.title")}
        subtitle={t("suppliers.list.subtitle")}
        actions={rights.manage && (
          <>
            <Button variant="secondary" onClick={() => setImporting(true)}><DatabaseZap className="h-4 w-4" /> {t("suppliers.import.button")}</Button>
            <Button onClick={() => nav("/suppliers/new")}><Plus className="h-4 w-4" /> {t("suppliers.list.add")}</Button>
          </>
        )}
      />

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="rounded-2xl border border-slate-200 bg-white px-4 py-3">
            <div className="text-2xl font-semibold tabular-nums text-slate-900">{s.value}</div>
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{s.label}</div>
          </div>
        ))}
      </div>

      <Card>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <label className="relative min-w-[14rem] flex-1">
            <span className="sr-only">{t("suppliers.list.search")}</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("suppliers.list.search")}
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
          </label>
          <div className="flex flex-wrap gap-1" role="group" aria-label={t("suppliers.list.statusFilter")}>
            {FILTERS.map((f) => (
              <button key={f} type="button" aria-pressed={status === f} onClick={() => setStatus(f)}
                className={cx("rounded-full px-3 py-1 text-xs font-medium ring-1", status === f ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-600 ring-slate-200 hover:ring-slate-300")}>
                {f ? t(`suppliers.status.${f}`) : t("suppliers.list.all")}
              </button>
            ))}
          </div>
        </div>

        {list.isPending && <Spinner />}
        {list.error && <Alert>{list.error.message}</Alert>}
        {list.data && (
          <div className="-mx-2 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-2 py-2">{t("suppliers.list.supplier")}</th>
                  <th className="hidden px-2 py-2 md:table-cell">{t("suppliers.list.services")}</th>
                  <th className="hidden px-2 py-2 sm:table-cell">{t("suppliers.list.countries")}</th>
                  <th className="hidden px-2 py-2 lg:table-cell">{t("suppliers.list.contact")}</th>
                  <th className="hidden px-2 py-2 xl:table-cell">{t("suppliers.list.updated")}</th>
                  <th className="px-2 py-2">{t("suppliers.list.status")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((s) => (
                  <tr key={s.id} className="cursor-pointer hover:bg-slate-50"
                    onClick={() => nav(s.status === "draft" && rights.manage ? `/suppliers/${s.id}/setup?step=${STEPS[Math.max(0, s.setup_step - 1)]}` : `/suppliers/${s.id}`)}>
                    <td className="px-2 py-2.5">
                      <div className="flex items-center gap-3">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-900 font-mono text-[0.65rem] font-semibold text-white">
                          {s.code.slice(0, 4)}
                        </span>
                        <div className="min-w-0">
                          <div className="truncate font-medium text-slate-900">{s.name}</div>
                          <div className="flex items-center gap-1.5 text-xs text-slate-500">
                            <span className="font-mono">{s.code}</span>
                            {s.country_iso2 && <><span>·</span><Flag iso2={s.country_iso2} className="h-2.5 w-3.5" /><span>{countryName(s.country_iso2)}</span></>}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="hidden px-2 py-2 md:table-cell">
                      <div className="text-slate-800">{serviceLabel(s.services, s.plan_types)}</div>
                      <div className="text-xs text-slate-500">{s.sim_types.map((x) => t(`suppliers.sim.${x}`)).join(" · ")}</div>
                    </td>
                    <td className="hidden px-2 py-2 tabular-nums text-slate-700 sm:table-cell">{s.countries}</td>
                    <td className="hidden px-2 py-2 text-slate-700 lg:table-cell">{s.primary_contact ?? "—"}<div className="text-xs text-slate-500">{s.email}</div></td>
                    <td className="hidden whitespace-nowrap px-2 py-2 text-xs text-slate-500 xl:table-cell">{fmtDate(s.updated_at)}</td>
                    <td className="whitespace-nowrap px-2 py-2">
                      <StatusBadge status={s.status} />
                      {s.status === "draft" && <div className="mt-1 text-[0.7rem] text-slate-500">{t("suppliers.list.stepOf", { step: Math.min(s.setup_step, STEPS.length), total: STEPS.length })}</div>}
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr><td colSpan={6} className="py-10 text-center text-slate-500">{all.length ? t("suppliers.list.noMatch") : t("suppliers.list.empty")}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
    </>
  );
}

function ImportDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const status = useQuery({ queryKey: supplierKeys.legacy, queryFn: () => call(api.GET("/api/v1/suppliers/legacy")) });
  const run = useMutation({
    mutationFn: (apply: boolean) => call(api.POST("/api/v1/suppliers/legacy/import", { params: { query: { apply } } })),
    onSuccess: (r) => {
      if (r.applied) void qc.invalidateQueries({ queryKey: supplierKeys.all });
    },
  });
  const r = run.data;
  const list = (items: string[]) => (items.length ? items.join(", ") : "—");
  return (
    <Modal title={t("suppliers.import.title")} onClose={onClose} wide>
      <div className="space-y-4 text-sm">
        <p className="text-slate-600">{t("suppliers.import.intro")}</p>
        {status.isPending && <Spinner />}
        {status.data && !status.data.configured && <Alert tone="info">{t("suppliers.import.notConfigured")}</Alert>}
        {status.data?.configured && (
          <p className="text-slate-600">{t("suppliers.import.source", { host: status.data.host ?? "", database: status.data.database ?? "" })}</p>
        )}
        {r && (
          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <p className="font-medium text-slate-900">{r.applied ? t("suppliers.import.done") : t("suppliers.import.preview")}</p>
            <ul className="space-y-1 text-slate-700">
              <li>{t("suppliers.import.created")}: {list(r.created)}</li>
              <li>{t("suppliers.import.updated")}: {list(r.updated)}</li>
              <li>{t("suppliers.import.countries", { count: r.countries_added })} · {t("suppliers.import.networks", { count: r.networks_added })}</li>
              {r.countries_unmatched.length > 0 && <li className="text-amber-800">{t("suppliers.import.unmatched")}: {list(r.countries_unmatched)}</li>}
              {r.warnings.length > 0 && <li className="text-amber-800">{r.warnings.join(", ")}</li>}
            </ul>
          </div>
        )}
        {run.error && <Alert>{run.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("common.close")}</Button>
          {status.data?.configured && !r?.applied && (
            r ? <Button busy={run.isPending} onClick={() => run.mutate(true)}>{t("suppliers.import.apply")}</Button>
              : <Button busy={run.isPending} onClick={() => run.mutate(false)}>{t("suppliers.import.check")}</Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
