import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DatabaseZap } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Modal, cx } from "@/ui";
import { supplierKeys } from "@/modules/suppliers/suppliers";
import { Segmented, today } from "@/modules/suppliers/rates";
import { STATUSES, SimStatusBadge, fmtNum, invKeys, useOptions, useServiceName, type Form, type SimDetail, type SimStatus } from "./inventory";

const input = "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30";

function Lbl({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return <label className={cx("block text-sm", className)}><span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>{children}</label>;
}

type SimForm = {
  iccid: string; supplier_id: string; form_factor: Form; service_type: "F" | "D"; status: SimStatus;
  msisdn: string; msisdn2: string; msisdn3: string; imsi: string; imsi2: string; imsi3: string; subscription_id: string;
  smdp_address: string; eid: string; lot: string; unit_cost: string; currency: string; received_on: string; expires_on: string;
  assigned_to: string; tenant_id: string; subscriber_id: string; order_ref: string; notes: string;
  activation_code: string; confirmation_code: string; pin1: string; puk1: string; pin2: string; puk2: string;
};
const SECRET_KEYS = ["activation_code", "confirmation_code", "pin1", "puk1", "pin2", "puk2"] as const;
const nul = (s: string) => (s.trim() === "" ? null : s.trim());

function fromSim(s?: SimDetail): SimForm {
  return {
    iccid: s?.iccid ?? "", supplier_id: s?.supplier_id ?? "", form_factor: (s?.form_factor as Form) ?? "esim",
    service_type: (s?.service_type as "F" | "D") ?? "D", status: "available",
    msisdn: s?.msisdn ?? "", msisdn2: s?.msisdn2 ?? "", msisdn3: s?.msisdn3 ?? "", imsi: s?.imsi ?? "", imsi2: s?.imsi2 ?? "",
    imsi3: s?.imsi3 ?? "", subscription_id: s?.subscription_id ?? "", smdp_address: s?.smdp_address ?? "", eid: s?.eid ?? "",
    lot: s?.lot ?? "", unit_cost: s?.unit_cost != null ? String(s.unit_cost) : "", currency: s?.currency ?? "",
    received_on: s?.received_on ?? today(), expires_on: s?.expires_on ?? "", assigned_to: s?.assigned_to ?? "",
    tenant_id: s?.tenant_id ?? "", subscriber_id: s?.subscriber_id ?? "", order_ref: s?.order_ref ?? "", notes: s?.notes ?? "",
    activation_code: "", confirmation_code: "", pin1: "", puk1: "", pin2: "", puk2: "",
  };
}

/** Add one SIM by hand, or change one. Codes are only sent when typed (empty keeps them). */
function SimEditor({ sim, onClose }: { sim?: SimDetail; onClose: () => void }) {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const options = useOptions();
  const serviceName = useServiceName();
  const [f, setF] = useState<SimForm>(() => fromSim(sim));
  const [clear, setClear] = useState<Set<string>>(new Set());
  const set = <K extends keyof SimForm>(k: K, v: SimForm[K]) => setF({ ...f, [k]: v });
  const save = useMutation({
    mutationFn: () => {
      const secrets: Record<string, string> = {};
      for (const k of SECRET_KEYS) { if (f[k].trim()) secrets[k] = f[k].trim(); else if (clear.has(k)) secrets[k] = ""; }
      const body = {
        form_factor: f.form_factor, service_type: f.service_type, msisdn: nul(f.msisdn), msisdn2: nul(f.msisdn2), msisdn3: nul(f.msisdn3),
        imsi: nul(f.imsi), imsi2: nul(f.imsi2), imsi3: nul(f.imsi3), subscription_id: nul(f.subscription_id), smdp_address: nul(f.smdp_address),
        eid: nul(f.eid), lot: nul(f.lot), unit_cost: nul(f.unit_cost.replace(",", ".")), currency: nul(f.currency),
        expires_on: nul(f.expires_on), assigned_to: nul(f.assigned_to), tenant_id: nul(f.tenant_id), subscriber_id: nul(f.subscriber_id),
        order_ref: nul(f.order_ref), notes: nul(f.notes), secrets: Object.keys(secrets).length ? secrets : null,
      };
      if (sim) {
        return call(api.PUT("/api/v1/inventory/sims/{sim_id}", { params: { path: { sim_id: sim.id } }, body: { ...body, received_on: f.received_on } as never }));
      }
      return call(api.POST("/api/v1/inventory/sims", { body: { ...body, iccid: f.iccid, supplier_id: f.supplier_id, status: f.status, received_on: f.received_on || null } as never }));
    },
    onSuccess: (s) => {
      void qc.invalidateQueries({ queryKey: invKeys.all });
      onClose();
      if (!sim) nav(`/inventory/sims/${s.id}`);
    },
  });
  const ready = (sim || (/^\d{18,22}F?$/.test(f.iccid.replace(/\s/g, "")) && f.supplier_id)) && f.received_on;
  const has = (k: string) => sim?.secret_fields.includes(k);

  return (
    <Modal title={sim ? t("inventory.edit.title") : t("inventory.add.title")} onClose={onClose} wide>
      <div className="space-y-5">
        {!sim && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Lbl label="ICCID *"><input value={f.iccid} autoFocus inputMode="numeric" maxLength={26} onChange={(e) => set("iccid", e.target.value)} className={cx(input, "font-mono")} placeholder="8901260123456789020" /></Lbl>
            <Lbl label={`${t("inventory.import.supplier")} *`}>
              <select value={f.supplier_id} onChange={(e) => set("supplier_id", e.target.value)} className={input}>
                <option value="">{t("inventory.import.pickSupplier")}</option>
                {options.data?.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
              </select>
            </Lbl>
          </div>
        )}
        <div className="flex flex-wrap items-end gap-4">
          <Segmented label={t("inventory.import.simType")} value={f.form_factor} onChange={(v) => set("form_factor", v)}
            options={[{ value: "esim", label: t("inventory.form.esim") }, { value: "psim", label: t("inventory.form.psim") }]} />
          <Segmented label={t("inventory.import.service")} value={f.service_type} onChange={(v) => set("service_type", v)}
            options={[{ value: "F", label: serviceName("F") }, { value: "D", label: serviceName("D") }]} />
          {!sim && (
            <Lbl label={t("inventory.sims.status")}>
              <select value={f.status} onChange={(e) => set("status", e.target.value as SimStatus)} className={input}>
                {["available", "reserved", "assigned", "active"].map((s) => <option key={s} value={s}>{t(`inventory.status.${s}`)}</option>)}
              </select>
            </Lbl>
          )}
        </div>

        <fieldset>
          <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("inventory.detail.numbers")}</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <Lbl label="MSISDN"><input value={f.msisdn} onChange={(e) => set("msisdn", e.target.value)} className={cx(input, "font-mono")} placeholder="+447700900123" /></Lbl>
            <Lbl label="IMSI"><input value={f.imsi} onChange={(e) => set("imsi", e.target.value)} className={cx(input, "font-mono")} /></Lbl>
            <Lbl label={t("inventory.sims.subscription")}><input value={f.subscription_id} onChange={(e) => set("subscription_id", e.target.value)} className={cx(input, "font-mono")} /></Lbl>
            <Lbl label="MSISDN2"><input value={f.msisdn2} onChange={(e) => set("msisdn2", e.target.value)} className={cx(input, "font-mono")} /></Lbl>
            <Lbl label="IMSI2"><input value={f.imsi2} onChange={(e) => set("imsi2", e.target.value)} className={cx(input, "font-mono")} /></Lbl>
            <Lbl label="EID"><input value={f.eid} maxLength={32} onChange={(e) => set("eid", e.target.value)} className={cx(input, "font-mono")} /></Lbl>
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("inventory.detail.codes")}</legend>
          <p className="-mt-1 mb-2 text-xs text-slate-500">{sim ? t("inventory.edit.codesHint") : t("inventory.add.codesHint")}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {f.form_factor === "esim" && (
              <>
                <Lbl label={t("inventory.fields.activation_code")} className="sm:col-span-2"><SecretInput k="activation_code" f={f} set={set} has={has} clear={clear} setClear={setClear} placeholder="LPA:1$smdp.example.com$K2-4F7H2" /></Lbl>
                <Lbl label="SM-DP+"><input value={f.smdp_address} onChange={(e) => set("smdp_address", e.target.value)} className={input} /></Lbl>
                <Lbl label={t("inventory.fields.confirmation_code")}><SecretInput k="confirmation_code" f={f} set={set} has={has} clear={clear} setClear={setClear} /></Lbl>
              </>
            )}
            <Lbl label="PIN1"><SecretInput k="pin1" f={f} set={set} has={has} clear={clear} setClear={setClear} /></Lbl>
            <Lbl label="PUK1"><SecretInput k="puk1" f={f} set={set} has={has} clear={clear} setClear={setClear} /></Lbl>
            <Lbl label="PIN2"><SecretInput k="pin2" f={f} set={set} has={has} clear={clear} setClear={setClear} /></Lbl>
            <Lbl label="PUK2"><SecretInput k="puk2" f={f} set={set} has={has} clear={clear} setClear={setClear} /></Lbl>
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("inventory.detail.stock")}</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <Lbl label={t("inventory.fields.lot")}><input value={f.lot} onChange={(e) => set("lot", e.target.value)} className={input} /></Lbl>
            <Lbl label={t("inventory.import.received")}><input type="date" value={f.received_on} onChange={(e) => set("received_on", e.target.value)} className={input} /></Lbl>
            <Lbl label={t("inventory.import.expires")}><input type="date" value={f.expires_on} onChange={(e) => set("expires_on", e.target.value)} className={input} /></Lbl>
            <Lbl label={t("inventory.fields.unit_cost")}><input value={f.unit_cost} inputMode="decimal" onChange={(e) => set("unit_cost", e.target.value)} className={input} /></Lbl>
            <Lbl label={t("inventory.fields.currency")}><input value={f.currency} maxLength={3} onChange={(e) => set("currency", e.target.value.toUpperCase())} className={cx(input, "font-mono uppercase")} placeholder="USD" /></Lbl>
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("inventory.detail.holder")}</legend>
          <AssignFields f={f} set={set} />
          <Lbl label={t("inventory.fields.notes")} className="mt-3"><textarea rows={2} value={f.notes} maxLength={2000} onChange={(e) => set("notes", e.target.value)} className={input} /></Lbl>
        </fieldset>

        {save.error && <Alert>{save.error.message}</Alert>}
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button disabled={!ready} busy={save.isPending} onClick={() => save.mutate()}>{sim ? t("common.save") : t("inventory.add.save")}</Button>
        </div>
      </div>
    </Modal>
  );
}

