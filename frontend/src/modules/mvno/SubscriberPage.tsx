import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, Banknote, CalendarClock, CreditCard, Eye, Globe2, Mail, Phone, Trash2, Truck } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { MarketsLine } from "@/modules/network/MarketsPicker";
import { useAccountLinks } from "@/modules/network/scope";
import { Alert, Badge, Button, Card, Field, Modal, Select, Spinner, fmtDate, cx } from "@/ui";
import { FirmConfirm, PortKind, ROAMING, day, decimals, money, mvnoKeys, statusTone, termLabel, useMvnoChanged, useMvnoLinks, type PortRow, type Subscription } from "./mvno";
import { CodesDialog } from "./SimsPage";
import { MovePortDialog, StartPortDialog } from "./ports";

type Action = Schemas["MvnoActionIn"]["action"];

/** /mvno/subscribers/:id */
export function MvnoSubscriberPage() {
  const t = useT();
  const { id = "" } = useParams();
  const links = useMvnoLinks();
  const q = useQuery({ queryKey: mvnoKeys.subscriber(id), queryFn: () => call(api.GET("/api/v1/mvno/subscribers/{sub_id}", { params: { path: { sub_id: id } } })) });
  return (
    <div>
      <PageHeader refresh title={q.data?.msisdn ?? q.data?.number ?? t("mvno.subs.title")} subtitleIsData subtitle={q.data ? `${q.data.customer_name} · ${q.data.account_name}` : undefined}
        actions={<Link to={links.subscribers} className="text-sm font-medium text-slate-600 hover:text-slate-900">{t("mvno.back")}</Link>} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : <Body s={q.data} />}
    </div>
  );
}

