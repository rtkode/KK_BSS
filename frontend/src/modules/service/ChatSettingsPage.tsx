import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bot, CheckCircle2, Code, KeyRound, Sparkles, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Field, Spinner, fmtDate } from "@/ui";
import { AccountPicker, CopyBox, Section, Toggle } from "./parts";
import { skeys, statusTone, useAi, useBot, useBots, useServiceAccounts } from "./service";

/** /service/settings — the embed script of every chatbot, and the AI connection. */
export function ChatSettingsPage() {
  const t = useT();
  const accounts = useServiceAccounts();
  const own = accounts.data?.find((a) => a.own);
  const [tenant, setTenant] = useState("");
  const bots = useBots(tenant);
  return (
    <div>
      <PageHeader title={t("service.settings.title")} subtitle={t("service.settings.subtitle")} actions={<AccountPicker value={tenant} onChange={setTenant} all={false} />} />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-5" data-tour="settings-scripts">
          <Section title={t("service.settings.scripts")} hint={t("service.settings.scriptsHint")}>
            {bots.isPending ? <Spinner /> : !bots.data?.length ? (
              <p className="text-sm text-slate-500">{t("service.settings.noBots")} <Link to="/service/bots" className="font-medium text-brand-ink underline">{t("service.settings.makeBot")}</Link></p>
            ) : bots.data.filter((b) => !tenant || b.tenant_id === tenant).map((b) => <Script key={b.id} id={b.id} />)}
          </Section>
        </div>
        <div data-tour="settings-ai">
          <AiPanel tenant={tenant || own?.id || ""} />
        </div>
      </div>
    </div>
  );
}

function Script({ id }: { id: string }) {
  const t = useT();
  const bot = useBot(id);
  if (!bot.data) return <Spinner />;
  const b = bot.data;
  return (
    <div className="rounded-xl bg-slate-50 p-4 ring-1 ring-slate-200/70">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="flex size-7 items-center justify-center rounded-lg text-white" style={{ background: String(b.appearance.primary_color) }}><Bot className="size-4" /></span>
        <Link to={`/service/bots/${b.id}`} className="font-medium text-slate-900 hover:underline">{b.name}</Link>
        <Badge tone={statusTone(b.status)}>{t(`service.bots.status.${b.status}`)}</Badge>
        <span className="text-xs text-slate-500">{b.tenant_name}</span>
        <Link to={`/service/bots/${b.id}`} className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-brand-ink hover:underline"><Code className="size-3.5" />{t("service.settings.installHelp")}</Link>
      </div>
      <CopyBox value={b.embed_script} multiline />
      <p className="mt-2 text-xs text-slate-500">
        {b.allowed_domains.length ? t("service.settings.domains", { list: b.allowed_domains.join(", ") }) : t("service.settings.anyDomain")}
        {b.status !== "live" && <> · <span className="text-amber-700">{t("service.settings.notLive")}</span></>}
      </p>
    </div>
  );
}

function AiPanel({ tenant }: { tenant: string }) {
  const t = useT();
  const qc = useQueryClient();
  const me = useMe().data;
  const canManage = !!me?.permissions.includes("service.manage");
  const ai = useAi(tenant);
  const [key, setKey] = useState("");
  const [model, setModel] = useState("");
  const [share, setShare] = useState(true);
  useEffect(() => { if (ai.data) { setModel(ai.data.model ?? ""); setShare(ai.data.share_below); } }, [ai.data]);
  const save = useMutation({
    mutationFn: (clear?: boolean) => call(api.PUT("/api/v1/service/ai", { body: { tenant_id: tenant || null, api_key: key || null, clear_key: !!clear, model: model || null, share_below: share } })),
    onSuccess: (d) => { setKey(""); qc.setQueryData(skeys.ai(tenant), d); void qc.invalidateQueries({ queryKey: ["service", "bot"] }); },
  });
  const test = useMutation({ mutationFn: () => call(api.POST("/api/v1/service/ai/test", { body: { tenant_id: tenant || null } })) });
  if (ai.isPending) return <Spinner />;
  if (ai.error) return <Alert>{ai.error.message}</Alert>;
  const a = ai.data;
  return (
    <Section title={t("service.settings.ai")} hint={t("service.settings.aiHint")}
      actions={<Badge tone={a.effective_source === "none" ? "slate" : "green"}>{t(`service.settings.source.${a.effective_source}`)}</Badge>}>
      {!a.allowed && <Alert tone="info">{t("service.editor.aiNotAllowed")}</Alert>}
      <div className="flex items-center gap-3 rounded-xl bg-gradient-to-br from-violet-50 to-sky-50 p-3 ring-1 ring-violet-100">
        <Sparkles className="size-5 shrink-0 text-violet-600" />
        <p className="text-sm text-slate-700">{t("service.settings.effective", { model: t(`service.model.${a.effective_model}`) })}</p>
      </div>
      <fieldset disabled={!canManage} className="space-y-4">
        <Field label={t("service.settings.key")} type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)}
          placeholder={a.has_key ? `sk-ant-…${a.key_hint ?? ""}` : "sk-ant-…"} hint={a.has_key ? t("service.settings.keySet", { hint: a.key_hint ?? "" }) : t("service.settings.keyHint")}
          trailing={<KeyRound className="mr-2 size-4 text-slate-400" />} />
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-slate-700">{t("service.settings.model")}</span>
          <select value={model} onChange={(e) => setModel(e.target.value)} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
            <option value="">{t("service.settings.modelInherit")}</option>
            {a.models.map((m) => <option key={m} value={m}>{t(`service.model.${m}`)}</option>)}
          </select>
        </label>
        <Toggle label={t("service.settings.share")} hint={t("service.settings.shareHint")} checked={share} onChange={setShare} />
        {save.error && <Alert>{save.error.message}</Alert>}
        <div className="flex flex-wrap gap-2">
          <Button busy={save.isPending} onClick={() => save.mutate(false)}>{t("common.save")}</Button>
          <Button variant="secondary" busy={test.isPending} onClick={() => test.mutate()}>{t("service.settings.test")}</Button>
          {a.has_key && <Button variant="danger" onClick={() => { if (confirm(t("service.settings.confirmClear"))) save.mutate(true); }}>{t("service.settings.clear")}</Button>}
        </div>
      </fieldset>
      {test.data && (
        <div className={test.data.ok ? "rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900 ring-1 ring-emerald-200" : "rounded-xl bg-red-50 p-3 text-sm text-red-800 ring-1 ring-red-200"}>
          <span className="mb-1 flex items-center gap-1.5 font-medium">{test.data.ok ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}{test.data.ok ? t("service.settings.testOk", { model: test.data.model }) : t("service.settings.testFail")}</span>
          {test.data.reply ?? test.data.error}
        </div>
      )}
      {a.updated_at && <p className="text-xs text-slate-400">{t("service.settings.updated", { at: fmtDate(a.updated_at), by: a.updated_by ?? "—" })}</p>}
      <CopyBox label={t("service.settings.envLabel")} value="ANTHROPIC_API_KEY=sk-ant-…" />
    </Section>
  );
}
