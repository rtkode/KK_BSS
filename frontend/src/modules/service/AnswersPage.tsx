import { useMutation } from "@tanstack/react-query";
import { ExternalLink, Headphones, Pencil, Plus, Trash2, Zap } from "lucide-react";
import { useState } from "react";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Field, Modal, Select, Spinner, cx } from "@/ui";
import { AccountPicker, BotPicker, Choice, ListInput, Range, TextArea, Toggle } from "./parts";
import { useAnswers, useBots, useServiceChanged, type Answer } from "./service";

/** /service/answers — fixed replies to set questions or words. */
export function AnswersPage() {
  const t = useT();
  const [tenant, setTenant] = useState("");
  const [bot, setBot] = useState("");
  return (
    <div>
      <PageHeader refresh title={t("service.answers.title")} subtitle={t("service.answers.subtitle")}
        actions={<><AccountPicker value={tenant} onChange={(v) => { setTenant(v); setBot(""); }} /><BotPicker tenant={tenant} value={bot} onChange={setBot} /></>} />
      <AnswersList tenant={tenant} bot={bot} />
    </div>
  );
}

/** The list of answers, also shown inside a chatbot's editor (for that bot and shared ones). */
export function AnswersList({ tenant, bot, embedded }: { tenant: string; bot: string; embedded?: boolean }) {
  const t = useT();
  const me = useMe().data;
  const canManage = !!me?.permissions.includes("service.manage");
  const list = useAnswers(tenant, bot);
  const changed = useServiceChanged();
  const [edit, setEdit] = useState<Answer | "new" | null>(null);
  const del = useMutation({
    mutationFn: (id: string) => call(api.DELETE("/api/v1/service/answers/{answer_id}", { params: { path: { answer_id: id } } })),
    onSuccess: () => void changed(),
  });
  const toggle = useMutation({
    mutationFn: (a: Answer) => call(api.PUT("/api/v1/service/answers/{answer_id}", { params: { path: { answer_id: a.id } }, body: { ...a, is_active: !a.is_active } as never })),
    onSuccess: () => void changed(),
  });

  return (
    <div className={cx(!embedded && "rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80")} data-tour="answers-list">
      <div className={cx("flex flex-wrap items-center gap-3", embedded ? "mb-3" : "border-b border-slate-100 p-4")}>
        <p className="flex-1 text-sm text-slate-500">{embedded ? t("service.answers.embeddedHint") : t("service.answers.hint")}</p>
        {canManage && <Button onClick={() => setEdit("new")} data-tour="answers-new"><Plus className="size-4" />{t("service.answers.new")}</Button>}
      </div>
      {list.isPending ? <div className="p-6"><Spinner /></div> : list.error ? <Alert>{list.error.message}</Alert> : !list.data.length ? (
        <div className={cx("p-10 text-center", embedded && "rounded-2xl border border-dashed border-slate-300 bg-white")}>
          <Zap className="mx-auto mb-2 size-8 text-slate-300" />
          <p className="text-sm text-slate-500">{t("service.answers.empty")}</p>
        </div>
      ) : (
        <ul className={cx("divide-y divide-slate-100", embedded && "overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200/80")}>
          {list.data.map((a) => (
            <li key={a.id} className={cx("flex items-start gap-4 p-4", !a.is_active && "opacity-60")}>
              <span className={cx("mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl", a.action === "handoff" ? "bg-rose-50 text-rose-600" : "bg-amber-50 text-amber-600")}>
                {a.action === "handoff" ? <Headphones className="size-4" /> : a.action === "link" ? <ExternalLink className="size-4" /> : <Zap className="size-4" />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-slate-900">{a.name}</span>
                  <Badge>{t(`service.answers.match.${a.match}`)}</Badge>
                  {a.language && <Badge tone="blue">{a.language.toUpperCase()}</Badge>}
                  {!a.bot_id && <Badge tone="slate">{t("service.answers.allBots")}</Badge>}
                  {a.priority > 0 && <span className="text-xs text-slate-400">{t("service.answers.priorityN", { n: a.priority })}</span>}
                </div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {a.triggers.slice(0, 8).map((tr) => <span key={tr} className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[11.5px] text-slate-600">{tr}</span>)}
                  {a.triggers.length > 8 && <span className="text-xs text-slate-400">+{a.triggers.length - 8}</span>}
                </div>
                <p className="mt-1.5 line-clamp-2 text-sm text-slate-600">{a.answer}</p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-2">
                <span className="text-xs tabular-nums text-slate-400">{t("service.answers.hits", { count: a.hits })}</span>
                {canManage && (
                  <div className="flex items-center gap-1">
                    <button type="button" role="switch" aria-checked={a.is_active} title={t("service.answers.active")} onClick={() => toggle.mutate(a)}
                      className={cx("relative h-5 w-9 rounded-full transition", a.is_active ? "bg-emerald-500" : "bg-slate-300")}>
                      <span className={cx("absolute top-0.5 size-4 rounded-full bg-white shadow transition-all", a.is_active ? "left-[18px]" : "left-0.5")} />
                    </button>
                    <button type="button" title={t("common.edit")} onClick={() => setEdit(a)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><Pencil className="size-4" /></button>
                    <button type="button" title={t("common.delete")} onClick={() => { if (confirm(t("service.answers.confirmDelete"))) del.mutate(a.id); }} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="size-4" /></button>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {edit && <AnswerForm a={edit === "new" ? null : edit} tenant={tenant} bot={bot} onClose={() => setEdit(null)} onDone={() => { setEdit(null); void changed(); }} />}
    </div>
  );
}

function AnswerForm({ a, tenant, bot, onClose, onDone }: { a: Answer | null; tenant: string; bot: string; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const bots = useBots(tenant);
  const [f, setF] = useState({
    name: a?.name ?? "", triggers: a?.triggers ?? [], match: (a?.match ?? "contains") as "contains" | "keywords" | "exact",
    answer: a?.answer ?? "", language: a?.language ?? "", quick_replies: a?.quick_replies ?? [],
    action: (a?.action ?? "none") as "none" | "handoff" | "link", link_url: a?.link_url ?? "", link_label: a?.link_label ?? "",
    priority: a?.priority ?? 0, is_active: a?.is_active ?? true, bot_id: a ? a.bot_id ?? "" : bot,
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        ...f, tenant_id: a ? undefined : tenant || bots.data?.find((b) => b.id === f.bot_id)?.tenant_id || null,
        bot_id: f.bot_id || null, language: (f.language || null) as "en" | "es" | null,
        link_url: f.link_url || null, link_label: f.link_label || null,
      };
      return a
        ? call(api.PUT("/api/v1/service/answers/{answer_id}", { params: { path: { answer_id: a.id } }, body: body as never }))
        : call(api.POST("/api/v1/service/answers", { body: body as never }));
    },
    onSuccess: onDone,
  });
  return (
    <Modal title={a ? t("service.answers.edit") : t("service.answers.new")} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("service.answers.name")} value={f.name} onChange={(e) => set("name", e.target.value)} required maxLength={120} placeholder={t("service.answers.namePh")} />
          <Select label={t("service.answers.bot")} value={f.bot_id} onChange={(e) => set("bot_id", e.target.value)}
            options={[{ value: "", label: t("service.answers.allBots") }, ...(bots.data ?? []).map((b) => ({ value: b.id, label: b.name }))]} />
        </div>
        <ListInput label={t("service.answers.triggers")} hint={t("service.answers.triggersHint")} value={f.triggers} onChange={(v) => set("triggers", v)} placeholder={t("service.answers.triggersPh")} />
        <Choice label={t("service.answers.matchLabel")} value={f.match} onChange={(v) => set("match", v)}
          options={(["contains", "keywords", "exact"] as const).map((m) => ({ value: m, label: t(`service.answers.match.${m}`) }))} />
        <p className="-mt-2 text-xs text-slate-500">{t(`service.answers.matchHint.${f.match}`)}</p>
        <TextArea label={t("service.answers.answer")} hint={t("service.answers.answerHint")} value={f.answer} rows={4} maxLength={4000} onChange={(v) => set("answer", v)} />
        <ListInput label={t("service.answers.quickReplies")} hint={t("service.answers.quickRepliesHint")} value={f.quick_replies} max={6} onChange={(v) => set("quick_replies", v)} />
        <Choice label={t("service.answers.then")} value={f.action} onChange={(v) => set("action", v)}
          options={(["none", "handoff", "link"] as const).map((m) => ({ value: m, label: t(`service.answers.action.${m}`) }))} />
        {f.action === "link" && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("service.answers.linkUrl")} type="url" value={f.link_url} onChange={(e) => set("link_url", e.target.value)} placeholder="https://" required />
            <Field label={t("service.answers.linkLabel")} value={f.link_label} onChange={(e) => set("link_label", e.target.value)} maxLength={80} />
          </div>
        )}
        <div className="grid items-end gap-4 sm:grid-cols-2">
          <Select label={t("service.answers.language")} value={f.language} onChange={(e) => set("language", e.target.value)}
            options={[{ value: "", label: t("service.answers.anyLanguage") }, { value: "en", label: "English" }, { value: "es", label: "Español" }]} />
          <Range label={t("service.answers.priority")} value={f.priority} min={0} max={100} onChange={(v) => set("priority", v)} />
        </div>
        <Toggle label={t("service.answers.active")} checked={f.is_active} onChange={(v) => set("is_active", v)} />
        {save.error && <Alert>{save.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={save.isPending} disabled={!f.name.trim() || !f.triggers.length || !f.answer.trim()}>{t("common.save")}</Button>
        </div>
      </form>
    </Modal>
  );
}
