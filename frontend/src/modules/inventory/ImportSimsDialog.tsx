import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, FileSpreadsheet, KeyRound, UploadCloud } from "lucide-react";
import { useRef, useState } from "react";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Check, Modal, cx } from "@/ui";
import { Segmented, today } from "@/modules/suppliers/rates";
import { SupplyTypePicker, firstSupply } from "@/modules/suppliers/suppliers";
import { SupplierSelect } from "./SimDialogs";
import { FormChip, Iccid, fmtNum, invKeys, offeredServices, templateUrl, useOptions, useRowMessage, useServiceName, type Batch, type Form, type ImportCheck } from "./inventory";

const FIELD_LABEL: Record<string, string> = {
  iccid: "ICCID", msisdn: "MSISDN", msisdn2: "MSISDN2", msisdn3: "MSISDN3", imsi: "IMSI", imsi2: "IMSI2", imsi3: "IMSI3",
  pin1: "PIN1", puk1: "PUK1", pin2: "PIN2", puk2: "PUK2", eid: "EID",
};

/** Load a supplier's SIM file: pick the supplier, check every row (nothing saved), then load. */
export function ImportSimsDialog({ onClose, onLoaded, supplierId }: { onClose: () => void; onLoaded?: (b: Batch) => void; supplierId?: string }) {
  const t = useT();
  // What a column holds: ICCID2 is a supplier's ICCID, slotimsi_2_01 the 1st IMSI from the 2nd.
  const columnLabel = (f: string) => {
    const slotName = (n: number) => supplier?.slots[n - 1] ?? `#${n}`;
    const imsi = /^slotimsi_(\d)_(\d+)$/.exec(f);
    if (imsi) return `IMSI${Number(imsi[2])} · ${slotName(Number(imsi[1]))}`;
    const iccid = /^iccid(\d)$/.exec(f);
    if (iccid) return `ICCID${iccid[1]} · ${slotName(Number(iccid[1]))}`;
    return FIELD_LABEL[f] ?? t(`inventory.fields.${f}`);
  };
  const qc = useQueryClient();
  const options = useOptions();
  const serviceName = useServiceName();
  const rowMessage = useRowMessage();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);
  const [form, setForm] = useState({
    supplier_id: supplierId ?? "", form_factor: "esim" as Form, service_type: "" as "" | "F" | "D", supply_type: "", reference: "",
    received_on: today(), expires_on: "", unit_cost: "", on_duplicate: "skip" as "skip" | "update", skip_errors: false,
  });
  const [result, setResult] = useState<ImportCheck | null>(null);
  const supplier = options.data?.suppliers.find((s) => s.id === form.supplier_id);
  // A supplier with one kind of plan loads every SIM as that kind; with both, each row or the
  // whole file says which.
  const offered = offeredServices(supplier);
  // A supplier of several types (travel, local, ...) needs one picked for the whole file.
  const supply = form.supply_type || firstSupply(supplier?.supply_types);

  const send = useMutation({
    mutationFn: (apply: boolean) => {
      const body = new FormData();
      body.append("file", file!);
      body.append("apply", String(apply));
      body.append("supplier_id", form.supplier_id);
      body.append("form_factor", form.form_factor);
      body.append("on_duplicate", form.on_duplicate);
      body.append("skip_errors", String(form.skip_errors));
      if (form.service_type) body.append("service_type", form.service_type);
      if (supply) body.append("supply_type", supply);
      if (form.reference.trim()) body.append("reference", form.reference.trim());
      if (form.received_on) body.append("received_on", form.received_on);
      if (form.expires_on) body.append("expires_on", form.expires_on);
      if (form.unit_cost.trim()) body.append("unit_cost", form.unit_cost.trim().replace(",", "."));
      return call(api.POST("/api/v1/inventory/imports", { body: body as never, bodySerializer: (b) => b as unknown as FormData }));
    },
    onSuccess: (r) => {
      setResult(r);
      if (r.applied && r.batch) {
        void qc.invalidateQueries({ queryKey: invKeys.all });
        onLoaded?.(r.batch);
      }
    },
  });
  const pick = (f: File | null | undefined) => { if (f) { setFile(f); setResult(null); send.reset(); } };
  const change = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => { setForm({ ...form, [k]: v }); setResult(null); send.reset(); };
  const r = result;
  const toLoad = r ? r.new + r.update : 0;
  const canLoad = !!r && !r.applied && toLoad > 0 && (r.error_rows === 0 || form.skip_errors);
  const ready = !!file && !!form.supplier_id && !!supply;
  const field = "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30";

  if (r?.applied && r.batch) {
    return (
      <Modal title={t("inventory.import.title")} onClose={onClose}>
        <div className="space-y-4 text-center">
          <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-500" />
          <p className="text-lg font-semibold text-slate-900">{t("inventory.import.loaded", { count: fmtNum(r.batch.loaded) })}</p>
          <p className="text-sm text-slate-600">{t("inventory.import.loadedHint", { supplier: r.batch.supplier_name, updated: fmtNum(r.batch.updated), skipped: fmtNum(r.batch.skipped) })}</p>
          <Button onClick={onClose}>{t("inventory.import.seeSims")}</Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={t("inventory.import.title")} onClose={onClose} wide="xl">
      <div className="grid gap-6 lg:grid-cols-[21rem_1fr]">
        <div className="space-y-4">
          <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{t("inventory.import.supplier")} *</span>
            <SupplierSelect value={form.supplier_id} onChange={(v) => { setForm({ ...form, supplier_id: v, service_type: "", supply_type: "" }); setResult(null); send.reset(); }} className={field} suppliers={options.data?.suppliers ?? []} />
          </label>
          {supplier && supplier.slots.length > 1 && (
            <div className="-mt-2 rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-900 ring-1 ring-sky-200">
              <p className="font-medium">{t("inventory.import.s2pTitle", { count: supplier.slots.length })}</p>
              <ul className="mt-1 space-y-0.5">{supplier.slots.map((n, i) => <li key={n}><span className="font-mono">ICCID{i + 1}</span> <span className="text-sky-700">(ICCID_S{i + 1})</span> · {n}</li>)}</ul>
              <p className="mt-1 text-sky-800">{t("inventory.import.s2pHint")}</p>
            </div>
          )}
          <SupplyTypePicker types={supplier?.supply_types} value={supply} onChange={(v) => change("supply_type", v)} />
          <Segmented label={t("inventory.import.simType")} value={form.form_factor} onChange={(v) => change("form_factor", v)}
            options={[{ value: "esim", label: t("inventory.form.esim") }, { value: "psim", label: t("inventory.form.psim") }]} />
          {supplier && supplier.sim_types.length > 0 && !supplier.sim_types.includes(form.form_factor) && (
            <p className="-mt-2 text-xs text-amber-700">{t("inventory.import.typeNotOffered", { name: supplier.name })}</p>
          )}
          <div
            onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); pick(e.dataTransfer.files[0]); }}
            onClick={() => input.current?.click()}
            className={cx("flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 py-5 text-center text-sm transition",
              over ? "border-brand bg-brand/5" : file ? "border-emerald-300 bg-emerald-50/40" : "border-slate-300 hover:border-slate-400")}>
            {file ? <FileSpreadsheet className="h-8 w-8 text-emerald-600" /> : <UploadCloud className="h-8 w-8 text-slate-400" />}
            <span className="font-medium text-slate-800">{file ? file.name : t("inventory.import.drop")}</span>
            <span className="text-xs text-slate-500">{file ? `${fmtNum(Math.max(1, Math.round(file.size / 1024)))} KB` : t("inventory.import.types")}</span>
            <input ref={input} type="file" accept=".csv,.txt,.tsv,.out,.xlsx,.xlsm" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
          </div>
          <p className="text-xs text-slate-500">
            {t("inventory.import.templateHint")}{" "}
            <a className="font-medium text-brand-ink hover:underline" href={templateUrl(form.supplier_id || undefined, form.form_factor)("xlsx")}>Excel</a>{" · "}
            <a className="font-medium text-brand-ink hover:underline" href={templateUrl(form.supplier_id || undefined, form.form_factor)("csv")}>CSV</a>
          </p>
          <details className="rounded-xl border border-slate-200 px-3 py-2 text-sm" open>
            <summary className="cursor-pointer font-medium text-slate-700">{t("inventory.import.forAll")}</summary>
            <div className="mt-3 space-y-3">
              <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">{t("inventory.import.service")}</span>
                <select value={form.service_type} onChange={(e) => change("service_type", e.target.value as "" | "F" | "D")} className={field}>
                  <option value="">{offered.length === 1 ? serviceName(offered[0] ?? "D") : t("inventory.import.serviceFromFile")}</option>
                  {offered.length > 1 && offered.map((c) => <option key={c} value={c}>{serviceName(c)}</option>)}
                </select>
                {supplier && offered.length === 1 && (
                  <span className="mt-1 block text-xs text-slate-500">{t("inventory.import.onlyService", { name: supplier.name, service: serviceName(offered[0] ?? "D") })}</span>
                )}</label>
              <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">{t("inventory.import.reference")}</span>
                <input value={form.reference} maxLength={100} placeholder="PO-2026-118" onChange={(e) => change("reference", e.target.value)} className={field} /></label>
              <div className="grid grid-cols-2 gap-2">
                <label><span className="mb-1 block text-xs font-medium text-slate-600">{t("inventory.import.received")}</span>
                  <input type="date" value={form.received_on} onChange={(e) => change("received_on", e.target.value)} className={field} /></label>
                <label><span className="mb-1 block text-xs font-medium text-slate-600">{t("inventory.import.expires")}</span>
                  <input type="date" value={form.expires_on} onChange={(e) => change("expires_on", e.target.value)} className={field} /></label>
              </div>
              <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">{t("inventory.import.unitCost", { currency: supplier?.currency || "USD" })}</span>
                <input value={form.unit_cost} inputMode="decimal" placeholder="1.20" onChange={(e) => change("unit_cost", e.target.value)} className={field} /></label>
              <label className="block"><span className="mb-1 block text-xs font-medium text-slate-600">{t("inventory.import.duplicates")}</span>
                <select value={form.on_duplicate} onChange={(e) => change("on_duplicate", e.target.value as "skip" | "update")} className={field}>
                  <option value="skip">{t("inventory.import.dupSkip")}</option><option value="update">{t("inventory.import.dupUpdate")}</option>
                </select></label>
            </div>
          </details>
        </div>

        <div className="min-w-0 space-y-4">
          {!r && !send.isPending && (
            <div className="flex h-full min-h-[18rem] flex-col items-center justify-center rounded-2xl bg-slate-50 p-6 text-center text-sm text-slate-500">
              <FileSpreadsheet className="mb-2 h-8 w-8 text-slate-300" />
              <p className="max-w-sm">{t("inventory.import.intro")}</p>
              <ul className="mt-3 max-w-sm list-disc space-y-1 pl-5 text-left text-xs">
                <li>{t("inventory.import.rule1")}</li><li>{t("inventory.import.rule2")}</li><li>{t("inventory.import.rule3")}</li>
              </ul>
            </div>
          )}
          {send.error && <Alert>{send.error.message}</Alert>}
          {r && (
            <>
              <div className={cx("flex items-start gap-3 rounded-xl border p-3 text-sm",
                r.error_rows === 0 ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-red-200 bg-red-50 text-red-900")}>
                {r.error_rows === 0 ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />}
                <p className="font-medium">{r.error_rows === 0 ? t("inventory.import.checkOk", { rows: fmtNum(r.rows) }) : t("inventory.import.checkBad", { count: fmtNum(r.error_rows), rows: fmtNum(r.rows) })}</p>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {([["new", r.new, "text-emerald-700"], ["update", r.update, "text-sky-700"], ["skip", r.skip, "text-slate-600"],
                   ["errors", r.error_rows, "text-rose-700"], ["warnings", r.warning_rows, "text-amber-700"]] as const).map(([k, v, c]) => (
                  <div key={k} className="rounded-xl border border-slate-200 px-3 py-2">
                    <div className={cx("text-xl font-semibold tabular-nums", v ? c : "text-slate-300")}>{fmtNum(v)}</div>
                    <div className="text-[0.7rem] font-medium uppercase tracking-wide text-slate-500">{t(`inventory.import.count.${k}`)}</div>
                  </div>
                ))}
              </div>
              {Object.keys(r.by_kind).length > 0 && (
                <div className="flex flex-wrap gap-2 text-xs">
                  {Object.entries(r.by_kind).map(([k, n]) => {
                    const [f, s, a] = k.split(":");
                    return <span key={k} className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1"><FormChip form={f!} />{serviceName(s!)} · {t(`inventory.import.action.${a}`)} <b className="tabular-nums">{fmtNum(n)}</b></span>;
                  })}
                </div>
              )}
              <div>
                <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("inventory.import.columns")}</div>
                <div className="flex flex-wrap gap-1.5">
                  {r.columns.map((c) => (
                    <span key={c.heading} title={c.field ? undefined : t("inventory.import.keptExtra")}
                      className={cx("rounded-md px-2 py-0.5 text-xs ring-1 ring-inset", c.field ? "bg-emerald-50 text-emerald-800 ring-emerald-600/20" : "bg-slate-50 text-slate-500 ring-slate-300")}>
                      {c.heading}{c.field && c.field !== c.heading.toLowerCase() ? ` → ${columnLabel(c.field)}` : ""}
                      {!c.field && ` · ${t("inventory.import.extra")}`}
                      {c.field && ["activation_code", "confirmation_code", "pin1", "puk1", "pin2", "puk2"].includes(c.field) && <KeyRound className="ml-1 inline h-3 w-3" />}
                    </span>
                  ))}
                </div>
              </div>
              {r.errors.length > 0 && <Issues title={t("inventory.import.errors")} tone="red" items={r.errors} total={r.error_rows} message={rowMessage} />}
              {r.warnings.length > 0 && <Issues title={t("inventory.import.warnings")} tone="amber" items={r.warnings} total={r.warning_rows} message={rowMessage} collapsed />}
              {r.preview.length > 0 && (
                <div>
                  <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("inventory.import.preview", { count: r.preview.length })}</div>
                  <div className="max-h-56 overflow-auto rounded-xl border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 bg-slate-50 text-slate-500"><tr>
                        <th className="px-2 py-1.5">#</th><th className="px-2 py-1.5">ICCID</th><th className="px-2 py-1.5">MSISDN</th>
                        <th className="px-2 py-1.5">{t("inventory.import.service")}</th><th className="px-2 py-1.5">{t("inventory.import.codes")}</th><th className="px-2 py-1.5" />
                      </tr></thead>
                      <tbody className="divide-y divide-slate-100">
                        {r.preview.map((p) => (
                          <tr key={p.row}>
                            <td className="px-2 py-1 tabular-nums text-slate-400">{p.row}</td>
                            <td className="px-2 py-1"><Iccid value={p.iccid} />{p.iccids.map((x) => <div key={x} className="text-slate-500"><Iccid value={x} /></div>)}</td>
                            <td className="px-2 py-1 font-mono">{p.msisdn ?? "—"}</td>
                            <td className="px-2 py-1">{p.service_type}</td>
                            <td className="px-2 py-1 text-slate-500">{p.secrets.map((s) => FIELD_LABEL[s] ?? t(`inventory.fields.${s}`)).join(", ") || "—"}</td>
                            <td className="px-2 py-1 text-right text-slate-500">{t(`inventory.import.action.${p.action}`)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              {r.error_rows > 0 && toLoad > 0 && (
                <Check label={t("inventory.import.skipErrors", { count: fmtNum(toLoad) })} checked={form.skip_errors}
                  onChange={(v) => setForm({ ...form, skip_errors: v })} />
              )}
            </>
          )}
        </div>
      </div>
      <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-4">
        {!form.supplier_id && file && <span className="mr-auto text-xs text-amber-700">{t("inventory.import.needSupplier")}</span>}
        <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant={r ? "secondary" : "primary"} disabled={!ready} busy={send.isPending && send.variables === false} onClick={() => send.mutate(false)}>
          {r ? t("inventory.import.checkAgain") : t("inventory.import.check")}
        </Button>
        {r && <Button disabled={!canLoad} busy={send.isPending && send.variables === true} onClick={() => send.mutate(true)}>{t("inventory.import.load", { count: fmtNum(toLoad) })}</Button>}
      </div>
    </Modal>
  );
}

function Issues({ title, tone, items, total, message, collapsed }: {
  title: string; tone: "red" | "amber"; items: ImportCheck["errors"]; total: number; message: (m: string) => string; collapsed?: boolean;
}) {
  const t = useT();
  return (
    <details open={!collapsed} className={cx("rounded-xl border text-sm", tone === "red" ? "border-red-200" : "border-amber-200")}>
      <summary className={cx("cursor-pointer px-3 py-2 font-medium", tone === "red" ? "text-red-800" : "text-amber-800")}>
        {title} <span className="tabular-nums">({fmtNum(total)})</span>
      </summary>
      <div className="max-h-56 overflow-auto border-t border-slate-100">
        <table className="w-full text-left text-xs">
          <tbody className="divide-y divide-slate-100">
            {items.map((e) => (
              <tr key={e.row} className="align-top">
                <td className="w-14 whitespace-nowrap px-3 py-1.5 tabular-nums text-slate-500">{t("inventory.import.row", { row: e.row })}</td>
                <td className="w-48 px-2 py-1.5 font-mono text-slate-700">{e.iccid ?? "—"}</td>
                <td className="px-2 py-1.5 text-slate-800">{e.messages.map(message).join(" ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {total > items.length && <p className="px-3 py-2 text-xs text-slate-500">{t("inventory.import.more", { count: fmtNum(total - items.length) })}</p>}
      </div>
    </details>
  );
}
