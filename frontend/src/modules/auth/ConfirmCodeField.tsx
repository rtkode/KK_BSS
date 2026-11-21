import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, call } from "@/api/client";
import { useMe } from "@/app/queries";
import { Field } from "@/ui";

/**
 * The second-step code for confirming a sensitive change: from the authenticator app, or a
 * code we email on request. Renders nothing for someone without two-factor sign-in.
 */
export function ConfirmCodeField({ value, onChange, show = true }: { value: string; onChange: (v: string) => void; show?: boolean }) {
  const { data: me } = useMe();
  const [wait, setWait] = useState(0);
  const send = useMutation({
    mutationFn: () => call(api.POST("/api/v1/auth/mfa/email/send")),
    onSuccess: (r) => setWait(r.resend_after),
  });
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  if (!show || !me?.mfa_method || !me.two_factor_on) return null;
  if (me.mfa_method === "app") {
    return (
      <Field label="Code from your authenticator app" name="confirm_code" inputMode="numeric" autoComplete="one-time-code" required maxLength={8}
        value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))} />
    );
  }
  return (
    <Field label="Code from your email" name="confirm_code" inputMode="numeric" autoComplete="one-time-code" required maxLength={4}
      hint={send.error ? send.error.message : send.data ? `Sent to ${send.data.sent_to}` : undefined}
      value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))}
      aside={
        <button type="button" onClick={() => send.mutate()} disabled={send.isPending || wait > 0}
          className="text-xs font-medium text-brand-ink underline-offset-2 hover:underline disabled:text-slate-400 disabled:no-underline">
          {send.isPending ? "Sending…" : wait > 0 ? `Again in ${wait}s` : send.data ? "Send again" : "Email me a code"}
        </button>
      } />
  );
}
