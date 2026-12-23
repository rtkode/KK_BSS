import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, CardSim, CircleHelp, Hand, Mail, MailX, Settings2, ShieldCheck, Timer, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { CountUp } from "@/app/CountUp";
import { useT } from "@/i18n";
import { Spinner, cx } from "@/ui";
import { EsimWhy } from "./EsimWhy";
import { useFmt } from "./widgets";

type Out = Schemas["AlarmsOut"];
type Alarm = Schemas["AlarmOut"];
type Mode = "auto" | "manual";

const KEY = ["esim-alarms"] as const;
const TIMERS = [5, 10, 15, 30, 60, 120];

export function useEsimAlarms(enabled = true) {
  return useQuery({
    queryKey: KEY, enabled, retry: false,
    queryFn: () => call(api.GET("/api/v1/esim-alarms")),
    refetchInterval: (q) => (q.state.error ? false : (q.state.data?.open.length ?? 0) > 0 ? 10_000 : 60_000),
  });
}

/** Seconds on the server's clock, ticking every second. */
function useServerNow(serverNow: string | undefined, fetchedAt: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const skew = serverNow ? new Date(serverNow).getTime() - fetchedAt : 0;
  return now + skew;
}

function clock(ms: number) {
  const s = Math.max(0, Math.round(Math.abs(ms) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(h ? 2 : 1, "0");
  return `${h ? `${h}:` : ""}${mm}:${String(sec).padStart(2, "0")}`;
}

/**
 * Paid orders for a new eSIM that got none. When any are open, a red alarm with a live timer per
 * order (automatic: the system issues the eSIM when it runs out; manual: a person does), "Issue
 * now", and the Automatic / Manual switch. With none open, a slim all-clear strip that still
 * holds the switch (left out when `onlyWhenOpen`, as on the one-screen key dashboard).
 */
export function EsimAlarms({ onlyWhenOpen = false, className }: { onlyWhenOpen?: boolean; className?: string }) {
  const t = useT();
  const q = useEsimAlarms();
  const d = q.data;
  const now = useServerNow(d?.now, q.dataUpdatedAt);
  const [setup, setSetup] = useState(false);
  if (!d) return null;
  const open = d.open;
  if (!open.length && onlyWhenOpen) return null;
  const s = d.settings;

  if (!open.length) {
    return (
      <section className={cx("shadow-card rounded-2xl border border-slate-200/80 bg-white px-4 py-3", className)} data-testid="esim-alarms-clear">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="flex size-8 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 ring-1 ring-emerald-200/70"><ShieldCheck className="size-4" /></span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-800">{t("esimAlarm.clearTitle")}</p>
            <p className="text-xs text-slate-500">
              {s.mode === "auto" ? t("esimAlarm.clearAuto", { minutes: s.minutes }) : t("esimAlarm.clearManual", { minutes: s.minutes })}
              {d.resolved_7d > 0 && <> · {t("esimAlarm.recovered", { count: d.resolved_7d })}</>}
            </p>
          </div>
          {d.can_manage && (
            <button type="button" onClick={() => setSetup((v) => !v)} aria-expanded={setup}
              className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 transition hover:bg-slate-50 hover:text-slate-900">
              <Settings2 className="size-3.5" />{t("esimAlarm.settings")}
            </button>
          )}
        </div>
        {setup && d.can_manage && <div className="mt-3 border-t border-slate-100 pt-3"><RescueSettings d={d} /></div>}
      </section>
    );
  }

  return (
    <section className={cx("esim-alarm relative overflow-hidden rounded-2xl border border-red-200 bg-white shadow-[0_10px_30px_-12px_rgba(220,38,38,0.35)]", className)}
      role="alert" data-testid="esim-alarms">
      <div aria-hidden className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-red-500 via-rose-500 to-amber-400" />
      <header className="flex flex-wrap items-center gap-x-5 gap-y-3 bg-gradient-to-br from-red-50 via-rose-50/60 to-white px-4 pb-3 pt-4 sm:px-5">
        <span className="relative flex size-11 shrink-0 items-center justify-center rounded-2xl bg-red-600 text-white shadow-lg shadow-red-600/30">
          <span aria-hidden className="absolute inset-0 animate-ping rounded-2xl bg-red-500/40 motion-reduce:animate-none" />
          <BellRing className="relative size-5" />
        </span>
        <div className="min-w-0">
          <p className="flex items-baseline gap-2">
            <span className="font-display text-4xl leading-none tabular-nums text-red-700"><CountUp value={open.length} /></span>
            <span className="text-sm font-semibold text-red-900">{t("esimAlarm.title", { count: open.length })}</span>
          </p>
          <p className="mt-1 text-xs text-red-800/80">
            {s.mail_customer ? t("esimAlarm.subMailed") : t("esimAlarm.subNotMailed")}
          </p>
        </div>
        <div className="ml-auto">{d.can_manage ? <RescueSettings d={d} compact /> : <ModeBadge mode={s.mode as Mode} minutes={s.minutes} />}</div>
      </header>
      <ul className="divide-y divide-slate-100">
        {open.map((a) => <AlarmRow key={a.id} a={a} now={now} canManage={d.can_manage} />)}
      </ul>
    </section>
  );
}

function ModeBadge({ mode, minutes }: { mode: Mode; minutes: number }) {
  const t = useT();
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-xs font-medium text-slate-700 ring-1 ring-slate-200">
      {mode === "auto" ? <Zap className="size-3.5 text-amber-500" /> : <Hand className="size-3.5 text-slate-500" />}
      {mode === "auto" ? t("esimAlarm.auto") : t("esimAlarm.manual")} · {t("esimAlarm.minutes", { minutes })}
    </span>
  );
}

function useSaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { mode: Mode; minutes: number; mail_customer: boolean }) => call(api.PUT("/api/v1/esim-alarms/settings", { body })),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}

