import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CardSim, Check, ChevronLeft, ChevronRight, ClipboardCheck, DatabaseZap, Hash, KeyRound, Lock, Package, Plus, QrCode } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Modal, cx } from "@/ui";
import { SupplyTypePicker, firstSupply, supplierKeys } from "@/modules/suppliers/suppliers";
import { Segmented, today } from "@/modules/suppliers/rates";
import { STATUSES, SimStatusBadge, fmtNum, invKeys, offeredServices, useOptions, useServiceName, type Form, type SimDetail, type SimStatus } from "./inventory";

const input = "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30";

function Lbl({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return <label className={cx("block text-sm", className)}><span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>{children}</label>;
}

type SimForm = {
  iccid: string; supplier_id: string; form_factor: Form; service_type: "F" | "D"; supply_type: string; status: SimStatus;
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
    service_type: (s?.service_type as "F" | "D") ?? "D", supply_type: s?.supply_type ?? "", status: "available",
    msisdn: s?.msisdn ?? "", msisdn2: s?.msisdn2 ?? "", msisdn3: s?.msisdn3 ?? "", imsi: s?.imsi ?? "", imsi2: s?.imsi2 ?? "",
    imsi3: s?.imsi3 ?? "", subscription_id: s?.subscription_id ?? "", smdp_address: s?.smdp_address ?? "", eid: s?.eid ?? "",
    lot: s?.lot ?? "", unit_cost: s?.unit_cost != null ? String(s.unit_cost) : "", currency: s?.currency ?? "",
    received_on: s?.received_on ?? today(), expires_on: s?.expires_on ?? "", assigned_to: s?.assigned_to ?? "",
    tenant_id: s?.tenant_id ?? "", subscriber_id: s?.subscriber_id ?? "", order_ref: s?.order_ref ?? "", notes: s?.notes ?? "",
    activation_code: "", confirmation_code: "", pin1: "", puk1: "", pin2: "", puk2: "",
  };
}

const luhnOk = (d: string) => {
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
};
const cleanIccid = (s: string) => s.replace(/[\s-]/g, "").replace(/F$/i, "");
const smdpFrom = (code: string) => { const p = code.trim().split("$"); return p.length >= 3 && /^LPA:/i.test(p[0] ?? "") ? (p[1] ?? "") : ""; };
const LAST_KEY = "inv.addSim.last";
function loadLast(): Partial<SimForm> {
  try { return JSON.parse(localStorage.getItem(LAST_KEY) ?? "{}") as Partial<SimForm>; } catch { return {}; }
}
function saveLast(f: SimForm) {
  try { localStorage.setItem(LAST_KEY, JSON.stringify({ supplier_id: f.supplier_id, form_factor: f.form_factor, service_type: f.service_type })); } catch { /* not kept */ }
}
const STEPS = [
  { key: "sim", icon: CardSim },
  { key: "numbers", icon: Hash },
  { key: "codes", icon: KeyRound },
  { key: "stock", icon: Package },
  { key: "review", icon: ClipboardCheck },
] as const;
const HOLDER_STATUSES: SimStatus[] = ["reserved", "assigned", "active"];