function SecretInput({ k, f, set, has, clear, setClear, placeholder }: {
  k: (typeof SECRET_KEYS)[number]; f: SimForm; set: <K extends keyof SimForm>(k: K, v: SimForm[K]) => void; has: (k: string) => boolean | undefined;
  clear: Set<string>; setClear: (s: Set<string>) => void; placeholder?: string;
}) {
  const t = useT();
  const stored = has(k) && !clear.has(k);
  return (
    <div className="flex gap-1.5">
      <input value={f[k]} autoComplete="off" spellCheck={false} onChange={(e) => set(k, e.target.value)} className={cx(input, "font-mono")}
        placeholder={stored ? t("inventory.edit.stored") : placeholder ?? ""} />
      {stored && (
        <button type="button" className="whitespace-nowrap rounded-lg px-2 text-xs text-slate-500 hover:bg-slate-100" onClick={() => { const n = new Set(clear); n.add(k); setClear(n); set(k, ""); }}>
          {t("inventory.edit.clear")}
        </button>
      )}
    </div>
  );
}

function AssignFields<T extends { assigned_to: string; tenant_id: string; subscriber_id: string; order_ref: string }>({ f, set }: { f: T; set: <K extends keyof T>(k: K, v: T[K]) => void }) {
  const t = useT();
  const options = useOptions();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Lbl label={t("inventory.fields.tenant")}>
        <select value={f.tenant_id} onChange={(e) => set("tenant_id", e.target.value as T["tenant_id"])} className={input}>
          <option value="">{t("inventory.fields.noTenant")}</option>
          {options.data?.tenants.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </Lbl>
      <Lbl label={t("inventory.sims.assignedTo")}><input value={f.assigned_to} maxLength={200} placeholder={t("inventory.fields.assignedHint")} onChange={(e) => set("assigned_to", e.target.value as T["assigned_to"])} className={input} /></Lbl>
      <Lbl label={t("inventory.fields.subscriber")}><input value={f.subscriber_id} maxLength={50} onChange={(e) => set("subscriber_id", e.target.value as T["subscriber_id"])} className={cx(input, "font-mono")} /></Lbl>
      <Lbl label={t("inventory.fields.order")}><input value={f.order_ref} maxLength={100} onChange={(e) => set("order_ref", e.target.value as T["order_ref"])} className={input} /></Lbl>
    </div>
  );
}

