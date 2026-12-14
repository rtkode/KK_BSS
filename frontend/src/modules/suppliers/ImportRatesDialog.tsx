import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, UploadCloud } from "lucide-react";
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Modal, cx } from "@/ui";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { ChangeChip, ModeChoice, NoDataChip, RATE_FIELDS, RateCell, SupplierRef, fmtDay, rateKeys, supplierTemplateUrl, today, type ImportResult, type RateCardDetail } from "./rates";
import { SupplyTypePicker, firstSupply, mainSupply, type Supplier } from "./suppliers";

const FIELD_BY_LABEL: Record<string, string> = { "Data/MB": "data_per_mb", SMS: "sms", "Voice MO": "voice_mo", "Voice MT": "voice_mt" };
const REASON: Record<string, string> = { "not a number": "notNumber", "can't be below 0": "negative", "too large": "tooLarge" };

/** The server's row messages (English) in the reader's language. */
export function useRowMessage() {
  const t = useT();
  return (m: string) => {
    let x: RegExpMatchArray | null;
    if ((x = m.match(/^Unknown country: (.+?)\.(?: Did you mean (.+)\?)?$/)))
      return t("suppliers.rates.rowErr.unknownCountry", { value: x[1]! }) + (x[2] ? ` ${t("suppliers.rates.rowErr.didYouMean", { name: x[2] })}` : "");
    if ((x = m.match(/^(Data\/MB|SMS|Voice MO|Voice MT): (not a number|can't be below 0|too large)\.$/)))
      return `${t(`suppliers.rates.field.${FIELD_BY_LABEL[x[1]!]}`)}: ${t(`suppliers.rates.rowErr.${REASON[x[2]!]}`)}`;
    if ((x = m.match(/^MCCMNC (\S+) should be 5 or 6 digits\.$/))) return t("suppliers.rates.rowErr.mccmnc", { value: x[1]! });
    if ((x = m.match(/^Same country and network as row (\d+)\.$/))) return t("suppliers.rates.rowErr.duplicate", { row: x[1]! });
    if (m.startsWith("No effective date")) return t("suppliers.rates.rowErr.noDate");
    if (m.startsWith("Effective date")) return t("suppliers.rates.rowErr.badDate");
    if (m === "No rates on this row.") return t("suppliers.rates.rowErr.noRates");
    if (m === "No country.") return t("suppliers.rates.rowErr.noCountry");
    if (m === "No Supplier Country ID.") return t("suppliers.rates.rowErr.noRef");
    if ((x = m.match(/^Supplier Country ID (.+) differs from row (\d+) \((.+)\)\.$/))) return t("suppliers.rates.rowErr.refDiffers", { value: x[1]!, row: x[2]!, other: x[3]! });
    if ((x = m.match(/^Dated (\S+), but this version starts on (\S+)\.$/))) return t("suppliers.rates.rowErr.otherDate", { date: fmtDay(x[1]!), start: fmtDay(x[2]!) });
    return m;
  };
}

/** Upload a CSV / Excel rate file: check it, see what it changes, then save it as a draft.
 *  With `draft`, the file goes into that draft version instead (replacing or updating its lines). */
export function ImportRatesDialog({ supplier, draft, supplyType, onClose }: { supplier: Supplier; draft?: RateCardDetail; supplyType?: string; onClose: () => void }) {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const countries = useCountries();
  const names = useGeoNames();
  const rowMessage = useRowMessage();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);
  const [form, setForm] = useState({
    mode: (draft?.mode ?? "full") as "full" | "partial", effective_from: draft?.effective_from ?? today(),
    currency: draft?.currency ?? (supplier.currency || "USD"), name: "", notes: "",
    how: (draft?.mode === "partial" ? "update" : "replace") as "replace" | "update",
  });
  const [result, setResult] = useState<ImportResult | null>(null);
  // A new version from a file is for one of the supplier's types: the one the page shows, which
  // can be changed here when the supplier has several.
  const [supply, setSupply] = useState(supplyType || firstSupply(supplier.supply_types) || mainSupply(supplier.supply_types));
  const [skip, setSkip] = useState(false);
  // What to take from the file: the rate columns (a data-only supplier starts with data alone),
  // whether rates that aren't numbers are left empty, and the file rows left out.
  const offered = defaultFields(supplier);
  const [pickOpts, setPickOpts] = useState<Pick>({ fields: offered, blankBad: false, exclude: [], columns: {} });
  const [done, setDone] = useState<ImportResult | null>(null);

  const send = useMutation({
    mutationFn: ({ apply, opts }: { apply: boolean; opts: Pick }) => {
      const body = new FormData();
      body.append("file", file!);
      body.append("apply", String(apply));
      if (apply && skip) body.append("skip_errors", "true");
      body.append("fields", opts.fields.join(","));
      if (opts.blankBad) body.append("blank_bad", "true");
      if (opts.exclude.length) body.append("exclude", opts.exclude.join(","));
      const cols = Object.entries(opts.columns).map(([f, i]) => `${f}=${i}`).join(",");
      if (cols) body.append("columns", cols);
      if (draft) {
        body.append("how", form.how);
        return call(api.POST("/api/v1/suppliers/{supplier_id}/rate-cards/{card_id}/import", {
          params: { path: { supplier_id: supplier.id, card_id: draft.id } }, body: body as never, bodySerializer: (b) => b as unknown as FormData,
        }));
      }
      body.append("mode", form.mode);
      if (supply) body.append("supply_type", supply);
      if (form.effective_from) body.append("effective_from", form.effective_from);
      if (form.currency) body.append("currency", form.currency);
      if (form.name.trim()) body.append("name", form.name.trim());
      if (form.notes.trim()) body.append("notes", form.notes.trim());
      return call(api.POST("/api/v1/suppliers/{supplier_id}/rate-cards/import", {
        params: { path: { supplier_id: supplier.id } }, body: body as never, bodySerializer: (b) => b as unknown as FormData,
      }));
    },
    onSuccess: (r) => {
      setResult(r);
      if (r.applied) {
        void qc.invalidateQueries({ queryKey: rateKeys.all });
        setDone(r);
      }
    },
  });
  const pick = (f: File | null | undefined) => { if (f) { setFile(f); setResult(null); setSkip(false); setPickOpts({ ...pickOpts, exclude: [], columns: {} }); send.reset(); } };
  // A changed choice is checked again at once when the file was already checked.
  const choose = (next: Partial<Pick>) => {
    const opts = { ...pickOpts, ...next };
    setPickOpts(opts);
    if (file && result) send.mutate({ apply: false, opts });
  };
  const check = () => send.mutate({ apply: false, opts: pickOpts });
  const save = () => send.mutate({ apply: true, opts: pickOpts });
  const toggleRow = (row: number) => choose({ exclude: pickOpts.exclude.includes(row) ? pickOpts.exclude.filter((x) => x !== row) : [...pickOpts.exclude, row] });
  const rowsShown = (result?.preview ?? []).filter((l) => l.row != null);
  const change = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => { setForm({ ...form, [k]: v }); setResult(null); setSkip(false); };
  const nameOf = (iso2: string) => { const c = countries.data?.find((x) => x.iso2 === iso2); return c ? names.country(c) : iso2; };
  const r = result;
  const ok = r && r.errors.length === 0 && r.versions.length > 0;
  // Rows with errors can be skipped when something else in the file can still be imported.
  const canSkip = !!r && r.errors.length > 0 && r.versions.length > 0;
  // Fields two columns could be (e.g. "Cost Rate/MB" and "Selling Rate/MB"): the person picks one.
  const ambiguous = [...new Set((r?.columns ?? []).filter((c) => c.field?.startsWith("?")).map((c) => c.field!.slice(1)))].filter((f) => f !== "supplier_ref");
  const unchosen = ambiguous.filter((f) => pickOpts.columns[f] === undefined);
  const ready = (ok || (canSkip && skip)) && unchosen.length === 0;
  const keptRows = new Set((r?.warnings ?? []).filter((w) => w.messages.includes("skipped_kept")).map((w) => w.row));
  const warnRows = (r?.warnings ?? []).map((w) => ({ ...w, messages: w.messages.filter((m) => m !== "skipped_kept") })).filter((w) => w.messages.length > 0);

  return (
    <Modal title={draft ? t("suppliers.rates.importIntoTitle", { version: draft.version }) : t("suppliers.rates.importTitle", { name: supplier.name })} onClose={onClose} wide="xl">
      {done ? <ImportSummary result={done} preview={r?.preview ?? []} rowMessage={rowMessage} nameOf={nameOf} draftVersion={draft?.version}
        onClose={onClose} onOpen={!draft && done.created.length > 0 ? () => { nav(`/suppliers/${supplier.id}/rates/${done.created[0]!.id}`); onClose(); } : undefined} /> : (<>
      <div className="grid gap-6 lg:grid-cols-[22rem_1fr]">
        <div className="space-y-4">
          <div
            onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); pick(e.dataTransfer.files[0]); }}
            onClick={() => input.current?.click()}
            className={cx("flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 py-6 text-center text-sm transition",
              over ? "border-brand bg-brand/5" : file ? "border-emerald-300 bg-emerald-50/40" : "border-slate-300 hover:border-slate-400")}>
            {file ? <FileSpreadsheet className="h-8 w-8 text-emerald-600" /> : <UploadCloud className="h-8 w-8 text-slate-400" />}
            <span className="font-medium text-slate-800">{file ? file.name : t("suppliers.rates.dropFile")}</span>
            <span className="text-xs text-slate-500">{file ? t("suppliers.rates.fileSize", { kb: Math.max(1, Math.round(file.size / 1024)) }) : t("suppliers.rates.fileTypes")}</span>
            <input ref={input} type="file" accept=".csv,.txt,.tsv,.xlsx,.xlsm" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
          </div>
          <div className="flex gap-3 rounded-xl bg-slate-50 px-4 py-3 ring-1 ring-slate-200">
            <FileSpreadsheet className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
            <div className="min-w-0 flex-1 text-sm">
              <div className="font-medium text-slate-800">{t("suppliers.rates.templateTitle")}</div>
              <div className="mt-0.5 text-xs leading-snug text-slate-500">{t("suppliers.rates.templateHint")}</div>
            <div className="mt-2.5 flex flex-wrap gap-2">
              {(["xlsx", "csv"] as const).map((f) => (
                <a key={f} href={supplierTemplateUrl(supplier.id)(f)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-medium text-slate-800 ring-1 ring-slate-200 hover:bg-slate-50 hover:ring-slate-300">
                  <Download className="h-3.5 w-3.5" /> {t(f === "xlsx" ? "suppliers.rates.excel" : "suppliers.rates.csv")}
                </a>
              ))}
            </div>
            </div>
          </div>
          {draft ? (
            <>
              <div className="rounded-xl border border-slate-200 p-3 text-sm">
                <div className="font-medium text-slate-900">{t("suppliers.rates.version")} {draft.version}{draft.name ? ` · ${draft.name}` : ""}</div>
                <div className="text-xs text-slate-500">{t(`suppliers.rates.mode.${draft.mode}`)} · {t("suppliers.rates.versionOn", { date: fmtDay(draft.effective_from) })} · {draft.currency}</div>
                <p className="mt-1.5 text-xs text-slate-500">{t("suppliers.rates.intoHint")}</p>
              </div>
              <fieldset>
                <legend className="mb-1.5 text-sm font-medium text-slate-700">{t("suppliers.rates.intoHow")}</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(["replace", "update"] as const).map((h) => (
                    <label key={h} className={cx("cursor-pointer rounded-xl border p-3 text-sm transition", form.how === h ? "border-brand bg-brand/5 ring-1 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
                      <input type="radio" name="how" className="sr-only" checked={form.how === h} onChange={() => change("how", h)} />
                      <span className="block font-medium text-slate-900">{t(`suppliers.rates.into.${h}`)}</span>
                      <span className="mt-0.5 block text-xs text-slate-500">{h === "replace" ? t("suppliers.rates.intoReplaceHint", { count: draft.items.length }) : t("suppliers.rates.intoUpdateHint")}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </>
          ) : (<>
          <SupplyTypePicker types={supplier.supply_types} value={supply} onChange={(v) => { setSupply(v); setResult(null); send.reset(); }} />
          <ModeChoice value={form.mode} onChange={(m) => change("mode", m)} />
          <div className="grid grid-cols-2 gap-3">
            <label className="text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.effective")}</span>
              <input type="date" value={form.effective_from} onChange={(e) => change("effective_from", e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></label>
            <label className="text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.currency")}</span>
              <input value={form.currency} maxLength={3} onChange={(e) => change("currency", e.target.value.toUpperCase())} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm uppercase" /></label>
          </div>
          <p className="-mt-2 text-xs text-slate-500">{t("suppliers.rates.effectiveHint")}</p>
          <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.name")}</span>
            <input value={form.name} maxLength={120} placeholder={t("suppliers.rates.namePlaceholder")} onChange={(e) => change("name", e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></label>
          <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.notes")}</span>
            <textarea value={form.notes} rows={2} maxLength={2000} onChange={(e) => change("notes", e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></label>
          </>)}
          <fieldset>
            <legend className="mb-1.5 text-sm font-medium text-slate-700">{t("suppliers.rates.pickFields")}</legend>
            <div className="flex flex-wrap gap-2">
              {RATE_FIELDS.map((f) => {
                const on = pickOpts.fields.includes(f);
                return (
                  <label key={f} className={cx("inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition", on ? "border-brand bg-brand/5" : "border-slate-200 text-slate-500 hover:border-slate-300")}>
                    <input type="checkbox" checked={on} className="size-4 accent-[var(--brand-primary)]"
                      onChange={() => choose({ fields: on ? pickOpts.fields.filter((x) => x !== f) : RATE_FIELDS.filter((x) => x === f || pickOpts.fields.includes(x)) })} />
                    {t(`suppliers.rates.field.${f}`)}
                  </label>
                );
              })}
            </div>
            <p className="mt-1.5 text-xs text-slate-500">
              {offered.length < RATE_FIELDS.length ? t("suppliers.rates.pickFieldsOffered", { name: supplier.name }) + " " : ""}{t("suppliers.rates.pickFieldsHint")}
            </p>
          </fieldset>
        </div>

        <div className="min-w-0">
          {!r && !send.isPending && (
            <div className="flex h-full min-h-[16rem] flex-col items-center justify-center rounded-2xl bg-slate-50 p-6 text-center text-sm text-slate-500">
              <FileSpreadsheet className="mb-2 h-8 w-8 text-slate-300" />
              <p className="max-w-sm">{t("suppliers.rates.previewIntro")}</p>
            </div>
          )}
          {send.error && <Alert>{send.error.message}</Alert>}
          {r && (
            <div className="space-y-4">
              <RefColumnPicker columns={r.columns ?? []} chosen={pickOpts.columns.supplier_ref} onPick={(i) => choose({ columns: { ...pickOpts.columns, supplier_ref: i } })} />
              {ambiguous.map((f) => (
                <div key={f} className={cx("rounded-xl border p-3 text-sm", pickOpts.columns[f] === undefined ? "border-amber-300 bg-amber-50" : "border-slate-200")}>
                  <p className="font-medium text-slate-900">{t("suppliers.rates.whichColumn", { field: t(`suppliers.rates.field.${f}`) })}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {(r.columns ?? []).filter((c) => c.field === f || c.field === `?${f}`).map((c) => {
                      const on = pickOpts.columns[f] === c.index;
                      return (
                        <label key={c.index} className={cx("inline-flex cursor-pointer items-center gap-2 rounded-lg border bg-white px-3 py-1.5 transition", on ? "border-brand ring-1 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
                          <input type="radio" name={`col-${f}`} checked={on} className="size-4 accent-[var(--brand-primary)]" onChange={() => choose({ columns: { ...pickOpts.columns, [f]: c.index } })} />
                          {c.header || t("suppliers.rates.columnN", { n: c.index + 1 })}
                        </label>
                      );
                    })}
                  </div>
                  {pickOpts.columns[f] === undefined && <p className="mt-1.5 text-xs text-amber-900">{t("suppliers.rates.whichColumnHint")}</p>}
                </div>
              ))}
              <div className={cx("flex items-start gap-3 rounded-xl border p-3 text-sm", ok ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-red-200 bg-red-50 text-red-900")}>
                {ok ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />}
                <div>
                  <p className="font-medium">{ok ? (r.left_out ? t("suppliers.rates.checkOkLeftOut", { count: r.left_out, rows: r.rows - r.left_out }) : t("suppliers.rates.checkOk", { rows: r.rows })) : t(canSkip ? "suppliers.rates.checkBadSkip" : "suppliers.rates.checkBad", { count: r.errors.length, rows: r.rows })}</p>
                  {r.notes.map((n) => <p key={n} className="text-xs">{n.startsWith("currency_in_file:") ? t("suppliers.rates.currencyInFile", { found: n.split(":")[1]!, used: form.currency }) : t("suppliers.rates.noRows")}</p>)}
                </div>
              </div>
              {(r.bad_rates > 0 || pickOpts.blankBad) && (
                <label className={cx("flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm transition",
                  pickOpts.blankBad ? "border-brand bg-brand/5" : "border-slate-200 hover:border-slate-300")}>
                  <input type="checkbox" checked={pickOpts.blankBad} onChange={(e) => choose({ blankBad: e.target.checked })} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--brand-primary)]" />
                  <span>
                    <span className="block font-medium text-slate-900">{t("suppliers.rates.blankBad", { count: r.bad_rates })}</span>
                    <span className="mt-0.5 block text-xs leading-snug text-slate-600">{t("suppliers.rates.blankBadHint")}</span>
                  </span>
                </label>
              )}
              {canSkip && (
                <label className={cx("flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm transition",
                  skip ? "border-brand bg-brand/5" : "border-slate-200 hover:border-slate-300")}>
                  <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--brand-primary)]" />
                  <span>
                    <span className="block font-medium text-slate-900">{t("suppliers.rates.skipRows", { count: r.errors.length, rest: r.rows - r.errors.length })}</span>
                    <span className="mt-0.5 block text-xs leading-snug text-slate-600">{t(draft && form.how === "update" ? "suppliers.rates.skipUpdate" : form.mode === "full" ? (draft ? "suppliers.rates.skipFullDraft" : "suppliers.rates.skipFull") : "suppliers.rates.skipPartial")}</span>
                  </span>
                </label>
              )}
              {r.versions.length > 0 && (
                <div className="grid gap-2 sm:grid-cols-2">
                  {r.versions.map((v) => (
                    <div key={v.effective_from} className="rounded-xl border border-slate-200 p-3 text-sm">
                      <div className="font-medium text-slate-900">{t("suppliers.rates.versionOn", { date: fmtDay(v.effective_from) })}</div>
                      <div className="text-xs text-slate-500">{t(`suppliers.rates.mode.${v.mode}`)} · {t("suppliers.rates.linesCount", { count: v.lines })}</div>
                      <div className="mt-2 flex flex-wrap gap-1">
                        {(["new", "up", "down", "mixed", "removed", "same"] as const).filter((k) => v.changes[k]).map((k) => (
                          <span key={k} className="inline-flex items-center gap-1"><ChangeChip kind={k} /><span className="text-xs tabular-nums text-slate-700">{v.changes[k]}</span></span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {r.errors.length > 0 && (
                <IssueTable title={t("suppliers.rates.errors")} tone="red" rows={r.errors.map((e) => ({ ...e, messages: [...e.messages.map(rowMessage), ...(keptRows.has(e.row) ? [t("suppliers.rates.skipKept")] : [])] }))} />
              )}
              {warnRows.length > 0 && (
                <IssueTable title={t("suppliers.rates.warnings")} tone="amber" rows={warnRows.map((w) => ({ ...w, messages: w.messages.map((m) => t(`suppliers.rates.warn.${m}`)) }))} />
              )}
              {r.preview.length > 0 && (
                <div>
                  <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h3 className="text-sm font-semibold text-slate-900">{t("suppliers.rates.whatChanges")}</h3>
                    {rowsShown.length > 0 && <span className="text-xs text-slate-500">{t("suppliers.rates.pickRowsHint")}</span>}
                    {pickOpts.exclude.length > 0 && (
                      <button type="button" className="ml-auto text-xs font-medium text-brand-ink hover:underline" onClick={() => choose({ exclude: [] })}>
                        {t("suppliers.rates.includeAll", { count: pickOpts.exclude.length })}
                      </button>
                    )}
                  </div>
                  <div className="max-h-80 overflow-auto rounded-xl border border-slate-200">
                    <table className="w-full text-left text-sm">
                      <thead className="sticky top-0 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                        <tr><th className="w-8 px-2 py-2">
                          {rowsShown.length > 0 && <input type="checkbox" aria-label={t("suppliers.rates.pickAll")} className="size-4 accent-[var(--brand-primary)]"
                            checked={pickOpts.exclude.length === 0}
                            onChange={(e) => choose({ exclude: e.target.checked ? [] : rowsShown.map((l) => l.row!) })} />}
                        </th><th className="px-2 py-2">{t("suppliers.rates.country")}</th><th className="px-2 py-2" />{RATE_FIELDS.map((f) => <th key={f} className="px-2 py-2 text-right">{t(`suppliers.rates.field.${f}`)}</th>)}</tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {r.preview.slice(0, 1000).map((l, i) => (
                          <tr key={i} className={cx((l.change === "removed" || l.left_out) && "bg-slate-50/70 text-slate-500")}>
                            <td className="px-2 py-1.5">
                              {l.row != null && <input type="checkbox" aria-label={nameOf(l.country_iso2)} className="size-4 accent-[var(--brand-primary)]" checked={!l.left_out} disabled={send.isPending} onChange={() => toggleRow(l.row!)} />}
                            </td>
                            <td className="px-2 py-1.5"><span className="inline-flex items-center gap-1.5"><Flag iso2={l.country_iso2} className="h-2.5 w-3.5" />{nameOf(l.country_iso2)}</span>
                              {(l.network || l.mccmnc) && <span className="block pl-5 text-xs text-slate-500">{l.network} {l.mccmnc}</span>}
                              {(l.supplier_ref || (l.change !== "removed" && l.data_per_mb == null)) && <span className="flex flex-wrap items-center gap-1.5 pl-5"><SupplierRef value={l.supplier_ref} />{l.change !== "removed" && l.data_per_mb == null && <NoDataChip />}</span>}</td>
                            <td className="px-2 py-1.5">{l.left_out
                              ? <span className="whitespace-nowrap text-xs text-slate-500">{t(form.mode === "full" && !(draft && form.how === "update") ? "suppliers.rates.leftOutKeeps" : "suppliers.rates.leftOut")}</span>
                              : <ChangeChip kind={l.change} />}</td>
                            {RATE_FIELDS.map((f) => (
                              <td key={f} className="px-2 py-1.5">
                                {l.change === "removed"
                                  ? <RateCell value={l.before?.[f]} currency={form.currency} />
                                  : <RateCell value={l[f]} before={l.before?.[f]} pct={l.pct?.[f]} currency={form.currency} changed={l.change !== "new"} />}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-4">
        <span className="mr-auto text-xs text-slate-500">{t("suppliers.rates.draftNote")}</span>
        <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
        {canSkip && <Button variant="secondary" disabled={send.isPending} onClick={() => check()}>{t("suppliers.rates.checkFile")}</Button>}
        {ok || canSkip
          ? <Button disabled={!ready} busy={send.isPending} onClick={() => save()}>{draft ? t(ok ? "suppliers.rates.importInto" : "suppliers.rates.importRestInto") : t(ok ? "suppliers.rates.importDraft" : "suppliers.rates.importRest", { count: r!.versions.length })}</Button>
          : <Button disabled={!file} busy={send.isPending} onClick={() => check()}>{t("suppliers.rates.checkFile")}</Button>}
      </div>
      </>)}
    </Modal>
  );
}

export function IssueTable({ title, tone, rows }: { title: string; tone: "red" | "amber"; rows: { row: number; country: string; messages: string[] }[] }) {
  const t = useT();
  return (
    <div>
      <h3 className={cx("mb-2 text-sm font-semibold", tone === "red" ? "text-red-800" : "text-amber-800")}>{title} ({rows.length})</h3>
      <div className="max-h-56 overflow-auto rounded-xl border border-slate-200">
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr><th className="w-16 px-2 py-1.5">{t("suppliers.rates.row")}</th><th className="px-2 py-1.5">{t("suppliers.rates.country")}</th><th className="px-2 py-1.5">{t("suppliers.rates.problem")}</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.slice(0, 300).map((e) => (
              <tr key={e.row}><td className="px-2 py-1.5 tabular-nums text-slate-500">{e.row}</td><td className="px-2 py-1.5 text-slate-800">{e.country || "—"}</td>
                <td className={cx("px-2 py-1.5", tone === "red" ? "text-red-800" : "text-amber-800")}>{e.messages.join(" ")}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Which column holds the Supplier Country ID: the one its heading names, or any column the person
 * picks (a supplier's sheet may call it "id" or anything else). Required for every country. */
export function RefColumnPicker({ columns, chosen, onPick }: {
  columns: NonNullable<ImportResult["columns"]>; chosen: number | undefined; onPick: (index: number) => void;
}) {
  const t = useT();
  const current = chosen ?? columns.find((c) => c.field === "supplier_ref")?.index;
  const options = columns.filter((c) => !c.field || c.field === "supplier_ref" || c.field.startsWith("?"));
  const missing = current === undefined;
  return (
    <div className={cx("rounded-xl border p-3 text-sm", missing ? "border-amber-300 bg-amber-50" : "border-slate-200")}>
      <p className="font-medium text-slate-900">{t("suppliers.rates.refColumn")}</p>
      <p className="mt-0.5 text-xs text-slate-600">{t("suppliers.rates.refColumnHint")}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {options.map((c) => {
          const on = current === c.index;
          return (
            <label key={c.index} className={cx("inline-flex cursor-pointer items-center gap-2 rounded-lg border bg-white px-3 py-1.5 transition", on ? "border-brand ring-1 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
              <input type="radio" name="col-supplier_ref" checked={on} className="size-4 accent-[var(--brand-primary)]" onChange={() => onPick(c.index)} />
              {c.header || t("suppliers.rates.columnN", { n: c.index + 1 })}
            </label>
          );
        })}
      </div>
      {missing && <p className="mt-1.5 text-xs text-amber-900">{t("suppliers.rates.refColumnNone")}</p>}
    </div>
  );
}

export type Pick = { fields: string[]; blankBad: boolean; exclude: number[]; columns: Record<string, number> };

/** After an import: what went in, and every row that didn't (skipped, left out, or empty). */
function ImportSummary({ result, preview, rowMessage, nameOf, draftVersion, onClose, onOpen }: {
  result: ImportResult; preview: ImportResult["preview"]; rowMessage: (m: string) => string; nameOf: (iso2: string) => string;
  draftVersion?: number; onClose: () => void; onOpen?: () => void;
}) {
  const t = useT();
  const leftOut = preview.filter((l) => l.left_out && l.row != null).map((l) => ({ row: l.row!, country: nameOf(l.country_iso2), messages: [t("suppliers.rates.notChosen")] }));
  const blank = result.warnings.filter((w) => w.messages.includes("skipped_blank")).map((w) => ({ ...w, messages: [t("suppliers.rates.warn.skipped_blank")] }));
  const skipped = result.errors.map((e) => ({ ...e, messages: e.messages.map(rowMessage) }));
  const lines = result.created.reduce((n, c) => n + c.lines, 0);
  const all = [...skipped, ...leftOut, ...blank].sort((a, b) => a.row - b.row);
  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
        <div>
          <p className="font-medium">{draftVersion != null ? t("suppliers.rates.doneInto", { count: lines, version: draftVersion }) : (result.created.length > 1 ? t("suppliers.rates.doneNewMany", { count: lines, versions: result.created.length }) : t("suppliers.rates.doneNew", { count: lines }))}</p>
          <p className="text-xs">{all.length ? t("suppliers.rates.doneSkipped", { count: all.length }) : t("suppliers.rates.doneAll")}</p>
        </div>
      </div>
      {all.length > 0 && <IssueTable title={t("suppliers.rates.notImported")} tone="amber" rows={all} />}
      <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
        <Button variant="secondary" onClick={onClose}>{t("common.close")}</Button>
        {onOpen && <Button onClick={onOpen}>{t("suppliers.rates.openDraft")}</Button>}
      </div>
    </div>
  );
}

/** The rate columns to import by default: the services the supplier offers (all if not set). */
export function defaultFields(s: Supplier): string[] {
  const services = s.services ?? [];
  const dataOnly = (s.plan_types?.length === 1 && s.plan_types[0] === "data") || (services.length > 0 && services.every((x) => x === "data"));
  if (dataOnly) return ["data_per_mb"];
  if (!services.length) return [...RATE_FIELDS];
  return RATE_FIELDS.filter((f) => services.includes(f === "data_per_mb" ? "data" : f === "sms" ? "sms" : "voice"));
}
