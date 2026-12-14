import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, ShieldAlert, ArrowRight, Check as CheckIcon, CheckCircle2, Download, FileSpreadsheet, UploadCloud } from "lucide-react";
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Check, Field, Modal, cx } from "@/ui";
import { Flag, useCountries, useGeoNames } from "@/modules/geo/geo";
import { ImportSummary, IssueTable, RefColumnPicker, defaultFields, useRowMessage, type Pick } from "./ImportRatesDialog";
import { ChangeChip, ModeChoice, NoDataChip, RATE_FIELDS, RateCell, SupplierRef, fmtDay, rateKeys, supplierTemplateUrl, today, useRateCards, type ImportResult, type RateCardDetail } from "./rates";
import { SupplyTypePicker, firstSupply, mainSupply, type Supplier } from "./suppliers";

/** A rate sheet checked during supplier setup, saved as the supplier's rate card when the
 *  countries step is saved. */
export type PendingImport = {
  file: File;
  opts: Pick;
  skip: boolean;
  card: { effective_from: string; currency: string; name: string };
  result: ImportResult;
};

export type SheetCountry = { iso2: string; data: boolean; voice: boolean; sms: boolean; networks: { name: string; mccmnc: string | null }[] };

const STEPS = ["file", "columns", "rows", "review"] as const;
type Step = (typeof STEPS)[number];

/** The file rows that go in: read from the file, chosen, and not ending a rate. */
export const importedLines = (r: ImportResult) => r.preview.filter((l) => l.row != null && !l.left_out && l.change !== "removed");

/** The countries a checked sheet brings, with the services it prices in each. */
export function sheetCountries(r: ImportResult): SheetCountry[] {
  const by = new Map<string, SheetCountry>();
  for (const l of importedLines(r)) {
    const c = by.get(l.country_iso2) ?? { iso2: l.country_iso2, data: false, voice: false, sms: false, networks: [] };
    c.data ||= l.data_per_mb != null;
    c.voice ||= l.voice_mo != null || l.voice_mt != null;
    c.sms ||= l.sms != null;
    if (l.network && !c.networks.some((n) => n.name.toLowerCase() === l.network!.toLowerCase())) c.networks.push({ name: l.network, mccmnc: l.mccmnc ?? null });
    by.set(l.country_iso2, c);
  }
  return [...by.values()];
}

/** The form for checking (apply=false) or saving (apply=true) a sheet as the supplier's rate card. */
export function sheetForm(p: Pick, skip: boolean, card: PendingImport["card"], file: File, apply: boolean, extraExclude: number[] = [],
  o: { mode?: "full" | "partial"; anyCountry?: boolean; notes?: string; draft?: boolean } = {}) {
  const body = new FormData();
  body.append("file", file);
  body.append("apply", String(apply));
  if (!o.draft) body.append("mode", o.mode ?? "full");
  if (apply && skip) body.append("skip_errors", "true");
  if (!apply && (o.anyCountry ?? true)) body.append("any_country", "true");
  body.append("fields", p.fields.join(","));
  if (p.blankBad) body.append("blank_bad", "true");
  const exclude = [...new Set([...p.exclude, ...extraExclude])];
  if (exclude.length) body.append("exclude", exclude.join(","));
  const cols = Object.entries(p.columns).map(([f, i]) => `${f}=${i}`).join(",");
  if (cols) body.append("columns", cols);
  if (o.draft) return body;
  if (card.effective_from) body.append("effective_from", card.effective_from);
  if (card.currency) body.append("currency", card.currency);
  if (card.name.trim()) body.append("name", card.name.trim());
  if (o.notes?.trim()) body.append("notes", o.notes.trim());
  return body;
}

export function postSheet(supplierId: string, body: FormData, supplyType?: string) {
  if (supplyType) body.append("supply_type", supplyType);
  return call(api.POST("/api/v1/suppliers/{supplier_id}/rate-cards/import", {
    params: { path: { supplier_id: supplierId } }, body: body as never, bodySerializer: (b) => b as unknown as FormData,
  }));
}