/** Add one SIM by hand, or change one, one short step at a time. Codes are only sent when typed (empty keeps them). */
function SimEditor({ sim, onClose }: { sim?: SimDetail; onClose: () => void }) {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const options = useOptions();
  const serviceName = useServiceName();
  const [f, setF] = useState<SimForm>(() => (sim ? fromSim(sim) : { ...fromSim(), ...loadLast() }));
  const [clear, setClear] = useState<Set<string>>(new Set());
  const [step, setStep] = useState(0);
  const [seen, setSeen] = useState(sim ? STEPS.length - 1 : 0);
  const [more, setMore] = useState({ numbers: !!(sim?.msisdn2 || sim?.imsi2 || sim?.msisdn3 || sim?.imsi3), pin2: !!(sim?.secret_fields.includes("pin2") || sim?.secret_fields.includes("puk2")) });
  const [added, setAdded] = useState<string[]>([]);
  // An S2P profile's SIM: the ICCIDs of its other suppliers (slot 2 onwards).
  const [others, setOthers] = useState<string[]>([]);
  const set = <K extends keyof SimForm>(k: K, v: SimForm[K]) => setF((p) => ({ ...p, [k]: v }));
  const supplier = options.data?.suppliers.find((s) => s.id === f.supplier_id);
  const currency = f.currency || supplier?.currency || "";
  // Only the service types the supplier offers (D data only, F full service); a remembered
  // choice it doesn't offer falls back to the one it does.
  const offered = offeredServices(supplier);
  const serviceType = sim || offered.includes(f.service_type) ? f.service_type : offered[0] ?? "D";
  // A supplier of several types (travel, local, ...): the SIM says which; one type is used as is.
  const supply = f.supply_type && (supplier?.supply_types ?? []).includes(f.supply_type) ? f.supply_type : firstSupply(supplier?.supply_types);
  const slots = supplier?.slots ?? [];
  const otherIccids = slots.slice(1).map((_, i) => cleanIccid(others[i] ?? ""));
  const othersOk = otherIccids.every((x) => /^\d{18,22}$/.test(x)) && new Set([cleanIccid(f.iccid), ...otherIccids]).size === slots.length || slots.length < 2;

  // ICCID checks as you type, and whether it is already in stock.
  const iccid = cleanIccid(f.iccid);
  const iccidShape = /^\d{18,22}$/.test(iccid);
  const iccidLuhn = iccidShape && [19, 20].includes(iccid.length) ? luhnOk(iccid) : null;
  const existing = useQuery({
    queryKey: [...invKeys.all, "by-iccid", iccid],
    enabled: !sim && iccidShape,
    retry: false,
    staleTime: 10_000,
    queryFn: async () => {
      const r = await api.GET("/api/v1/inventory/sims/by-iccid/{iccid}", { params: { path: { iccid } } });
      return r.response.status === 404 ? null : (r.data ?? null);
    },
  });
  const duplicate = existing.data ?? null;

  const save = useMutation({
    mutationFn: () => {
      const secrets: Record<string, string> = {};
      for (const k of SECRET_KEYS) { if (f[k].trim()) secrets[k] = f[k].trim(); else if (clear.has(k)) secrets[k] = ""; }
      const holder = sim || HOLDER_STATUSES.includes(f.status);
      const body = {
        form_factor: f.form_factor, service_type: serviceType, supply_type: supply || null, msisdn: nul(f.msisdn), msisdn2: nul(f.msisdn2), msisdn3: nul(f.msisdn3),
        imsi: nul(f.imsi), imsi2: nul(f.imsi2), imsi3: nul(f.imsi3), subscription_id: nul(f.subscription_id),
        smdp_address: f.form_factor === "esim" ? nul(f.smdp_address) : null, eid: f.form_factor === "esim" ? nul(f.eid) : null,
        lot: nul(f.lot), unit_cost: nul(f.unit_cost.replace(",", ".")), currency: nul(currency),
        expires_on: nul(f.expires_on), assigned_to: holder ? nul(f.assigned_to) : null, tenant_id: holder ? nul(f.tenant_id) : null,
        subscriber_id: holder ? nul(f.subscriber_id) : null, order_ref: holder ? nul(f.order_ref) : null, notes: nul(f.notes),
        secrets: Object.keys(secrets).length ? secrets : null,
      };
      if (sim) {
        return call(api.PUT("/api/v1/inventory/sims/{sim_id}", { params: { path: { sim_id: sim.id } }, body: { ...body, received_on: f.received_on } as never }));
      }
      return call(api.POST("/api/v1/inventory/sims", { body: { ...body, iccid, more_iccids: slots.length > 1 ? otherIccids : [], supplier_id: f.supplier_id, status: f.status, received_on: f.received_on || null } as never }));
    },
  });

  const stepOk = [
    (!!sim || (iccidShape && !!f.supplier_id && !duplicate && !existing.isFetching && othersOk)) && !!supply,
    true, true,
    !!f.received_on,
    true,
  ];
  const canSave = stepOk.every(Boolean);
  const last = STEPS.length - 1;
  const stepKey = STEPS[step]?.key ?? "sim";
  const go = (n: number) => { if (n <= seen || sim) setStep(n); };
  const next = () => {
    if (!stepOk[step]) return;
    const n = Math.min(step + 1, last);
    setStep(n);
    setSeen((s) => Math.max(s, n));
  };
  const finish = (another: boolean) => {
    if (!canSave) return;
    save.mutate(undefined, {
      onSuccess: (s) => {
        void qc.invalidateQueries({ queryKey: invKeys.all });
        if (sim) { onClose(); return; }
        saveLast(f);
        if (another) {
          // Keep the supplier, types and stock details, start the next SIM.
          setAdded((a) => [s.iccid, ...a]);
          setF((p) => ({ ...fromSim(), supplier_id: p.supplier_id, form_factor: p.form_factor, service_type: p.service_type, status: p.status,
            lot: p.lot, unit_cost: p.unit_cost, currency: p.currency, received_on: p.received_on, expires_on: p.expires_on, tenant_id: p.tenant_id }));
          setMore({ numbers: false, pin2: false });
          setOthers([]);
          setStep(0);
          setSeen(0);
          save.reset();
          return;
        }
        onClose();
        nav(`/inventory/sims/${s.id}`);
      },
    });
  };
  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (step === last) finish(false); else next();
  };

  const field = (k: keyof SimForm, label: string, extra: React.InputHTMLAttributes<HTMLInputElement> & { mono?: boolean } = {}) => {
    const { mono, className, ...rest } = extra;
    return <Lbl label={label} className={className}><input value={f[k]} onChange={(e) => set(k, e.target.value as never)} className={cx(input, mono && "font-mono")} {...rest} /></Lbl>;
  };
  const secret = (k: (typeof SECRET_KEYS)[number], label: string, placeholder?: string, className?: string) => (
    <Lbl label={label} className={className}><SecretInput k={k} f={f} set={set} has={(x) => sim?.secret_fields.includes(x)} clear={clear} setClear={setClear} placeholder={placeholder} /></Lbl>
  );
  const typeOffered = !supplier || supplier.sim_types.length === 0 || supplier.sim_types.includes(f.form_factor);

  return (
    <Modal title={sim ? t("inventory.edit.title") : t("inventory.add.title")} onClose={onClose} wide>
      <form onSubmit={onSubmit} noValidate>
        {/* Steps */}
        <ol className="-mt-1 mb-5 flex items-center gap-1">
          {STEPS.map((s, i) => {
            const Icon = s.icon;
            const done = i < step || (i <= seen && i !== step);
            const reachable = !!sim || i <= seen;
            return (
              <li key={s.key} className="flex min-w-0 flex-1 items-center gap-1">
                <button type="button" disabled={!reachable} onClick={() => go(i)} aria-current={i === step ? "step" : undefined}
                  className={cx("flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 text-left transition", reachable && i !== step && "hover:bg-slate-50")}>
                  <span className={cx("grid size-7 shrink-0 place-items-center rounded-full text-xs font-semibold ring-1 transition",
                    i === step ? "bg-brand text-white ring-brand" : done ? "bg-brand/10 text-brand ring-brand/30" : "bg-white text-slate-400 ring-slate-200")}>
                    {done && i !== step ? <Check className="size-3.5" /> : <Icon className="size-3.5" />}
                  </span>
                  <span className={cx("hidden truncate text-xs font-medium sm:block", i === step ? "text-slate-900" : "text-slate-500")}>{t(`inventory.add.steps.${s.key}`)}</span>
                </button>
                {i < last && <span className={cx("h-px flex-1", i < seen ? "bg-brand/40" : "bg-slate-200")} />}
              </li>
            );
          })}
        </ol>

        <div className="mb-4">
          <h3 className="text-sm font-semibold text-slate-900">{t(`inventory.add.heads.${stepKey}`)}</h3>
          <p className="mt-0.5 text-xs text-slate-500">{t(`inventory.add.hints.${stepKey}`)}</p>
        </div>

        {added.length > 0 && step === 0 && (
          <div className="mb-4 flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800 ring-1 ring-emerald-200">
            <Check className="size-3.5" />{t("inventory.add.addedSoFar", { count: added.length, last: added[0] })}
          </div>
        )}

        <div className="-mx-1 max-h-[calc(100vh-21rem)] min-h-[220px] overflow-y-auto px-1 pb-1">
          {step === 0 && (
            <div className="space-y-4">
              {!sim ? (
                <>
                  <Lbl label={slots.length > 1 ? `ICCID 1 · ${slots[0]} *` : "ICCID *"}>
                    <input value={f.iccid} autoFocus inputMode="numeric" maxLength={30} onChange={(e) => set("iccid", e.target.value)}
                      className={cx(input, "py-2.5 font-mono text-base tracking-wide")} placeholder="8901260123456789020" />
                    <IccidHint iccid={iccid} shape={iccidShape} luhn={iccidLuhn} checking={existing.isFetching} duplicate={duplicate} />
                  </Lbl>
                  <Lbl label={`${t("inventory.import.supplier")} *`}>
                    <SupplierSelect value={f.supplier_id} onChange={(v) => {
                      const kinds = offeredServices(options.data?.suppliers.find((x) => x.id === v));
                      setF((p) => ({ ...p, supplier_id: v, service_type: kinds.includes(p.service_type) ? p.service_type : kinds[0] ?? "D" }));
                    }} className={input} suppliers={(options.data?.suppliers ?? []).filter((x) => x.kind !== "s2p_profile")} />
                    {(options.data?.suppliers ?? []).some((x) => x.kind === "s2p_profile") && <span className="mt-1 block text-xs text-slate-500">{t("inventory.s2pAdd.useOther")}</span>}
                  </Lbl>
                  <SupplyTypePicker types={supplier?.supply_types} value={supply} onChange={(v) => set("supply_type", v)} />
                  {slots.length > 1 && (
                    <div className="space-y-3 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
                      <p className="text-xs text-slate-600">{t("inventory.add.s2pHint", { count: slots.length })}</p>
                      {slots.slice(1).map((name, i) => {
                        const v = otherIccids[i] ?? "";
                        const bad = v !== "" && !/^\d{18,22}$/.test(v);
                        return (
                          <Lbl key={name} label={`ICCID ${i + 2} · ${name} *`}>
                            <input value={others[i] ?? ""} inputMode="numeric" maxLength={30} aria-invalid={bad}
                              onChange={(e) => setOthers((o) => { const n = [...o]; n[i] = e.target.value; return n; })}
                              className={cx(input, "font-mono tracking-wide", bad && "border-red-400 bg-red-50")} />
                          </Lbl>
                        );
                      })}
                    </div>
                  )}
                </>
              ) : (
                <div className="rounded-xl bg-slate-50 px-4 py-3 text-sm">
                  <div className="text-xs text-slate-500">ICCID</div>
                  <div className="font-mono text-base">{sim.iccid}</div>
                </div>
              )}
              {sim && <SupplyTypePicker types={supplier?.supply_types} value={supply} onChange={(v) => set("supply_type", v)} />}
              <div>
                <span className="mb-1.5 block text-xs font-medium text-slate-600">{t("inventory.import.simType")}</span>
                <div className="grid grid-cols-2 gap-3">
                  {(["esim", "psim"] as const).map((ff) => (
                    <button key={ff} type="button" aria-pressed={f.form_factor === ff} onClick={() => set("form_factor", ff)}
                      className={cx("flex items-center gap-3 rounded-xl border px-4 py-3 text-left transition",
                        f.form_factor === ff ? "border-brand bg-brand/5 ring-2 ring-brand/20" : "border-slate-200 hover:border-slate-300")}>
                      {ff === "esim" ? <QrCode className="size-5 text-brand" /> : <CardSim className="size-5 text-brand" />}
                      <span>
                        <span className="block text-sm font-semibold">{t(`inventory.form.${ff}`)}</span>
                        <span className="block text-xs text-slate-500">{t(`inventory.add.formHint.${ff}`)}</span>
                      </span>
                    </button>
                  ))}
                </div>
                {!typeOffered && supplier && <p className="mt-1.5 text-xs text-amber-700">{t("inventory.import.typeNotOffered", { name: supplier.name })}</p>}
              </div>
              <div>
                <span className="mb-1.5 block text-xs font-medium text-slate-600">{t("inventory.import.service")}</span>
                <Segmented label={t("inventory.import.service")} value={serviceType} onChange={(v) => set("service_type", v)}
                  options={offered.map((c) => ({ value: c, label: serviceName(c) }))} />
                {supplier && offered.length === 1 && (
                  <p className="mt-1.5 text-xs text-slate-500">{t("inventory.import.onlyService", { name: supplier.name, service: serviceName(offered[0] ?? "D") })}</p>
                )}
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                {field("msisdn", "MSISDN", { mono: true, autoFocus: true, inputMode: "tel", placeholder: "+447700900123" })}
                {field("subscription_id", t("inventory.sims.subscription"), { mono: true })}
                {field("imsi", "IMSI", { mono: true, inputMode: "numeric", maxLength: 15 })}
                {f.form_factor === "esim" && field("eid", "EID", { mono: true, inputMode: "numeric", maxLength: 32 })}
              </div>
              {more.numbers ? (
                <div className="grid gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-2">
                  {field("msisdn2", "MSISDN2", { mono: true, inputMode: "tel", autoFocus: true })}
                  {field("imsi2", "IMSI2", { mono: true, inputMode: "numeric", maxLength: 15 })}
                  {field("msisdn3", "MSISDN3", { mono: true, inputMode: "tel" })}
                  {field("imsi3", "IMSI3", { mono: true, inputMode: "numeric", maxLength: 15 })}
                </div>
              ) : (
                <MoreButton onClick={() => setMore({ ...more, numbers: true })}>{t("inventory.add.moreNumbers")}</MoreButton>
              )}
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div className="flex items-start gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                <Lock className="mt-0.5 size-3.5 shrink-0 text-slate-400" />{sim ? t("inventory.edit.codesHint") : t("inventory.add.codesHint")}
              </div>
              {f.form_factor === "esim" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Lbl label={t("inventory.fields.activation_code")} className="sm:col-span-2">
                    <SecretInput k="activation_code" f={f} set={(k, v) => {
                      set(k, v);
                      const host = smdpFrom(String(v));
                      if (host && (!f.smdp_address || f.smdp_address === smdpFrom(f.activation_code))) set("smdp_address", host);
                    }} has={(x) => sim?.secret_fields.includes(x)} clear={clear} setClear={setClear} placeholder="LPA:1$smdp.example.com$K2-4F7H2" autoFocus />
                    <span className="mt-1 block text-xs text-slate-500">{t("inventory.add.lpaHint")}</span>
                  </Lbl>
                  {field("smdp_address", t("inventory.fields.smdp_address"), { placeholder: "smdp.example.com" })}
                  {secret("confirmation_code", t("inventory.fields.confirmation_code"))}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                {secret("pin1", "PIN1", "0000")}
                {secret("puk1", "PUK1", "12345678")}
                {more.pin2 && secret("pin2", "PIN2")}
                {more.pin2 && secret("puk2", "PUK2")}
              </div>
              {!more.pin2 && <MoreButton onClick={() => setMore({ ...more, pin2: true })}>{t("inventory.add.morePins")}</MoreButton>}
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              {!sim && (
                <div>
                  <span className="mb-1.5 block text-xs font-medium text-slate-600">{t("inventory.add.startAs")}</span>
                  <div className="flex flex-wrap gap-2">
                    {(["available", "reserved", "assigned", "active"] as SimStatus[]).map((s) => (
                      <button key={s} type="button" aria-pressed={f.status === s} onClick={() => set("status", s)}
                        className={cx("rounded-full px-3 py-1.5 text-sm ring-1 transition", f.status === s ? "bg-brand text-white ring-brand" : "bg-white text-slate-700 ring-slate-200 hover:ring-slate-300")}>
                        {t(`inventory.status.${s}`)}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="grid gap-3 sm:grid-cols-3">
                {field("received_on", `${t("inventory.import.received")} *`, { type: "date" })}
                {field("expires_on", t("inventory.import.expires"), { type: "date" })}
                <Lbl label={t("inventory.fields.unit_cost")}>
                  <div className="flex">
                    <input value={f.unit_cost} inputMode="decimal" placeholder="0.00" onChange={(e) => set("unit_cost", e.target.value)} className={cx(input, "min-w-0 rounded-r-none")} />
                    <input value={f.currency} maxLength={3} aria-label={t("inventory.fields.currency")} placeholder={supplier?.currency ?? "USD"}
                      onChange={(e) => set("currency", e.target.value.toUpperCase())} className={cx(input, "rounded-l-none border-l-0 px-2 font-mono uppercase")} style={{ width: "4.25rem", flex: "none" }} />
                  </div>
                </Lbl>
              </div>
              <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
                {field("lot", t("inventory.fields.lot"))}
                {field("notes", t("inventory.fields.notes"), { maxLength: 2000 })}
              </div>
              {(sim || HOLDER_STATUSES.includes(f.status)) && (
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("inventory.detail.holder")}</div>
                  <AssignFields f={f} set={set} />
                </div>
              )}
            </div>
          )}

          {step === 4 && (
            <div className="space-y-3">
              <Review title={t("inventory.add.steps.sim")} onEdit={() => go(0)} rows={[
                [slots.length > 1 ? "ICCID 1" : "ICCID", sim?.iccid ?? iccid, true],
                ...(!sim && slots.length > 1 ? slots.slice(1).map((n, i) => [`ICCID ${i + 2} · ${n}`, otherIccids[i] ?? "", true] as [string, string, boolean]) : []),
                [t("inventory.import.supplier"), sim?.supplier_name ?? (supplier ? `${supplier.name} (${supplier.code})` : "")],
                [t("inventory.import.simType"), t(`inventory.form.${f.form_factor}`)],
                [t("inventory.import.service"), serviceName(serviceType)],
              ]} />
              <Review title={t("inventory.add.steps.numbers")} onEdit={() => go(1)} rows={[
                ["MSISDN", f.msisdn, true], [t("inventory.sims.subscription"), f.subscription_id, true], ["IMSI", f.imsi, true],
                ["EID", f.form_factor === "esim" ? f.eid : "", true], ["MSISDN2", f.msisdn2, true], ["IMSI2", f.imsi2, true],
                ["MSISDN3", f.msisdn3, true], ["IMSI3", f.imsi3, true],
              ]} />
              <Review title={t("inventory.add.steps.codes")} onEdit={() => go(2)} rows={[
                ...SECRET_KEYS.filter((k) => f[k].trim() || (sim?.secret_fields.includes(k) && !clear.has(k)) || clear.has(k))
                  .map((k) => [t(`inventory.fields.${k}`), f[k].trim() ? t("inventory.add.willSave") : clear.has(k) ? t("inventory.add.willRemove") : t("inventory.edit.stored")] as [string, string]),
                [t("inventory.fields.smdp_address"), f.form_factor === "esim" ? f.smdp_address : ""],
              ]} />
              <Review title={t("inventory.add.steps.stock")} onEdit={() => go(3)} rows={[
                [t("inventory.fields.status"), sim ? "" : t(`inventory.status.${f.status}`)],
                [t("inventory.import.received"), f.received_on], [t("inventory.import.expires"), f.expires_on], [t("inventory.fields.lot"), f.lot],
                [t("inventory.fields.unit_cost"), f.unit_cost ? `${f.unit_cost} ${currency}` : ""],
                [t("inventory.fields.tenant"), options.data?.tenants.find((x) => x.id === f.tenant_id)?.name ?? ""],
                [t("inventory.sims.assignedTo"), f.assigned_to], [t("inventory.fields.notes"), f.notes],
              ]} />
            </div>
          )}
        </div>

        {save.error && <div className="mt-4"><Alert>{save.error.message}</Alert></div>}
        <div className="mt-5 flex items-center gap-2 border-t border-slate-100 pt-4">
          {step > 0 ? (
            <Button type="button" variant="secondary" onClick={() => setStep(step - 1)}><ChevronLeft className="size-4" />{t("inventory.add.back")}</Button>
          ) : (
            <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          )}
          <span className="ml-1 hidden text-xs text-slate-400 sm:inline">{t("inventory.add.stepOf", { n: step + 1, total: STEPS.length })}</span>
          <div className="ml-auto flex gap-2">
            {(step === 1 || step === 2) && (
              <button type="button" onClick={next} className="rounded-xl px-3 py-2 text-sm font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800">{t("inventory.add.skip")}</button>
            )}
            {sim && step !== last && <Button type="button" variant="secondary" disabled={!canSave} busy={save.isPending} onClick={() => finish(false)}>{t("common.save")}</Button>}
            {step === last ? (
              <>
                {!sim && <Button type="button" variant="secondary" disabled={!canSave} busy={save.isPending} onClick={() => finish(true)}><Plus className="size-4" />{t("inventory.add.saveAnother")}</Button>}
                <Button type="submit" disabled={!canSave} busy={save.isPending}>{sim ? t("common.save") : t("inventory.add.save")}</Button>
              </>
            ) : (
              <Button type="submit" disabled={!stepOk[step]}>{t("inventory.add.next")}<ChevronRight className="size-4" /></Button>
            )}
          </div>
        </div>
      </form>
    </Modal>
  );
}

function IccidHint({ iccid, shape, luhn, checking, duplicate }: { iccid: string; shape: boolean; luhn: boolean | null; checking: boolean; duplicate: SimDetail | null }) {
  const t = useT();
  if (!iccid) return <span className="mt-1 block text-xs text-slate-500">{t("inventory.add.iccidHint")}</span>;
  if (!/^\d+$/.test(iccid)) return <span className="mt-1 block text-xs text-red-600">{t("inventory.add.iccidDigits")}</span>;
  if (!shape) return <span className="mt-1 block text-xs text-slate-500">{t("inventory.add.iccidLength", { count: iccid.length })}</span>;
  if (checking) return <span className="mt-1 block text-xs text-slate-500">{t("inventory.add.iccidChecking")}</span>;
  if (duplicate) {
    return (
      <span className="mt-1 block text-xs text-red-600">
        {t("inventory.add.iccidTaken", { supplier: duplicate.supplier_name ?? "" })}{" "}
        <Link to={`/inventory/sims/${duplicate.id}`} className="font-medium underline">{t("inventory.add.open")}</Link>
      </span>
    );
  }
  const warn = !iccid.startsWith("89") ? t("inventory.add.iccid89") : luhn === false ? t("inventory.add.iccidLuhn") : "";
  return warn
    ? <span className="mt-1 block text-xs text-amber-700">{warn}</span>
    : <span className="mt-1 flex items-center gap-1 text-xs text-emerald-700"><Check className="size-3.5" />{t("inventory.add.iccidOk", { count: iccid.length })}</span>;
}

function MoreButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline">
      <Plus className="size-4" />{children}
    </button>
  );
}

function Review({ title, rows, onEdit }: { title: string; rows: [string, string, boolean?][]; onEdit: () => void }) {
  const t = useT();
  const filled = rows.filter(([, v]) => v);
  return (
    <section className="rounded-xl ring-1 ring-slate-200">
      <header className="flex items-center justify-between px-4 pt-3">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h4>
        <button type="button" onClick={onEdit} className="text-xs font-medium text-brand hover:underline">{t("common.edit")}</button>
      </header>
      {filled.length ? (
        <dl className="grid gap-x-6 gap-y-1.5 px-4 pb-3 pt-2 text-sm sm:grid-cols-2">
          {filled.map(([k, v, mono]) => (
            <div key={k} className="flex min-w-0 justify-between gap-3">
              <dt className="shrink-0 text-slate-500">{k}</dt>
              <dd className={cx("truncate text-right text-slate-900", mono && "font-mono")}>{v}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="px-4 pb-3 pt-2 text-sm text-slate-400">{t("inventory.add.nothing")}</p>
      )}
    </section>
  );
}

function SecretInput({ k, f, set, has, clear, setClear, placeholder, autoFocus }: {
  k: (typeof SECRET_KEYS)[number]; f: SimForm; set: <K extends keyof SimForm>(k: K, v: SimForm[K]) => void; has: (k: string) => boolean | undefined;
  clear: Set<string>; setClear: (s: Set<string>) => void; placeholder?: string; autoFocus?: boolean;
}) {
  const t = useT();
  const stored = has(k) && !clear.has(k);
  return (
    <div className="flex gap-1.5">
      <input value={f[k]} autoFocus={autoFocus} autoComplete="off" spellCheck={false} onChange={(e) => set(k, e.target.value)} className={cx(input, "font-mono")}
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

type SupplierChoiceOpt = { id: string; name: string; code: string; kind?: string };

/** Suppliers first, then S2P profiles, so a SIM is added to the right kind of stock. */
export function SupplierSelect({ value, onChange, suppliers, className, placeholder }: {
  value: string; onChange: (v: string) => void; suppliers: SupplierChoiceOpt[]; className?: string; placeholder?: string;
}) {
  const t = useT();
  const plain = suppliers.filter((s) => s.kind !== "s2p_profile");
  const profiles = suppliers.filter((s) => s.kind === "s2p_profile");
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={className} aria-label={t("inventory.import.supplier")}>
      <option value="">{placeholder ?? t("inventory.import.pickSupplier")}</option>
      {profiles.length > 0 ? (
        <>
          <optgroup label={t("inventory.suppliersGroup")}>{plain.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}</optgroup>
          <optgroup label={t("inventory.s2pGroup")}>{profiles.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>
        </>
      ) : plain.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
    </select>
  );
}
