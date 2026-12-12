import { usePageActiveRef } from "@/app/drafts/context";
import { useMutation } from "@tanstack/react-query";
import {
  ArrowLeft, Bell, BrainCircuit, Code, Headphones, Languages, MessageCircle, Palette, Settings2, ShieldCheck, Sparkles, Trash2, Upload, Workflow, Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Field, SecretOnce, Spinner, cx, fmtDate } from "@/ui";
import { launcherIcon } from "./BotsPage";
import { AnswersList } from "./AnswersPage";
import { FlowsList } from "./FlowsPage";
import { Choice, ColorInput, CopyBox, ListInput, Range, Section, Tabs, TextArea, Toggle } from "./parts";
import {
  LANGS, LAUNCHER_ICONS, PERSONAS, skeys, statusTone, useBot, useServiceChanged, widgetConfig,
  type Appearance, type Behaviour, type Bot, type Rules, type Texts,
} from "./service";
import { WhatsAppTab } from "./WhatsAppTab";
import { WidgetPreview } from "./WidgetPreview";
import { useQueryClient } from "@tanstack/react-query";

type Tab = "setup" | "ai" | "look" | "texts" | "people" | "whatsapp" | "answers" | "flows" | "monitor" | "install";
type Draft = {
  name: string; status: string; default_language: string; languages: string[]; allowed_domains: string[];
  texts: Record<string, Texts>; appearance: Appearance; behaviour: Behaviour; monitor: Rules;
};

const toDraft = (b: Bot): Draft => ({
  name: b.name, status: b.status, default_language: b.default_language, languages: [...b.languages],
  allowed_domains: [...b.allowed_domains], texts: b.texts as unknown as Record<string, Texts>,
  appearance: b.appearance as unknown as Appearance, behaviour: b.behaviour as unknown as Behaviour, monitor: b.monitor as unknown as Rules,
});

/** /service/bots/:botId — everything about one chatbot, with the widget live on the right. */
export function BotEditor() {
  const { botId = "" } = useParams();
  const bot = useBot(botId);
  if (bot.isPending) return <Spinner />;
  if (bot.error) return <Alert>{bot.error.message}</Alert>;
  return <Editor key={bot.data.id} bot={bot.data} />;
}

