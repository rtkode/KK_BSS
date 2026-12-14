import { CheckCircle2 } from "lucide-react";
import { useT } from "@/i18n";
import { Button, cx } from "@/ui";
import { RATE_FIELDS, fmtDay, type ImportResult } from "./rates";
import { type Supplier } from "./suppliers";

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
export function ImportSummary({ result, preview, rowMessage, nameOf, draftVersion, onClose, onOpen }: {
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