export function AddSimDialog({ onClose }: { onClose: () => void }) {
  return <SimEditor onClose={onClose} />;
}

export function EditSimDialog({ sim, onClose }: { sim: SimDetail; onClose: () => void }) {
  return <SimEditor sim={sim} onClose={onClose} />;
}

type Move = { status: SimStatus; note: string; assigned_to: string; tenant_id: string; subscriber_id: string; order_ref: string };
const HOLDS = ["reserved", "assigned", "active", "suspended"];

/** Move one SIM to another status (and say who has it). */
export function StatusDialog({ sim, onClose }: { sim: SimDetail; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [m, setM] = useState<Move>({ status: (sim.moves[0] ?? sim.status) as SimStatus, note: "", assigned_to: sim.assigned_to ?? "",
    tenant_id: sim.tenant_id ?? "", subscriber_id: sim.subscriber_id ?? "", order_ref: sim.order_ref ?? "" });
  const set = <K extends keyof Move>(k: K, v: Move[K]) => setM({ ...m, [k]: v });
  const run = useMutation({
    mutationFn: () => call(api.POST("/api/v1/inventory/sims/{sim_id}/status", { params: { path: { sim_id: sim.id } }, body: {
      status: m.status, note: nul(m.note), assigned_to: nul(m.assigned_to), tenant_id: nul(m.tenant_id), subscriber_id: nul(m.subscriber_id), order_ref: nul(m.order_ref),
    } as never })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: invKeys.all }); onClose(); },
  });
  return (
    <Modal title={t("inventory.move.title")} onClose={onClose} wide>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">{t("inventory.move.now")} <SimStatusBadge status={sim.status} /></div>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t("inventory.move.to")}>
          {sim.moves.map((s) => (
            <button key={s} type="button" role="radio" aria-checked={m.status === s} onClick={() => set("status", s as SimStatus)}
              className={cx("rounded-xl px-3 py-2 text-left text-sm ring-1 transition", m.status === s ? "bg-slate-900 text-white ring-slate-900" : "bg-white ring-slate-200 hover:ring-slate-300")}>
              <div className="font-medium">{t(`inventory.status.${s}`)}</div>
              <div className={cx("text-[0.7rem]", m.status === s ? "text-white/70" : "text-slate-500")}>{t(`inventory.statusHint.${s}`)}</div>
            </button>
          ))}
        </div>
        {HOLDS.includes(m.status) && <AssignFields f={m} set={set} />}
        {m.status === "available" && (sim.tenant_id || sim.assigned_to || sim.subscriber_id) && <Alert tone="info">{t("inventory.move.clears")}</Alert>}
        {m.status === "terminated" && <Alert>{t("inventory.move.final")}</Alert>}
        <Lbl label={t("inventory.move.note")}><input value={m.note} maxLength={500} onChange={(e) => set("note", e.target.value)} className={input} /></Lbl>
        {run.error && <Alert>{run.error.message}</Alert>}
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button busy={run.isPending} onClick={() => run.mutate()}>{t("inventory.move.save")}</Button>
        </div>
      </div>
    </Modal>
  );
}