function Editor({ bot }: { bot: Bot }) {
  const t = useT();
  const nav = useNavigate();
  const qc = useQueryClient();
  const changed = useServiceChanged();
  const me = useMe().data;
  const canManage = !!me?.permissions.includes("service.manage");
  const [tab, setTab] = useState<Tab>("setup");
  const [d, setD] = useState<Draft>(() => toDraft(bot));
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => { setD((x) => ({ ...x, [k]: v })); setDirty(true); };
  const app = <K extends keyof Appearance>(k: K, v: Appearance[K]) => set("appearance", { ...d.appearance, [k]: v });
  const beh = <K extends keyof Behaviour>(k: K, v: Behaviour[K]) => set("behaviour", { ...d.behaviour, [k]: v });
  const mon = <K extends keyof Rules>(k: K, v: Rules[K]) => set("monitor", { ...d.monitor, [k]: v });

  const save = useMutation({
    mutationFn: (patch?: Partial<Draft>) => call(api.PUT("/api/v1/service/bots/{bot_id}", {
      params: { path: { bot_id: bot.id } }, body: { ...d, ...patch } as never,
    })),
    onSuccess: (b) => {
      qc.setQueryData(skeys.bot(bot.id), b);
      void changed();
      setDirty(false); setSavedAt(Date.now());
    },
  });
  const remove = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/service/bots/{bot_id}", { params: { path: { bot_id: bot.id } } })),
    onSuccess: () => { void changed(); nav("/service/bots"); },
  });

  // Ctrl+S saves.
  const saveRef = useRef(() => {});
  saveRef.current = () => { if (dirty && canManage) save.mutate(undefined); };
  const onScreen = usePageActiveRef();
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (onScreen.current && (e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); saveRef.current(); } };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  const config = useMemo(() => widgetConfig(bot, d), [bot, d]);
  const Icon = launcherIcon(d.appearance.launcher_icon);

  const tabs: { id: Tab; label: string; icon: typeof Zap }[] = [
    { id: "setup", label: t("service.editor.tab.setup"), icon: Settings2 },
    { id: "ai", label: t("service.editor.tab.ai"), icon: BrainCircuit },
    { id: "look", label: t("service.editor.tab.look"), icon: Palette },
    { id: "texts", label: t("service.editor.tab.texts"), icon: Languages },
    { id: "people", label: t("service.editor.tab.people"), icon: Headphones },
    { id: "whatsapp", label: "WhatsApp", icon: MessageCircle },
    { id: "answers", label: t("service.editor.tab.answers"), icon: Zap },
    { id: "flows", label: t("service.editor.tab.flows"), icon: Workflow },
    { id: "monitor", label: t("service.editor.tab.monitor"), icon: Bell },
    { id: "install", label: t("service.editor.tab.install"), icon: Code },
  ];

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Link to="/service/bots" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800" aria-label={t("service.back")}><ArrowLeft className="size-5" /></Link>
        <span className="flex size-11 items-center justify-center rounded-2xl text-white shadow" style={{ background: d.appearance.primary_color }}><Icon className="size-6" /></span>
        <div className="min-w-0">
          <h1 className="font-display truncate text-2xl text-slate-900">{d.name || t("service.bots.untitled")}</h1>
          <p className="text-xs text-slate-500">{bot.tenant_name} · {t("service.editor.updated", { at: fmtDate(bot.updated_at), by: bot.updated_by ?? "—" })}</p>
        </div>
        <Badge tone={statusTone(d.status)}>{t(`service.bots.status.${d.status}`)}</Badge>
        <div className="ml-auto flex items-center gap-2" data-tour="bot-save">
          {savedAt && !dirty && <span className="text-xs text-emerald-600">{t("common.saved")}</span>}
          {dirty && <span className="text-xs text-amber-600">{t("service.editor.unsaved")}</span>}
          {canManage && d.status !== "live" && (
            <Button variant="secondary" onClick={() => { set("status", "live"); save.mutate({ status: "live" }); }}>{t("service.editor.goLive")}</Button>
          )}
          {canManage && <Button onClick={() => save.mutate(undefined)} busy={save.isPending} disabled={!dirty}>{t("common.saveChanges")}</Button>}
        </div>
      </div>
      {save.error && <div className="mb-4"><Alert>{save.error.message}</Alert></div>}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="min-w-0">
          <Tabs value={tab} onChange={setTab} tabs={tabs} />
          <fieldset disabled={!canManage} className="mt-5 space-y-5">
            {tab === "setup" && <SetupTab d={d} set={set} beh={beh} bot={bot} />}
            {tab === "ai" && <AiTab d={d} beh={beh} bot={bot} />}
            {tab === "look" && <LookTab d={d} app={app} bot={bot} />}
            {tab === "texts" && <TextsTab d={d} set={set} />}
            {tab === "people" && <PeopleTab d={d} beh={beh} bot={bot} />}
            {tab === "whatsapp" && <WhatsAppTab bot={bot} canManage={canManage} />}
            {tab === "answers" && <AnswersList tenant={bot.tenant_id} bot={bot.id} embedded />}
            {tab === "flows" && (
              <>
                <Section title={t("service.editor.flowsSwitch")}>
                  <Toggle label={t("service.editor.useFlows")} hint={d.behaviour.use_flows ? t("service.editor.useFlowsOn") : t("service.editor.useFlowsOff")}
                    checked={d.behaviour.use_flows} onChange={(v) => { beh("use_flows", v); save.mutate({ behaviour: { ...d.behaviour, use_flows: v } }); }} />
                </Section>
                <div className={cx(!d.behaviour.use_flows && "opacity-60")}><FlowsList tenant={bot.tenant_id} bot={bot.id} embedded /></div>
              </>
            )}
            {tab === "monitor" && <MonitorTab d={d} mon={mon} />}
            {tab === "install" && <InstallTab d={d} set={set} bot={bot} />}
            {tab === "setup" && canManage && (
              <Section title={t("service.editor.danger")}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-slate-600">{t("service.editor.deleteHint")}</p>
                  <Button variant="danger" busy={remove.isPending} onClick={() => { if (confirm(t("service.editor.confirmDelete"))) remove.mutate(); }}><Trash2 className="size-4" />{t("service.editor.delete")}</Button>
                </div>
              </Section>
            )}
          </fieldset>
        </div>
        <div className="xl:sticky xl:top-4 xl:self-start">
          <WidgetPreview bot={bot} config={config} />
        </div>
      </div>
    </div>
  );
}

type SetFn = <K extends keyof Draft>(k: K, v: Draft[K]) => void;
type BehFn = <K extends keyof Behaviour>(k: K, v: Behaviour[K]) => void;

