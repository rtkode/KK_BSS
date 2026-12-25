import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, CircleCheck, KeyRound, Mail, RefreshCw, Send } from "lucide-react";
import { useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useMe } from "@/app/queries";
import { CopyLine } from "@/modules/branding/BrandingPage";
import { useI18n } from "@/i18n";
import { Alert, Badge, Button, Check, Modal, SecretOnce, cx, fmtDate } from "@/ui";
import type { Partner } from "./partners";

type Status = Schemas["SignInStatus"];

export const signInKey = (id: string) => ["partners", "sign-in", id] as const;

/** Whether the partner's people can sign in; not asked for one's own account. */
export function useSignIn(p: Partner) {
  const me = useMe().data;
  const own = !me || me.tenant_id === p.id;
  return useQuery({ enabled: !own, queryKey: signInKey(p.id), queryFn: () => call(api.GET("/api/v1/partners/{tenant_id}/sign-in", path(p.id))) });
}

const path = (id: string) => ({ params: { path: { tenant_id: id } } });

/**
 * Can the partner's people get in, and which sign-in emails did they get? Shows what blocks them
 * (not activated yet, license not redeemed, no mail server, a welcome email that failed), the page
 * they must sign in on, each user, and the last emails with how each went. Buttons fix the usual
 * cases from here: resend the welcome email with a new temporary password, resend the license
 * activation key (Super Admin), and let a user sign in with a code by email.
 */
