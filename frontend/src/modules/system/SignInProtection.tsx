import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Fingerprint, Gauge, Globe, Lock, MailWarning, MonitorSmartphone, Puzzle, ShieldAlert, Smartphone, Timer, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { api, call, type Schemas } from "@/api/client";
import { Alert, Badge, Button, Card, Field, Spinner, cx, fmtDate } from "@/ui";
import { ConfirmCodeField } from "@/modules/auth/ConfirmCodeField";
import { useT } from "@/i18n";

type Policy = Schemas["SignInPolicy"];
const KEY = ["system-security-policy"] as const;
const FAILED = ["system-security-failed"] as const;

function Switch({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
      className={cx("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition", on ? "bg-emerald-500" : "bg-slate-300")}>
      <span className={cx("inline-block h-5 w-5 rounded-full bg-white shadow transition", on ? "translate-x-5" : "translate-x-0.5")} />
    </button>
  );
}

/** One protection: icon, name, what it does, its switch, and its settings while on. */
function Row({ icon: Icon, title, text, on, onChange, children }: {
  icon: LucideIcon; title: string; text: string; on: boolean; onChange: (on: boolean) => void; children?: ReactNode;
}) {
  return (
    <div className={cx("rounded-2xl border p-4 transition", on ? "border-emerald-200 bg-emerald-50/40" : "border-slate-200 bg-white")}>
      <div className="flex items-start gap-3.5">
        <span className={cx("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl", on ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500")}>
          <Icon className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-medium text-slate-900">{title}</p>
          <p className="mt-0.5 text-sm text-slate-500">{text}</p>
        </div>
        <Switch on={on} onChange={onChange} label={title} />
      </div>
      {on && children && <div className="mt-4 grid gap-3 pl-[3.375rem] sm:grid-cols-2 lg:grid-cols-4">{children}</div>}
    </div>
  );
}

function Num({ label, value, onChange, min, max }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number }) {
  return <Field label={label} type="number" min={min} max={max} value={String(value)} onChange={(e) => onChange(Number(e.target.value))} />;
}

const same = (a: Policy, b: Policy) => JSON.stringify(a) === JSON.stringify(b);

/** Settings > Security: the sign-in protections, each with its own switch. */
export function SignInProtection() {
  const t = useT();
  const qc = useQueryClient();
  const state = useQuery({ queryKey: KEY, queryFn: () => call(api.GET("/api/v1/system/security/policy")) });
  const [draft, setDraft] = useState<Policy | null>(null);
  const [ips, setIps] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  useEffect(() => {
    if (state.data && !draft) { setDraft(strip(state.data)); setIps((state.data.allowed_ips ?? []).join("\n")); }
  }, [state.data, draft]);
  const save = useMutation({
    mutationFn: (policy: Policy) => call(api.PUT("/api/v1/system/security/policy", { body: { policy, password, code: code || null, confirm: true } })),
    onSuccess: (s) => {
      qc.setQueryData(KEY, s); setDraft(strip(s)); setIps((s.allowed_ips ?? []).join("\n")); setPassword(""); setCode("");
      void qc.invalidateQueries({ queryKey: FAILED });
    },
  });

  if (state.isPending || !draft) return <Card title={t("signinSec.title")}><Spinner /></Card>;
  if (state.error) return <Alert>{state.error.message}</Alert>;
  const saved = strip(state.data);
  const next: Policy = { ...draft, allowed_ips: ips.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean) };
  const changed = !same(next, saved);
  const set = (part: Partial<Policy>) => { setDraft({ ...draft, ...part }); save.reset(); };
  const myIp = state.data.your_ip;

  return (
    <Card title={t("signinSec.title")} actions={<Badge tone="green">{countOn(next)} / 9</Badge>}>
      <p className="-mt-1 mb-4 text-sm text-slate-500">{t("signinSec.subtitle")}</p>
      <div className="space-y-3">
        <Row icon={Smartphone} title={t("signinSec.appForAdmins")} text={t("signinSec.appForAdminsText")} on={draft.app_for_admins} onChange={(v) => set({ app_for_admins: v })} />
        <Row icon={Gauge} title={t("signinSec.limits")} text={t("signinSec.limitsText")} on={draft.limits} onChange={(v) => set({ limits: v })}>
          <Num label={t("signinSec.maxFailures")} value={draft.max_failures} min={3} max={20} onChange={(v) => set({ max_failures: v })} />
          <Num label={t("signinSec.lockoutMinutes")} value={draft.lockout_minutes} min={5} max={1440} onChange={(v) => set({ lockout_minutes: v })} />
          <Num label={t("signinSec.codeMinutes")} value={draft.code_minutes} min={2} max={15} onChange={(v) => set({ code_minutes: v })} />
          <Num label={t("signinSec.codesPerHour")} value={draft.codes_per_hour} min={3} max={30} onChange={(v) => set({ codes_per_hour: v })} />
        </Row>
        {draft.limits && (
          <Row icon={Puzzle} title={t("signinSec.captcha")} text={t("signinSec.captchaText")} on={draft.captcha} onChange={(v) => set({ captcha: v })}>
            <Num label={t("signinSec.captchaAfter")} value={draft.captcha_after} min={1} max={Math.min(10, draft.max_failures - 1)} onChange={(v) => set({ captcha_after: v })} />
          </Row>
        )}
        <Row icon={Fingerprint} title={t("signinSec.newDevice")} text={t("signinSec.newDeviceText")} on={draft.new_device} onChange={(v) => set({ new_device: v })}>
          <label className="col-span-full flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" className="h-4 w-4 accent-[var(--brand-primary)]" checked={draft.new_country} onChange={(e) => set({ new_country: e.target.checked })} />
            {t("signinSec.newCountry")}
          </label>
        </Row>
        <Row icon={MailWarning} title={t("signinSec.alerts")} text={t("signinSec.alertsText")} on={draft.alerts} onChange={(v) => set({ alerts: v })} />
        <Row icon={MonitorSmartphone} title={t("signinSec.devicesPage")} text={t("signinSec.devicesPageText")} on={draft.devices_page} onChange={(v) => set({ devices_page: v })} />
        <Row icon={Globe} title={t("signinSec.ipList")} text={t("signinSec.ipListText")} on={draft.ip_allowlist} onChange={(v) => set({ ip_allowlist: v })}>
          <div className="col-span-full space-y-2">
            <label className="block text-sm font-medium text-slate-700" htmlFor="allowed_ips">{t("signinSec.ipListField")}</label>
            <textarea id="allowed_ips" rows={3} value={ips} onChange={(e) => { setIps(e.target.value); save.reset(); }}
              placeholder={"203.0.113.24\n198.51.100.0/24"}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-[var(--brand-primary)] focus:outline-none" />
            {myIp && (
              <p className="flex items-center gap-3 text-xs text-slate-500">
                {t("signinSec.yourIp", { ip: myIp })}
                {!(next.allowed_ips ?? []).includes(myIp) && (
                  <button type="button" className="font-medium text-brand-ink hover:underline" onClick={() => setIps((v) => (v.trim() ? `${v.trim()}\n${myIp}` : myIp))}>
                    {t("signinSec.addMine")}
                  </button>
                )}
              </p>
            )}
          </div>
        </Row>
        <Row icon={Timer} title={t("signinSec.timeouts")} text={t("signinSec.timeoutsText")} on={draft.admin_timeouts} onChange={(v) => set({ admin_timeouts: v })}>
          <Num label={t("signinSec.idleMinutes")} value={draft.admin_idle_minutes} min={5} max={240} onChange={(v) => set({ admin_idle_minutes: v })} />
          <Num label={t("signinSec.maxHours")} value={draft.admin_max_hours} min={1} max={24} onChange={(v) => set({ admin_max_hours: v })} />
        </Row>
        <Row icon={ShieldAlert} title={t("signinSec.hide")} text={t("signinSec.hideText")} on={draft.hide_accounts} onChange={(v) => set({ hide_accounts: v })} />
      </div>

      <form className="mt-5 space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4" onSubmit={(e) => { e.preventDefault(); save.mutate(next); }}>
        <p className="text-sm font-medium text-slate-800">{changed ? t("signinSec.unsaved") : t("signinSec.confirmTitle")}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("security.yourPassword")} name="policy_password" type="password" required value={password}
            onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          <ConfirmCodeField value={code} onChange={setCode} show />
        </div>
        {save.error && <Alert>{save.error.message}</Alert>}
        {save.isSuccess && !changed && <Alert tone="success">{t("signinSec.saved")}</Alert>}
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-slate-400">{t("signinSec.lockedOut")}</p>
          <Button type="submit" busy={save.isPending} disabled={!changed}>{t("signinSec.save")}</Button>
        </div>
      </form>
    </Card>
  );
}

