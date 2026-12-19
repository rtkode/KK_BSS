import { useMutation } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, ClipboardList, Headphones, MessagesSquare, MousePointerClick, Plus, Sparkles, Workflow, Zap } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Button, Field, Modal, Spinner, cx } from "@/ui";
import { StatePill, stateCard } from "@/app/CardState";
import { TEMPLATES, useFlows, type FlowRow } from "./flows";
import { AccountPicker, BotPicker } from "./parts";
import { useServiceAccounts, useServiceChanged } from "./service";

/** /service/flows — chatbot automations: question-and-answer flows drawn as flow charts. */
export function FlowsPage() {
  const t = useT();
  const [tenant, setTenant] = useState("");
  const [bot, setBot] = useState("");
  return (
    <div>
      <PageHeader refresh title={t("service.flows.title")} subtitle={t("service.flows.subtitle")}
        actions={<><AccountPicker value={tenant} onChange={(v) => { setTenant(v); setBot(""); }} /><BotPicker tenant={tenant} value={bot} onChange={setBot} /></>} />
      <FlowsList tenant={tenant} bot={bot} />
    </div>
  );
}

/** The flows, also shown in a chatbot's editor (its own and those shared by all chatbots). */
export function FlowsList({ tenant, bot, embedded }: { tenant: string; bot: string; embedded?: boolean }) {
  const t = useT();
  const me = useMe().data;
  const canManage = !!me?.permissions.includes("service.manage");
  const list = useFlows(tenant, bot);
  const [creating, setCreating] = useState(false);
  return (
    <div>
      <div className={cx("mb-4 flex flex-wrap items-center gap-3", !embedded && "rounded-2xl bg-white bg-[linear-gradient(90deg,color-mix(in_srgb,var(--brand-primary)_12%,transparent),transparent_70%)] p-4 ring-1 ring-slate-200/80")}>
        {!embedded && <span className="brand-tile-soft flex size-10 items-center justify-center rounded-xl"><Workflow className="size-5" /></span>}
        <p className="min-w-0 flex-1 text-sm text-slate-600">{embedded ? t("service.flows.embeddedHint") : t("service.flows.hint")}</p>
        {canManage && <Button data-tour="flows-new" onClick={() => setCreating(true)}><Plus className="size-4" />{t("service.flows.new.title")}</Button>}
      </div>
      {list.isPending ? <Spinner /> : list.error ? <Alert>{list.error.message}</Alert> : !list.data.length ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <Workflow className="mx-auto mb-2 size-8 text-slate-300" />
          <p className="text-sm text-slate-500">{t("service.flows.empty")}</p>
          {canManage && <Button className="mt-4" onClick={() => setCreating(true)}><Plus className="size-4" />{t("service.flows.new.title")}</Button>}
        </div>
      ) : (
        <div data-tour="flows-grid" className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {list.data.map((f) => <FlowCard key={f.id} f={f} />)}
        </div>
      )}
      {creating && <NewFlow tenant={tenant} bot={bot} onClose={() => setCreating(false)} />}
    </div>
  );
}

