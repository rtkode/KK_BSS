import { useMutation } from "@tanstack/react-query";
import { Bot, Mail, Save } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Check, Spinner, cx } from "@/ui";
import { PowerOffNotice, PowerSwitch } from "./PowerSwitch";
import { AGENT_ICON, LANES, checkHint, useAutomationChanged, useOverview, type Agent, type Overview, type Report } from "./automation";

const INTERVALS = [5, 10, 15, 30, 60, 120, 360, 1440];

/** /automation/settings — switch agents and their sub-tasks on or off, set limits and email alerts. */
export function AgentSettingsPage() {
  const t = useT();
  const q = useOverview();
  const { hash } = useLocation();
  useEffect(() => {
    if (!hash || !q.data) return;
    document.getElementById(`agent-${hash.slice(1)}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [hash, q.data]);
  const d = q.data;
  return (
    <div>
      <PageHeader title={t("automation.settings.title")} subtitle={t("automation.settings.subtitle")} actions={d && <PowerSwitch d={d} />} />
      {q.isPending ? <Spinner /> : q.error ? <Alert>{q.error.message}</Alert> : d && (
        <div className="space-y-5">
          <PowerOffNotice d={d} />
          <EmailCard d={d} />
          {LANES.map((lane) => {
            const list = d.agents.filter((a) => a.lane === lane);
            if (!list.length) return null;
            return (
              <section key={lane}>
                <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-400">{t(`automation.lanes.${lane}`)}</h2>
                <div data-tour="automation-agents" className="grid gap-4 xl:grid-cols-2">{list.map((a) => <AgentCard key={a.key} a={a} canManage={d.can_manage} />)}</div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function EmailCard({ d }: { d: Overview }) {
  const t = useT();
  const changed = useAutomationChanged();
  const [on, setOn] = useState(d.settings.email_on);
  const [level, setLevel] = useState(d.settings.email_min_severity);
  const [extra, setExtra] = useState(d.settings.extra_emails.join("\n"));
  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/automation/settings", {
      body: { email_on: on, email_min_severity: level as "critical", extra_emails: extra.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean) },
    })),
    onSuccess: () => void changed(),
  });
  return (
    <section data-tour="automation-email" className="shadow-card rounded-2xl border border-slate-200/80 bg-white p-5">
      <header className="mb-4 flex items-center gap-3">
        <span className="flex size-10 items-center justify-center rounded-xl bg-violet-50 text-violet-700"><Mail className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-slate-900">{t("automation.settings.emailTitle")}</h2>
          <p className="text-xs text-slate-500">{t("automation.settings.emailHint")}</p>
        </div>
      </header>
      {!d.settings.allowed && <div className="mb-3"><Alert tone="info">{t("automation.settings.emailNotAllowed")}</Alert></div>}
      {!d.settings.network && <div className="mb-3"><Alert tone="info">{t("automation.settings.networkOff")}</Alert></div>}
      <div className="grid gap-4 md:grid-cols-3">
        <div className="space-y-3">
          <Check label={t("automation.settings.emailOn")} checked={on} onChange={setOn} disabled={!d.can_manage} />
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">{t("automation.settings.level")}</span>
            <select value={level} disabled={!d.can_manage || !on} onChange={(e) => setLevel(e.target.value)} className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm">
              {["critical", "warning", "info"].map((s) => <option key={s} value={s}>{t(`automation.settings.levelOpt.${s}`)}</option>)}
            </select>
          </label>
        </div>
        <label className="block text-sm md:col-span-2">
          <span className="mb-1 block font-medium text-slate-700">{t("automation.settings.extra")}</span>
          <textarea rows={3} value={extra} disabled={!d.can_manage || !on} onChange={(e) => setExtra(e.target.value)} placeholder="ops@example.com"
            className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm" />
          <span className="mt-1 block text-xs text-slate-500">{t("automation.settings.extraHint")}</span>
        </label>
      </div>
      {save.error && <div className="mt-3"><Alert>{save.error.message}</Alert></div>}
      {save.isSuccess && <div className="mt-3"><Alert tone="success">{t("automation.settings.saved")}</Alert></div>}
      {d.can_manage && <div className="mt-4 flex justify-end"><Button busy={save.isPending} onClick={() => save.mutate()}><Save className="size-4" />{t("common.save")}</Button></div>}
    </section>
  );
}

type ReportDraft = { email_on: boolean; send_at: string; day: "today" | "yesterday"; timezone: string; emails: string; team: boolean };
type Draft = { enabled: boolean; interval: number; checks: Record<string, { on: boolean; limits: Record<string, number> }>; report: ReportDraft | null };
const BROWSER_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const reportDraftOf = (r: Report): ReportDraft => ({
  email_on: r.email_on, send_at: r.send_at, day: r.day === "yesterday" ? "yesterday" : "today",
  // Never saved yet: the browser's zone is the likeliest one.
  timezone: !r.last_sent && r.timezone === "UTC" && !r.emails.length ? BROWSER_TZ : r.timezone,
  emails: r.emails.join("\n"), team: r.team,
});
const draftOf = (a: Agent): Draft => ({
  enabled: a.enabled,
  interval: a.interval_minutes,
  checks: Object.fromEntries(a.checks.map((c) => [c.key, { on: c.on, limits: Object.fromEntries(c.limits.map((l) => [l.key, l.value])) }])),
  report: a.report ? reportDraftOf(a.report) : null,
});
const splitEmails = (v: string) => [...new Set(v.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))];
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
function zones(): string[] {
  try { return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone"); } catch { return ["UTC"]; }
}

function AgentCard({ a, canManage }: { a: Agent; canManage: boolean }) {
  const t = useT();
  const changed = useAutomationChanged();
  const [draft, setDraft] = useState<Draft>(() => draftOf(a));
  useEffect(() => setDraft(draftOf(a)), [a]);
  const save = useMutation({
    mutationFn: () => call(api.PUT("/api/v1/automation/agents/{key}", {
      params: { path: { key: a.key } },
      body: {
        enabled: draft.enabled, interval_minutes: draft.interval, checks: draft.checks,
        ...(draft.report ? { report: { ...draft.report, emails: splitEmails(draft.report.emails) } } : {}),
      },
    })),
    onSuccess: () => void changed(),
  });
  const Icon = AGENT_ICON[a.key] ?? Bot;
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(a));
  const setCheck = (k: string, patch: Partial<{ on: boolean; limits: Record<string, number> }>) =>
    setDraft((d) => ({ ...d, checks: { ...d.checks, [k]: { ...d.checks[k]!, ...patch } } }));
  const disabled = !canManage || !a.available;
  const badEmails = draft.report ? splitEmails(draft.report.emails).filter((e) => !EMAIL.test(e)) : [];
  return (
    <section id={`agent-${a.key}`} className={cx("shadow-card scroll-mt-24 rounded-2xl border border-slate-200/80 bg-white p-5", !draft.enabled && "opacity-80")}>
      <header className="mb-3 flex items-start gap-3">
        <span className="brand-tile-soft flex size-10 shrink-0 items-center justify-center rounded-xl"><Icon className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold text-slate-900">{t(`automation.agent.${a.key}.name`)}</h3>
          <p className="text-xs text-slate-500">{t(`automation.agent.${a.key}.long`)}</p>
        </div>
        {!a.available ? <Badge>{t("automation.state.moduleOff")}</Badge> : (
          <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 text-xs font-medium text-slate-600">
            <input type="checkbox" role="switch" className="peer sr-only" checked={draft.enabled} disabled={disabled} onChange={(e) => setDraft((d) => ({ ...d, enabled: e.target.checked }))} />
            <span className="relative h-5 w-9 rounded-full bg-slate-300 transition after:absolute after:left-0.5 after:top-0.5 after:size-4 after:rounded-full after:bg-white after:transition peer-checked:bg-emerald-500 peer-checked:after:translate-x-4" />
            {draft.enabled ? t("automation.settings.on") : t("automation.settings.off")}
          </label>
        )}
      </header>
      <label className="mb-3 flex items-center gap-2 text-xs text-slate-600">
        {t("automation.settings.every")}
        <select value={draft.interval} disabled={disabled || !draft.enabled} onChange={(e) => setDraft((d) => ({ ...d, interval: Number(e.target.value) }))} className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs">
          {[...new Set([...INTERVALS, draft.interval])].sort((x, y) => x - y).map((m) => <option key={m} value={m}>{m >= 60 ? t("automation.settings.hours", { count: m / 60 }) : t("automation.settings.minutes", { count: m })}</option>)}
        </select>
      </label>
      <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200/80">
        {a.checks.map((c) => {
          const dc = draft.checks[c.key]!;
          const shown = { ...c, limits: c.limits.map((l) => ({ ...l, value: dc.limits[l.key] ?? l.value })) };
          return (
            <li key={c.key} className="px-3.5 py-3">
              <Check label={t(`automation.checks.${a.key}.${c.key}.name`)} hint={checkHint(t, a.key, shown)} checked={dc.on} disabled={disabled || !draft.enabled}
                onChange={(on) => setCheck(c.key, { on })} />
              {c.limits.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-3 pl-6">
                  {c.limits.map((l) => (
                    <label key={l.key} className="flex items-center gap-1.5 text-xs text-slate-600">
                      {t(`automation.limits.${l.key}`)}
                      <input type="number" min={l.min} max={l.max} value={dc.limits[l.key] ?? l.value} disabled={disabled || !draft.enabled || !dc.on}
                        onChange={(e) => setCheck(c.key, { limits: { ...dc.limits, [l.key]: Number(e.target.value) } })}
                        className="w-20 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs tabular-nums" />
                    </label>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {draft.report && a.report && (
        <ReportFields r={draft.report} saved={a.report} disabled={disabled || !draft.enabled} bad={badEmails}
          onChange={(patch) => setDraft((d) => ({ ...d, report: { ...d.report!, ...patch } }))} />
      )}
      {save.error && <div className="mt-3"><Alert>{save.error.message}</Alert></div>}
      {canManage && a.available && (
        <div className="mt-3 flex items-center justify-end gap-2">
          {dirty && <Button variant="secondary" onClick={() => setDraft(draftOf(a))}>{t("common.cancel")}</Button>}
          <Button busy={save.isPending} disabled={!dirty || badEmails.length > 0} onClick={() => save.mutate()}><Save className="size-4" />{t("common.save")}</Button>
        </div>
      )}
    </section>
  );
}

/** A report agent's daily email: on or off, when, for which day, and to whom. */
function ReportFields({ r, saved, disabled, bad, onChange }: {
  r: ReportDraft; saved: Report; disabled: boolean; bad: string[]; onChange: (patch: Partial<ReportDraft>) => void;
}) {
  const t = useT();
  const list = useMemo(() => { const z = zones(); return z.includes(r.timezone) ? z : [r.timezone, ...z]; }, [r.timezone]);
  const off = disabled || !r.email_on;
  const field = "w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm";
  return (
    <div data-tour="automation-report" className="mt-3 rounded-xl border border-violet-200 bg-violet-50/40 p-3.5">
      <div className="mb-3 flex items-center gap-2">
        <Mail className="size-4 text-violet-700" />
        <h4 className="text-sm font-semibold text-slate-900">{t("automation.settings.reportTitle")}</h4>
      </div>
      <Check label={t("automation.settings.reportOn")} checked={r.email_on} disabled={disabled} onChange={(email_on) => onChange({ email_on })} />
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <label className="block text-xs">
          <span className="mb-1 block font-medium text-slate-700">{t("automation.settings.sendAt")}</span>
          <input type="time" value={r.send_at} disabled={off} onChange={(e) => onChange({ send_at: e.target.value || r.send_at })} className={field} />
        </label>
        <label className="block text-xs sm:col-span-2">
          <span className="mb-1 block font-medium text-slate-700">{t("automation.settings.zone")}</span>
          <select value={r.timezone} disabled={off} onChange={(e) => onChange({ timezone: e.target.value })} className={field}>
            {list.map((z) => <option key={z} value={z}>{z.replaceAll("_", " ")}</option>)}
          </select>
        </label>
        <label className="block text-xs sm:col-span-3">
          <span className="mb-1 block font-medium text-slate-700">{t("automation.settings.day")}</span>
          <select value={r.day} disabled={off} onChange={(e) => onChange({ day: e.target.value as ReportDraft["day"] })} className={field}>
            {(["today", "yesterday"] as const).map((d) => <option key={d} value={d}>{t(`automation.settings.dayOpt.${d}`)}</option>)}
          </select>
        </label>
        <label className="block text-xs sm:col-span-3">
          <span className="mb-1 block font-medium text-slate-700">{t("automation.settings.reportEmails")}</span>
          <textarea rows={3} value={r.emails} disabled={off} onChange={(e) => onChange({ emails: e.target.value })} placeholder={"sales@example.com\nceo@example.com"}
            className={cx(field, bad.length > 0 && "border-red-400")} />
          <span className="mt-1 block text-slate-500">{t("automation.settings.reportEmailsHint")}</span>
          {bad.length > 0 && <span className="mt-1 block text-red-600">{t("automation.settings.reportBadEmail", { v: bad.join(", ") })}</span>}
        </label>
      </div>
      <div className="mt-2"><Check label={t("automation.settings.reportTeam")} checked={r.team} disabled={off} onChange={(team) => onChange({ team })} /></div>
      <p className="mt-2 text-xs text-slate-500">
        {t("automation.settings.reportRecipients", { count: saved.recipients })}
        {saved.last_sent && ` ${t("automation.settings.reportLastSent", { day: saved.last_sent })}`}
      </p>
    </div>
  );
}
