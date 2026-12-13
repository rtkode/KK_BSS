import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy, Plus, Split, X } from "lucide-react";
import { useMemo, useState } from "react";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Modal, cx } from "@/ui";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { NetworkSelect, nextNetwork, useAllNetworks } from "@/modules/geo/Networks";
import { RATE_FIELDS, fmtDay, fmtRate, rateKeys, today, type EffectiveLine, type RateField } from "./rates";
import { RateLiveConfirm } from "./RateLiveConfirm";

type Row = { key: number; country_iso2: string; network: string; mccmnc: string } & Record<RateField, string>;

const blank = (key: number, iso2 = ""): Row => ({ key, country_iso2: iso2, network: "", mccmnc: "", data_per_mb: "", sms: "", voice_mo: "", voice_mt: "" });
const num = (s: string) => Number(s.trim().replace(",", "."));
const invalid = (s: string) => s.trim() !== "" && !(num(s) >= 0);

/**
 * The countries a supplier can be priced in, or null for any: its active coverage (for an S2P
 * profile, the countries given to its suppliers, so none until some are given).
 */
export function servedBy(s: { kind?: string | null; coverage: { country_iso2: string; is_active: boolean }[] }): string[] | null {
  const list = s.coverage.filter((x) => x.is_active).map((x) => x.country_iso2);
  return list.length || s.kind === "s2p_profile" ? list : null;
}

/**
 * Type rates in by hand: one or more countries (optionally per network), saved as a "changes
 * only" version so everything else stays as it is. Publish straight away or keep it as a draft.
 * `start` prefills rows (e.g. a country's current lines, to change them).
 */
