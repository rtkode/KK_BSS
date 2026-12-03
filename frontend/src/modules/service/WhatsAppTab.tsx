import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, KeyRound, MessageCircle, Plus, RefreshCw, Send, Trash2, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { api, call, type Schemas } from "@/api/client";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Field, Spinner, cx, fmtDate } from "@/ui";
import { Choice, CopyBox, Range, Section, Toggle } from "./parts";
import type { Bot } from "./service";

type WhatsApp = Schemas["WhatsAppOut"];
type WaAgent = Schemas["WaAgentOut"];
type Draft = Schemas["WhatsAppIn"];

const key = (id: string) => ["service", "whatsapp", id] as const;

function toDraft(w: WhatsApp): Draft {
  return {
    enabled: w.enabled, provider: w.provider, phone_number_id: w.phone_number_id ?? "", business_account_id: w.business_account_id ?? "",
    api_version: w.api_version, twilio_account_sid: w.twilio_account_sid ?? "", display_number: w.display_number ?? "",
    template_name: w.template_name ?? "", template_language: w.template_language, routing: w.routing,
    max_chats_per_agent: w.max_chats_per_agent, accept_minutes: w.accept_minutes, history_messages: w.history_messages,
    access_token: null, app_secret: null, twilio_auth_token: null,
  };
}