function Body({ s }: { s: Subscription }) {
  const t = useT();
  const links = useAccountLinks();
  const changed = useMvnoChanged();
  const [dialog, setDialog] = useState<"port" | "pay" | "roam" | "end" | "codes" | "track" | null>(null);
  const [port, setPort] = useState<PortRow | null>(null);
  const act = useMutation({
    mutationFn: (x: { action: Action; note?: string; confirm?: string }) => call(api.POST("/api/v1/mvno/subscribers/{sub_id}/action", { params: { path: { sub_id: s.id } }, body: x })),
    onSuccess: () => { setDialog(null); changed(); },
  });
  const drop = useMutation({ mutationFn: (usage_id: string) => call(api.DELETE("/api/v1/mvno/subscribers/{sub_id}/usage/{usage_id}", { params: { path: { sub_id: s.id, usage_id } } })), onSuccess: changed });
  const open = !["ended", "ported_out", "cancelled"].includes(s.status);
  const using = ["active", "past_due", "suspended"].includes(s.status);
  const w = s.can_work;
  const err = act.error ?? drop.error;
  const figure = "text-2xl font-semibold tabular-nums text-slate-900";
  return (
    <div className="space-y-5">
      {err && !dialog && <Alert>{err.message}</Alert>}
      {s.needs && s.needs !== "port" && (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <span className="min-w-0 flex-1 font-medium">{t(`mvno.needs.${s.needs}`)}</span>
          {w && s.status === "awaiting_sim" && <Button busy={act.isPending} onClick={() => act.mutate({ action: "issue" })}>{t("mvno.act.issue")}</Button>}
          {w && s.status === "pending_kyc" && <Button busy={act.isPending} onClick={() => act.mutate({ action: "issue" })}>{t("mvno.act.issueKyc")}</Button>}
          {w && s.status === "shipping" && <><Button variant="secondary" onClick={() => setDialog("track")}><Truck className="size-4" />{t("mvno.act.tracking")}</Button><Button busy={act.isPending} onClick={() => act.mutate({ action: "activate" })}>{t("mvno.act.activate")}</Button></>}
          {w && ["past_due", "suspended"].includes(s.status) && <Button onClick={() => setDialog("pay")}><Banknote className="size-4" />{t("mvno.act.pay")}</Button>}
        </div>
      )}
      <div data-tour="mvno-sub-summary" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile icon={Phone} label={t(`mvno.form.${s.form}`)}><p className={figure}>{s.msisdn ?? "—"}</p><p className="mt-1 truncate font-mono text-xs text-slate-500">{s.iccid ?? t("mvno.noSim")}</p></Tile>
        <Tile icon={Globe2} label={s.plan_name}><p className={figure}>{money(s.price, s.currency)}</p><p className="mt-1 truncate text-xs text-slate-500">{termLabel(t, s.term)} · {s.allowance}</p></Tile>
        <Tile icon={CalendarClock} label={t(s.cancel_at_end ? "mvno.endsOn" : "mvno.renewsOn")}><p className={figure}>{day(s.period_end)}</p><p className="mt-1"><Badge tone={statusTone(s.status)}>{t(`mvno.status.${s.status}`)}</Badge>{s.mode === "test" && <> <Badge>{t("mvno.test")}</Badge></>}</p></Tile>
        <Tile icon={CreditCard} label={t("mvno.payment")}><p className={figure}>{t(s.auto_debit ? "mvno.autoDebit" : "mvno.byHand")}</p><p className="mt-1 truncate text-xs text-slate-500">{s.card ? `${s.card}${s.card_expires ? ` · ${s.card_expires}` : ""}` : t("mvno.noCard")}</p></Tile>
      </div>
      {open && (
        <div className="flex flex-wrap gap-2">
          {w && !s.port && <Button variant="secondary" onClick={() => setDialog("port")}><ArrowLeftRight className="size-4" />{t("mvno.port.start")}</Button>}
          {w && using && <Button variant="secondary" onClick={() => setDialog("roam")}><Globe2 className="size-4" />{t("mvno.act.roaming")}</Button>}
          {w && s.status === "active" && <Button variant="secondary" onClick={() => setDialog("pay")}><Banknote className="size-4" />{t("mvno.act.pay")}</Button>}
          {w && s.started_at && <Button variant="secondary" busy={act.isPending && act.variables?.action === "resend"} onClick={() => act.mutate({ action: "resend" })}><Mail className="size-4" />{t("mvno.act.resend")}</Button>}
          {s.can_see_codes && s.sim_codes.length > 0 && <Button variant="secondary" onClick={() => setDialog("codes")}><Eye className="size-4" />{t("mvno.codes.show")}</Button>}
          {w && s.auto_debit && <Button variant="secondary" onClick={() => act.mutate({ action: "auto_debit_off" })}>{t("mvno.act.autoOff")}</Button>}
          {w && using && <Button variant="secondary" onClick={() => act.mutate({ action: s.cancel_at_end ? "keep" : "cancel" })}>{t(s.cancel_at_end ? "mvno.act.keep" : "mvno.act.cancel")}</Button>}
          {w && <Button variant="danger" onClick={() => { act.reset(); setDialog("end"); }}>{t("mvno.act.end")}</Button>}
        </div>
      )}
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          {s.started_at && <MonthCard s={s} />}
          <Card title={t("mvno.bills")}>
            <div className="overflow-x-auto"><table className="w-full min-w-[34rem] text-sm">
              <thead className="text-left text-xs text-slate-500"><tr><th className="py-1.5 font-medium">{t("mvno.bill")}</th><th className="py-1.5 font-medium">{t("mvno.statusHead")}</th><th className="py-1.5 text-right font-medium">{t("mvno.amount")}</th><th className="py-1.5 text-right font-medium">{t("mvno.yourProfit")}</th></tr></thead>
              <tbody>{s.bills.map((b) => (
                <tr key={b.id} className="border-t border-slate-100 align-top">
                  <td className="py-2"><span className="font-medium">{b.number}</span><span className="block text-xs text-slate-500">{t(`mvno.billKind.${b.kind}`)} · {day(b.paid_at ?? b.created_at)}{b.recorded_by && ` · ${b.recorded_by}`}</span>{b.note && <span className="block text-xs text-slate-500">{b.note}</span>}</td>
                  <td className="py-2"><Badge tone={b.failure && b.status === "open" ? "red" : statusTone(b.status)}>{t(`mvno.billStatus.${b.status}`)}</Badge>{b.failure && b.status === "open" && <span className="mt-1 block text-xs text-red-700">{b.failure}{b.next_try_at && ` ${t("mvno.nextTry", { date: fmtDate(b.next_try_at) })}`}</span>}</td>
                  <td className="py-2 text-right font-semibold tabular-nums">{money(b.amount, b.currency)}{b.roaming_amount > 0 && <span className="block text-xs font-normal text-slate-500">{t("mvno.withRoaming", { amount: money(b.roaming_amount, b.currency) })}</span>}</td>
                  <td className="py-2 text-right tabular-nums text-emerald-700">{b.status === "paid" ? money(b.my_profit, b.currency) : "—"}</td>
                </tr>))}</tbody>
            </table></div>
          </Card>
          {(s.usage.length > 0 || s.roaming_waiting > 0) && (
            <Card title={t("mvno.usage")}>
              {s.roaming_waiting > 0 && <p className="mb-2 text-sm text-slate-600">{t("mvno.roamingWaiting", { amount: money(s.roaming_waiting, s.currency) })}</p>}
              <ul className="divide-y divide-slate-100 text-sm">{s.usage.map((u) => (
                <li key={u.id} className="flex items-center gap-3 py-2"><span className="w-24 text-slate-500">{day(u.used_on)}</span><span className="min-w-0 flex-1">{u.country_iso2} · {u.quantity} {t(`mvno.unit.${u.kind}`)}</span><span className="font-medium tabular-nums">{money(u.amount, u.currency)}</span>
                  {u.billed ? <Badge tone="green">{t("mvno.billed")}</Badge> : w && <button type="button" aria-label={t("common.remove")} onClick={() => drop.mutate(u.id)} className="text-slate-400 hover:text-red-600"><Trash2 className="size-4" /></button>}</li>))}</ul>
            </Card>
          )}
          {s.ports.length > 0 && (
            <Card title={t("mvno.ports.title")}>
              <ul className="divide-y divide-slate-100 text-sm">{s.ports.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center gap-3 py-2"><PortKind kind={p.kind} /><span className="font-medium tabular-nums">{p.msisdn}</span><Badge tone={statusTone(p.status)}>{t(`mvno.portStatus.${p.status}`)}</Badge><span className="flex-1 text-xs text-slate-500">{[p.operator, p.scheduled_on && day(p.scheduled_on), p.note].filter(Boolean).join(" · ")}</span>
                  {w && p.next.length > 0 && <Button variant="secondary" onClick={() => setPort(p)}>{t("mvno.port.next")}</Button>}</li>))}</ul>
            </Card>
          )}
        </div>
        <div className="space-y-4">
          <Card title={t("mvno.customer")}>
            <p className="font-medium"><Link className="text-brand" to={links.customer(s.customer_id)}>{s.customer_name}</Link></p><p className="text-sm text-slate-500">{s.customer_email}</p>
            <div className="mt-3 text-sm"><MarketsLine markets={s.countries} /></div>
            {s.delivery && <p className="mt-3 whitespace-pre-line text-sm text-slate-600">{["name", "line1", "line2", "city", "state", "postcode", "country"].map((k) => s.delivery?.[k] as string).filter(Boolean).join("\n")}</p>}
            {s.tracking && <p className="mt-2 text-sm">{t("mvno.tracking")}: <span className="font-mono">{s.tracking}</span></p>}
            {s.end_reason && <p className="mt-2 text-sm text-slate-600">{s.end_reason}</p>}
          </Card>
          <Card title={t("mvno.history")}>
            <ol className="max-h-96 space-y-3 overflow-y-auto text-sm">{s.events.map((e, i) => <li key={i} className="border-l-2 border-slate-200 pl-3"><p className="text-slate-800">{e.text}</p><p className="text-xs text-slate-400">{fmtDate(e.at)} · {e.actor}</p></li>)}</ol>
          </Card>
        </div>
      </div>
      {dialog === "port" && <StartPortDialog sub={s} onClose={() => setDialog(null)} />}
      {port && <MovePortDialog port={port} onClose={() => setPort(null)} />}
      {dialog === "pay" && <PayDialog s={s} onClose={() => setDialog(null)} />}
      {dialog === "roam" && <RoamDialog s={s} onClose={() => setDialog(null)} />}
      {dialog === "track" && <TrackDialog busy={act.isPending} error={act.error?.message} onSave={(note) => act.mutate({ action: "tracking", note })} onClose={() => setDialog(null)} />}
      {dialog === "codes" && <CodesDialog title={s.msisdn ?? s.number} load={() => call(api.POST("/api/v1/mvno/subscribers/{sub_id}/codes", { params: { path: { sub_id: s.id } } }))} onClose={() => setDialog(null)} />}
      {dialog === "end" && <FirmConfirm danger title={t("mvno.act.end")} intro={t("mvno.endIntro", { number: s.msisdn ?? s.number })} name={s.number} go={t("mvno.act.end")} busy={act.isPending} error={act.error?.message} onConfirm={() => act.mutate({ action: "end", confirm: s.number })} onClose={() => setDialog(null)} />}
    </div>
  );
}

