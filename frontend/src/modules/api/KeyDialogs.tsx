import { useMutation, useQuery } from "@tanstack/react-query";
import { Pause, Play, RotateCw, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { api, call, type Credential } from "@/api/client";
import { keys } from "@/app/queries";
import { useT } from "@/i18n";
import { useCatalog } from "@/i18n/catalog";
import { Alert, Badge, Button, Check, EmptyRow, Field, Modal, SecretOnce, Select, Spinner, fmtDate } from "@/ui";
import { LimitFields, ProofFields, limitText, limitsBody, parseList, useProof, useRefresh, type Api, type Env, type Options } from "./shared";

/** Production limits a new B2B key starts with: enough to begin, small enough to matter if it leaks. */
const START_ORDERS = "100";
const LIFE_DAYS = ["30", "90", "180", "365"];

export function CreateKey({ tenantId, which, env, options, onClose }: { tenantId?: string; which: Api; env: Env; options: Options; onClose: () => void }) {
  const t = useT();
  const cat = useCatalog();
  const refresh = useRefresh();
  const live = env === "live";
  const secret = which === "b2b";
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState(options.scopes.filter((s) => s.available).map((s) => s.key));
  const [list, setList] = useState("");
  const [days, setDays] = useState(secret && live ? "365" : "");
  const [limits, setLimits] = useState({ ...limitText(), orders: secret && live ? START_ORDERS : "" });
  const proof = useProof();
  const create = useMutation({
    mutationFn: () => call(api.POST("/api/v1/api-credentials", {
      body: {
        tenant_id: tenantId, api: which, name, environment: env, scopes: secret ? scopes : [],
        ip_allowlist: secret ? parseList(list) : [], websites: secret ? [] : parseList(list),
        expires_at: days ? new Date(Date.now() + Number(days) * 86_400_000).toISOString() : undefined,
        limits: limitsBody(limits), proof: live ? proof.proof : undefined,
      },
    })),
    onSuccess: refresh,
  });
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };
  return (
    <Modal wide title={t(`api.create.${which}_${env}`)} onClose={onClose}>
      {create.data ? (
        <div className="space-y-4">
          <SecretOnce label={create.data.credential.name} value={create.data.api_key} note={t(secret ? "api.copyNow" : "api.copyNowB2c")} />
          <div className="flex justify-end"><Button onClick={onClose}>{t("common.done")}</Button></div>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={submit}>
          <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
            <Field label={t("roles.name")} name="name" required minLength={2} maxLength={100} placeholder={t(secret ? "api.namePlaceholder" : "api.namePlaceholderB2c")} value={name} onChange={(e) => setName(e.target.value)} />
            <Select label={t("api.expires")} name="expires" value={days} onChange={(e) => setDays(e.target.value)}
              options={[...(secret && live ? [] : [{ value: "", label: t("api.never") }]), ...LIFE_DAYS.map((d) => ({ value: d, label: t("api.inDays", { days: d }) }))]} />
          </div>
          <Field label={t(secret ? "api.ips" : "api.websites")} name="list" placeholder={secret ? "203.0.113.10, 198.51.100.0/24" : "https://www.your-shop.com"}
            value={list} onChange={(e) => setList(e.target.value)} hint={t(secret ? "api.ipsHint" : live ? "api.websitesHint" : "api.websitesHintDev")} />
          <LimitFields api={which} env={env} options={options} value={limits} onChange={setLimits} />
          {secret && (
            <fieldset>
              <legend className="mb-2 text-sm font-medium text-slate-700">{t("api.scopes")}</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {options.scopes.map((s) => (
                  <Check key={s.key} label={cat.scope(s.key, s.description)} hint={s.available ? undefined : t("api.scopeOff")} disabled={!s.available}
                    checked={scopes.includes(s.key)} onChange={(on) => setScopes(on ? [...scopes, s.key] : scopes.filter((x) => x !== s.key))} />
                ))}
              </div>
            </fieldset>
          )}
          {live && <ProofFields p={proof} />}
          {create.error && <Alert>{create.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit" busy={create.isPending} disabled={secret && !scopes.length}>{t("api.createKey")}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

type Step = "rules" | "roll" | "resume" | "revoke";

export function KeyDetails({ cred, options, canManage, onClose }: { cred: Credential; options: Options; canManage: boolean; onClose: () => void }) {
  const t = useT();
  const cat = useCatalog();
  const refresh = useRefresh();
  const secret = cred.api === "b2b";
  const live = cred.environment === "live";
  const [step, setStep] = useState<Step | null>(null);
  const [grace, setGrace] = useState("24");
  const [list, setList] = useState((secret ? cred.ip_allowlist : cred.websites).join(", "));
  const [limits, setLimits] = useState(limitText(cred));
  const [current, setCurrent] = useState(cred);
  const proof = useProof();
  const path = { params: { path: { credential_id: cred.id } } };
  const requests = useQuery({
    queryKey: keys.apiRequests(cred.id),
    queryFn: () => call(api.GET("/api/v1/api-credentials/{credential_id}/requests", path)),
  });
  const saved = (c: Credential) => { setCurrent(c); setStep(null); proof.setPassword(""); proof.setCode(""); refresh(); };
  const given = live ? proof.proof : undefined;
  const roll = useMutation({
    mutationFn: () => call(api.POST("/api/v1/api-credentials/{credential_id}/rotate", { ...path, body: { grace_hours: Number(grace), proof: given } })),
    onSuccess: (r) => saved(r.credential),
  });
  const act = useMutation({
    mutationFn: (what: "rules" | "pause" | "resume" | "revoke") =>
      what === "rules"
        ? call(api.PATCH("/api/v1/api-credentials/{credential_id}", { ...path, body: { ...(secret ? { ip_allowlist: parseList(list) } : { websites: parseList(list) }), limits: limitsBody(limits), proof: given } }))
        : what === "pause" ? call(api.POST("/api/v1/api-credentials/{credential_id}/pause", path))
        : what === "resume" ? call(api.POST("/api/v1/api-credentials/{credential_id}/resume", { ...path, body: { proof: given } }))
        : call(api.POST("/api/v1/api-credentials/{credential_id}/revoke", path)),
    onSuccess: saved,
  });
  const go = (s: Step) => { act.reset(); roll.reset(); setStep(step === s ? null : s); };
  const active = current.status === "active";
  const error = roll.error ?? act.error;
  const rows: [string, string][] = [
    [t("api.key"), current.key_hint],
    [t("api.createdBy"), `${fmtDate(current.created_at)}${current.created_by ? ` · ${current.created_by}` : ""}`],
    [t("api.expires"), current.expires_at ? fmtDate(current.expires_at) : t("api.never")],
    [t("api.lastUsed"), `${fmtDate(current.last_used_at)}${current.last_used_ip ? ` · ${current.last_used_ip}` : ""}`],
    ...(current.rotated_at ? [[t("api.rolled"), fmtDate(current.rotated_at)] as [string, string]] : []),
    ...(current.previous_key_valid_until ? [[t("api.oldKeyUntil"), fmtDate(current.previous_key_valid_until)] as [string, string]] : []),
    ...(secret ? [[t("api.scopes"), current.scopes.map((s) => cat.scope(s, s)).join(" · ")] as [string, string]] : []),
  ];

  return (
    <Modal title={cred.name} onClose={onClose} wide>
      <div className="space-y-5 text-sm">
        <dl className="grid grid-cols-[9rem_1fr] gap-x-4 gap-y-1.5">
          {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-slate-500">{k}</dt><dd className="min-w-0 break-words text-slate-900">{v}</dd></div>)}
        </dl>
        {roll.data && <SecretOnce label={t("api.newKey")} value={roll.data.api_key} note={t("api.newKeyNote")} />}
        {canManage && active && (
          <div className="space-y-3 border-t border-slate-100 pt-4">
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => go("rules")}>{t("api.editRules")}</Button>
              <Button variant="secondary" onClick={() => go("roll")}><RotateCw className="size-4" />{t("api.rotate")}</Button>
              {current.paused
                ? <Button variant="secondary" onClick={() => (live ? go("resume") : act.mutate("resume"))}><Play className="size-4" />{t("api.resume")}</Button>
                : <Button variant="secondary" busy={act.isPending && act.variables === "pause"} onClick={() => act.mutate("pause")}><Pause className="size-4" />{t("api.pause")}</Button>}
              <Button variant="danger" onClick={() => go("revoke")}><Trash2 className="size-4" />{t("api.revoke")}</Button>
            </div>
            {step && (
              <form className="space-y-3 rounded-xl border border-slate-200 p-4" onSubmit={(e) => { e.preventDefault(); if (step === "roll") roll.mutate(); else act.mutate(step); }}>
                {step === "rules" && (
                  <>
                    <Field label={t(secret ? "api.ips" : "api.websites")} name="list" value={list} onChange={(e) => setList(e.target.value)}
                      placeholder={secret ? t("api.anyAddress") : "https://www.your-shop.com"} hint={t(secret ? "api.ipsHint" : live ? "api.websitesHint" : "api.websitesHintDev")} />
                    <LimitFields api={cred.api} env={cred.environment} options={options} value={limits} onChange={setLimits} />
                  </>
                )}
                {step === "roll" && (
                  <Select label={t("api.grace")} name="grace" value={grace} onChange={(e) => setGrace(e.target.value)}
                    options={[{ value: "0", label: t("api.graceNone") }, { value: "1", label: t("api.grace1h") }, { value: "24", label: t("api.grace24h") }, { value: "168", label: t("api.grace7d") }]} />
                )}
                {step === "revoke" && <p className="text-slate-600">{t("api.revokeText")}</p>}
                {live && step !== "revoke" && <ProofFields p={proof} />}
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="secondary" onClick={() => setStep(null)}>{t("common.cancel")}</Button>
                  <Button type="submit" variant={step === "revoke" ? "danger" : "primary"} busy={roll.isPending || act.isPending}>
                    {t(step === "rules" ? "common.save" : step === "roll" ? "api.rotate" : step === "resume" ? "api.resume" : "api.revoke")}
                  </Button>
                </div>
              </form>
            )}
          </div>
        )}
        {error && <Alert>{error.message}</Alert>}
        <div className="border-t border-slate-100 pt-4">
          <p className="mb-2 font-medium text-slate-700">{t("api.recentCalls")}</p>
          {requests.isPending && <Spinner />}
          <div className="max-h-64 overflow-auto">
            <table className="w-full text-left text-xs">
              <tbody className="divide-y divide-slate-100">
                {requests.data?.map((r, i) => (
                  <tr key={r.request_id ?? i}>
                    <td className="whitespace-nowrap py-1 pr-3 text-slate-500">{fmtDate(r.created_at)}</td>
                    <td className="py-1 pr-3 font-mono">{r.method} {r.path}{r.request_id && <span className="block text-[0.65rem] text-slate-400">{r.request_id}</span>}</td>
                    <td className="py-1 pr-3"><Badge tone={r.status_code < 400 ? "green" : "red"}>{r.status_code}</Badge></td>
                    <td className="py-1 pr-3 text-slate-500">{r.error ?? ""}</td>
                    <td className="py-1 pr-3 text-slate-500">{r.ip}</td>
                    <td className="whitespace-nowrap py-1 text-right text-slate-500">{r.duration_ms} ms</td>
                  </tr>
                ))}
                {requests.data?.length === 0 && <EmptyRow cols={6}>{t("api.noCalls")}</EmptyRow>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </Modal>
  );
}