/** Change many SIMs at once: the ones ticked in the list, or a pasted list of ICCIDs. */
export function BulkDialog({ ids, paste, onClose }: { ids: string[]; paste: boolean; onClose: (done: boolean) => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [m, setM] = useState<Move>({ status: "reserved", note: "", assigned_to: "", tenant_id: "", subscriber_id: "", order_ref: "" });
  const set = <K extends keyof Move>(k: K, v: Move[K]) => { setM({ ...m, [k]: v }); run.reset(); };
  const iccids = paste ? text.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean) : [];
  const run = useMutation({
    mutationFn: (apply: boolean) => call(api.POST("/api/v1/inventory/sims/bulk", { body: {
      ids, iccids, apply, status: m.status, note: nul(m.note), assigned_to: nul(m.assigned_to), tenant_id: nul(m.tenant_id),
      subscriber_id: null, order_ref: nul(m.order_ref),
    } as never })),
    onSuccess: (r) => { if (r.applied) void qc.invalidateQueries({ queryKey: invKeys.all }); },
  });
  const r = run.data;
  if (r?.applied) {
    return (
      <Modal title={t("inventory.bulk.title")} onClose={() => onClose(true)}>
        <Alert tone="success">{t("inventory.bulk.done", { count: fmtNum(r.changed), status: t(`inventory.status.${m.status}`) })}</Alert>
        <div className="mt-4 flex justify-end"><Button onClick={() => onClose(true)}>{t("common.close")}</Button></div>
      </Modal>
    );
  }
  return (
    <Modal title={t("inventory.bulk.title")} onClose={() => onClose(false)} wide>
      <div className="space-y-4">
        {paste ? (
          <Lbl label={t("inventory.bulk.pasteLabel")}>
            <textarea rows={5} value={text} onChange={(e) => { setText(e.target.value); run.reset(); }} className={cx(input, "font-mono text-xs")} placeholder={"8901260123456789020\n8901260123456789038"} />
            <span className="mt-1 block text-xs text-slate-500">{t("inventory.bulk.pasteCount", { count: fmtNum(iccids.length) })}</span>
          </Lbl>
        ) : <p className="text-sm text-slate-600">{t("inventory.bulk.selected", { count: ids.length })}</p>}
        <Lbl label={t("inventory.move.to")}>
          <select value={m.status} onChange={(e) => set("status", e.target.value as SimStatus)} className={input}>
            {STATUSES.map((s) => <option key={s} value={s}>{t(`inventory.status.${s}`)}</option>)}
          </select>
        </Lbl>
        {HOLDS.includes(m.status) && <AssignFields f={m} set={set} />}
        <Lbl label={t("inventory.move.note")}><input value={m.note} maxLength={500} onChange={(e) => set("note", e.target.value)} className={input} /></Lbl>
        {r && (
          <div className="rounded-xl border border-slate-200 p-3 text-sm">
            <p className="font-medium text-slate-900">{t("inventory.bulk.preview", { change: fmtNum(r.changed), matched: fmtNum(r.matched) })}</p>
            {r.not_found.length > 0 && <p className="mt-1 text-xs text-rose-700">{t("inventory.bulk.notFound", { count: r.not_found.length })}: <span className="font-mono">{r.not_found.slice(0, 8).join(", ")}{r.not_found.length > 8 ? "…" : ""}</span></p>}
            {r.not_allowed.length > 0 && <p className="mt-1 text-xs text-amber-700">{t("inventory.bulk.notAllowed", { count: r.not_allowed.length })}: {r.not_allowed.slice(0, 4).map((x) => `${x.iccid} (${t(`inventory.status.${x.status}`)})`).join(", ")}</p>}
            {r.same > 0 && <p className="mt-1 text-xs text-slate-500">{t("inventory.bulk.same", { count: r.same })}</p>}
          </div>
        )}
        {run.error && <Alert>{run.error.message}</Alert>}
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <Button variant="secondary" onClick={() => onClose(false)}>{t("common.cancel")}</Button>
          {!r ? <Button disabled={paste ? !iccids.length : !ids.length} busy={run.isPending} onClick={() => run.mutate(false)}>{t("inventory.bulk.check")}</Button>
            : <Button disabled={!r.changed} busy={run.isPending} onClick={() => run.mutate(true)}>{t("inventory.bulk.apply", { count: fmtNum(r.changed) })}</Button>}
        </div>
      </div>
    </Modal>
  );
}

