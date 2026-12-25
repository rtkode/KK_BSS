import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api, call } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button, Field, Modal, Select } from "@/ui";
import { FirmConfirm, Segments, useMvnoChanged, type PortRow, type Subscription, type SubscriptionRow } from "./mvno";

const today = () => new Date().toISOString().slice(0, 10);

/** Bring a customer's number in, or take it out: from their profile, or for them on a ticket. */
export function StartPortDialog({ sub, ticketId, onClose }: { sub: Subscription | SubscriptionRow; ticketId?: string; onClose: () => void }) {
  const t = useT();
  const changed = useMvnoChanged();
  const [kind, setKind] = useState<"in" | "out">("in");
  const [f, setF] = useState({ msisdn: "", operator: "", account_number: "", code: "", wanted_on: "", note: "" });
  const set = (x: Partial<typeof f>) => setF((o) => ({ ...o, ...x }));
  const go = useMutation({
    mutationFn: () => call(api.POST("/api/v1/mvno/customers/{customer_id}/subscriptions/{sub_id}/ports", {
      params: { path: { customer_id: sub.customer_id, sub_id: sub.id }, query: { ticket_id: ticketId } },
      body: { kind, msisdn: kind === "in" ? f.msisdn : null, operator: f.operator || null, account_number: kind === "in" ? f.account_number || null : null, code: kind === "in" ? f.code || null : null, wanted_on: f.wanted_on || null, note: f.note || null },
    })),
    onSuccess: () => { changed(); onClose(); },
  });
  return (
    <Modal title={t("mvno.port.start")} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); go.mutate(); }}>
        <p className="text-sm text-slate-600">{sub.plan_name} · {sub.msisdn ?? sub.number}</p>
        <Segments value={kind} onChange={setKind} label={t("mvno.port.start")} options={[{ value: "in", label: t("mvno.port.in") }, { value: "out", label: t("mvno.port.out") }]} />
        <p className="text-sm text-slate-500">{t(kind === "in" ? "mvno.port.inHint" : "mvno.port.outHint", { number: sub.msisdn ?? "" })}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          {kind === "in" && <Field label={t("mvno.port.number")} name="msisdn" required maxLength={24} placeholder="+44 7700 900123" value={f.msisdn} onChange={(e) => set({ msisdn: e.target.value })} />}
          <Field label={t(kind === "in" ? "mvno.port.from" : "mvno.port.to")} name="operator" required={kind === "in"} maxLength={80} value={f.operator} onChange={(e) => set({ operator: e.target.value })} />
          {kind === "in" && <><Field label={t("mvno.port.code")} name="code" maxLength={60} value={f.code} onChange={(e) => set({ code: e.target.value })} hint={t("mvno.port.codeHint")} />
            <Field label={t("mvno.port.account")} name="account_number" maxLength={60} value={f.account_number} onChange={(e) => set({ account_number: e.target.value })} /></>}
          <Field label={t("mvno.port.wanted")} name="wanted_on" type="date" min={today()} value={f.wanted_on} onChange={(e) => set({ wanted_on: e.target.value })} />
          <Field label={t("mvno.note")} name="note" maxLength={500} value={f.note} onChange={(e) => set({ note: e.target.value })} />
        </div>
        {go.error && <Alert>{go.error.message}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" busy={go.isPending} disabled={kind === "out" && !sub.msisdn}>{t("mvno.port.go")}</Button></div>
      </form>
    </Modal>
  );
}

/** The next step of a number transfer. */
export function MovePortDialog({ port, onClose }: { port: PortRow; onClose: () => void }) {
  const t = useT();
  const changed = useMvnoChanged();
  const [status, setStatus] = useState(port.next[0] ?? port.status);
  const [date, setDate] = useState(port.scheduled_on ?? port.wanted_on ?? "");
  const [code, setCode] = useState("");
  const [note, setNote] = useState("");
  const [firm, setFirm] = useState(false);
  const show = useMutation({ mutationFn: () => call(api.POST("/api/v1/mvno/ports/{port_id}/code", { params: { path: { port_id: port.id } } })) });
  const go = useMutation({
    mutationFn: (confirm: boolean) => call(api.POST("/api/v1/mvno/ports/{port_id}", {
      params: { path: { port_id: port.id } },
      body: { status: status as "submitted", scheduled_on: status === "scheduled" ? date || null : null, code: code || null, note: note || null, confirm },
    })),
    onSuccess: () => { changed(); onClose(); },
  });
  const submit = () => (port.kind === "out" && status === "completed" ? setFirm(true) : go.mutate(false));
  if (firm) return <FirmConfirm danger title={t("mvno.port.endTitle")} intro={t("mvno.port.endIntro", { number: port.msisdn })} name={port.msisdn} go={t("mvno.port.endGo")} busy={go.isPending} error={go.error?.message} onConfirm={() => go.mutate(true)} onClose={() => setFirm(false)} />;
  return (
    <Modal title={`${t(`mvno.port.${port.kind}`)} · ${port.msisdn}`} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <dl className="grid gap-x-6 gap-y-1 rounded-xl bg-slate-50 p-4 text-sm sm:grid-cols-2">
          {([[t("mvno.customer"), port.customer_name], [t(port.kind === "in" ? "mvno.port.from" : "mvno.port.to"), port.operator], [t("mvno.port.account"), port.account_number], [t("mvno.port.wanted"), port.wanted_on], [t("mvno.note"), port.note]] as const).filter(([, v]) => v).map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3"><dt className="text-slate-500">{k}</dt><dd className="text-right font-medium">{v}</dd></div>
          ))}
          {port.has_code && <div className="flex justify-between gap-3"><dt className="text-slate-500">{t("mvno.port.code")}</dt><dd className="font-mono font-medium">{show.data ? show.data.code : <button type="button" className="font-sans font-medium text-brand" onClick={() => show.mutate()}>{t("mvno.show")}</button>}</dd></div>}
        </dl>
        <Select label={t("mvno.port.step")} name="status" value={status} onChange={(e) => setStatus(e.target.value)} options={[...port.next].map((s) => ({ value: s, label: t(`mvno.portStatus.${s}`) }))} />
        {status === "scheduled" && <Field label={t("mvno.port.date")} name="scheduled_on" type="date" required min={today()} value={date} onChange={(e) => setDate(e.target.value)} />}
        {port.kind === "out" && ["submitted", "scheduled"].includes(status) && <Field label={t("mvno.port.outCode")} name="code" maxLength={60} hint={t("mvno.port.outCodeHint")} value={code} onChange={(e) => setCode(e.target.value)} />}
        <Field label={t(status === "rejected" ? "mvno.port.why" : "mvno.note")} name="note" required={status === "rejected"} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        {go.error && <Alert>{go.error.message}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" busy={go.isPending}>{t("common.save")}</Button></div>
      </form>
    </Modal>
  );
}