export function SignInPanel({ p, className, open: startOpen }: { p: Partner; className?: string; open?: boolean }) {
  const { t, tOr } = useI18n();
  const qc = useQueryClient();
  const me = useMe().data;
  const own = !me || me.tenant_id === p.id;
  const q = useSignIn(p);
  const s = q.data;
  const [open, setOpen] = useState<boolean | null>(startOpen ?? null);
  const [confirm, setConfirm] = useState<null | { userId: string | null; email: string }>(null);
  const [keyTo, setKeyTo] = useState<string | null>(null);
  const manage = p.rights.manage && !!me?.permissions.includes("tenants.manage");

  const put = (x: Status) => qc.setQueryData(signInKey(p.id), x);
  const refresh = () => setTimeout(() => void qc.invalidateQueries({ queryKey: signInKey(p.id) }), 1500);
  const welcome = useMutation({
    mutationFn: (userId: string | null) => call(api.POST("/api/v1/partners/{tenant_id}/sign-in/welcome", { ...path(p.id), body: { user_id: userId } })),
    onSuccess: (r) => { put(r.status); setConfirm(null); refresh(); void qc.invalidateQueries({ queryKey: ["partners"] }); },
  });
  const licenseKey = useMutation({
    mutationFn: (to: string) => call(api.POST("/api/v1/partners/{tenant_id}/sign-in/license-key", { ...path(p.id), body: { to: to || null, app_url: window.location.origin } })),
    onSuccess: (r) => { put(r.status); setKeyTo(null); refresh(); },
  });
  const codeLogin = useMutation({
    mutationFn: (v: { user_id: string; on: boolean }) => call(api.POST("/api/v1/partners/{tenant_id}/sign-in/code-login", { ...path(p.id), body: v })),
    onSuccess: put,
  });

  if (!s || own) return null;
  const problems = s.problems;
  const shown = open ?? problems.length > 0;
  const active = s.account_status !== "onboarding";
  const firstUser = s.users.find((u) => u.status === "active");
  const welcomeTo = firstUser?.email ?? s.admin_email ?? "";
  const lic = s.license;
  const by = s.blocked_by ? `(${s.blocked_by})` : "";
  const mailName = (key: string) => tOr(`partners.signin.mail.${key}`, tOr(`mail.templates.${key}.name`, key));

  return (
    <section data-tour="partner-signin" className={cx("rounded-2xl border bg-white shadow-card", problems.length ? "border-amber-200" : "border-slate-200/80", className)}>
      <header className="flex flex-wrap items-center gap-3 px-4 py-3">
        <span className={cx("flex size-9 shrink-0 items-center justify-center rounded-xl", problems.length ? "bg-amber-50 text-amber-700" : "bg-emerald-50 text-emerald-700")}>
          {problems.length ? <AlertTriangle className="size-4" /> : <CircleCheck className="size-4" />}
        </span>
        <button type="button" onClick={() => setOpen(!shown)} className="min-w-0 flex-1 text-left">
          <p className="text-sm font-semibold text-slate-900">{t("partners.signin.title")}</p>
          <p className={cx("truncate text-xs", problems.length ? "font-medium text-amber-700" : "text-slate-500")}>
            {problems.length ? t(`partners.signin.problem.${problems[0]}`, { by }) : t("partners.signin.ok")}
            {problems.length > 1 && ` ${t("partners.signin.more", { count: problems.length - 1 })}`}
          </p>
        </button>
        <div className="flex flex-wrap items-center gap-2">
          {manage && active && welcomeTo && (
            <Button variant="secondary" onClick={() => setConfirm({ userId: firstUser?.id ?? null, email: welcomeTo })}>
              <Mail className="size-4" />{t("partners.signin.resendWelcome")}
            </Button>
          )}
          {lic?.can_resend && (
            <Button variant="secondary" onClick={() => setKeyTo(lic.sent_to ?? s.admin_email ?? "")}>
              <KeyRound className="size-4" />{t("partners.signin.resendKey")}
            </Button>
          )}
          <button type="button" aria-label={t("partners.signin.title")} aria-expanded={shown} onClick={() => setOpen(!shown)}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100">
            <ChevronDown className={cx("size-4 transition", shown && "rotate-180")} />
          </button>
        </div>
      </header>

      {welcome.data && (
        <div className="px-4 pb-3">
          <SecretOnce label={t("partners.signin.newPassword", { email: welcome.data.to })} value={welcome.data.temporary_password}
            note={welcome.data.emailed ? t("partners.signin.emailQueued") : t("partners.signin.notEmailed")} />
        </div>
      )}
      {licenseKey.data && (
        <div className="px-4 pb-3">
          <Alert tone={licenseKey.data.emailed ? "success" : "error"}>
            {licenseKey.data.emailed ? t("partners.signin.keySent", { email: licenseKey.data.to }) : t("partners.signin.keyNotSent")}
          </Alert>
        </div>
      )}
      {(codeLogin.error || welcome.error) && <div className="px-4 pb-3"><Alert>{(codeLogin.error ?? welcome.error)!.message}</Alert></div>}

      {shown && (
        <div className="space-y-5 border-t border-slate-100 px-4 py-4 text-sm">
          {problems.length > 0 && (
            <ul className="space-y-1.5">
              {problems.map((x) => (
                <li key={x} className="flex gap-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900 ring-1 ring-amber-200">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <span><span className="font-medium">{t(`partners.signin.problem.${x}`, { by })}</span>{" "}
                    <span className="text-amber-800">{tOr(`partners.signin.fix.${x}`, "")}</span></span>
                </li>
              ))}
            </ul>
          )}

          <div>
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">{t("partners.signin.page")}</h3>
            <ul><CopyLine value={s.login_url} /></ul>
            <p className="mt-1 text-xs text-slate-500">{t("partners.signin.pageHint")}</p>
          </div>

          <div>
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">{t("partners.signin.people")}</h3>
            {s.users.length === 0 ? (
              <p className="text-slate-500">{s.admin_email ? t("partners.signin.noUsersYet", { email: s.admin_email }) : t("partners.signin.noUsers")}</p>
            ) : (
              <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
                {s.users.map((u) => (
                  <li key={u.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-slate-900">{u.full_name} <span className="font-normal text-slate-500">· {u.email}</span></p>
                      <p className="mt-0.5 flex flex-wrap gap-1.5 text-xs">
                        {u.status !== "active" ? <Badge tone="red">{t("partners.signin.off")}</Badge>
                          : u.first_sign_in_pending ? <Badge tone="amber">{t("partners.signin.waiting")}</Badge>
                          : <Badge tone="green">{t("partners.signin.signedIn", { date: fmtDate(u.last_login_at) })}</Badge>}
                        {u.locked && <Badge tone="red">{t("partners.signin.locked")}</Badge>}
                      </p>
                    </div>
                    <Check label={t("partners.signin.codeLogin")} hint={!s.login_code_on ? t("partners.signin.codeMailOff") : undefined}
                      checked={u.email_login} disabled={!manage || codeLogin.isPending}
                      onChange={(v) => codeLogin.mutate({ user_id: u.id, on: v })} />
                    {manage && active && u.status === "active" && (
                      <Button variant="secondary" onClick={() => setConfirm({ userId: u.id, email: u.email })}><RefreshCw className="size-4" />{t("partners.signin.newPasswordShort")}</Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {lic && (
            <div>
              <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">{t("partners.signin.license")}</h3>
              <p className="text-slate-700">
                {lic.number ?? t("partners.signin.noLicense")} · <span className="font-medium">{tOr(`partners.signin.licState.${lic.state}`, lic.state)}</span>
                {lic.sent_to && <> · {t("partners.signin.keySentTo", { email: lic.sent_to, date: fmtDate(lic.sent_at), count: lic.send_count })}</>}
                {!s.licensing_enforced && <> · <span className="text-slate-500">{t("partners.signin.notEnforced")}</span></>}
              </p>
            </div>
          )}

          <div>
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">{t("partners.signin.emails")}</h3>
            {s.emails.length === 0 ? <p className="text-slate-500">{t("partners.signin.noEmails")}</p> : (
              <div className="overflow-x-auto rounded-xl ring-1 ring-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr><th className="px-3 py-2 font-medium">{t("partners.signin.col.when")}</th><th className="px-3 py-2 font-medium">{t("partners.signin.col.message")}</th>
                      <th className="px-3 py-2 font-medium">{t("partners.signin.col.to")}</th><th className="px-3 py-2 font-medium">{t("partners.signin.col.status")}</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {s.emails.map((m) => (
                      <tr key={m.id}>
                        <td className="whitespace-nowrap px-3 py-2 text-slate-600">{fmtDate(m.created_at)}</td>
                        <td className="px-3 py-2 text-slate-900">{mailName(m.template_key)}</td>
                        <td className="px-3 py-2 text-slate-600">{m.to_email}</td>
                        <td className="px-3 py-2">
                          <Badge tone={m.status === "sent" ? "green" : m.status === "failed" ? "red" : "amber"}>{tOr(`mail.status.${m.status}`, m.status)}</Badge>
                          {m.error && <span className="ml-2 text-slate-500">{m.error}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-1 text-xs text-slate-500">{t("partners.signin.emailsHint")}</p>
          </div>
        </div>
      )}

      {confirm && (
        <Modal title={t("partners.signin.confirmTitle")} onClose={() => setConfirm(null)}>
          <p className="text-sm text-slate-600">{t(firstUser || confirm.userId ? "partners.signin.confirmText" : "partners.signin.confirmCreate", { email: confirm.email })}</p>
          {!s.mail_server && <div className="mt-3"><Alert>{t("partners.signin.problem.no_mail_server")}</Alert></div>}
          {welcome.error && <div className="mt-3"><Alert>{welcome.error.message}</Alert></div>}
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirm(null)}>{t("common.cancel")}</Button>
            <Button busy={welcome.isPending} onClick={() => welcome.mutate(confirm.userId)}><Send className="size-4" />{t("partners.signin.send")}</Button>
          </div>
        </Modal>
      )}
      {keyTo !== null && (
        <Modal title={t("partners.signin.resendKey")} onClose={() => setKeyTo(null)}>
          <label className="block text-sm">
            <span className="font-medium text-slate-700">{t("partners.signin.keyTo")}</span>
            <input type="email" value={keyTo} onChange={(e) => setKeyTo(e.target.value)}
              className="mt-1 block w-full rounded-lg border-slate-300 text-sm focus:border-brand focus:ring-brand" />
          </label>
          {licenseKey.error && <div className="mt-3"><Alert>{licenseKey.error.message}</Alert></div>}
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setKeyTo(null)}>{t("common.cancel")}</Button>
            <Button busy={licenseKey.isPending} disabled={!keyTo.includes("@")} onClick={() => licenseKey.mutate(keyTo.trim())}><Send className="size-4" />{t("partners.signin.send")}</Button>
          </div>
        </Modal>
      )}
    </section>
  );
}