function Tile({ icon: Icon, label, children }: { icon: typeof Phone; label: string; children: React.ReactNode }) {
  return <div className="min-w-0 rounded-2xl bg-white p-4 ring-1 ring-slate-200/80"><p className="mb-1.5 flex items-center gap-1.5 truncate text-xs font-medium text-slate-500"><Icon className="size-4 shrink-0" />{label}</p>{children}</div>;
}

/** This month's allowance and what is used of it, from the supplier's usage files. */
function MonthCard({ s }: { s: Subscription }) {
  const t = useT();
  const { month: m, plan: p } = s;
  const n = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 1 });
  const rows = [
    [t("mvno.data"), m.data_mb, p.data_mb, p.data_unlimited, (v: number) => (v >= 1024 ? `${+(v / 1024).toFixed(2)} GB` : `${n(v)} MB`)],
    [t("mvno.voice"), m.minutes, p.voice_minutes, p.voice_unlimited, (v: number) => t("mvno.min", { count: Math.round(v * 10) / 10 })],
    [t("mvno.sms"), m.sms, p.sms_count, p.sms_unlimited, n],
  ] as const;
  return (
    <Card title={t("mvno.month.title")}>
      <div className="grid gap-4 sm:grid-cols-3">{rows.map(([label, used, total, unlimited, show]) => (
        <div key={label}>
          <p className="text-xs text-slate-500">{label}</p>
          <p className="mt-0.5 text-2xl font-semibold tabular-nums text-slate-900">{show(used)}</p>
          <p className="text-xs text-slate-500">{unlimited ? t("mvno.unlimited") : t("mvno.month.of", { total: total ? show(total) : "0" })}</p>
          {!unlimited && !!total && <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100"><div className={cx("h-full rounded-full", used > total ? "bg-red-500" : "bg-brand")} style={{ width: `${Math.min(100, (used / total) * 100)}%` }} /></div>}
        </div>))}</div>
      <p className="mt-3 text-xs text-slate-500">{m.last_used_at ? t("mvno.month.last", { date: fmtDate(m.last_used_at) }) : t("mvno.month.none")}{m.end && ` ${t("mvno.month.until", { date: day(m.end) })}`}</p>
      {m.unpriced.length > 0 && <div className="mt-3"><Alert tone="info">{t("mvno.month.unpriced", { countries: m.unpriced.join(", ") })}</Alert></div>}
    </Card>
  );
}