/** The least stock to keep of one kind of SIM; below it the overview warns. */
export function LevelDialog({ start, levels, onClose }: {
  start: { supplier_id: string; form_factor: string; service_type: string }; levels: { supplier_id: string; form_factor: string; service_type: string; min_available: number }[]; onClose: () => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const options = useOptions();
  const serviceName = useServiceName();
  const [service, setService] = useState(start.service_type);
  const current = (s: string) => levels.find((l) => l.supplier_id === start.supplier_id && l.form_factor === start.form_factor && l.service_type === s);
  const [value, setValue] = useState(String(current(start.service_type)?.min_available ?? ""));
  const sup = options.data?.suppliers.find((s) => s.id === start.supplier_id);
  const run = useMutation({
    mutationFn: (min: number | null) => call(api.PUT("/api/v1/inventory/levels", { body: { supplier_id: start.supplier_id, form_factor: start.form_factor as Form, service_type: service as "", min_available: min } })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: invKeys.summary }); onClose(); },
  });
  return (
    <Modal title={t("inventory.level.title", { name: sup?.name ?? "" })} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">{t("inventory.level.intro")}</p>
        <Segmented label={t("inventory.import.service")} value={service} onChange={(v) => { setService(v); setValue(String(current(v)?.min_available ?? "")); }}
          options={[{ value: "", label: t("inventory.level.any") }, { value: "F", label: serviceName("F") }, { value: "D", label: serviceName("D") }]} />
        <Lbl label={t("inventory.level.min", { type: t(`inventory.form.${start.form_factor}`) })}>
          <input type="number" min={0} value={value} autoFocus onChange={(e) => setValue(e.target.value)} className={cx(input, "tabular-nums")} />
        </Lbl>
        {run.error && <Alert>{run.error.message}</Alert>}
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          {current(service) && <Button variant="secondary" className="mr-auto" onClick={() => run.mutate(null)}>{t("inventory.level.remove")}</Button>}
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button disabled={value === "" || Number(value) < 0} busy={run.isPending} onClick={() => run.mutate(Number(value))}>{t("common.save")}</Button>
        </div>
      </div>
    </Modal>
  );
}