function SetupTab({ d, set, beh, bot }: { d: Draft; set: SetFn; beh: BehFn; bot: Bot }) {
  const t = useT();
  return (
    <>
      <Section title={t("service.editor.basics")}>
        <Field label={t("service.bots.name")} value={d.name} onChange={(e) => set("name", e.target.value)} maxLength={120} />
        <Choice label={t("service.editor.status")} value={d.status} onChange={(v) => set("status", v)}
          options={["draft", "live", "paused"].map((s) => ({ value: s, label: t(`service.bots.status.${s}`) }))} />
        <p className="-mt-2 text-xs text-slate-500">{t(`service.editor.statusHint.${d.status}`)}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <span className="mb-1 block text-sm font-medium text-slate-700">{t("service.editor.languages")}</span>
            <div className="flex gap-2">
              {LANGS.map((l) => {
                const on = d.languages.includes(l);
                return (
                  <button key={l} type="button" onClick={() => {
                    const next = on ? d.languages.filter((x) => x !== l) : [...d.languages, l];
                    if (!next.length) return;
                    set("languages", next);
                    if (!next.includes(d.default_language)) set("default_language", next[0]!);
                  }} className={cx("rounded-lg px-3 py-1.5 text-sm ring-1", on ? "bg-slate-900 text-white ring-transparent" : "bg-white text-slate-600 ring-slate-200")}>
                    {t(`service.lang.${l}`)}
                  </button>
                );
              })}
            </div>
          </div>
          <Choice label={t("service.bots.defaultLanguage")} value={d.default_language} onChange={(v) => set("default_language", v)}
            options={d.languages.map((l) => ({ value: l, label: t(`service.lang.${l}`) }))} />
        </div>
        <p className="text-xs text-slate-500">{t("service.editor.languagesHint")}</p>
      </Section>
      <Section title={t("service.editor.data")} hint={t("service.editor.dataHint")}>
        <Toggle label={t("service.editor.useAnswers")} hint={t("service.editor.useAnswersHint")} checked={d.behaviour.use_answers} onChange={(v) => beh("use_answers", v)} />
        <Toggle label={t("service.editor.useFlows")} hint={t("service.editor.useFlowsHint")} checked={d.behaviour.use_flows} onChange={(v) => beh("use_flows", v)} />
        <Toggle label={t("service.editor.useKnowledge")} hint={t("service.editor.useKnowledgeHint")} checked={d.behaviour.use_knowledge} onChange={(v) => beh("use_knowledge", v)} />
        <Toggle label={t("service.editor.useCatalogue")} hint={t("service.editor.useCatalogueHint")} checked={d.behaviour.use_catalogue} onChange={(v) => beh("use_catalogue", v)} />
        <Toggle label={t("service.editor.useCustomer")} hint={t("service.editor.useCustomerHint")} checked={d.behaviour.use_customer_data} onChange={(v) => beh("use_customer_data", v)} />
        <Toggle label={t("service.editor.verify")} hint={t("service.editor.verifyHint")} checked={d.behaviour.verify_customers} disabled={!d.behaviour.use_customer_data} onChange={(v) => beh("verify_customers", v)} />
        <Toggle label={t("service.editor.solveEsim")} hint={t("service.editor.solveEsimHint")} checked={d.behaviour.solve_esim_issues ?? true} disabled={!d.behaviour.use_customer_data} onChange={(v) => beh("solve_esim_issues", v)} />
        <Toggle label={t("service.editor.planCards")} hint={t("service.editor.planCardsHint")} checked={d.behaviour.show_plan_cards} onChange={(v) => beh("show_plan_cards", v)} />
        <Toggle label={t("service.editor.sources")} hint={t("service.editor.sourcesHint")} checked={d.behaviour.show_sources} onChange={(v) => beh("show_sources", v)} />
        <Field label={t("service.editor.storeUrl")} hint={bot.store_url ? t("service.editor.storeUrlHint", { url: bot.store_url }) : t("service.editor.storeUrlNone")}
          value={d.behaviour.store_url} onChange={(e) => beh("store_url", e.target.value)} placeholder={bot.store_url ?? "https://"} />
      </Section>
    </>
  );
}