function strip(p: Schemas["SignInPolicyOut"]): Policy {
  const { your_ip: _ip, ...rest } = p;
  return rest as Policy;
}

function countOn(p: Policy) {
  return [p.app_for_admins, p.limits, p.limits && p.captcha, p.new_device, p.alerts, p.devices_page, p.ip_allowlist, p.admin_timeouts, p.hide_accounts].filter(Boolean).length;
}

/** Failed sign-ins: big numbers first, the list below. */
export function FailedSignIns() {
  const t = useT();
  const qc = useQueryClient();
  const days = 7;
  const q = useQuery({ queryKey: [...FAILED, days], queryFn: () => call(api.GET("/api/v1/system/security/failed", { params: { query: { days } } })) });
  const unlock = useMutation({
    mutationFn: (id: string) => call(api.POST("/api/v1/system/security/unlock/{user_id}", { params: { path: { user_id: id } } })),
    onSuccess: () => qc.invalidateQueries({ queryKey: FAILED }),
  });
  if (q.isPending) return <Card title={t("failedSignIns.title")}><Spinner /></Card>;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const v = q.data;
  const label = (a: string) => t(`failedSignIns.actions.${a.replace(".", "_")}`);
  return (
    <Card title={t("failedSignIns.title")}>
      <p className="-mt-1 mb-5 text-sm text-slate-500">{t("failedSignIns.subtitle", { days: v.days })}</p>
      <div className="grid gap-4 lg:grid-cols-4">
        <Figure label={t("failedSignIns.total")} value={v.total} icon={Ban} tone={v.total ? "amber" : "slate"} />
        <Figure label={t("failedSignIns.locked")} value={v.locked.length} icon={Lock} tone={v.locked.length ? "red" : "slate"} />
        <TopList title={t("failedSignIns.topEmails")} rows={v.top_emails} />
        <TopList title={t("failedSignIns.topIps")} rows={v.top_ips} mono />
      </div>

      {v.locked.length > 0 && (
        <div className="mt-5">
          <h3 className="mb-2 text-sm font-semibold text-slate-800">{t("failedSignIns.locked")}</h3>
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {v.locked.map((u) => (
              <li key={u.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <span className="min-w-0">
                  <span className="font-medium text-slate-800">{u.email}</span>
                  <span className="ml-2 text-slate-500">{u.account}</span>
                </span>
                {u.by_owner
                  ? <Badge tone="red">{t("failedSignIns.byOwner")}</Badge>
                  : <span className="flex items-center gap-3 text-slate-500">{t("failedSignIns.until", { when: fmtDate(u.until) })}
                      <Button variant="secondary" busy={unlock.isPending && unlock.variables === u.id} onClick={() => unlock.mutate(u.id)}>{t("failedSignIns.unlock")}</Button>
                    </span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <h3 className="mb-2 mt-5 text-sm font-semibold text-slate-800">{t("failedSignIns.recent")}</h3>
      <div className="max-h-96 overflow-auto rounded-xl border border-slate-200">
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr><th className="px-4 py-2">{t("failedSignIns.when")}</th><th className="px-4 py-2">{t("failedSignIns.what")}</th><th className="px-4 py-2">{t("failedSignIns.email")}</th><th className="px-4 py-2">{t("failedSignIns.from")}</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {v.items.length === 0 && <tr><td colSpan={4} className="py-6 text-center text-slate-500">{t("failedSignIns.none")}</td></tr>}
            {v.items.map((r, i) => (
              <tr key={i}>
                <td className="whitespace-nowrap px-4 py-2 text-slate-500">{fmtDate(r.at)}</td>
                <td className="px-4 py-2 text-slate-800">{label(r.action)}</td>
                <td className="px-4 py-2 text-slate-700">{r.email ?? "—"}</td>
                <td className="px-4 py-2 text-slate-500"><span className="font-mono">{r.ip ?? "—"}</span>{r.country && ` · ${r.country}`} · {r.device}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Figure({ label, value, icon: Icon, tone }: { label: string; value: number; icon: LucideIcon; tone: "amber" | "red" | "slate" }) {
  const color = { amber: "text-amber-600 bg-amber-50", red: "text-red-600 bg-red-50", slate: "text-slate-500 bg-slate-50" }[tone];
  return (
    <div className="rounded-2xl border border-slate-200 p-4">
      <span className={cx("inline-flex h-9 w-9 items-center justify-center rounded-xl", color)}><Icon className="h-[18px] w-[18px]" /></span>
      <p className="mt-3 text-4xl font-semibold tabular-nums tracking-tight text-slate-900">{value}</p>
      <p className="text-sm text-slate-500">{label}</p>
    </div>
  );
}

function TopList({ title, rows, mono }: { title: string; rows: { key: string; count: number }[]; mono?: boolean }) {
  const t = useT();
  return (
    <div className="rounded-2xl border border-slate-200 p-4">
      <p className="mb-2 text-sm font-medium text-slate-700">{title}</p>
      {rows.length === 0 ? <p className="text-sm text-slate-400">{t("failedSignIns.none")}</p> : (
        <ul className="space-y-1 text-sm">
          {rows.slice(0, 5).map((r) => (
            <li key={r.key} className="flex justify-between gap-2">
              <span className={cx("truncate text-slate-700", mono && "font-mono")}>{r.key}</span>
              <span className="tabular-nums font-medium text-slate-900">{r.count}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