/** Bring over the old system's SIMs (simcardinventory and esim_inventory). */
export function LegacyDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const options = useOptions();
  const status = useQuery({ queryKey: supplierKeys.legacy, queryFn: () => call(api.GET("/api/v1/suppliers/legacy")) });
  const [fallback, setFallback] = useState("");
  const run = useMutation({
    mutationFn: (apply: boolean) => call(api.POST("/api/v1/inventory/legacy/import", { body: { apply, default_supplier_id: fallback || null } })),
    onSuccess: (r) => { if (r.applied) void qc.invalidateQueries({ queryKey: invKeys.all }); },
  });
  const r = run.data;
  const loading = run.isPending && run.variables === true;
  return (
    <Modal title={t("inventory.legacy.title")} onClose={onClose} wide>
      <div className="space-y-4 text-sm">
        <p className="text-slate-600">{t("inventory.legacy.intro")}</p>
        {status.data && !status.data.configured && <Alert tone="info">{t("inventory.legacy.notConfigured")}</Alert>}
        <Lbl label={t("inventory.legacy.fallback")}>
          <select value={fallback} onChange={(e) => { setFallback(e.target.value); run.reset(); }} className={input}>
            <option value="">{t("inventory.legacy.noFallback")}</option>
            {options.data?.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Lbl>
        {r && (
          <div className="space-y-3 rounded-xl border border-slate-200 p-3">
            {r.applied && <Alert tone="success">{t("inventory.legacy.done", { count: fmtNum(r.new) })}</Alert>}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {([["new", r.new], ["existing", r.existing], ["noSupplier", r.no_supplier], ["errors", r.errors]] as const).map(([k, v]) => (
                <div key={k} className="rounded-lg bg-slate-50 px-3 py-2"><div className="text-lg font-semibold tabular-nums">{fmtNum(v)}</div><div className="text-[0.7rem] uppercase text-slate-500">{t(`inventory.legacy.count.${k}`)}</div></div>
              ))}
            </div>
            <table className="w-full text-left text-xs">
              <thead className="text-slate-500"><tr><th className="py-1">{t("inventory.legacy.provider")}</th><th className="py-1 text-right">{t("inventory.loads.rows")}</th><th className="py-1">{t("inventory.loads.supplier")}</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {r.providers.map((p) => (
                  <tr key={p.provider}><td className="py-1">{p.provider}</td><td className="py-1 text-right tabular-nums">{fmtNum(p.rows)}</td>
                    <td className={cx("py-1", !p.supplier_name && "text-amber-700")}>{p.supplier_name ?? t("inventory.legacy.unmatched")}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {run.error && <Alert>{run.error.message}</Alert>}
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <Button variant="secondary" onClick={onClose}>{r?.applied ? t("common.close") : t("common.cancel")}</Button>
          {!r?.applied && (
            <Button variant={r ? "secondary" : "primary"} busy={run.isPending && run.variables === false} disabled={status.data?.configured === false} onClick={() => run.mutate(false)}>
              <DatabaseZap className="h-4 w-4" /> {t("inventory.legacy.check")}
            </Button>
          )}
          {r && !r.applied && <Button disabled={!r.new} busy={loading} onClick={() => run.mutate(true)}>{t("inventory.legacy.load", { count: fmtNum(r.new) })}</Button>}
        </div>
      </div>
    </Modal>
  );
}