/** Automatic / Manual, the timer and the customer email, for the signed-in account. */
function RescueSettings({ d }: { d: Out; compact?: boolean }) {
  const t = useT();
  const s = d.settings;
  const save = useSaveSettings();
  const put = (patch: Partial<{ mode: Mode; minutes: number; mail_customer: boolean }>) =>
    save.mutate({ mode: s.mode as Mode, minutes: s.minutes, mail_customer: s.mail_customer, ...patch });
  const minutes = TIMERS.includes(s.minutes) ? TIMERS : [...TIMERS, s.minutes].sort((a, b) => a - b);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div role="radiogroup" aria-label={t("esimAlarm.modeLabel")} className="inline-flex rounded-xl bg-slate-100 p-0.5 ring-1 ring-slate-200/70">
        {(["auto", "manual"] as const).map((m) => (
          <button key={m} type="button" role="radio" aria-checked={s.mode === m} disabled={save.isPending}
            onClick={() => s.mode !== m && put({ mode: m })}
            title={m === "auto" ? t("esimAlarm.autoHint") : t("esimAlarm.manualHint")}
            className={cx("inline-flex items-center gap-1.5 rounded-[0.6rem] px-3 py-1.5 text-xs font-semibold transition",
              s.mode === m ? (m === "auto" ? "bg-white text-amber-700 shadow-sm ring-1 ring-amber-200" : "bg-white text-slate-800 shadow-sm ring-1 ring-slate-200") : "text-slate-500 hover:text-slate-800")}>
            {m === "auto" ? <Zap className="size-3.5" /> : <Hand className="size-3.5" />}
            {m === "auto" ? t("esimAlarm.auto") : t("esimAlarm.manual")}
          </button>
        ))}
      </div>
      <label className="inline-flex items-center gap-1.5 rounded-xl bg-white px-2.5 py-1 text-xs text-slate-600 ring-1 ring-slate-200">
        <Timer className="size-3.5 text-slate-400" />
        <span className="sr-only">{t("esimAlarm.timer")}</span>
        <select value={s.minutes} disabled={save.isPending} onChange={(e) => put({ minutes: Number(e.target.value) })}
          className="cursor-pointer bg-transparent py-0.5 pr-1 text-xs font-medium text-slate-800 outline-none">
          {minutes.map((m) => <option key={m} value={m}>{t("esimAlarm.minutes", { minutes: m })}</option>)}
        </select>
      </label>
      <button type="button" disabled={save.isPending} onClick={() => put({ mail_customer: !s.mail_customer })} aria-pressed={s.mail_customer}
        title={t("esimAlarm.mailHint")}
        className={cx("inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium ring-1 transition",
          s.mail_customer ? "bg-white text-slate-700 ring-slate-200 hover:bg-slate-50" : "bg-slate-50 text-slate-400 ring-slate-200 line-through")}>
        {s.mail_customer ? <Mail className="size-3.5" /> : <MailX className="size-3.5" />}{t("esimAlarm.mailCustomer")}
      </button>
      {!s.own && s.from_account && <span className="text-[11px] text-slate-400">{t("esimAlarm.inherited", { account: s.from_account })}</span>}
      {save.error && <span className="text-xs text-red-600">{save.error.message}</span>}
    </div>
  );
}