function AiTab({ d, beh, bot }: { d: Draft; beh: BehFn; bot: Bot }) {
  const t = useT();
  const b = d.behaviour;
  return (
    <>
      {!bot.ai_allowed ? <Alert tone="info">{t("service.editor.aiNotAllowed")}</Alert>
        : !bot.ai_available ? <Alert tone="info">{t("service.editor.aiNoKey")} <Link className="font-medium underline" to="/service/settings">{t("service.editor.toSettings")}</Link></Alert>
        : <Alert tone="success">{t(`service.editor.aiSource.${bot.ai_source}`)}</Alert>}
      <Section title={t("service.editor.ai")} hint={t("service.editor.aiHint")}>
        <Toggle label={<span className="inline-flex items-center gap-1.5"><Sparkles className="size-4 text-violet-500" />{t("service.editor.aiEnabled")}</span>} hint={t("service.editor.aiEnabledHint")} checked={b.ai_enabled} onChange={(v) => beh("ai_enabled", v)} />
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-700">{t("service.editor.model")}</span>
            <select value={b.model} onChange={(e) => beh("model", e.target.value)} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
              <option value="">{t("service.editor.modelDefault")}</option>
              {bot.models.map((m) => <option key={m} value={m}>{t(`service.model.${m}`)}</option>)}
            </select>
          </label>
          <Choice label={t("service.editor.effort")} value={b.effort} onChange={(v) => beh("effort", v)}
            options={(["low", "medium", "high"] as const).map((e) => ({ value: e, label: t(`service.editor.effortLevel.${e}`) }))} />
        </div>
        <Choice label={t("service.editor.persona")} value={b.persona} onChange={(v) => beh("persona", v)}
          options={PERSONAS.map((p) => ({ value: p, label: t(`service.persona.${p}`) }))} />
        <TextArea label={t("service.editor.instructions")} hint={t("service.editor.instructionsHint")} rows={6} maxLength={4000}
          value={b.instructions} onChange={(v) => beh("instructions", v)} placeholder={t("service.editor.instructionsPh")} />
        <Range label={t("service.editor.maxWords")} value={b.max_words} min={30} max={400} step={10} onChange={(v) => beh("max_words", v)} />
      </Section>
      <Section title={t("service.editor.aiTools")} hint={t("service.editor.aiToolsHint")}>
        <ul className="grid gap-2 text-sm sm:grid-cols-2">
          {["search_knowledge", "find_plans", "list_destinations", "get_my_account", "request_human"].map((k) => (
            <li key={k} className="flex items-start gap-2 rounded-lg bg-slate-50 p-2.5">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-500" />
              <span><span className="block font-medium text-slate-800">{t(`service.tool.${k}.name`)}</span><span className="text-xs text-slate-500">{t(`service.tool.${k}.text`)}</span></span>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

function LookTab({ d, app, bot }: { d: Draft; app: <K extends keyof Appearance>(k: K, v: Appearance[K]) => void; bot: Bot }) {
  const t = useT();
  const a = d.appearance;
  const qc = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: (f: File) => {
      const body = new FormData();
      body.append("file", f);
      return call(api.POST("/api/v1/service/bots/{bot_id}/avatar", { params: { path: { bot_id: bot.id } }, body: body as never, bodySerializer: (b) => b as unknown as FormData }));
    },
    onSuccess: (b) => qc.setQueryData(skeys.bot(bot.id), b),
  });
  const clear = useMutation({
    mutationFn: () => call(api.DELETE("/api/v1/service/bots/{bot_id}/avatar", { params: { path: { bot_id: bot.id } } })),
    onSuccess: (b) => qc.setQueryData(skeys.bot(bot.id), b),
  });
  const presets = ["#4F46E5", "#0EA5E9", "#10B981", "#F59E0B", "#EF4444", "#EC4899", "#8B5CF6", "#0F172A"];
  return (
    <>
      <Section title={t("service.editor.colors")}>
        <div className="flex flex-wrap gap-2">
          {presets.map((c) => (
            <button key={c} type="button" aria-label={c} onClick={() => app("primary_color", c)}
              className={cx("size-8 rounded-full ring-2 ring-offset-2 transition", a.primary_color.toUpperCase() === c ? "ring-slate-900" : "ring-transparent hover:ring-slate-300")} style={{ background: c }} />
          ))}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <ColorInput label={t("service.editor.primary")} value={a.primary_color} onChange={(v) => app("primary_color", v)} />
          <ColorInput label={t("service.editor.onPrimary")} value={a.text_on_primary} onChange={(v) => app("text_on_primary", v)} />
          <ColorInput label={t("service.editor.background")} value={a.background} onChange={(v) => app("background", v)} />
          <ColorInput label={t("service.editor.botBubble")} value={a.bot_bubble} onChange={(v) => app("bot_bubble", v)} />
        </div>
        <Choice label={t("service.editor.theme")} value={a.theme} onChange={(v) => app("theme", v)}
          options={(["light", "dark", "auto"] as const).map((v) => ({ value: v, label: t(`service.editor.themes.${v}`) }))} />
      </Section>
      <Section title={t("service.editor.launcher")}>
        <Choice label={t("service.editor.launcherIcon")} value={a.launcher_icon} onChange={(v) => app("launcher_icon", v)}
          options={LAUNCHER_ICONS.map((v) => { const I = launcherIcon(v); return { value: v, label: t(`service.editor.icons.${v}`), icon: <I className="size-4" /> }; })} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Choice label={t("service.editor.launcherStyle")} value={a.launcher_style} onChange={(v) => app("launcher_style", v)}
            options={(["circle", "pill"] as const).map((v) => ({ value: v, label: t(`service.editor.styles.${v}`) }))} />
          <Choice label={t("service.editor.position")} value={a.position} onChange={(v) => app("position", v)}
            options={(["left", "right"] as const).map((v) => ({ value: v, label: t(`service.editor.positions.${v}`) }))} />
        </div>
        {a.launcher_style === "pill" && <Field label={t("service.editor.launcherLabel")} value={a.launcher_label} maxLength={30} onChange={(e) => app("launcher_label", e.target.value)} placeholder={d.texts[d.default_language]?.title} />}
        <div className="grid gap-4 sm:grid-cols-2">
          <Range label={t("service.editor.offsetX")} value={a.offset_x} min={0} max={200} unit="px" onChange={(v) => app("offset_x", v)} />
          <Range label={t("service.editor.offsetY")} value={a.offset_y} min={0} max={200} unit="px" onChange={(v) => app("offset_y", v)} />
        </div>
      </Section>
      <Section title={t("service.editor.window")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Choice label={t("service.editor.header")} value={a.header_style} onChange={(v) => app("header_style", v)}
            options={(["gradient", "solid", "minimal"] as const).map((v) => ({ value: v, label: t(`service.editor.headers.${v}`) }))} />
          <Choice label={t("service.editor.bubbles")} value={a.bubble_style} onChange={(v) => app("bubble_style", v)}
            options={(["rounded", "square"] as const).map((v) => ({ value: v, label: t(`service.editor.bubbleStyles.${v}`) }))} />
        </div>
        <Choice label={t("service.editor.font")} value={a.font} onChange={(v) => app("font", v)}
          options={(["system", "inherit"] as const).map((v) => ({ value: v, label: t(`service.editor.fonts.${v}`) }))} />
        <div className="grid gap-4 sm:grid-cols-3">
          <Range label={t("service.editor.width")} value={a.width} min={300} max={520} unit="px" onChange={(v) => app("width", v)} />
          <Range label={t("service.editor.height")} value={a.height} min={420} max={820} unit="px" onChange={(v) => app("height", v)} />
          <Range label={t("service.editor.radius")} value={a.radius} min={0} max={32} unit="px" onChange={(v) => app("radius", v)} />
        </div>
        <div>
          <span className="mb-1 block text-sm font-medium text-slate-700">{t("service.editor.avatar")}</span>
          <div className="flex items-center gap-3">
            <span className="flex size-12 items-center justify-center overflow-hidden rounded-full text-white" style={{ background: a.primary_color }}>
              {bot.avatar_url ? <img src={bot.avatar_url} alt="" className="size-full object-cover" /> : (() => { const I = launcherIcon("bot"); return <I className="size-6" />; })()}
            </span>
            <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ""; }} />
            <Button type="button" variant="secondary" busy={upload.isPending} onClick={() => file.current?.click()}><Upload className="size-4" />{t("common.upload")}</Button>
            {bot.avatar_url && <Button type="button" variant="secondary" busy={clear.isPending} onClick={() => clear.mutate()}>{t("common.remove")}</Button>}
          </div>
          <p className="mt-1 text-xs text-slate-500">{t("service.editor.avatarHint")}</p>
          {(upload.error || clear.error) && <div className="mt-2"><Alert>{(upload.error ?? clear.error)?.message}</Alert></div>}
        </div>
        <Toggle label={t("service.editor.showLogo")} hint={t("service.editor.showLogoHint")} checked={a.show_logo} onChange={(v) => app("show_logo", v)} />
        <Toggle label={t("service.editor.showBranding")} hint={t("service.editor.showBrandingHint", { brand: bot.brand_name })} checked={a.show_branding} onChange={(v) => app("show_branding", v)} />
      </Section>
      <Section title={t("service.editor.behaviourOnPage")}>
        <Toggle label={t("service.editor.openOnLoad")} checked={a.open_on_load} onChange={(v) => app("open_on_load", v)} />
        <Range label={t("service.editor.proactive")} value={a.proactive_delay} min={0} max={120} unit="s" onChange={(v) => app("proactive_delay", v)} />
        <p className="-mt-2 text-xs text-slate-500">{t("service.editor.proactiveHint")}</p>
        <Toggle label={t("service.editor.sound")} checked={a.sound} onChange={(v) => app("sound", v)} />
        <Toggle label={t("service.editor.mobileFull")} checked={a.mobile_fullscreen} onChange={(v) => app("mobile_fullscreen", v)} />
      </Section>
    </>
  );
}

function TextsTab({ d, set }: { d: Draft; set: SetFn }) {
  const t = useT();
  const [lang, setLang] = useState(d.default_language);
  const tx = (d.texts[lang] ?? d.texts[d.default_language]) as Texts;
  const put = <K extends keyof Texts>(k: K, v: Texts[K]) => set("texts", { ...d.texts, [lang]: { ...tx, [k]: v } });
  return (
    <Section title={t("service.editor.texts")} hint={t("service.editor.textsHint")}
      actions={d.languages.length > 1 ? (
        <div className="inline-flex rounded-lg bg-slate-100 p-0.5">
          {d.languages.map((l) => <button key={l} type="button" onClick={() => setLang(l)} className={cx("rounded-md px-3 py-1 text-xs font-medium", lang === l ? "bg-white shadow-sm" : "text-slate-500")}>{t(`service.lang.${l}`)}</button>)}
        </div>
      ) : undefined}>
      {tx && (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("service.text.title")} value={tx.title} maxLength={60} onChange={(e) => put("title", e.target.value)} />
            <Field label={t("service.text.subtitle")} value={tx.subtitle} maxLength={100} onChange={(e) => put("subtitle", e.target.value)} />
          </div>
          <TextArea label={t("service.text.greeting")} value={tx.greeting} rows={2} maxLength={500} onChange={(v) => put("greeting", v)} />
          <ListInput label={t("service.text.starters")} hint={t("service.text.startersHint")} value={tx.starters} max={6} onChange={(v) => put("starters", v)} />
          <Field label={t("service.text.proactive")} value={tx.proactive} maxLength={200} onChange={(e) => put("proactive", e.target.value)} />
          <Field label={t("service.text.placeholder")} value={tx.placeholder} maxLength={80} onChange={(e) => put("placeholder", e.target.value)} />
          <TextArea label={t("service.text.fallback")} hint={t("service.text.fallbackHint")} value={tx.fallback} rows={2} maxLength={500} onChange={(v) => put("fallback", v)} />
          <TextArea label={t("service.text.handoff")} value={tx.handoff} rows={2} maxLength={500} onChange={(v) => put("handoff", v)} />
          <TextArea label={t("service.text.offline")} value={tx.offline} rows={2} maxLength={500} onChange={(v) => put("offline", v)} />
        </>
      )}
    </Section>
  );
}

const DAYS = [0, 1, 2, 3, 4, 5, 6];

function PeopleTab({ d, beh, bot }: { d: Draft; beh: BehFn; bot: Bot }) {
  const t = useT();
  const b = d.behaviour;
  const oh = b.office_hours;
  const setOh = (patch: Partial<Behaviour["office_hours"]>) => beh("office_hours", { ...oh, ...patch });
  const zones = useMemo(() => {
    try { return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone"); } catch { return ["UTC"]; }
  }, []);
  return (
    <>
      {!bot.live_chat_allowed && <Alert tone="info">{t("service.editor.liveOff")}</Alert>}
      <Section title={t("service.editor.handoff")} hint={t("service.editor.handoffHint")}>
        <Toggle label={t("service.editor.handoffOn")} checked={b.handoff_enabled} onChange={(v) => beh("handoff_enabled", v)} />
        <ListInput label={t("service.editor.handoffWords")} hint={t("service.editor.handoffWordsHint")} value={b.handoff_words} onChange={(v) => beh("handoff_words", v)} placeholder={t("service.editor.handoffWordsPh")} />
      </Section>
      <Section title={t("service.editor.hours")} hint={t("service.editor.hoursHint")}>
        <Toggle label={t("service.editor.hoursOn")} checked={oh.enabled} onChange={(v) => setOh({ enabled: v })} />
        {oh.enabled && (
          <>
            <div className="flex flex-wrap gap-1.5">
              {DAYS.map((i) => {
                const on = oh.days.includes(i);
                return <button key={i} type="button" onClick={() => setOh({ days: on ? oh.days.filter((x) => x !== i) : [...oh.days, i].sort() })}
                  className={cx("w-12 rounded-lg py-1.5 text-sm ring-1", on ? "bg-slate-900 text-white ring-transparent" : "bg-white text-slate-500 ring-slate-200")}>{t(`service.day.${i}`)}</button>;
              })}
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label={t("service.editor.from")} type="time" value={oh.start} onChange={(e) => setOh({ start: e.target.value })} />
              <Field label={t("service.editor.to")} type="time" value={oh.end} onChange={(e) => setOh({ end: e.target.value })} />
              <label className="block">
                <span className="mb-1.5 block text-sm font-medium text-slate-700">{t("service.editor.timezone")}</span>
                <select value={oh.timezone} onChange={(e) => setOh({ timezone: e.target.value })} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                  {zones.map((z) => <option key={z} value={z}>{z}</option>)}
                </select>
              </label>
            </div>
          </>
        )}
      </Section>
      <Section title={t("service.editor.conversation")}>
        <Choice label={t("service.editor.prechat")} value={b.prechat} onChange={(v) => beh("prechat", v)}
          options={(["off", "optional", "required"] as const).map((v) => ({ value: v, label: t(`service.editor.prechats.${v}`) }))} />
        <Toggle label={t("service.editor.csat")} hint={t("service.editor.csatHint")} checked={b.csat} onChange={(v) => beh("csat", v)} />
        <Range label={t("service.editor.autoClose")} value={b.auto_close_minutes} min={5} max={240} step={5} unit=" min" onChange={(v) => beh("auto_close_minutes", v)} />
      </Section>
    </>
  );
}

function MonitorTab({ d, mon }: { d: Draft; mon: <K extends keyof Rules>(k: K, v: Rules[K]) => void }) {
  const t = useT();
  const r = d.monitor;
  return (
    <>
      <Alert tone="info">{t("service.editor.monitorIntro")}</Alert>
      <Section title={t("service.editor.monitorChat")}>
        <Toggle label={t("service.rule.negative_sentiment")} hint={t("service.rule.negative_sentimentHint")} checked={r.negative_sentiment} onChange={(v) => mon("negative_sentiment", v)} />
        <Toggle label={t("service.rule.keywords")} hint={t("service.rule.keywordsHint")} checked={r.keywords_on} onChange={(v) => mon("keywords_on", v)} />
        {r.keywords_on && <ListInput label={t("service.rule.keywordList")} value={r.keywords} max={50} onChange={(v) => mon("keywords", v)} />}
        <Toggle label={t("service.rule.human_requested")} hint={t("service.rule.human_requestedHint")} checked={r.human_requested} onChange={(v) => mon("human_requested", v)} />
        <div className="grid gap-4 sm:grid-cols-3">
          <Range label={t("service.rule.waiting")} value={r.waiting_minutes} min={1} max={60} unit=" min" onChange={(v) => mon("waiting_minutes", v)} />
          <Range label={t("service.rule.unanswered")} value={r.unanswered_threshold} min={1} max={10} onChange={(v) => mon("unanswered_threshold", v)} />
          <Range label={t("service.rule.lowRating")} value={r.low_rating} min={1} max={4} unit=" ★" onChange={(v) => mon("low_rating", v)} />
        </div>
      </Section>
      <Section title={t("service.editor.monitorAgent")} hint={t("service.editor.monitorAgentHint")}>
        <Toggle label={t("service.rule.volume_spike")} hint={t("service.rule.volume_spikeHint")} checked={r.volume_spike} onChange={(v) => mon("volume_spike", v)} />
        <Toggle label={t("service.rule.service_failures")} hint={t("service.rule.service_failuresHint")} checked={r.service_failures} onChange={(v) => mon("service_failures", v)} />
        <Toggle label={t("service.rule.knowledge_gaps")} hint={t("service.rule.knowledge_gapsHint")} checked={r.knowledge_gaps} onChange={(v) => mon("knowledge_gaps", v)} />
        <Toggle label={t("service.rule.ai_summaries")} hint={t("service.rule.ai_summariesHint")} checked={r.ai_summaries} onChange={(v) => mon("ai_summaries", v)} />
      </Section>
    </>
  );
}

function InstallTab({ d, set, bot }: { d: Draft; set: SetFn; bot: Bot }) {
  const t = useT();
  const qc = useQueryClient();
  const [secret, setSecret] = useState<string | null>(null);
  const rotate = useMutation({
    mutationFn: () => call(api.POST("/api/v1/service/bots/{bot_id}/rotate-key", { params: { path: { bot_id: bot.id } } })),
    onSuccess: (b) => qc.setQueryData(skeys.bot(bot.id), b),
  });
  const newSecret = useMutation({
    mutationFn: () => call(api.POST("/api/v1/service/bots/{bot_id}/identity-secret", { params: { path: { bot_id: bot.id } } })),
    onSuccess: (s) => { setSecret(s.secret); void qc.invalidateQueries({ queryKey: skeys.bot(bot.id) }); },
  });
  const identify = `<script>
  window.KKChatSettings = {
    language: "${d.default_language}",
    user: { email: "customer@example.com", name: "Ana", signature: "<HMAC-SHA256 of the email>" }
  };
</script>
${bot.embed_script}`;
  const signing = `# Python
hmac.new(SECRET.encode(), email.strip().lower().encode(), hashlib.sha256).hexdigest()

// Node.js
crypto.createHmac("sha256", SECRET).update(email.trim().toLowerCase()).digest("hex")

// PHP
hash_hmac("sha256", strtolower(trim($email)), $SECRET)`;
  return (
    <>
      {d.status !== "live" && <Alert tone="info">{t("service.editor.notLive")}</Alert>}
      <Section title={t("service.editor.embed")} hint={t("service.editor.embedHint")}>
        <CopyBox value={bot.embed_script} multiline />
        <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-600">
          <li>{t("service.editor.step1")}</li>
          <li>{t("service.editor.step2")}</li>
          <li>{t("service.editor.step3")}</li>
        </ol>
      </Section>
      <Section title={t("service.editor.domains")} hint={t("service.editor.domainsHint")}>
        <ListInput label={t("service.editor.allowedDomains")} value={d.allowed_domains} max={50} onChange={(v) => set("allowed_domains", v)} placeholder="shop.example.com, *.example.com" />
      </Section>
      <Section title={t("service.editor.identity")} hint={t("service.editor.identityHint")}
        actions={<Badge tone={bot.has_identity_secret ? "green" : "slate"}>{bot.has_identity_secret ? t("service.editor.secretSet") : t("service.editor.secretNone")}</Badge>}>
        {secret && <SecretOnce label={t("service.editor.secretLabel")} value={secret} note={t("service.editor.secretNote")} />}
        <Button type="button" variant="secondary" busy={newSecret.isPending} onClick={() => { if (!bot.has_identity_secret || confirm(t("service.editor.confirmSecret"))) newSecret.mutate(); }}>
          <ShieldCheck className="size-4" />{bot.has_identity_secret ? t("service.editor.newSecret") : t("service.editor.makeSecret")}
        </Button>
        <CopyBox label={t("service.editor.identifyCode")} value={identify} multiline />
        <CopyBox label={t("service.editor.signCode")} value={signing} multiline />
      </Section>
      <Section title={t("service.editor.api")} hint={t("service.editor.apiHint")}>
        <CopyBox value={`KKChat.open();  KKChat.close();  KKChat.toggle();
KKChat.setLanguage("es");
KKChat.identify({ email, signature, name });
KKChat.on("message", (m) => console.log(m));`} multiline />
      </Section>
      <Section title={t("service.editor.key")} hint={t("service.editor.keyHint")}>
        <div className="flex flex-wrap items-center gap-3">
          <code className="rounded-lg bg-slate-100 px-3 py-1.5 font-mono text-sm">{bot.public_key}</code>
          <Button type="button" variant="danger" busy={rotate.isPending} onClick={() => { if (confirm(t("service.editor.confirmRotate"))) rotate.mutate(); }}>{t("service.editor.rotate")}</Button>
        </div>
      </Section>
    </>
  );
}
