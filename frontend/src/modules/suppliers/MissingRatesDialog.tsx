import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router-dom";
import { api, call } from "@/api/client";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Badge, Modal, Spinner } from "@/ui";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { fmtBytes } from "./cdr";

/**
 * CDR files > "N without a rate": the countries and usage types in a file's (or a sync's)
 * records that no rate priced, with a way to add the rate. Supplier gaps open the supplier's
 * rates on that country, starting from the first day of the usage; partner gaps open the
 * account's rate cards.
 */
export function MissingRatesDialog({ fileId, runId, title, onClose }: { fileId?: string; runId?: string; title: string; onClose: () => void }) {
  const t = useT();
  const me = useMe().data;
  const canRates = !!me?.permissions.includes("suppliers.rates");
  const countries = useCountries().data;
  const names = useGeoNames();
  const nameOf = useMemo(() => {
    const by = new Map((countries ?? []).map((c) => [c.iso2, c]));
    return (iso2: string | null | undefined) => {
      if (!iso2) return t("cdrFiles.missing.unknownCountry");
      const c = by.get(iso2);
      return c ? names.country(c) : iso2;
    };
  }, [countries, names, t]);
  const q = useQuery({
    queryKey: ["supplier-cdr", "missing-rates", fileId ?? "", runId ?? ""],
    queryFn: () => call(api.GET("/api/v1/supplier-cdr/missing-rates", { params: { query: { file_id: fileId, run_id: runId } } })),
  });
  const used = (g: { usage_type: string; bytes_total: number; seconds: number; sms: number; records: number }) =>
    g.usage_type === "data" ? fmtBytes(g.bytes_total) : g.usage_type === "voice" ? t("usage.minutes", { n: (g.seconds / 60).toLocaleString(undefined, { maximumFractionDigits: 1 }) }) : t("usage.smsN", { n: g.sms });
  const days = (a?: string | null, b?: string | null) => (!a ? "—" : a === b || !b ? a : `${a} – ${b}`);
  return (
    <Modal title={title} onClose={onClose} wide>
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : q.data && (
        <div className="space-y-6">
          <section>
            <h3 className="text-sm font-semibold text-slate-800">{t("cdrFiles.missing.supplierTitle")}</h3>
            <p className="mb-3 text-xs text-slate-500">{t("cdrFiles.missing.supplierIntro")}</p>
            {!q.data.suppliers.length ? <p className="text-sm text-slate-500">{t("cdrFiles.missing.noneSupplier")}</p> : (
              <div className="-mx-6 overflow-x-auto">
                <table className="w-full min-w-[44rem] text-sm">
                  <thead>
                    <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                      <th className="px-6 py-2 font-medium">{t("usage.country")}</th>
                      <th className="px-2 py-2 font-medium">{t("cdrFiles.type")}</th>
                      <th className="px-2 py-2 text-right font-medium">{t("usage.used")}</th>
                      <th className="px-2 py-2 font-medium">{t("cdrFiles.missing.days")}</th>
                      <th className="px-6 py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {q.data.suppliers.map((g) => (
                      <tr key={`${g.supplier_id}.${g.country_iso2}.${g.usage_type}`} className="align-top">
                        <td className="px-6 py-2">
                          <span className="flex items-center gap-2 font-medium text-slate-800">
                            {g.country_iso2 && <Flag iso2={g.country_iso2} className="h-3.5 w-5 rounded-sm" />}{nameOf(g.country_iso2)}
                          </span>
                          <p className="text-xs text-slate-500">
                            {g.supplier_name}{g.networks.length ? ` · ${t("cdrFiles.missing.networks", { list: g.networks.slice(0, 4).join(", ") })}` : ""}
                          </p>
                          <p className="text-xs text-amber-700">{t(`cdrFiles.missing.reason.${g.reason}`)}</p>
                        </td>
                        <td className="px-2 py-2">{t(`cdrFiles.usage.${g.usage_type}`)}</td>
                        <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
                          {used(g)}<p className="text-xs text-slate-500">{t("usage.records", { count: g.records })}</p>
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-slate-600">{days(g.first_day, g.last_day)}</td>
                        <td className="whitespace-nowrap px-6 py-2 text-right">
                          {g.country_iso2 && canRates ? (
                            <Link to={`/suppliers/${g.supplier_id}/rates?edit=${g.country_iso2}${g.first_day ? `&from_day=${g.first_day}` : ""}`}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-brand-ink hover:underline">
                              {t(g.reason === "no_service_rate" ? "cdrFiles.missing.completeRate" : "cdrFiles.missing.addRate")}<ArrowRight className="size-3.5" />
                            </Link>
                          ) : !g.country_iso2 ? <span className="text-xs text-slate-400">{t("cdrFiles.missing.noCountryHint")}</span> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          {q.data.partners.length > 0 && (
            <section>
              <h3 className="text-sm font-semibold text-slate-800">{t("cdrFiles.missing.partnerTitle")}</h3>
              <p className="mb-3 text-xs text-slate-500">{t("cdrFiles.missing.partnerIntro")}</p>
              <div className="-mx-6 overflow-x-auto">
                <table className="w-full min-w-[44rem] text-sm">
                  <thead>
                    <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                      <th className="px-6 py-2 font-medium">{t("cdrFiles.missing.account")}</th>
                      <th className="px-2 py-2 font-medium">{t("usage.country")}</th>
                      <th className="px-2 py-2 font-medium">{t("cdrFiles.type")}</th>
                      <th className="px-2 py-2 text-right font-medium">{t("usage.recordsTitle")}</th>
                      <th className="px-6 py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {q.data.partners.map((g) => (
                      <tr key={`${g.level}.${g.payer_id}.${g.supplier_id}.${g.country_iso2}.${g.kind}`} className="align-top">
                        <td className="px-6 py-2">
                          <p className="font-medium text-slate-800">{g.payer_name}</p>
                          <p className="text-xs text-slate-500">{t("cdrFiles.missing.billedBy", { name: g.payee_name ?? "—" })}</p>
                        </td>
                        <td className="px-2 py-2">
                          <span className="flex items-center gap-2">{g.country_iso2 && <Flag iso2={g.country_iso2} className="h-3.5 w-5 rounded-sm" />}{nameOf(g.country_iso2)}</span>
                        </td>
                        <td className="px-2 py-2"><Badge tone="slate">{g.kind}</Badge></td>
                        <td className="px-2 py-2 text-right tabular-nums">{g.records}<p className="text-xs text-slate-500">{days(g.first_day, g.last_day)}</p></td>
                        <td className="whitespace-nowrap px-6 py-2 text-right">
                          <Link to={`/network/${g.payer_id}?tab=rates`} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-ink hover:underline">
                            {t("cdrFiles.missing.openCard")}<ArrowRight className="size-3.5" />
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          <p className="text-xs text-slate-500">{t("cdrFiles.missing.after")}</p>
        </div>
      )}
    </Modal>
  );
}
