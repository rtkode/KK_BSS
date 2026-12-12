import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Button } from "@/ui";
import { AuthShell } from "@/modules/auth/AuthShell";

/**
 * The public activation page: a partner pastes the one-time license key it was emailed (or opens
 * the email's link, which fills it in) and activates its account. No sign-in: the account can't
 * sign in until it is activated.
 */
export function ActivatePage() {
  const t = useT();
  const [params] = useSearchParams();
  const [key, setKey] = useState(params.get("key") ?? "");
  const [info, setInfo] = useState<Schemas["KeyCheck"] | null>(null);
  const check = useMutation({
    mutationFn: (k: string) => call(api.POST("/api/v1/license/check", { body: { key: k } })),
    onSuccess: setInfo,
  });
  const redeem = useMutation({
    mutationFn: () => call(api.POST("/api/v1/license/redeem", { body: { key: key.trim() } })),
  });
  const trimmed = key.replace(/\s+/g, "");
  useEffect(() => {
    setInfo(null);
    if (trimmed.length < 20) return;
    const h = setTimeout(() => check.mutate(trimmed), 350);
    return () => clearTimeout(h);
  }, [trimmed]);

  if (redeem.data) {
    const r = redeem.data;
    return (
      <AuthShell title={t("activate.doneTitle")} subtitle={t("activate.doneSubtitle", { name: r.partner_name })}>
        <div className="space-y-4" data-testid="activate-done">
          <div className="flex items-start gap-3 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-900">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
            <div>
              <p className="font-medium">{t("activate.licenseLine", { number: r.number, plan: t(`licenses.plan.${r.plan}`) })}</p>
              <p className="mt-0.5">{r.expires_at ? t("activate.validUntil", { date: new Date(r.expires_at).toLocaleDateString() }) : t("activate.noEnd")}</p>
            </div>
          </div>
          {!r.works && <Alert tone="info">{t("activate.parentPending")}</Alert>}
          <Link to="/login" className="btn-primary flex w-full items-center justify-center rounded-xl px-4 py-2.5 text-sm font-medium text-white">{t("activate.signIn")}</Link>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell title={t("activate.title")} subtitle={t("activate.subtitle")}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); redeem.mutate(); }}>
        <label className="block">
          <span className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-slate-700"><KeyRound className="h-4 w-4 text-slate-400" />{t("activate.key")}</span>
          <textarea value={key} onChange={(e) => setKey(e.target.value)} rows={5} required spellCheck={false} placeholder="KKL1-…"
            data-testid="activate-key"
            className="block w-full break-all rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" />
        </label>
        {info && info.ok && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-900" data-testid="activate-check">
            <p className="font-medium">{info.partner_name}</p>
            <p className="text-xs">{t("activate.licenseLine", { number: info.number ?? "", plan: t(`licenses.plan.${info.plan ?? "custom"}`) })}
              {" · "}{info.expires_at ? t("activate.validUntil", { date: new Date(info.expires_at).toLocaleDateString() }) : t("activate.noEnd")}</p>
          </div>
        )}
        {info && !info.ok && <Alert>{t(`errors.${info.code ?? "key_invalid"}`)}{info.partner_name ? ` (${info.partner_name})` : ""}</Alert>}
        {redeem.error && <Alert>{redeem.error.message}</Alert>}
        <Button type="submit" className="w-full" busy={redeem.isPending} disabled={!trimmed || (info !== null && !info.ok)}>{t("activate.button")}</Button>
        <p className="text-center text-xs text-slate-500">{t("activate.once")}</p>
      </form>
    </AuthShell>
  );
}