function PayDialog({ s, onClose }: { s: Subscription; onClose: () => void }) {
  const t = useT();
  const changed = useMvnoChanged();
  const [note, setNote] = useState("");
  const due = s.bills.find((b) => b.status === "open");
  const go = useMutation({ mutationFn: () => call(api.POST("/api/v1/mvno/subscribers/{sub_id}/payment", { params: { path: { sub_id: s.id } }, body: { note } })), onSuccess: () => { changed(); onClose(); } });
  return (
    <Modal title={t("mvno.act.pay")} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); go.mutate(); }}>
        <p className="text-4xl font-semibold tabular-nums">{money(due ? due.amount : s.price + s.roaming_waiting, s.currency)}</p>
        <p className="text-sm text-slate-600">{t("mvno.payHint")}</p>
        <Field label={t("mvno.payNote")} name="note" required minLength={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        {go.error && <Alert>{go.error.message}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" busy={go.isPending}>{t("mvno.act.pay")}</Button></div>
      </form>
    </Modal>
  );
}

function TrackDialog({ busy, error, onSave, onClose }: { busy: boolean; error?: string; onSave: (n: string) => void; onClose: () => void }) {
  const t = useT();
  const [v, setV] = useState("");
  return (
    <Modal title={t("mvno.act.tracking")} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSave(v); }}>
      <Field label={t("mvno.tracking")} name="tracking" required maxLength={120} value={v} onChange={(e) => setV(e.target.value)} />{error && <Alert>{error}</Alert>}
      <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" busy={busy}>{t("common.save")}</Button></div></form></Modal>
  );
}

function RoamDialog({ s, onClose }: { s: Subscription; onClose: () => void }) {
  const t = useT();
  const changed = useMvnoChanged();
  const [f, setF] = useState({ country_iso2: "", kind: "data_mb" as (typeof ROAMING)[number], quantity: "", used_on: new Date().toISOString().slice(0, 10) });
  const go = useMutation({ mutationFn: () => call(api.POST("/api/v1/mvno/subscribers/{sub_id}/usage", { params: { path: { sub_id: s.id } }, body: f })), onSuccess: () => { changed(); onClose(); } });
  return (
    <Modal title={t("mvno.act.roaming")} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); go.mutate(); }}>
        <p className="text-sm text-slate-600">{t("mvno.roamHint")}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("mvno.countryCode")} name="country" required minLength={2} maxLength={2} placeholder="US" value={f.country_iso2} onChange={(e) => setF({ ...f, country_iso2: e.target.value.toUpperCase() })} />
          <Field label={t("mvno.usedOn")} name="used_on" type="date" required max={new Date().toISOString().slice(0, 10)} value={f.used_on} onChange={(e) => setF({ ...f, used_on: e.target.value })} />
          <Select label={t("mvno.usageKind")} name="kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as typeof f.kind })} options={ROAMING.map((k) => ({ value: k, label: t(`mvno.unitName.${k}`) }))} />
          <Field label={t("mvno.quantity")} name="quantity" required inputMode="decimal" value={f.quantity} onChange={(e) => setF({ ...f, quantity: decimals(e.target.value) })} trailing={<span className="pr-2 text-xs text-slate-400">{t(`mvno.unit.${f.kind}`)}</span>} />
        </div>
        {go.error && <Alert>{go.error.message}</Alert>}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button type="submit" busy={go.isPending}>{t("mvno.add")}</Button></div>
      </form>
    </Modal>
  );
}
