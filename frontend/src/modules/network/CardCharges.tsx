import { AlertTriangle, CreditCard } from "lucide-react";
import { useState } from "react";
import type { Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Card, cx } from "@/ui";
import { CHARGE_KEYS, fmtCharge } from "@/modules/suppliers/SupplierCharges";
import { priceOf, roundTo, type Rule } from "./rates";

type Group = Schemas["ChargeGroupOut"];
export type ChargePrice = { price: number | null; rule: Rule | null };
export type ChargeEdits = Record<string, Record<string, ChargePrice>>;

/** The card's fixed charges as edited: {group key: {charge: {price, rule}}}. */
export function chargeState(groups: Group[]): ChargeEdits {
  return Object.fromEntries(groups.map((g) => [g.key, Object.fromEntries(g.items.map((i) => [i.charge, { price: i.price ?? null, rule: (i.rule as Rule | null) ?? null }]))]));
}

export function chargesBelowCost(groups: Group[], edits?: ChargeEdits): number {
  let n = 0;
  for (const g of groups) for (const i of g.items) {
    const p = edits?.[g.key]?.[i.charge]?.price ?? i.price;
    if (p != null && i.cost != null && p < i.cost) n += 1;
  }
  return n;
}

const pct = (cost: number | null | undefined, sell: number | null | undefined) =>
  cost == null || sell == null || cost === 0 ? null : ((sell - cost) / cost) * 100;

/** Partner rate card > Fixed charges: per supplier and type, the cost passed down and the
 * price this partner pays. Editable on a draft: type a price, or set a margin on all. */
export function CardCharges({ groups, edits, editable, onChange }: {
  groups: Group[]; edits: ChargeEdits; editable: boolean; onChange: (key: string, charge: string, v: ChargePrice) => void;
}) {
  const t = useT();
  const [margin, setMargin] = useState("0");
  if (!groups.length) {
    return (
      <Card className="mb-4">
        <h2 className="flex items-center gap-2 text-[0.95rem] font-semibold tracking-tight text-slate-900"><CreditCard className="size-4 text-brand" />{t("charges.card.title")}</h2>
        <p className="mt-1 text-sm text-slate-500">{t("charges.card.none")}</p>
      </Card>
    );
  }
  const applyAll = (rule: Rule) => {
    for (const g of groups) for (const i of g.items) {
      if (i.cost == null) continue;
      onChange(g.key, i.charge, { price: priceOf(i.cost, rule), rule });
    }
  };
  return (
    <div data-tour="prc-charges"><Card className="mb-4">
      <div className="-mt-1 mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-[0.95rem] font-semibold tracking-tight text-slate-900"><CreditCard className="size-4 text-brand" />{t("charges.card.title")}</h2>
          <p className="text-xs text-slate-500">{t("charges.card.subtitle")}</p>
        </div>
        {editable && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <button type="button" className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50" onClick={() => applyAll({ kind: "pct", value: 0 })}>{t("charges.card.atCost")}</button>
            <span className="relative">
              <input inputMode="decimal" aria-label={t("charges.card.margin")} value={margin} onChange={(e) => setMargin(e.target.value.replace(",", "."))}
                className="w-20 rounded-lg border border-slate-300 px-2 py-1.5 pr-6 text-right text-xs tabular-nums outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
              <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-slate-400">%</span>
            </span>
            <button type="button" className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800" onClick={() => applyAll({ kind: "pct", value: Number(margin || 0) })}>{t("charges.card.applyMargin")}</button>
          </div>
        )}
      </div>
      <div className="space-y-4">
        {groups.map((g) => (
          <div key={g.key} className="-mx-6 overflow-x-auto">
            <div className="flex items-center gap-2 px-6 pb-1 text-xs font-semibold text-slate-700">
              {g.supplier_name ?? g.supplier_id}<span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-500">{t(`supply.types.${g.supply_type}`)}</span><span className="font-normal text-slate-400">{g.currency}</span>
            </div>
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-y border-slate-100 bg-slate-50/60 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                  <th className="py-2 pl-6 pr-3">{t("charges.card.charge")}</th>
                  <th className="px-3 py-2 text-right">{t("prates.editor.col.cost")}</th>
                  <th className="px-3 py-2 text-right">{t("charges.card.price")}</th>
                  <th className="px-3 py-2 text-right">{t("prates.editor.col.markup")}</th>
                  <th className="px-3 py-2 pr-6">{t("prates.editor.col.how")}</th>
                </tr>
              </thead>
              <tbody>
                {[...g.items].sort((a, b) => CHARGE_KEYS.indexOf(a.charge as never) - CHARGE_KEYS.indexOf(b.charge as never)).map((i) => {
                  const e = edits[g.key]?.[i.charge] ?? { price: i.price ?? null, rule: null };
                  const m = pct(i.cost, e.price);
                  const below = e.price != null && i.cost != null && e.price < i.cost;
                  return (
                    <tr key={i.charge} className="border-b border-slate-100 last:border-0">
                      <td className="py-2 pl-6 pr-3">
                        <span className="font-medium text-slate-900">{t(`charges.name.${i.charge}`)}</span>
                        <span className="block text-xs text-slate-500">{t(`charges.hint.${i.charge}`)}</span>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-600">
                        {fmtCharge(i.cost)}
                        {i.cost_moved && <span className="mt-0.5 flex items-center justify-end gap-1 text-xs text-sky-700"><AlertTriangle className="size-3" />{t("charges.card.now", { cost: fmtCharge(i.cost_now) })}</span>}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {editable ? (
                          <input inputMode="decimal" aria-label={t(`charges.name.${i.charge}`)} defaultValue={e.price ?? ""} key={`${e.price}-${e.rule ? JSON.stringify(e.rule) : ""}`}
                            onBlur={(ev) => {
                              const raw = ev.target.value.replace(",", ".").trim();
                              const n = raw === "" ? null : Number(raw);
                              if (n != null && !(n >= 0)) return;
                              if (n !== e.price) onChange(g.key, i.charge, { price: n == null ? null : roundTo(n, 6), rule: null });
                            }}
                            className={cx("w-28 rounded-lg border px-2 py-1 text-right tabular-nums outline-none focus:border-brand focus:ring-2 focus:ring-brand/30", below ? "border-red-300 bg-red-50 text-red-800" : "border-slate-300")} />
                        ) : <span className={cx("font-semibold tabular-nums", below ? "text-red-700" : "text-slate-900")}>{fmtCharge(e.price)}</span>}
                      </td>
                      <td className={cx("px-3 py-2 text-right tabular-nums", m == null ? "text-slate-400" : m < 0 ? "text-red-700" : m === 0 ? "text-slate-500" : "text-emerald-700")}>{m == null ? "—" : `${m > 0 ? "+" : ""}${m.toFixed(1)} %`}</td>
                      <td className="px-3 py-2 pr-6 text-xs text-slate-500">
                        {e.price == null ? t("charges.card.notPassed") : e.rule ? (e.rule.kind === "pct" && e.rule.value === 0 ? t("charges.card.passedAtCost") : e.rule.kind === "pct" ? t("prates.how.pct", { value: e.rule.value }) : t("prates.how.amount", { value: e.rule.value })) : t("prates.how.typed")}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </Card></div>
  );
}