export function AddRatesDialog({ supplierId, supplyType, supplierName, currency, current, start, startDay, coverage, onClose }: {
  supplierId: string; supplyType?: string; supplierName: string; currency: string; current: EffectiveLine[];
  /** The rate's first day (default today), e.g. the first day of CDR usage that had no rate. */
  start?: EffectiveLine[]; startDay?: string; coverage: string[] | null; onClose: () => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const countries = useCountries();
  const names = useGeoNames();
  const networks = useAllNetworks();
  const [rows, setRows] = useState<Row[]>(() => start?.length
    ? start.map((l, i) => ({ key: i + 1, country_iso2: l.country_iso2, network: l.network, mccmnc: l.mccmnc,
        ...Object.fromEntries(RATE_FIELDS.map((f) => [f, l[f] == null ? "" : String(l[f])])) as Record<RateField, string> }))
    : [blank(1)]);
  const [nextKey, setNextKey] = useState(Math.max(start?.length ?? 0, 1) + 1);
  const [head, setHead] = useState({ effective_from: startDay ?? today(), currency, name: "" });
  const options = useMemo(() => {
    const served = new Set(coverage ?? []);
    return (countries.data ?? []).filter((c) => !coverage || served.has(c.iso2))
      .map((c) => ({ iso2: c.iso2, name: names.country(c) })).sort((a, b) => a.name.localeCompare(b.name));
  }, [countries.data, names, coverage]);
  const [confirming, setConfirming] = useState(false);
  const now = (r: Row) => current.find((l) => l.country_iso2 === r.country_iso2 && l.network.toLowerCase() === r.network.trim().toLowerCase() && l.mccmnc === r.mccmnc);

  const save = useMutation({
    mutationFn: (publish: boolean) => call(api.POST("/api/v1/suppliers/{supplier_id}/rate-cards", {
      params: { path: { supplier_id: supplierId } },
      body: {
        mode: "partial", copy_from: "none", publish, confirm_live: publish, supply_type: supplyType ?? null, effective_from: head.effective_from, currency: head.currency,
        name: head.name.trim() || null, notes: null,
        lines: rows.filter((r) => r.country_iso2).map((r) => ({
          country_iso2: r.country_iso2, network: r.network.trim(), mccmnc: r.mccmnc,
          ...Object.fromEntries(RATE_FIELDS.map((f) => [f, r[f].trim() === "" ? null : num(r[f])])),
        })),
      },
    })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: rateKeys.all }); onClose(); },
  });

  // Picking a country that already has a rate fills in today's values, so a blank only ever
  // means "not offered" on purpose, never "forgot to type it".
  const pickCountry = (r: Row, iso2: string) => {
    const was = current.find((l) => l.country_iso2 === iso2 && l.network === "" && l.mccmnc === "");
    const empty = RATE_FIELDS.every((f) => r[f].trim() === "");
    set(r.key, { country_iso2: iso2, network: "", mccmnc: "", ...(was && empty ? Object.fromEntries(RATE_FIELDS.map((f) => [f, was[f] == null ? "" : String(was[f])])) : {}) });
  };
  // Lower-case networks the other rows of a row's country already price ("" = all networks).
  const takenFor = (r: Row) => new Set(rows.filter((x) => x.key !== r.key && x.country_iso2 === r.country_iso2).map((x) => x.network.trim().toLowerCase()));
  const nextFor = (r: Row) => nextNetwork(networks.get(r.country_iso2) ?? [], new Set([...takenFor(r), r.network.trim().toLowerCase()]));
  // The same rates again just below, for the next network not priced yet.
  const copyRow = (r: Row) => {
    const n = nextFor(r);
    if (!n) return;
    const copy: Row = { ...r, key: nextKey, network: n.name, mccmnc: n.mccmnc.length === 1 ? n.mccmnc[0]! : "" };
    setRows((rs) => rs.flatMap((x) => (x.key === r.key ? [x, copy] : [x])));
    setNextKey(nextKey + 1);
  };
  // A country priced the same on every network becomes one row per network not priced yet.
  const split = (r: Row) => {
    const taken = takenFor(r);
    const list = (networks.get(r.country_iso2) ?? []).filter((n) => !taken.has(n.name.toLowerCase()));
    const made = list.map((n, i) => ({ ...r, key: nextKey + i, network: n.name, mccmnc: n.mccmnc.length === 1 ? n.mccmnc[0]! : "" }));
    setRows((rs) => rs.flatMap((x) => (x.key === r.key ? made : [x])));
    setNextKey(nextKey + list.length);
  };
  const set = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const filled = rows.filter((r) => r.country_iso2);
  const keys = filled.map((r) => `${r.country_iso2}|${r.network.trim().toLowerCase()}|${r.mccmnc}`);
  const dup = keys.length !== new Set(keys).size;
  const bad = rows.some((r) => RATE_FIELDS.some((f) => invalid(r[f])) || (r.mccmnc !== "" && !/^\d{5,6}$/.test(r.mccmnc)));
  const ready = filled.length > 0 && !bad && !dup && !!head.effective_from && /^[A-Z]{3}$/.test(head.currency);
  // What publishing changes, one line per country (and network): each rate from → to.
  const nameOf = (iso2: string) => options.find((o) => o.iso2 === iso2)?.name ?? iso2;
  const liveLines = filled.map((r) => {
    const was = now(r);
    const where = `${nameOf(r.country_iso2)}${r.network.trim() ? ` · ${r.network.trim()}` : ""}`;
    const moves = RATE_FIELDS.flatMap((f) => {
      const v = r[f].trim() === "" ? null : num(r[f]);
      const w = was?.[f] ?? null;
      if (was && (v === w || (v != null && w != null && Math.abs(v - w) < 1e-9))) return [];
      return [`${t(`suppliers.rates.field.${f}`)} ${fmtRate(w, was?.currency ?? head.currency)} → ${fmtRate(v, head.currency)}`];
    });
    return `${where}: ${moves.length ? moves.join(", ") : t("suppliers.rates.live.unchanged")}${was ? "" : ` (${t("suppliers.rates.live.newRate")})`}`;
  });
  const input = "w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/20";

  return (
    <>
      <Modal title={t("suppliers.rates.add.title", { name: supplierName })} onClose={confirming ? () => undefined : onClose} wide="xl">
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-[11rem_7rem_1fr]">
            <label className="text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.effective")}</span>
              <input type="date" value={head.effective_from} onChange={(e) => setHead({ ...head, effective_from: e.target.value })} className={input} /></label>
            <label className="text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.currency")}</span>
              <input value={head.currency} maxLength={3} onChange={(e) => setHead({ ...head, currency: e.target.value.toUpperCase() })} className={cx(input, "font-mono uppercase")} /></label>
            <label className="text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.name")}</span>
              <input value={head.name} maxLength={120} placeholder={t("suppliers.rates.add.namePlaceholder")} onChange={(e) => setHead({ ...head, name: e.target.value })} className={input} /></label>
          </div>
          <p className="text-xs text-slate-500">{t("suppliers.rates.add.intro")}{coverage && <> {t("suppliers.rates.add.onlyServed", { count: coverage.length })}</>}</p>

          <div className="-mx-2 overflow-x-auto">
            <table className="w-full min-w-[58rem] text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-2 py-2">{t("suppliers.rates.country")}</th>
                  <th className="w-36 px-2 py-2">{t("suppliers.rates.network")}</th>
                  <th className="w-24 px-2 py-2">MCCMNC</th>
                  {RATE_FIELDS.map((f) => <th key={f} className="w-28 px-2 py-2 text-right">{t(`suppliers.rates.field.${f}`)}</th>)}
                  <th className="w-16" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const was = r.country_iso2 ? now(r) : undefined;
                  const next = r.country_iso2 && (networks.get(r.country_iso2)?.length ?? 0) > 1 ? nextFor(r) : undefined;
                  return (
                    <tr key={r.key} className="align-top">
                      <td className="px-2 py-1.5">
                        <div className="flex items-center gap-2">
                          {r.country_iso2 ? <Flag iso2={r.country_iso2} className="h-3 w-4" /> : <span className="h-3 w-4" />}
                          <select value={r.country_iso2} onChange={(e) => pickCountry(r, e.target.value)} aria-label={t("suppliers.rates.country")} className={input}>
                            <option value="">{t("suppliers.rates.add.pickCountry")}</option>
                            {options.map((o) => <option key={o.iso2} value={o.iso2}>{o.name}</option>)}
                          </select>
                        </div>
                        {r.country_iso2 && <div className="mt-1 pl-6 text-[0.7rem] text-slate-500">{was ? t("suppliers.rates.add.changes") : t("suppliers.rates.add.isNew")}</div>}
                      </td>
                      <td className="px-2 py-1.5">
                        <NetworkSelect iso2={r.country_iso2} value={r.network} mccmnc={r.mccmnc} networks={networks} taken={takenFor(r)}
                          onChange={(p) => set(r.key, p)} className={input} />
                        {r.country_iso2 && !r.network.trim() && (networks.get(r.country_iso2)?.length ?? 0) > 1 && !takenFor(r).size && (
                          <button type="button" onClick={() => split(r)} title={t("suppliers.rates.splitHint")}
                            className="mt-1 inline-flex items-center gap-1 text-[0.7rem] font-medium text-brand-ink hover:underline">
                            <Split className="h-3 w-3" /> {t("suppliers.rates.split", { count: networks.get(r.country_iso2)!.length })}
                          </button>
                        )}
                      </td>
                      <td className="px-2 py-1.5"><input value={r.mccmnc} maxLength={6} inputMode="numeric" placeholder="—" onChange={(e) => set(r.key, { mccmnc: e.target.value.replace(/\D/g, "") })}
                        className={cx(input, "font-mono", r.mccmnc !== "" && !/^\d{5,6}$/.test(r.mccmnc) && "border-red-400 bg-red-50")} /></td>
                      {RATE_FIELDS.map((f) => (
                        <td key={f} className="px-2 py-1.5">
                          <input value={r[f]} inputMode="decimal" placeholder="—" aria-label={t(`suppliers.rates.field.${f}`)} aria-invalid={invalid(r[f])} onChange={(e) => set(r.key, { [f]: e.target.value })}
                            className={cx(input, "text-right tabular-nums", invalid(r[f]) && "border-red-400 bg-red-50")} />
                          {was && <div className="mt-1 text-right text-[0.7rem] text-slate-500">{t("suppliers.rates.add.now", { value: fmtRate(was[f], was.currency) })}</div>}
                        </td>
                      ))}
                      <td className="whitespace-nowrap px-1 pt-2.5">
                        {next && (
                          <button type="button" aria-label={t("suppliers.rates.copyRow", { name: next.name })} title={t("suppliers.rates.copyRow", { name: next.name })}
                            className="rounded p-1 text-slate-400 hover:bg-brand/5 hover:text-brand-ink" onClick={() => copyRow(r)}><Copy className="h-4 w-4" /></button>
                        )}
                        {rows.length > 1 && <button type="button" aria-label={t("suppliers.rates.removeLine")} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" onClick={() => setRows(rows.filter((x) => x.key !== r.key))}><X className="h-4 w-4" /></button>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <button type="button" onClick={() => { setRows([...rows, blank(nextKey)]); setNextKey(nextKey + 1); }}
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm font-medium text-brand-ink hover:bg-brand/5">
            <Plus className="h-4 w-4" /> {t("suppliers.rates.add.another")}
          </button>
          {dup && <Alert>{t("errors.rate_line_duplicate")}</Alert>}
          {head.effective_from < today() && <Alert tone="info">{t("suppliers.rates.cardWarn.backdated")}</Alert>}
          {save.error && <Alert>{save.error.message}</Alert>}
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-4">
            <span className="mr-auto text-xs text-slate-500">{t("suppliers.rates.add.blankHint")}</span>
            <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
            <Button variant="secondary" disabled={!ready} busy={save.isPending && save.variables === false} onClick={() => save.mutate(false)}>{t("suppliers.rates.add.saveDraft")}</Button>
            <Button disabled={!ready} onClick={() => { save.reset(); setConfirming(true); }}>{t("suppliers.rates.add.savePublish")}</Button>
          </div>
        </div>
      </Modal>
      {confirming && (
        <RateLiveConfirm supplierId={supplierId} supplierName={supplierName} countries={filled.map((r) => r.country_iso2)} lines={liveLines}
          busy={save.isPending} error={save.error?.message} onConfirm={() => save.mutate(true)} onClose={() => setConfirming(false)}>
          <p className="text-sm text-slate-700">{t("suppliers.rates.live.from", { date: fmtDay(head.effective_from) })} {t("suppliers.rates.live.goesOffline")}</p>
          {head.effective_from < today() && <Alert tone="info">{t("suppliers.rates.cardWarn.backdated")}</Alert>}
        </RateLiveConfirm>
      )}
    </>
  );
}