/**
 * The one rate sheet import, one step at a time (the file, which column is which, which rows go
 * in, then a review), used from three places:
 *  - supplier setup (step 4, countries; `onDone`): the countries in the sheet are selected and the
 *    rate card is saved when the countries step is saved;
 *  - a supplier's rate card page (`card`): saved at once as a new draft version;
 *  - a draft version (`draft`): the file goes into that draft, replacing or updating its lines.
 */
export function RateSheetImport({ supplier, draft, supplyType, onClose }: { supplier: Supplier; draft?: RateCardDetail; supplyType?: string; onClose: () => void }) {
  return <SetupRateImport supplier={supplier} use={draft ? "draft" : "card"} draft={draft} supplyType={supplyType} onClose={onClose} />;
}

/**
 * Import a rate sheet while setting up a supplier (step 4, countries), one step at a time:
 * the file, which column is which, which rows go in, then a review. The countries in the sheet
 * are selected; the rate card itself is saved when the countries step is saved.
 */
export function SetupRateImport({ supplier, initial, selected = [], onClose, onDone, use = "setup", draft, supplyType }: {
  supplier: Supplier; initial?: PendingImport | null; selected?: string[]; onClose: () => void; onDone?: (p: PendingImport) => void;
  use?: "setup" | "card" | "draft"; draft?: RateCardDetail; supplyType?: string;
}) {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const setup = use === "setup";
  const countries = useCountries();
  const names = useGeoNames();
  const rowMessage = useRowMessage();
  const input = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>(initial ? "review" : "file");
  const [file, setFile] = useState<File | null>(initial?.file ?? null);
  const [over, setOver] = useState(false);
  const [opts, setOpts] = useState<Pick>(initial?.opts ?? { fields: defaultFields(supplier), blankBad: false, exclude: [], columns: {} });
  const [skip, setSkip] = useState(initial?.skip ?? false);
  const [card, setCard] = useState(initial?.card ?? { effective_from: draft?.effective_from ?? today(), currency: draft?.currency ?? (supplier.currency || "USD"), name: "" });
  // Rate card page only: the version's type, list kind and notes; for a draft, how the file goes in.
  const [supply, setSupply] = useState(supplyType || firstSupply(supplier.supply_types) || mainSupply(supplier.supply_types));
  const [mode, setMode] = useState<"full" | "partial">(draft?.mode === "partial" ? "partial" : "full");
  const [how, setHow] = useState<"replace" | "update">(draft?.mode === "partial" ? "update" : "replace");
  const [notes, setNotes] = useState("");
  const [done, setDone] = useState<ImportResult | null>(null);
  const [result, setResult] = useState<ImportResult | null>(initial?.result ?? null);
  // A supplier that already has rates: the sheet replaces them, so it needs a firm yes
  // (the supplier's name typed in and an "I'm authorised" tick), asked again each time.
  const cards = useRateCards(supplier.id);
  const existing = (cards.data ?? []).filter((c) => c.state !== "withdrawn");
  const inUse = existing.find((c) => c.state === "current") ?? existing[0];
  const [typed, setTyped] = useState("");
  const [agree, setAgree] = useState(false);
  const confirmed = !setup || !existing.length || (agree && typed.trim().toLocaleLowerCase() === supplier.name.trim().toLocaleLowerCase());
  const [furthest, setFurthest] = useState(initial ? STEPS.length - 1 : 0);
  const goTo = (s: Step) => { setStep(s); setFurthest((f) => Math.max(f, STEPS.indexOf(s))); };

  // Check (apply=false) or, from the rate card page, save (apply=true) the sheet.
  const send = (p: Pick, c: typeof card, apply: boolean) => {
    if (setup) return postSheet(supplier.id, sheetForm(p, false, c, file!, false), mainSupply(supplier.supply_types));
    const body = sheetForm(p, apply && skip, c, file!, apply, [], { mode, anyCountry: false, notes, draft: !!draft });
    if (draft) {
      body.append("how", how);
      return call(api.POST("/api/v1/suppliers/{supplier_id}/rate-cards/{card_id}/import", {
        params: { path: { supplier_id: supplier.id, card_id: draft.id } }, body: body as never, bodySerializer: (b) => b as unknown as FormData,
      }));
    }
    return postSheet(supplier.id, body, supply);
  };
  const check = useMutation({
    mutationFn: ({ p, c, apply = false }: { p: Pick; c: typeof card; next?: Step; apply?: boolean }) => send(p, c, apply),
    onSuccess: (r, v) => {
      setResult(r);
      if (v.next) goTo(v.next);
      if (r.applied) { void qc.invalidateQueries({ queryKey: rateKeys.all }); setDone(r); }
    },
  });
  const recheck = (next: Partial<Pick>, c = card) => {
    const p = { ...opts, ...next };
    setOpts(p);
    if (file && result) check.mutate({ p, c });
  };
  const pick = (f: File | null | undefined) => {
    if (!f) return;
    setFile(f); setResult(null); setSkip(false); setFurthest(0); setOpts({ ...opts, exclude: [], columns: {} }); check.reset();
  };
  const nameOf = (iso2: string) => { const c = countries.data?.find((x) => x.iso2 === iso2); return c ? names.country(c) : iso2; };

  const r = result;
  const ok = !!r && r.errors.length === 0 && r.versions.length > 0;
  const canSkip = !!r && r.errors.length > 0 && r.versions.length > 0;
  const ambiguous = [...new Set((r?.columns ?? []).filter((c) => c.field?.startsWith("?")).map((c) => c.field!.slice(1)))].filter((f) => f !== "supplier_ref");
  const unchosen = ambiguous.filter((f) => opts.columns[f] === undefined);
  const rowsShown = (r?.preview ?? []).filter((l) => l.row != null);
  const found = r ? sheetCountries(r) : [];
  const removed = (r?.preview ?? []).filter((l) => l.row == null && l.change === "removed");
  // Countries selected now that the sheet doesn't have: the import takes them off the list.
  const dropped = !setup ? [] : selected.filter((x) => !found.some((c) => c.iso2 === x));
  const toggleRow = (row: number) => recheck({ exclude: opts.exclude.includes(row) ? opts.exclude.filter((x) => x !== row) : [...opts.exclude, row] });

  const index = STEPS.indexOf(step);
  const canNext: Record<Step, boolean> = {
    file: !!file && opts.fields.length > 0,
    columns: !!r && unchosen.length === 0,
    rows: (ok || (canSkip && skip)) && (found.length > 0 || !setup),
    review: (ok || (canSkip && skip)) && unchosen.length === 0 && (found.length > 0 || !setup) && (!!card.effective_from || !!draft) && confirmed && !cards.isPending,
  };
  const next = () => {
    if (step === "file") check.mutate({ p: opts, c: card, next: "columns" });
    else if (step === "review" && setup) onDone?.({ file: file!, opts, skip, card, result: r! });
    else if (step === "review") check.mutate({ p: opts, c: card, apply: true });
    else goTo(STEPS[index + 1]!);
  };
  // A step reached once can be opened again from the step list.
  const reachable = (s: Step) => STEPS.indexOf(s) <= furthest;

  const notImported = r ? [
    ...r.errors.map((e) => ({ ...e, messages: e.messages.map(rowMessage) })),
    ...rowsShown.filter((l) => l.left_out).map((l) => ({ row: l.row!, country: nameOf(l.country_iso2), messages: [t("suppliers.rates.notChosen")] })),
    ...r.warnings.filter((w) => w.messages.includes("skipped_blank")).map((w) => ({ ...w, messages: [t("suppliers.rates.warn.skipped_blank")] })),
  ].sort((a, b) => a.row - b.row) : [];

  return (
    <Modal title={draft ? t("suppliers.rates.importIntoTitle", { version: draft.version }) : t("suppliers.sheet.title", { name: supplier.name })} onClose={onClose} wide="xl">
      {done ? <ImportSummary result={done} preview={done.preview} rowMessage={rowMessage} nameOf={nameOf} draftVersion={draft?.version}
        onClose={onClose} onOpen={!draft && done.created.length > 0 ? () => { nav(`/suppliers/${supplier.id}/rates/${done.created[0]!.id}`); onClose(); } : undefined} /> : (<>
      <ol className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label={t("suppliers.sheet.stepsLabel")}>
        {STEPS.map((s, i) => {
          const current = s === step;
          const done = i < index;
          return (
            <li key={s}>
              <button type="button" disabled={!reachable(s) || check.isPending} onClick={() => setStep(s)} aria-current={current ? "step" : undefined}
                className={cx("flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left text-sm transition",
                  current ? "border-brand bg-brand/5 ring-1 ring-brand/30" : done ? "border-slate-200 hover:border-slate-300" : "border-slate-200 opacity-60")}>
                <span className={cx("flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                  current ? "btn-primary text-white" : done ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500")}>
                  {done ? <CheckIcon className="h-3.5 w-3.5" /> : i + 1}
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-medium text-slate-900">{t(`suppliers.sheet.step.${s}`)}</span>
                  <span className="hidden truncate text-xs text-slate-500 md:block">{t(`suppliers.sheet.stepHint.${s}`)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      {check.error && <div className="mb-4"><Alert>{check.error.message}</Alert></div>}

      {step === "file" && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="space-y-4">
            <div
              onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
              onDrop={(e) => { e.preventDefault(); setOver(false); pick(e.dataTransfer.files[0]); }}
              onClick={() => input.current?.click()}
              className={cx("flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 py-10 text-center text-sm transition",
                over ? "border-brand bg-brand/5" : file ? "border-emerald-300 bg-emerald-50/40" : "border-slate-300 hover:border-slate-400")}>
              {file ? <FileSpreadsheet className="h-9 w-9 text-emerald-600" /> : <UploadCloud className="h-9 w-9 text-slate-400" />}
              <span className="font-medium text-slate-800">{file ? file.name : t("suppliers.rates.dropFile")}</span>
              <span className="text-xs text-slate-500">{file ? t("suppliers.rates.fileSize", { kb: Math.max(1, Math.round(file.size / 1024)) }) : t("suppliers.rates.fileTypes")}</span>
              <input ref={input} type="file" accept=".csv,.txt,.tsv,.xlsx,.xlsm" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
            </div>
            <fieldset>
              <legend className="mb-1.5 text-sm font-medium text-slate-700">{t("suppliers.rates.pickFields")}</legend>
              <div className="flex flex-wrap gap-2">
                {RATE_FIELDS.map((f) => {
                  const on = opts.fields.includes(f);
                  return (
                    <label key={f} className={cx("inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition", on ? "border-brand bg-brand/5" : "border-slate-200 text-slate-500 hover:border-slate-300")}>
                      <input type="checkbox" checked={on} className="size-4 accent-[var(--brand-primary)]"
                        onChange={() => { setFurthest(0); setOpts({ ...opts, fields: on ? opts.fields.filter((x) => x !== f) : RATE_FIELDS.filter((x) => x === f || opts.fields.includes(x)) }); }} />
                      {t(`suppliers.rates.field.${f}`)}
                    </label>
                  );
                })}
              </div>
              <p className="mt-1.5 text-xs text-slate-500">{t("suppliers.sheet.fieldsHint")}</p>
            </fieldset>
          </div>
          <div className="space-y-3">
            {use === "card" && (<>
              <SupplyTypePicker types={supplier.supply_types} value={supply} onChange={(v) => { setSupply(v); setFurthest(0); }} />
              <ModeChoice value={mode} onChange={(m) => { setMode(m); setFurthest(0); }} />
            </>)}
            {draft && (<>
              <div className="rounded-xl border border-slate-200 p-3 text-sm">
                <div className="font-medium text-slate-900">{t("suppliers.rates.version")} {draft.version}{draft.name ? ` · ${draft.name}` : ""}</div>
                <div className="text-xs text-slate-500">{t(`suppliers.rates.mode.${draft.mode}`)} · {t("suppliers.rates.versionOn", { date: fmtDay(draft.effective_from) })} · {draft.currency}</div>
                <p className="mt-1.5 text-xs text-slate-500">{t("suppliers.rates.intoHint")}</p>
              </div>
              <fieldset>
                <legend className="mb-1.5 text-sm font-medium text-slate-700">{t("suppliers.rates.intoHow")}</legend>
                <div className="grid gap-2">
                  {(["replace", "update"] as const).map((h) => (
                    <label key={h} className={cx("cursor-pointer rounded-xl border p-3 text-sm transition", how === h ? "border-brand bg-brand/5 ring-1 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
                      <input type="radio" name="how" className="sr-only" checked={how === h} onChange={() => { setHow(h); setFurthest(0); }} />
                      <span className="block font-medium text-slate-900">{t(`suppliers.rates.into.${h}`)}</span>
                      <span className="mt-0.5 block text-xs text-slate-500">{h === "replace" ? t("suppliers.rates.intoReplaceHint", { count: draft.items.length }) : t("suppliers.rates.intoUpdateHint")}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </>)}
            {setup && <div className="rounded-xl bg-brand/5 px-4 py-3 text-sm text-slate-700 ring-1 ring-brand/20">
              <p className="font-medium text-slate-900">{t("suppliers.sheet.whatHappens")}</p>
              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs leading-snug">
                <li>{t("suppliers.sheet.happens1")}</li>
                <li>{t("suppliers.sheet.happens2")}</li>
                <li>{t("suppliers.sheet.happens3")}</li>
              </ul>
            </div>}
            <div className="rounded-xl bg-slate-50 px-4 py-3 text-sm ring-1 ring-slate-200">
              <div className="font-medium text-slate-800">{t("suppliers.rates.templateTitle")}</div>
              <div className="mt-0.5 text-xs leading-snug text-slate-500">{t("suppliers.sheet.templateHint")}</div>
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
        </div>
      )}

      {step === "columns" && r && (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">{t("suppliers.sheet.columnsIntro", { file: file?.name ?? "" })}</p>
          <RefColumnPicker columns={r.columns ?? []} chosen={opts.columns.supplier_ref} onPick={(i) => recheck({ columns: { ...opts.columns, supplier_ref: i } })} />
          {ambiguous.map((f) => (
            <div key={f} className={cx("rounded-xl border p-3 text-sm", opts.columns[f] === undefined ? "border-amber-300 bg-amber-50" : "border-slate-200")}>
              <p className="font-medium text-slate-900">{t("suppliers.rates.whichColumn", { field: t(`suppliers.rates.field.${f}`) })}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {(r.columns ?? []).filter((c) => c.field === f || c.field === `?${f}`).map((c) => {
                  const on = opts.columns[f] === c.index;
                  return (
                    <label key={c.index} className={cx("inline-flex cursor-pointer items-center gap-2 rounded-lg border bg-white px-3 py-1.5 transition", on ? "border-brand ring-1 ring-brand/30" : "border-slate-200 hover:border-slate-300")}>
                      <input type="radio" name={`col-${f}`} checked={on} className="size-4 accent-[var(--brand-primary)]" onChange={() => recheck({ columns: { ...opts.columns, [f]: c.index } })} />
                      {c.header || t("suppliers.rates.columnN", { n: c.index + 1 })}
                    </label>
                  );
                })}
              </div>
              {opts.columns[f] === undefined && <p className="mt-1.5 text-xs text-amber-900">{t("suppliers.rates.whichColumnHint")}</p>}
            </div>
          ))}
          <div className="overflow-hidden rounded-xl border border-slate-200">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr><th className="w-12 px-3 py-2">#</th><th className="px-3 py-2">{t("suppliers.sheet.colHeader")}</th><th className="px-3 py-2">{t("suppliers.sheet.colReadAs")}</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(r.columns ?? []).map((c) => {
                  const field = c.field?.startsWith("?") ? null : c.field;
                  const unticked = !!field && (RATE_FIELDS as readonly string[]).includes(field) && !opts.fields.includes(field);
                  return (
                    <tr key={c.index} className={cx(!field && "text-slate-400")}>
                      <td className="px-3 py-1.5 tabular-nums">{c.index + 1}</td>
                      <td className="px-3 py-1.5 font-medium">{c.header || "—"}</td>
                      <td className="px-3 py-1.5">
                        {field
                          ? <span className={cx("inline-flex items-center gap-1.5", unticked ? "text-slate-400" : "text-emerald-800")}>
                              {!unticked && <CheckIcon className="h-3.5 w-3.5" />}
                              {t(`suppliers.sheet.col.${field}`)}{unticked && ` · ${t("suppliers.sheet.colUnticked")}`}
                            </span>
                          : <span className="text-xs">{t("suppliers.sheet.colUnused")}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {!(r.columns ?? []).some((c) => c.field === "country" || c.field === "code") && <Alert>{t("suppliers.sheet.noCountryColumn")}</Alert>}
          <p className="text-xs text-slate-500">{t("suppliers.sheet.emptyValues")}</p>
        </div>
      )}

      {step === "rows" && r && (
        <div className="space-y-4">
          <div className={cx("flex items-start gap-3 rounded-xl border p-3 text-sm", ok ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-red-200 bg-red-50 text-red-900")}>
            {ok ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />}
            <div>
              <p className="font-medium">{ok ? (r.left_out ? t("suppliers.rates.checkOkLeftOut", { count: r.left_out, rows: r.rows - r.left_out }) : t("suppliers.rates.checkOk", { rows: r.rows })) : t(canSkip ? "suppliers.rates.checkBadSkip" : "suppliers.rates.checkBad", { count: r.errors.length, rows: r.rows })}</p>
              {r.notes.map((n) => <p key={n} className="text-xs">{n.startsWith("currency_in_file:") ? t("suppliers.rates.currencyInFile", { found: n.split(":")[1]!, used: card.currency }) : t("suppliers.rates.noRows")}</p>)}
            </div>
          </div>
          {(r.bad_rates > 0 || opts.blankBad) && (
            <label className={cx("flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm transition", opts.blankBad ? "border-brand bg-brand/5" : "border-slate-200 hover:border-slate-300")}>
              <input type="checkbox" checked={opts.blankBad} onChange={(e) => recheck({ blankBad: e.target.checked })} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--brand-primary)]" />
              <span>
                <span className="block font-medium text-slate-900">{t("suppliers.rates.blankBad", { count: r.bad_rates })}</span>
                <span className="mt-0.5 block text-xs leading-snug text-slate-600">{t("suppliers.rates.blankBadHint")}</span>
              </span>
            </label>
          )}
          {canSkip && (
            <label className={cx("flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm transition", skip ? "border-brand bg-brand/5" : "border-slate-200 hover:border-slate-300")}>
              <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--brand-primary)]" />
              <span>
                <span className="block font-medium text-slate-900">{t("suppliers.rates.skipRows", { count: r.errors.length, rest: r.rows - r.errors.length })}</span>
                <span className="mt-0.5 block text-xs leading-snug text-slate-600">{t(setup ? "suppliers.sheet.skipHint" : draft && how === "update" ? "suppliers.rates.skipUpdate" : mode === "full" ? (draft ? "suppliers.rates.skipFullDraft" : "suppliers.rates.skipFull") : "suppliers.rates.skipPartial")}</span>
              </span>
            </label>
          )}
          {r.errors.length > 0 && <IssueTable title={t("suppliers.rates.errors")} tone="red" rows={r.errors.map((e) => ({ ...e, messages: e.messages.map(rowMessage) }))} />}
          {rowsShown.length > 0 && (
            <div>
              <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h3 className="text-sm font-semibold text-slate-900">{t("suppliers.sheet.rowsTitle", { count: rowsShown.length })}</h3>
                <span className="text-xs text-slate-500">{t("suppliers.rates.pickRowsHint")}</span>
                {opts.exclude.length > 0 && (
                  <button type="button" className="ml-auto text-xs font-medium text-brand-ink hover:underline" onClick={() => recheck({ exclude: [] })}>
                    {t("suppliers.rates.includeAll", { count: opts.exclude.length })}
                  </button>
                )}
              </div>
              <div className="max-h-80 overflow-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-sm">
                  <thead className="sticky top-0 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="w-8 px-2 py-2">
                        <input type="checkbox" aria-label={t("suppliers.rates.pickAll")} className="size-4 accent-[var(--brand-primary)]"
                          checked={opts.exclude.length === 0} onChange={(e) => recheck({ exclude: e.target.checked ? [] : rowsShown.map((l) => l.row!) })} />
                      </th>
                      <th className="w-12 px-2 py-2">{t("suppliers.rates.row")}</th>
                      <th className="px-2 py-2">{t("suppliers.rates.country")}</th>
                      {!setup && <th className="px-2 py-2" />}
                      {RATE_FIELDS.filter((f) => opts.fields.includes(f)).map((f) => <th key={f} className="px-2 py-2 text-right">{t(`suppliers.rates.field.${f}`)}</th>)}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rowsShown.slice(0, 1000).map((l) => (
                      <tr key={l.row} className={cx(l.left_out && "bg-slate-50/70 text-slate-400")}>
                        <td className="px-2 py-1.5"><input type="checkbox" aria-label={nameOf(l.country_iso2)} className="size-4 accent-[var(--brand-primary)]" checked={!l.left_out} disabled={check.isPending} onChange={() => toggleRow(l.row!)} /></td>
                        <td className="px-2 py-1.5 tabular-nums text-slate-500">{l.row}</td>
                        <td className="px-2 py-1.5"><span className="inline-flex items-center gap-1.5"><Flag iso2={l.country_iso2} className="h-2.5 w-3.5" />{nameOf(l.country_iso2)}</span>
                          {(l.network || l.mccmnc) && <span className="block pl-5 text-xs text-slate-500">{l.network} {l.mccmnc}</span>}
                          {(l.supplier_ref || l.data_per_mb == null) && <span className="flex flex-wrap items-center gap-1.5 pl-5"><SupplierRef value={l.supplier_ref} />{l.data_per_mb == null && <NoDataChip />}</span>}</td>
                        {!setup && <td className="px-2 py-1.5">{l.left_out
                          ? <span className="whitespace-nowrap text-xs text-slate-500">{t(mode === "full" && !(draft && how === "update") ? "suppliers.rates.leftOutKeeps" : "suppliers.rates.leftOut")}</span>
                          : <ChangeChip kind={l.change} />}</td>}
                        {RATE_FIELDS.filter((f) => opts.fields.includes(f)).map((f) => <td key={f} className="px-2 py-1.5">{setup
                          ? <RateCell value={l[f]} currency={card.currency} />
                          : <RateCell value={l[f]} before={l.before?.[f]} pct={l.pct?.[f]} currency={card.currency} changed={l.change !== "new"} />}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {step === "review" && r && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="min-w-0 space-y-4">
            <div className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
              <div>
                <p className="font-medium">{t(setup ? "suppliers.sheet.reviewCountries" : "suppliers.sheet.reviewLines", { count: found.length, lines: importedLines(r).length })}</p>
                <p className="text-xs">{notImported.length ? t("suppliers.rates.doneSkipped", { count: notImported.length }) : t("suppliers.sheet.allRows")}</p>
                {found.some((c) => !c.data) && <p className="mt-1 text-xs font-medium text-red-800">{t("suppliers.sheet.noDataCountries", { count: found.filter((c) => !c.data).length })}</p>}
              </div>
            </div>
            <div className="flex max-h-48 flex-wrap gap-1.5 overflow-auto rounded-xl border border-slate-200 p-3">
              {found.map((c) => (
                <span key={c.iso2} className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium", c.data ? "bg-slate-100 text-slate-800" : "bg-red-50 text-red-800 ring-1 ring-red-200")}>
                  <Flag iso2={c.iso2} className="h-2.5 w-3.5" />{nameOf(c.iso2)}
                  {!c.data && <NoDataChip />}
                  <span className="text-[0.65rem] uppercase text-slate-500">{[c.data && "data", c.voice && "voice", c.sms && "sms"].filter(Boolean).map((x) => t(`suppliers.service.${x}`)).join(" · ")}</span>
                </span>
              ))}
            </div>
            {!setup && r.versions.map((v) => (
              <div key={v.effective_from} className="rounded-xl border border-slate-200 p-3 text-sm">
                <p className="font-medium text-slate-900">{t("suppliers.rates.versionOn", { date: fmtDay(v.effective_from) })}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                  {(["new", "up", "down", "mixed", "removed", "same"] as const).filter((k) => v.changes[k]).map((k) => (
                    <span key={k} className="inline-flex items-center gap-1"><ChangeChip kind={k} /><span className="text-xs tabular-nums">{v.changes[k]}</span></span>
                  ))}
                </div>
              </div>
            ))}
            {removed.length > 0 && (
              <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
                <p>{t("suppliers.sheet.losesRate", { count: removed.length, list: removed.slice(0, 12).map((l) => nameOf(l.country_iso2) + (l.network ? ` (${l.network})` : "")).join(", ") + (removed.length > 12 ? "…" : "") })}</p>
              </div>
            )}
            {dropped.length > 0 && (
              <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
                <p>{t("suppliers.sheet.replacesList", { count: dropped.length, total: selected.length })}</p>
              </div>
            )}
            {notImported.length > 0 && <IssueTable title={t("suppliers.rates.notImported")} tone="amber" rows={notImported} />}
            {setup && inUse && (
              <div className="space-y-3 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-900 ring-1 ring-red-200" data-testid="sheet-overwrite">
                <div className="flex gap-3">
                  <ShieldAlert className="mt-0.5 size-5 shrink-0 text-red-600" />
                  <div className="space-y-1">
                    <p className="font-medium">{t("suppliers.sheet.overwriteTitle", { name: supplier.name })}</p>
                    <p>{t("suppliers.sheet.overwriteHas", { version: inUse.version, state: t(`suppliers.rates.state.${inUse.state}`), count: inUse.countries, date: fmtDay(inUse.effective_from) })}
                      {existing.length > 1 ? ` ${t("suppliers.sheet.overwriteMore", { count: existing.length - 1 })}` : ""}</p>
                    <p>{t("suppliers.sheet.overwriteWhat", { date: card.effective_from ? fmtDay(card.effective_from) : "—" })}</p>
                  </div>
                </div>
                {r.versions.map((v) => (
                  <div key={v.effective_from} className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-8">
                    {(["new", "up", "down", "mixed", "removed", "same"] as const).filter((k) => v.changes[k]).map((k) => (
                      <span key={k} className="inline-flex items-center gap-1"><ChangeChip kind={k} /><span className="text-xs tabular-nums">{v.changes[k]}</span></span>
                    ))}
                    {!!v.changes.removed && <span className="text-xs font-medium">{t("suppliers.sheet.overwriteRemoved", { count: v.changes.removed })}</span>}
                  </div>
                ))}
                <div className="space-y-2 pl-8">
                  <Field label={t("suppliers.rates.live.typeName", { name: supplier.name })} value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value)} />
                  <Check label={t("suppliers.sheet.overwriteAgree")} checked={agree} onChange={setAgree} />
                </div>
              </div>
            )}
          </div>
          {draft ? <div /> : <div className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">{t("suppliers.sheet.cardTitle")}</h3>
            <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.effective")}</span>
              <input type="date" value={card.effective_from} onChange={(e) => { const c = { ...card, effective_from: e.target.value }; setCard(c); if (c.effective_from) recheck({}, c); }}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></label>
            <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.currency")}</span>
              <input value={card.currency} maxLength={3} onChange={(e) => setCard({ ...card, currency: e.target.value.toUpperCase() })}
                onBlur={() => card.currency.length === 3 && recheck({}, card)} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm uppercase" /></label>
            <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.name")}</span>
              <input value={card.name} maxLength={120} placeholder={t("suppliers.rates.namePlaceholder")} onChange={(e) => setCard({ ...card, name: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></label>
            {!setup && <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{t("suppliers.rates.notes")}</span>
              <textarea value={notes} rows={2} maxLength={2000} onChange={(e) => setNotes(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></label>}
            <p className="text-xs leading-snug text-slate-500">{setup ? t("suppliers.sheet.cardHint", { date: card.effective_from ? fmtDay(card.effective_from) : "—" }) : t("suppliers.rates.draftNote")}</p>
          </div>}
        </div>
      )}

      <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-4">
        <span className="mr-auto text-xs text-slate-500">{t("suppliers.sheet.stepOf", { n: index + 1, total: STEPS.length })}</span>
        <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
        {index > 0 && <Button variant="secondary" disabled={check.isPending} onClick={() => setStep(STEPS[index - 1]!)}><ArrowLeft className="h-4 w-4" /> {t("suppliers.wizard.back")}</Button>}
        <Button disabled={!canNext[step] || (check.isPending && step !== "file")} busy={check.isPending} onClick={next}>
          {step === "review" ? (setup ? t("suppliers.sheet.use", { count: found.length })
            : draft ? t(skip ? "suppliers.rates.importRestInto" : "suppliers.rates.importInto")
            : t(skip ? "suppliers.rates.importRest" : "suppliers.rates.importDraft", { count: r?.versions.length ?? 1 })) : step === "file" ? t("suppliers.sheet.checkNext") : t("suppliers.sheet.next")}
          {step !== "review" && <ArrowRight className="h-4 w-4" />}
        </Button>
      </div>
      </>)}
    </Modal>
  );
}
