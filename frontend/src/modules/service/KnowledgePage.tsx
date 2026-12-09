import { useMutation } from "@tanstack/react-query";
import { BookOpen, ExternalLink, LibraryBig, FlaskConical, Globe2, Pencil, Plus, RefreshCw, Search, ThumbsDown, ThumbsUp, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Field, Modal, Select, Spinner, cx, fmtDate } from "@/ui";
import { AccountPicker, BotPicker, ListInput, TextArea, Toggle } from "./parts";
import { useBots, useKnowledge, useServiceAccounts, useServiceChanged, type Article } from "./service";

/** /service/knowledge — the articles the chatbots answer from. */
export function KnowledgePage() {
  const t = useT();
  const me = useMe().data;
  const canManage = !!me?.permissions.includes("service.manage");
  const [tenant, setTenant] = useState("");
  const [bot, setBot] = useState("");
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [edit, setEdit] = useState<Article | "new" | null>(null);
  const [trying, setTrying] = useState(false);
  const list = useKnowledge(tenant, bot, q);
  const accounts = useServiceAccounts();
  const changed = useServiceChanged();
  const fromCatalogue = useMutation({
    mutationFn: () => call(api.POST("/api/v1/service/knowledge/from-catalogue", { body: { tenant_id: tenant || null } })),
    onSuccess: () => void changed(),
  });
  const fromLibrary = useMutation({
    mutationFn: () => call(api.POST("/api/v1/service/knowledge/from-library", { body: { tenant_id: tenant || null } })),
    onSuccess: () => void changed(),
  });
  const del = useMutation({
    mutationFn: (id: string) => call(api.DELETE("/api/v1/service/knowledge/{article_id}", { params: { path: { article_id: id } } })),
    onSuccess: () => void changed(),
  });
  const cats = useMemo(() => [...new Set((list.data ?? []).map((a) => a.category || ""))].filter(Boolean).sort(), [list.data]);
  const rows = (list.data ?? []).filter((a) => !cat || a.category === cat);
  const many = (accounts.data?.length ?? 0) > 1;

  return (
    <div>
      <PageHeader refresh title={t("service.kb.title")} subtitle={t("service.kb.subtitle")}
        actions={<>
          <AccountPicker value={tenant} onChange={(v) => { setTenant(v); setBot(""); }} />
          <Button variant="secondary" onClick={() => setTrying(true)} data-tour="kb-try"><FlaskConical className="size-4" />{t("service.kb.try")}</Button>
          {canManage && <Button variant="secondary" busy={fromCatalogue.isPending} onClick={() => fromCatalogue.mutate()} data-tour="kb-catalogue"><RefreshCw className="size-4" />{t("service.kb.fromCatalogue")}</Button>}
          {canManage && <Button variant="secondary" busy={fromLibrary.isPending} onClick={() => fromLibrary.mutate()} title={t("service.kb.fromLibraryHint")} data-tour="kb-library"><LibraryBig className="size-4" />{t("service.kb.fromLibrary")}</Button>}
          {canManage && <Button onClick={() => setEdit("new")} data-tour="kb-new"><Plus className="size-4" />{t("service.kb.new")}</Button>}
        </>} />
      {fromCatalogue.data && <div className="mb-4"><Alert tone="success">{t("service.kb.fromCatalogueDone", { count: fromCatalogue.data.count })}</Alert></div>}
      {fromCatalogue.error && <div className="mb-4"><Alert>{fromCatalogue.error.message}</Alert></div>}
      {fromLibrary.data && <div className="mb-4"><Alert tone="success">{t("service.kb.fromLibraryDone", { count: fromLibrary.data.count })}</Alert></div>}
      {fromLibrary.error && <div className="mb-4"><Alert>{fromLibrary.error.message}</Alert></div>}

      <div className="rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80" data-tour="kb-list">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("service.kb.search")} className="w-72 rounded-lg border border-slate-300 py-2 pl-8 pr-3 text-sm" />
          </div>
          <BotPicker tenant={tenant} value={bot} onChange={setBot} />
          {cats.length > 0 && (
            <div className="flex flex-wrap gap-1">
              <button type="button" onClick={() => setCat("")} className={cx("rounded-full px-3 py-1 text-xs font-medium", !cat ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600")}>{t("service.kb.all")}</button>
              {cats.map((c) => <button key={c} type="button" onClick={() => setCat(c)} className={cx("rounded-full px-3 py-1 text-xs font-medium", cat === c ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600")}>{c}</button>)}
            </div>
          )}
          <span className="ml-auto text-xs text-slate-500">{t("service.kb.count", { count: rows.length })}</span>
        </div>
        {list.isPending ? <div className="p-6"><Spinner /></div> : list.error ? <div className="p-4"><Alert>{list.error.message}</Alert></div> : !rows.length ? (
          <div className="p-12 text-center">
            <BookOpen className="mx-auto mb-2 size-8 text-slate-300" />
            <p className="text-sm text-slate-500">{q ? t("service.kb.noMatch") : t("service.kb.empty")}</p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {rows.map((a) => (
              <li key={a.id} className="group flex items-start gap-4 px-4 py-3 hover:bg-slate-50/60">
                <span className={cx("mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl", a.source === "catalogue" ? "bg-emerald-50 text-emerald-600" : "bg-sky-50 text-sky-600")}>
                  {a.source === "catalogue" ? <Globe2 className="size-4" /> : <BookOpen className="size-4" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => canManage && setEdit(a)} className="text-left font-medium text-slate-900 hover:underline">{a.title}</button>
                    {!a.published && <Badge tone="amber">{t("service.kb.draft")}</Badge>}
                    {a.category && <Badge>{a.category}</Badge>}
                    {a.language && <Badge tone="blue">{a.language.toUpperCase()}</Badge>}
                    {a.source === "catalogue" && <Badge tone="green">{t("service.kb.fromCatalogueBadge")}</Badge>}
                    {a.source === "library" && <Badge tone="blue">{t("service.kb.libraryBadge")}</Badge>}
                    {many && <span className="text-xs text-slate-400">{a.tenant_name}</span>}
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-sm text-slate-600">{a.body}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-400">
                    <span>{t("service.kb.uses", { count: a.uses })}</span>
                    <span className="inline-flex items-center gap-1"><ThumbsUp className="size-3" />{a.helpful}</span>
                    <span className="inline-flex items-center gap-1"><ThumbsDown className="size-3" />{a.not_helpful}</span>
                    {a.url && <a href={a.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-slate-600"><ExternalLink className="size-3" />{t("service.kb.link")}</a>}
                    <span>{fmtDate(a.updated_at)}</span>
                  </div>
                </div>
                {canManage && (
                  <div className="flex shrink-0 gap-1 opacity-0 transition group-hover:opacity-100">
                    <button type="button" title={t("common.edit")} onClick={() => setEdit(a)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><Pencil className="size-4" /></button>
                    <button type="button" title={t("common.delete")} onClick={() => { if (confirm(t("service.kb.confirmDelete"))) del.mutate(a.id); }} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="size-4" /></button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {edit && <ArticleForm a={edit === "new" ? null : edit} tenant={tenant} bot={bot} onClose={() => setEdit(null)} onDone={() => { setEdit(null); void changed(); }} />}
      {trying && <TryIt tenant={tenant} onClose={() => setTrying(false)} />}
    </div>
  );
}

function ArticleForm({ a, tenant, bot, onClose, onDone }: { a: Article | null; tenant: string; bot: string; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const bots = useBots(tenant);
  const [f, setF] = useState({
    title: a?.title ?? "", body: a?.body ?? "", category: a?.category ?? "", tags: a?.tags ?? [], url: a?.url ?? "",
    language: a?.language ?? "", published: a?.published ?? true, bot_id: a ? a.bot_id ?? "" : bot,
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        ...f, tenant_id: a ? undefined : tenant || bots.data?.find((b) => b.id === f.bot_id)?.tenant_id || null,
        bot_id: f.bot_id || null, category: f.category || null, url: f.url || null, language: (f.language || null) as "en" | "es" | null,
      };
      return a
        ? call(api.PUT("/api/v1/service/knowledge/{article_id}", { params: { path: { article_id: a.id } }, body: body as never }))
        : call(api.POST("/api/v1/service/knowledge", { body: body as never }));
    },
    onSuccess: onDone,
  });
  return (
    <Modal title={a ? t("service.kb.edit") : t("service.kb.new")} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {a?.source === "catalogue" && <Alert tone="info">{t("service.kb.catalogueNote")}</Alert>}
        <Field label={t("service.kb.titleField")} value={f.title} onChange={(e) => set("title", e.target.value)} required maxLength={200} placeholder={t("service.kb.titlePh")} />
        <TextArea label={t("service.kb.body")} hint={t("service.kb.bodyHint")} value={f.body} rows={10} maxLength={20000} onChange={(v) => set("body", v)} />
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t("service.kb.category")} value={f.category} onChange={(e) => set("category", e.target.value)} maxLength={60} placeholder={t("service.kb.categoryPh")} />
          <Select label={t("service.kb.language")} value={f.language} onChange={(e) => set("language", e.target.value)}
            options={[{ value: "", label: t("service.answers.anyLanguage") }, { value: "en", label: "English" }, { value: "es", label: "Español" }]} />
          <Select label={t("service.answers.bot")} value={f.bot_id} onChange={(e) => set("bot_id", e.target.value)}
            options={[{ value: "", label: t("service.answers.allBots") }, ...(bots.data ?? []).map((b) => ({ value: b.id, label: b.name }))]} />
        </div>
        <ListInput label={t("service.kb.tags")} hint={t("service.kb.tagsHint")} value={f.tags} max={20} onChange={(v) => set("tags", v)} />
        <Field label={t("service.kb.url")} hint={t("service.kb.urlHint")} type="url" value={f.url} onChange={(e) => set("url", e.target.value)} placeholder="https://" />
        <Toggle label={t("service.kb.published")} hint={t("service.kb.publishedHint")} checked={f.published} onChange={(v) => set("published", v)} />
        {save.error && <Alert>{save.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" busy={save.isPending} disabled={!f.title.trim() || !f.body.trim()}>{t("common.save")}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Ask a question and see which articles the bot would answer from. */
function TryIt({ tenant, onClose }: { tenant: string; onClose: () => void }) {
  const t = useT();
  const bots = useBots(tenant);
  const [bot, setBot] = useState("");
  const [q, setQ] = useState("");
  const botId = bot || bots.data?.[0]?.id || "";
  const run = useMutation({ mutationFn: () => call(api.POST("/api/v1/service/knowledge/try", { body: { bot_id: botId, question: q } })) });
  return (
    <Modal title={t("service.kb.try")} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run.mutate(); }}>
        <p className="text-sm text-slate-500">{t("service.kb.tryHint")}</p>
        <div className="flex gap-2">
          <select value={botId} onChange={(e) => setBot(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
            {bots.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <input value={q} onChange={(e) => setQ(e.target.value)} autoFocus placeholder={t("service.kb.tryPh")} className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <Button type="submit" busy={run.isPending} disabled={!q.trim() || !botId}>{t("service.kb.tryGo")}</Button>
        </div>
        {run.error && <Alert>{run.error.message}</Alert>}
        {run.data && (!run.data.length ? <Alert tone="info">{t("service.kb.tryNone")}</Alert> : (
          <ol className="space-y-2">
            {run.data.map((h, i) => (
              <li key={h.id} className={cx("rounded-xl p-3 ring-1", i === 0 ? "bg-emerald-50/60 ring-emerald-200" : "bg-white ring-slate-200")}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-900">{i + 1}. {h.title}</span>
                  <span className="text-xs tabular-nums text-slate-500">{t("service.kb.score", { score: h.score.toFixed(1) })}</span>
                </div>
                <p className="mt-1 text-sm text-slate-600">{h.snippet}</p>
              </li>
            ))}
          </ol>
        ))}
      </form>
    </Modal>
  );
}