function Ring({ part, tone }: { part: number; tone: string }) {
  const r = 16;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 40 40" className="size-11 -rotate-90" aria-hidden>
      <circle cx="20" cy="20" r={r} fill="none" strokeWidth="4" className="stroke-slate-100" />
      <circle cx="20" cy="20" r={r} fill="none" strokeWidth="4" strokeLinecap="round" className={cx("transition-[stroke-dashoffset] duration-1000 ease-linear", tone)}
        strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(1, Math.max(0, part)))} />
    </svg>
  );
}

function AlarmRow({ a, now, canManage }: { a: Alarm; now: number; canManage: boolean }) {
  const t = useT();
  const f = useFmt();
  const qc = useQueryClient();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [why, setWhy] = useState(false);
  const issue = useMutation({
    mutationFn: () => call(api.POST("/api/v1/esim-alarms/{alarm_id}/issue", { params: { path: { alarm_id: a.id } } })),
    onSuccess: (r) => {
      setMsg({ ok: r.ok, text: r.ok ? t("esimAlarm.issued", { iccid: r.alarm.iccid ?? "" }) : r.message });
      qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => setMsg({ ok: false, text: e.message }),
  });
  const mode = useMutation({
    mutationFn: (m: Mode) => call(api.PUT("/api/v1/esim-alarms/{alarm_id}/mode", { params: { path: { alarm_id: a.id } }, body: { mode: m } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });

  const due = new Date(a.due_at).getTime();
  const start = new Date(a.last_try_at ?? a.raised_at).getTime();
  const left = due - now;
  const total = Math.max(1, due - start);
  const auto = a.mode === "auto";
  const overdue = left <= 0;
  const waited = now - new Date(a.paid_at ?? a.raised_at).getTime();
  const tone = overdue ? (auto ? "stroke-amber-500" : "stroke-red-500") : auto ? "stroke-amber-400" : "stroke-slate-400";

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5" data-testid="esim-alarm-row">
      <div className="relative shrink-0">
        <Ring part={overdue ? 1 : left / total} tone={tone} />
        <span className="absolute inset-0 flex items-center justify-center">
          {overdue && auto ? <Spinner className="size-4 text-amber-600" /> : auto ? <Zap className="size-4 text-amber-500" /> : <Hand className="size-4 text-slate-500" />}
        </span>
      </div>
      <div className="w-36 shrink-0">
        <p className={cx("font-mono text-lg font-semibold leading-none tabular-nums", overdue ? (auto ? "text-amber-700" : "text-red-600") : "text-slate-900")}>
          {overdue ? (auto ? t("esimAlarm.tryingNow") : `+${clock(left)}`) : clock(left)}
        </p>
        <p className="mt-1 text-[11px] font-medium uppercase tracking-wide text-slate-400">
          {overdue ? (auto ? t("esimAlarm.autoDue") : t("esimAlarm.overdue")) : auto ? t("esimAlarm.autoIn") : t("esimAlarm.manualIn")}
        </p>
      </div>
      <div className="min-w-0 flex-1 basis-56">
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          {a.customer_id
            ? <Link to={`/customers/${a.customer_id}`} className="font-semibold text-slate-900 hover:underline">{a.customer_email}</Link>
            : <span className="font-semibold text-slate-900">{a.customer_email}</span>}
          <span className="font-mono text-xs text-slate-500">{a.order_number}</span>
          {a.order_mode === "test" && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-500">{t("esimAlarm.test")}</span>}
        </p>
        <p className="mt-0.5 truncate text-xs text-slate-500">
          <CardSim className="mr-1 inline size-3.5 -translate-y-px text-slate-400" />
          {a.plan_name}{a.supplier_name ? ` · ${a.supplier_name}` : ""} · {a.total}
          {!a.own_account && <> · <span className="font-medium text-slate-700">{a.account_name}</span></>}
        </p>
        <p className="mt-0.5 text-xs text-slate-500">
          {t("esimAlarm.waiting", { time: clock(waited) })}
          {a.attempts > 0 && <> · {t("esimAlarm.attempts", { count: a.attempts })}</>}
          {a.customer_mailed_at ? <> · <span className="text-emerald-700">{t("esimAlarm.mailed", { ago: f.ago(a.customer_mailed_at) })}</span></> : null}
        </p>
        {a.held_iccid && (
          <p className="mt-0.5 text-xs text-slate-500" data-testid="esim-alarm-held">
            {t("esimAlarm.held", { iccid: `…${a.held_iccid.slice(-6)}`, order: a.held_order ?? "", this: a.order_number })}
          </p>
        )}
        {msg && msg.text !== a.last_result && <p className={cx("mt-1 text-xs font-medium", msg.ok ? "text-emerald-700" : "text-red-700")}>{msg.text}</p>}
        <button type="button" onClick={() => setWhy(true)} data-testid="esim-why-open"
          className="group mt-1.5 inline-flex max-w-full items-center gap-1.5 rounded-lg bg-red-50 px-2 py-1 text-left text-xs text-red-800 ring-1 ring-red-200 transition hover:bg-red-100">
          <CircleHelp className="size-3.5 shrink-0" />
          {a.last_result && <span className="truncate">{a.last_result}</span>}
          <span className="shrink-0 font-semibold underline decoration-red-300 underline-offset-2 group-hover:decoration-red-600">{t("esimAlarm.why")}</span>
        </button>
        {why && <EsimWhy alarmId={a.id} onClose={() => setWhy(false)} />}
      </div>
      {canManage && (
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" disabled={mode.isPending} onClick={() => mode.mutate(auto ? "manual" : "auto")}
            title={auto ? t("esimAlarm.toManual") : t("esimAlarm.toAuto")}
            className={cx("inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium ring-1 transition",
              auto ? "bg-amber-50 text-amber-800 ring-amber-200 hover:bg-amber-100" : "bg-slate-50 text-slate-700 ring-slate-200 hover:bg-slate-100")}>
            {auto ? <Zap className="size-3.5" /> : <Hand className="size-3.5" />}{auto ? t("esimAlarm.auto") : t("esimAlarm.manual")}
          </button>
          <button type="button" disabled={issue.isPending} onClick={() => { setMsg(null); issue.mutate(); }}
            className="btn-primary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white transition hover:brightness-110 disabled:opacity-60">
            {issue.isPending ? <Spinner className="size-3.5" /> : <CardSim className="size-3.5" />}{t("esimAlarm.issueNow")}
          </button>
        </div>
      )}
    </li>
  );
}
