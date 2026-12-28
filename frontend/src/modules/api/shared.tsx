import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { Credential, Schemas } from "@/api/client";
import { ConfirmCodeField } from "@/modules/auth/ConfirmCodeField";
import { useT } from "@/i18n";
import { Field } from "@/ui";

export type Api = "b2b" | "b2c";
export type Env = "sandbox" | "live";
export type Options = Schemas["ApiOptions"];
export type Proof = Schemas["Confirm"];

export const RIGHTS: Record<Api, string> = { b2b: "api.credentials", b2c: "b2c" };
export const MODULE: Record<Api, string> = { b2b: "partner_api", b2c: "b2c_api" };

export const parseList = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

export function useRefresh() {
  const qc = useQueryClient();
  return () => { void qc.invalidateQueries({ queryKey: ["api-credentials"] }); void qc.invalidateQueries({ queryKey: ["partners"] }); };
}

/** The signed-in person's password (and code), asked again before a Production key is touched. */
export function useProof() {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const proof: Proof = { password, code: code || undefined, confirm: true };
  return { proof, password, setPassword, code, setCode, ready: password.length > 0 };
}

export function ProofFields({ p }: { p: ReturnType<typeof useProof> }) {
  const t = useT();
  return (
    <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2">
      <p className="text-xs text-slate-500 sm:col-span-2">{t("api.proofText")}</p>
      <Field label={t("security.yourPassword")} name="key_password" type="password" autoComplete="current-password" required
        value={p.password} onChange={(e) => p.setPassword(e.target.value)} />
      <ConfirmCodeField value={p.code} onChange={p.setCode} />
    </div>
  );
}

export type LimitText = { rate: string; orders: string; spend: string };
export const limitText = (c?: Credential): LimitText => ({
  rate: c?.rate_per_minute?.toString() ?? "", orders: c?.daily_orders?.toString() ?? "", spend: c?.daily_spend?.toString() ?? "",
});
const num = (s: string) => (s.trim() ? Number(s) : null);
export const limitsBody = (l: LimitText) => ({ rate_per_minute: num(l.rate), daily_orders: num(l.orders), daily_spend: num(l.spend) });

export function LimitFields({ api, env, options, value, onChange }: { api: Api; env: Env; options: Options; value: LimitText; onChange: (v: LimitText) => void }) {
  const t = useT();
  const set = (k: keyof LimitText) => (e: { target: { value: string } }) => onChange({ ...value, [k]: e.target.value });
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {api === "b2b" && env === "live" && (
        <>
          <Field label={t("api.dailyOrders")} name="daily_orders" type="number" min={1} step={1} placeholder={t("api.noLimit")} value={value.orders} onChange={set("orders")} />
          <Field label={options.currency ? t("api.dailySpendIn", { currency: options.currency }) : t("api.dailySpend")} name="daily_spend" type="number" min={0.01} step="any"
            placeholder={t("api.noLimit")} value={value.spend} onChange={set("spend")} />
        </>
      )}
      <Field label={t(api === "b2c" ? "api.ratePerVisitor" : "api.rate")} name="rate" type="number" min={1} max={options.max_rate} step={1}
        placeholder={String(options.default_rate)} value={value.rate} onChange={set("rate")} />
    </div>
  );
}