function FlowCard({ f }: { f: FlowRow }) {
  const t = useT();
  const done = f.runs ? Math.round((f.finished / f.runs) * 100) : null;
  return (
    <Link to={`/service/flows/${f.id}`} data-state={f.is_active ? "live" : "off"} className={cx("shadow-card group flex flex-col rounded-2xl border border-slate-200/80 bg-white p-4 transition hover:-translate-y-0.5 hover:shadow-lg", stateCard(f.is_active ? "live" : "off"))}>
      <div className="flex items-start gap-3">
        <span className={cx("flex size-10 shrink-0 items-center justify-center rounded-xl", f.is_active ? "bg-violet-50 text-violet-700" : "bg-slate-100 text-slate-400")}><Workflow className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-slate-900">{f.name}</p>
          <p className="truncate text-xs text-slate-500">{f.bot_name ?? t("service.answers.allBots")} · {f.tenant_name}</p>
        </div>
        <StatePill state={f.is_active ? "live" : "off"}>{f.is_active ? t("service.flows.on") : t("service.flows.off")}</StatePill>
      </div>
      {f.description && <p className="mt-2 line-clamp-2 text-sm text-slate-600">{f.description}</p>}
      <div className="mt-3 flex flex-wrap gap-1">
        {f.start_on === "open" ? <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11.5px] font-medium text-emerald-700">{t("service.flows.startOn.open")}</span> : <>
          {f.menu_label && <span className="rounded-md bg-violet-50 px-1.5 py-0.5 text-[11.5px] font-medium text-violet-700"><MousePointerClick className="mr-1 inline size-3" />{f.menu_label}</span>}
          {f.triggers.slice(0, 4).map((tr) => <span key={tr} className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[11.5px] text-slate-600">{tr}</span>)}
          {f.triggers.length > 4 && <span className="text-xs text-slate-400">+{f.triggers.length - 4}</span>}
        </>}
      </div>
      <div className="mt-auto flex items-center gap-4 pt-4 text-xs text-slate-500">
        <span className="flex items-center gap-1"><MessagesSquare className="size-3.5" />{t("service.flows.stepsN", { count: f.steps })}</span>
        <span className="flex items-center gap-1"><Zap className="size-3.5" />{t("service.flows.runsN", { count: f.runs })}{done != null && ` · ${done}%`}</span>
        {f.handoffs > 0 && <span className="flex items-center gap-1"><Headphones className="size-3.5" />{f.handoffs}</span>}
        {f.problems > 0 && <span className="flex items-center gap-1 text-amber-600" title={t("service.flows.checks")}><AlertTriangle className="size-3.5" />{f.problems}</span>}
        <ArrowRight className="ml-auto size-4 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-slate-500" />
      </div>
    </Link>
  );
}

function NewFlow({ tenant, bot, onClose }: { tenant: string; bot: string; onClose: () => void }) {
  const t = useT();
  const nav = useNavigate();
  const changed = useServiceChanged();
  const accounts = useServiceAccounts().data ?? [];
  const [account, setAccount] = useState(tenant || accounts.find((a) => a.own)?.id || "");
  const [name, setName] = useState("");
  const [tpl, setTpl] = useState<(typeof TEMPLATES)[number]>("menu");
  const create = useMutation({
    mutationFn: () => call(api.POST("/api/v1/service/flows", {
      body: { tenant_id: account || null, bot_id: bot || null, name: name.trim() || t(`service.flows.template.${tpl}.name`), template: tpl, is_active: false, start_on: "words", priority: 0 },
    })),
    onSuccess: (f) => { void changed(); nav(`/service/flows/${f.id}`); },
  });
  const icons = { menu: Sparkles, lead: ClipboardList, yes_no: MessagesSquare, blank: Plus } as const;
  return (
    <Modal title={t("service.flows.new.title")} onClose={onClose} wide>
      <div className="space-y-4">
        {accounts.length > 1 && (
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-700">{t("service.account")}</span>
            <select value={account} onChange={(e) => setAccount(e.target.value)} className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm">
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
        )}
        <Field label={t("service.flows.field.name")} value={name} onChange={(e) => setName(e.target.value)} placeholder={t(`service.flows.template.${tpl}.name`)} maxLength={120} />
        <div>
          <span className="mb-2 block text-sm font-medium text-slate-700">{t("service.flows.new.startFrom")}</span>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {TEMPLATES.map((k) => {
              const Icon = icons[k];
              return (
                <button key={k} type="button" onClick={() => setTpl(k)}
                  className={cx("rounded-2xl border-2 p-3 text-left transition", tpl === k ? "border-[var(--brand-primary)] bg-[color-mix(in_srgb,var(--brand-primary)_6%,var(--color-surface,white))]" : "border-slate-200 hover:border-slate-300")}>
                  <span className="brand-tile-soft mb-2 flex size-8 items-center justify-center rounded-lg"><Icon className="size-4" /></span>
                  <span className="block text-sm font-semibold text-slate-900">{t(`service.flows.template.${k}.name`)}</span>
                  <span className="mt-0.5 block text-xs text-slate-500">{t(`service.flows.template.${k}.hint`)}</span>
                </button>
              );
            })}
          </div>
        </div>
        {create.error && <Alert>{create.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button busy={create.isPending} onClick={() => create.mutate()}>{t("service.flows.new.create")}</Button>
        </div>
      </div>
    </Modal>
  );
}