/** Bot editor › WhatsApp: agents answer website chats from their own WhatsApp. */
export function WhatsAppTab({ bot, canManage }: { bot: Bot; canManage: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: key(bot.id), queryFn: () => call(api.GET("/api/v1/service/bots/{bot_id}/whatsapp", { params: { path: { bot_id: bot.id } } })) });
  const [d, setD] = useState<Draft | null>(null);
  useEffect(() => { if (q.data) setD(toDraft(q.data)); }, [q.data]);
  const save = useMutation({
    mutationFn: (body: Draft) => call(api.PUT("/api/v1/service/bots/{bot_id}/whatsapp", { params: { path: { bot_id: bot.id } }, body })),
    onSuccess: (w) => qc.setQueryData(key(bot.id), w),
  });
  const rotate = useMutation({
    mutationFn: () => call(api.POST("/api/v1/service/bots/{bot_id}/whatsapp/verify-token", { params: { path: { bot_id: bot.id } } })),
    onSuccess: (w) => qc.setQueryData(key(bot.id), w),
  });
  if (q.isPending || !d) return <Spinner />;
  if (q.error) return <Alert>{q.error.message}</Alert>;
  const w = q.data;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD({ ...d, [k]: v });
  const meta = d.provider === "meta";

  return (
    <>
      <div className="flex items-start gap-4 rounded-2xl bg-gradient-to-br from-emerald-50 to-teal-50 p-5 ring-1 ring-emerald-100">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-[#25D366] text-white shadow"><MessageCircle className="size-6" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold text-slate-900">{t("service.wa.title")}</h3>
            <Badge tone={w.enabled ? "green" : "slate"}>{w.enabled ? t("service.wa.on") : t("service.wa.off")}</Badge>
          </div>
          <p className="mt-1 text-sm text-slate-600">{t("service.wa.intro")}</p>
          <ol className="mt-3 grid gap-1.5 text-xs text-slate-600 sm:grid-cols-3">
            {[1, 2, 3].map((n) => <li key={n} className="flex gap-2"><span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-white font-semibold text-emerald-700 ring-1 ring-emerald-200">{n}</span>{t(`service.wa.how${n}`)}</li>)}
          </ol>
        </div>
      </div>
      {!w.live_allowed && <Alert tone="info">{t("service.wa.liveOff")}</Alert>}
      {w.last_error && (
        <Alert>{t("service.wa.lastError", { at: w.last_error_at ? fmtDate(w.last_error_at) : "" })} {w.last_error}</Alert>
      )}

      <Section title={t("service.wa.number")} hint={t("service.wa.numberHint")}
        actions={w.configured ? <Badge tone="green"><CheckCircle2 className="mr-1 inline size-3" />{t("service.wa.connected")}</Badge> : <Badge>{t("service.wa.notConnected")}</Badge>}>
        <Choice label={t("service.wa.provider")} value={d.provider ?? "meta"} onChange={(v) => set("provider", v)}
          options={[{ value: "meta", label: "WhatsApp Cloud API (Meta)" }, { value: "twilio", label: "Twilio" }]} />
        <Field label={t("service.wa.displayNumber")} value={d.display_number ?? ""} onChange={(e) => set("display_number", e.target.value)} placeholder="+34 600 000 000" hint={t("service.wa.displayNumberHint")} />
        {meta ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("service.wa.phoneNumberId")} value={d.phone_number_id ?? ""} onChange={(e) => set("phone_number_id", e.target.value)} placeholder="1055…" />
            <Field label={t("service.wa.wabaId")} value={d.business_account_id ?? ""} onChange={(e) => set("business_account_id", e.target.value)} placeholder="1023…" />
            <Field label={t("service.wa.accessToken")} type="password" autoComplete="off" value={d.access_token ?? ""} onChange={(e) => set("access_token", e.target.value)}
              placeholder={w.has_access_token ? "••••••••" : "EAAG…"} hint={w.has_access_token ? t("service.wa.keepSecret") : t("service.wa.accessTokenHint")} trailing={<KeyRound className="mr-2 size-4 text-slate-400" />} />
            <Field label={t("service.wa.appSecret")} type="password" autoComplete="off" value={d.app_secret ?? ""} onChange={(e) => set("app_secret", e.target.value)}
              placeholder={w.has_app_secret ? "••••••••" : ""} hint={w.has_app_secret ? t("service.wa.keepSecret") : t("service.wa.appSecretHint")} trailing={<KeyRound className="mr-2 size-4 text-slate-400" />} />
            <Field label={t("service.wa.apiVersion")} value={d.api_version ?? "v24.0"} onChange={(e) => set("api_version", e.target.value)} hint={t("service.wa.apiVersionHint")} />
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("service.wa.twilioSid")} value={d.twilio_account_sid ?? ""} onChange={(e) => set("twilio_account_sid", e.target.value)} placeholder="AC…" />
            <Field label={t("service.wa.twilioToken")} type="password" autoComplete="off" value={d.twilio_auth_token ?? ""} onChange={(e) => set("twilio_auth_token", e.target.value)}
              placeholder={w.has_twilio_token ? "••••••••" : ""} hint={w.has_twilio_token ? t("service.wa.keepSecret") : undefined} trailing={<KeyRound className="mr-2 size-4 text-slate-400" />} />
          </div>
        )}
        <div className="space-y-3 rounded-xl bg-slate-50 p-4 ring-1 ring-slate-200/70">
          <p className="text-sm font-medium text-slate-800">{t("service.wa.webhook")}</p>
          <p className="text-xs text-slate-500">{meta ? t("service.wa.webhookMeta") : t("service.wa.webhookTwilio")}</p>
          <CopyBox label={t("service.wa.callbackUrl")} value={w.webhook_url} />
          {meta && <CopyBox label={t("service.wa.verifyToken")} value={w.verify_token} />}
          {canManage && <button type="button" onClick={() => { if (confirm(t("service.wa.confirmRotate"))) rotate.mutate(); }} className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-800"><RefreshCw className="size-3.5" />{t("service.wa.rotate")}</button>}
        </div>
      </Section>

      <Section title={t("service.wa.template")} hint={t("service.wa.templateHint")}>
        <div className="grid gap-4 sm:grid-cols-[1fr_140px]">
          <Field label={meta ? t("service.wa.templateName") : t("service.wa.contentSid")} value={d.template_name ?? ""} onChange={(e) => set("template_name", e.target.value)} placeholder={meta ? "new_chat_alert" : "HX…"} />
          {meta && <Field label={t("service.wa.templateLanguage")} value={d.template_language ?? "en"} onChange={(e) => set("template_language", e.target.value)} placeholder="en" />}
        </div>
        <CopyBox label={t("service.wa.templateText")} value={t("service.wa.templateSample")} multiline />
      </Section>

      <Section title={t("service.wa.routing")} hint={t("service.wa.routingHint")}>
        <Choice label={t("service.wa.routingRule")} value={d.routing ?? "least_busy"} onChange={(v) => set("routing", v)}
          options={(["least_busy", "round_robin", "first"] as const).map((r) => ({ value: r, label: t(`service.wa.rule.${r}`) }))} />
        <div className="grid gap-4 sm:grid-cols-3">
          <Range label={t("service.wa.maxChats")} value={d.max_chats_per_agent ?? 3} onChange={(v) => set("max_chats_per_agent", v)} min={1} max={10} />
          <Range label={t("service.wa.acceptMinutes")} value={d.accept_minutes ?? 3} onChange={(v) => set("accept_minutes", v)} min={0} max={30} unit=" min" />
          <Range label={t("service.wa.history")} value={d.history_messages ?? 6} onChange={(v) => set("history_messages", v)} min={1} max={20} />
        </div>
        <p className="text-xs text-slate-500">{t("service.wa.acceptHint")}</p>
      </Section>

      {canManage && (
        <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white/95 p-3 shadow-lg ring-1 ring-slate-200 backdrop-blur">
          <Toggle label={t("service.wa.enable")} hint={t("service.wa.enableHint")} checked={!!d.enabled} onChange={(v) => set("enabled", v)} />
          <div className="flex items-center gap-2">
            {save.isSuccess && !save.isPending && <span className="text-xs text-emerald-600">{t("common.saved")}</span>}
            <Button busy={save.isPending} onClick={() => save.mutate(d)}>{t("service.wa.save")}</Button>
          </div>
        </div>
      )}
      {save.error && <Alert>{save.error.message}</Alert>}

      <Agents bot={bot} w={w} canManage={canManage} />

      <Section title={t("service.wa.commands")} hint={t("service.wa.commandsHint")}>
        <ul className="grid gap-2 text-sm sm:grid-cols-2">
          {["reply", "ref", "list", "end", "pass", "online"].map((c) => (
            <li key={c} className="flex gap-2 rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-slate-200/70">
              <code className="shrink-0 rounded bg-white px-1.5 font-mono text-xs leading-5 text-emerald-700 ring-1 ring-slate-200">{t(`service.wa.cmd.${c}`)}</code>
              <span className="text-xs leading-5 text-slate-600">{t(`service.wa.cmd.${c}Hint`)}</span>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

function Agents({ bot, w, canManage }: { bot: Bot; w: WhatsApp; canManage: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const done = (x: WhatsApp) => qc.setQueryData(key(bot.id), x);
  const add = useMutation({
    mutationFn: () => call(api.POST("/api/v1/service/bots/{bot_id}/whatsapp/agents", { params: { path: { bot_id: bot.id } }, body: { name, phone, enabled: true, online: true, sort_order: w.agents.length } })),
    onSuccess: (x) => { setName(""); setPhone(""); done(x); },
  });
  return (
    <Section title={t("service.wa.agents")} hint={t("service.wa.agentsHint")}>
      {w.agents.length === 0 ? <p className="text-sm text-slate-500">{t("service.wa.noAgents")}</p> : (
        <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
          {w.agents.map((a) => <AgentRow key={a.id} bot={bot} a={a} canManage={canManage} onDone={done} configured={w.configured} />)}
        </ul>
      )}
      {canManage && (
        <form className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
          <Field label={t("service.wa.agentName")} value={name} onChange={(e) => setName(e.target.value)} placeholder="Luis" />
          <Field label={t("service.wa.agentPhone")} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+34 611 111 111" />
          <Button type="submit" busy={add.isPending} disabled={!name.trim() || phone.replace(/\D/g, "").length < 7}><Plus className="size-4" />{t("service.wa.addAgent")}</Button>
        </form>
      )}
      {add.error && <Alert>{add.error.message}</Alert>}
    </Section>
  );
}

function AgentRow({ bot, a, canManage, onDone, configured }: { bot: Bot; a: WaAgent; canManage: boolean; onDone: (w: WhatsApp) => void; configured: boolean }) {
  const t = useT();
  const path = { bot_id: bot.id, agent_id: a.id };
  const upd = useMutation({
    mutationFn: (p: Partial<WaAgent>) => call(api.PUT("/api/v1/service/bots/{bot_id}/whatsapp/agents/{agent_id}", {
      params: { path }, body: { name: a.name, phone: a.phone, enabled: a.enabled, online: a.online, sort_order: a.sort_order, ...p },
    })),
    onSuccess: onDone,
  });
  const del = useMutation({ mutationFn: () => call(api.DELETE("/api/v1/service/bots/{bot_id}/whatsapp/agents/{agent_id}", { params: { path } })), onSuccess: onDone });
  const test = useMutation({ mutationFn: () => call(api.POST("/api/v1/service/bots/{bot_id}/whatsapp/agents/{agent_id}/test", { params: { path } })) });
  const windowOpen = !!a.window_until && new Date(a.window_until).getTime() > Date.now();
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3">
      <span className={cx("flex size-9 items-center justify-center rounded-full text-sm font-semibold", a.online && a.enabled ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-500")}>
        {a.name.slice(0, 1).toUpperCase()}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-slate-900">{a.name}</span>
          <span className="font-mono text-xs text-slate-500">{a.phone}</span>
          {!a.enabled ? <Badge>{t("service.wa.disabled")}</Badge> : a.online ? <Badge tone="green">{t("service.wa.online")}</Badge> : <Badge tone="amber">{t("service.wa.offline")}</Badge>}
          {a.open_chats > 0 && <Badge tone="blue">{t("service.wa.openChats", { count: a.open_chats })}</Badge>}
        </div>
        <p className="mt-0.5 text-xs text-slate-500">
          {windowOpen ? t("service.wa.windowOpen", { at: fmtDate(a.window_until!) }) : t("service.wa.windowClosed")}
        </p>
        {test.data && (
          <p className={cx("mt-1 flex items-center gap-1 text-xs", test.data.ok ? "text-emerald-700" : "text-red-700")}>
            {test.data.ok ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}
            {test.data.ok ? (test.data.template ? t("service.wa.testTemplate") : t("service.wa.testOk")) : test.data.error}
          </p>
        )}
      </div>
      {canManage && (
        <div className="flex items-center gap-1.5">
          <Toggle label={t("service.wa.online")} checked={a.online} onChange={(v) => upd.mutate({ online: v })} disabled={!a.enabled} />
          <Button variant="secondary" className="!px-2.5 !py-1.5 !text-xs" busy={test.isPending} disabled={!configured} onClick={() => test.mutate()}><Send className="size-3.5" />{t("service.wa.test")}</Button>
          <button type="button" title={t("common.delete")} onClick={() => { if (confirm(t("service.wa.confirmDelete", { name: a.name }))) del.mutate(); }}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="size-4" /></button>
        </div>
      )}
    </li>
  );
}
