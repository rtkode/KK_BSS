import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, Bot, CheckCircle2, CornerDownLeft, ExternalLink, FileText, Globe2, Headphones, Lock, MessageSquare, Search,
  Send, ShieldCheck, Sparkles, Star, ThumbsDown, ThumbsUp, Ticket, Undo2, User, UserCheck, Zap,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { Alert, Badge, Button, Spinner, cx, fmtDate } from "@/ui";
import { AccountPicker, BotPicker, ListInput } from "./parts";
import { ago, severityTone, skeys, statusTone, useAnswers, useConversation, useConversations, type Conversation, type ConversationRow, type Message } from "./service";

const FILTERS = ["open", "waiting", "agent", "mine", "bot", "closed", ""] as const;

/** /service/inbox — every chat, live. Agents take over from the bot here. */
export function InboxPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const [tenant, setTenant] = useState("");
  const [bot, setBot] = useState("");
  const [status, setStatus] = useState<string>(params.get("status") ?? "open");
  const [q, setQ] = useState("");
  const [tests, setTests] = useState(false);
  const selected = params.get("c") ?? "";
  const list = useConversations({ tenant, bot, status, q, tests });
  const counts = list.data?.counts ?? {};
  const open = (counts.bot ?? 0) + (counts.waiting ?? 0) + (counts.agent ?? 0);
  const n = (f: string) => (f === "open" ? open : f === "" || f === "mine" ? null : counts[f] ?? 0);
  const pick = (id: string) => setParams((p) => { const x = new URLSearchParams(p); x.set("c", id); return x; });

  // Open the first chat when none is chosen (on wide screens).
  useEffect(() => {
    if (!selected && list.data?.items.length && window.innerWidth >= 1280) pick(list.data.items[0]!.id);
  }, [list.data, selected]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div>
      <PageHeader refresh title={t("service.inbox.title")} subtitle={t("service.inbox.subtitle")}
        actions={<><AccountPicker value={tenant} onChange={(v) => { setTenant(v); setBot(""); }} /><BotPicker tenant={tenant} value={bot} onChange={setBot} /></>} />
      <div className="grid h-[calc(100vh-15rem)] min-h-[560px] overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80 xl:grid-cols-[340px_minmax(0,1fr)_300px] lg:grid-cols-[320px_minmax(0,1fr)]">
        <aside className={cx("flex min-h-0 flex-col border-r border-slate-100", selected && "hidden lg:flex")} data-tour="inbox-list">
          <div className="space-y-2 border-b border-slate-100 p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("service.inbox.search")} className="w-full rounded-lg border border-slate-300 py-2 pl-8 pr-3 text-sm" />
            </div>
            <div className="flex flex-wrap gap-1" data-tour="inbox-filters">
              {FILTERS.map((f) => {
                const c = n(f);
                return (
                  <button key={f || "all"} type="button" onClick={() => setStatus(f)}
                    className={cx("inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition", status === f ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200")}>
                    {t(`service.inbox.filter.${f || "all"}`)}
                    {c != null && c > 0 && <span className={cx("rounded-full px-1.5 tabular-nums", status === f ? "bg-white/20" : f === "waiting" ? "bg-amber-200 text-amber-900" : "bg-white")}>{c}</span>}
                  </button>
                );
              })}
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-500"><input type="checkbox" checked={tests} onChange={(e) => setTests(e.target.checked)} />{t("service.inbox.showTests")}</label>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {list.isPending ? <div className="p-6"><Spinner /></div> : list.error ? <div className="p-3"><Alert>{list.error.message}</Alert></div> : !list.data.items.length ? (
              <div className="p-10 text-center text-sm text-slate-500"><MessageSquare className="mx-auto mb-2 size-8 text-slate-300" />{t("service.inbox.empty")}</div>
            ) : list.data.items.map((c) => <Row key={c.id} c={c} active={c.id === selected} onClick={() => pick(c.id)} />)}
          </div>
        </aside>
        {selected ? <Chat id={selected} onBack={() => setParams((p) => { const x = new URLSearchParams(p); x.delete("c"); return x; })} /> : (
          <div className="hidden flex-col items-center justify-center text-center text-sm text-slate-500 lg:flex xl:col-span-2">
            <MessageSquare className="mb-2 size-10 text-slate-300" />{t("service.inbox.pick")}
          </div>
        )}
      </div>
    </div>
  );
}

function Row({ c, active, onClick }: { c: ConversationRow; active: boolean; onClick: () => void }) {
  const t = useT();
  const who = c.name || c.email || t("service.inbox.visitor");
  return (
    <button type="button" onClick={onClick} className={cx("flex w-full items-start gap-3 border-b border-slate-50 px-3 py-3 text-left transition", active ? "bg-[color-mix(in_oklab,var(--brand-primary)_8%,var(--color-surface,white))]" : "hover:bg-slate-50")}>
      <span className={cx("relative flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-semibold",
        c.status === "waiting" ? "bg-amber-100 text-amber-800" : c.status === "agent" ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600")}>
        {who.slice(0, 1).toUpperCase()}
        {c.verified && <ShieldCheck className="absolute -bottom-1 -right-1 size-4 rounded-full bg-white text-emerald-600" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className={cx("truncate text-sm", c.visitor_unread ? "font-semibold text-slate-900" : "font-medium text-slate-800")}>{who}</span>
          <span className="ml-auto shrink-0 text-[11px] text-slate-400">{ago(c.last_message_at)}</span>
        </span>
        <span className="block truncate text-xs text-slate-500">{c.last_role === "visitor" ? "" : c.last_role === "agent" ? `${t("service.inbox.you")}: ` : c.last_role === "bot" ? "🤖 " : ""}{c.last_message ?? "—"}</span>
        <span className="mt-1 flex flex-wrap items-center gap-1">
          <Badge tone={statusTone(c.status)}>{t(`service.inbox.status.${c.status}`)}</Badge>
          {c.is_test && <Badge>{t("service.inbox.test")}</Badge>}
          {c.open_alerts > 0 && <span className="inline-flex items-center gap-0.5 rounded-full bg-red-50 px-1.5 text-[11px] font-medium text-red-700"><AlertTriangle className="size-3" />{c.open_alerts}</span>}
          {c.sentiment <= -0.4 && <span title={t("service.inbox.upset")} className="text-xs">😟</span>}
          {c.rating != null && <span className="inline-flex items-center text-[11px] text-amber-600"><Star className="size-3 fill-current" />{c.rating}</span>}
          {c.visitor_unread > 0 && <span className="ml-auto rounded-full bg-[var(--brand-primary)] px-1.5 text-[11px] font-semibold text-white">{c.visitor_unread}</span>}
        </span>
      </span>
    </button>
  );
}

function Chat({ id, onBack }: { id: string; onBack: () => void }) {
  const t = useT();
  const me = useMe().data;
  const qc = useQueryClient();
  const canAgent = !!me?.permissions.includes("service.agent");
  const canTicket = !!me?.permissions.includes("tickets.work");
  const canSummarize = canAgent || !!me?.permissions.includes("service.manage");
  const nav = useNavigate();
  const conv = useConversation(id);
  const [text, setText] = useState("");
  const [internal, setInternal] = useState(false);
  const [saved, setSaved] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const c = conv.data;
  const answers = useAnswers(c ? c.tenant_id : "", c?.bot_id ?? "");
  const done = (x: Conversation) => { qc.setQueryData(skeys.conversation(id), x); void qc.invalidateQueries({ queryKey: ["service", "conversations"] }); };
  const act = useMutation({
    mutationFn: (a: "take" | "release" | "close" | "summarize") => call(api.POST(`/api/v1/service/conversations/{conv_id}/${a}` as "/api/v1/service/conversations/{conv_id}/take", { params: { path: { conv_id: id } } })),
    onSuccess: done,
  });
  const send = useMutation({
    mutationFn: () => call(api.POST("/api/v1/service/conversations/{conv_id}/reply", { params: { path: { conv_id: id } }, body: { text, internal } })),
    onSuccess: (x) => { setText(""); done(x); },
  });
  const tags = useMutation({
    mutationFn: (v: string[]) => call(api.PUT("/api/v1/service/conversations/{conv_id}/tags", { params: { path: { conv_id: id } }, body: { tags: v } })),
    onSuccess: done,
  });
  const ticket = useMutation({
    mutationFn: () => call(api.POST("/api/v1/support/from-chat/{conv_id}", { params: { path: { conv_id: id } } })),
    onSuccess: (x) => nav(`/service/tickets?t=${x.id}&view=all`),
  });
  const count = c?.messages.length ?? 0;
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [count, id]);

  if (conv.isPending) return <div className="flex items-center justify-center xl:col-span-2"><Spinner /></div>;
  if (conv.error || !c) return <div className="p-4 xl:col-span-2"><Alert>{conv.error?.message}</Alert></div>;
  const who = c.name || c.email || t("service.inbox.visitor");
  const live = c.status === "agent" || c.status === "waiting";

  return (
    <>
      <section className="flex min-h-0 flex-col" data-tour="inbox-chat">
        <header className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3">
          <button type="button" onClick={onBack} className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 lg:hidden" aria-label={t("service.back")}><Undo2 className="size-4" /></button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate font-semibold text-slate-900">{who}</span>
              {c.verified && <Badge tone="green">{t("service.inbox.verified")}</Badge>}
              <Badge tone={statusTone(c.status)}>{t(`service.inbox.status.${c.status}`)}</Badge>
            </div>
            <p className="truncate text-xs text-slate-500">{c.bot_name} · {c.language.toUpperCase()} · {t("service.inbox.started", { at: fmtDate(c.created_at) })}{c.assigned_to ? ` · ${t("service.inbox.assigned", { who: c.assigned_to })}` : ""}{c.wa_ref ? ` · #${c.wa_ref}` : ""}</p>
          </div>
          {(canAgent || canTicket) && (
            <div className="ml-auto flex flex-wrap gap-2" data-tour="inbox-actions">
              {canTicket && <Button variant="secondary" onClick={() => ticket.mutate()} busy={ticket.isPending}><Ticket className="size-4" />{t("support.fromChat")}</Button>}
              {canAgent && c.status !== "agent" && c.status !== "closed" && <Button onClick={() => act.mutate("take")} busy={act.isPending && act.variables === "take"}><Headphones className="size-4" />{t("service.inbox.take")}</Button>}
              {canAgent && c.status === "agent" && <Button variant="secondary" onClick={() => act.mutate("release")} busy={act.isPending && act.variables === "release"}><Bot className="size-4" />{t("service.inbox.release")}</Button>}
              {canAgent && c.status !== "closed" && <Button variant="secondary" onClick={() => act.mutate("close")} busy={act.isPending && act.variables === "close"}><CheckCircle2 className="size-4" />{t("service.inbox.close")}</Button>}
            </div>
          )}
        </header>
        {(act.error || ticket.error) && <div className="px-4 pt-2"><Alert>{(act.error ?? ticket.error)?.message}</Alert></div>}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-slate-50/60 px-4 py-4">
          {c.messages.map((m) => <Bubble key={m.id} m={m} />)}
          <div ref={end} />
        </div>
        {canAgent && c.status !== "closed" ? (
          <form className={cx("border-t p-3", internal ? "border-amber-200 bg-amber-50/60" : "border-slate-100")} onSubmit={(e) => { e.preventDefault(); if (text.trim()) send.mutate(); }} data-tour="inbox-composer">
            {(answers.data?.length ?? 0) > 0 && (
              <div className="mb-2 flex gap-1.5 overflow-x-auto pb-1">
                {answers.data!.filter((a) => a.is_active).slice(0, 12).map((a) => (
                  <button key={a.id} type="button" onClick={() => setText(a.answer)} title={a.answer}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full bg-white px-2.5 py-1 text-xs text-slate-600 ring-1 ring-slate-200 hover:ring-slate-300"><Zap className="size-3 text-amber-500" />{a.name}</button>
                ))}
              </div>
            )}
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (text.trim()) send.mutate(); } }}
              placeholder={internal ? t("service.inbox.notePh") : live ? t("service.inbox.replyPh") : t("service.inbox.replyTakePh")}
              className="block w-full resize-none rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" />
            <div className="mt-2 flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-xs text-slate-600"><input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /><Lock className="size-3" />{t("service.inbox.internal")}</label>
              <span className="hidden text-xs text-slate-400 sm:inline-flex sm:items-center sm:gap-1"><CornerDownLeft className="size-3" />{t("service.inbox.enter")}</span>
              {send.error && <span className="text-xs text-red-600">{send.error.message}</span>}
              <Button type="submit" className="ml-auto" busy={send.isPending} disabled={!text.trim()}><Send className="size-4" />{internal ? t("service.inbox.addNote") : t("service.inbox.send")}</Button>
            </div>
          </form>
        ) : c.status === "closed" ? <p className="border-t border-slate-100 p-3 text-center text-xs text-slate-500">{t("service.inbox.closedNote")}</p> : null}
      </section>

      <aside className="hidden min-h-0 overflow-y-auto border-l border-slate-100 p-4 xl:block" data-tour="inbox-side">
        <Block title={t("service.inbox.customer")} icon={User}>
          {c.customer ? (
            <div className="space-y-2">
              <Link to={`/customers/${c.customer.id}`} className="block rounded-xl bg-emerald-50/70 p-3 ring-1 ring-emerald-200 hover:bg-emerald-50">
                <span className="flex items-center gap-1.5 font-medium text-slate-900"><UserCheck className="size-4 text-emerald-600" />{c.customer.name}</span>
                <span className="block truncate text-xs text-slate-500">{c.customer.email}</span>
              </Link>
              {c.customer.services.map((s) => (
                <div key={String(s.id)} className="rounded-lg bg-slate-50 p-2 text-xs">
                  <div className="flex justify-between gap-2"><span className="truncate font-medium text-slate-800">{String(s.title)}</span><span className="text-slate-500">{String(s.status_text)}</span></div>
                  {s.data_mb ? <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-200"><div className="h-full bg-[var(--brand-primary)]" style={{ width: `${Math.min(100, (100 * Number(s.data_used_mb ?? 0)) / Number(s.data_mb))}%` }} /></div> : null}
                  {s.iccid ? <div className="mt-1 text-slate-400">ICCID {String(s.iccid)}</div> : null}
                </div>
              ))}
              {c.customer.orders.length > 0 && (
                <ul className="space-y-1 text-xs">
                  {c.customer.orders.map((o) => <li key={String(o.number)} className="flex justify-between gap-2 text-slate-600"><span className="truncate">#{String(o.number)} · {String(o.plan ?? "")}</span><span className="shrink-0 text-slate-400">{String(o.date ?? "")}</span></li>)}
                </ul>
              )}
            </div>
          ) : (
            <p className="text-xs text-slate-500">{c.email ? <>{c.email}<br /></> : null}{t("service.inbox.notVerified")}</p>
          )}
        </Block>
        <Block title={t("service.inbox.summary")} icon={Sparkles}
          action={canSummarize && <button type="button" onClick={() => act.mutate("summarize")} className="text-xs font-medium text-brand-ink hover:underline">{act.isPending && act.variables === "summarize" ? "…" : c.summary ? t("service.inbox.refresh") : t("service.inbox.summarize")}</button>}>
          <p className="text-xs leading-relaxed text-slate-600">{c.summary || t("service.inbox.noSummary")}</p>
        </Block>
        {c.alerts.length > 0 && (
          <Block title={t("service.inbox.alerts")} icon={AlertTriangle}>
            <ul className="space-y-1.5">
              {c.alerts.map((a) => (
                <li key={a.id} className="flex items-start gap-2 text-xs">
                  <Badge tone={a.status === "resolved" ? "slate" : severityTone(a.severity)}>{t(`service.severity.${a.severity}`)}</Badge>
                  <span className={cx("min-w-0 flex-1", a.status === "resolved" && "text-slate-400 line-through")}>{a.title}</span>
                </li>
              ))}
            </ul>
          </Block>
        )}
        <Block title={t("service.inbox.tags")} icon={FileText}>
          <ListInput label="" value={c.tags} max={20} onChange={(v) => { tags.mutate(v); setSaved(true); }} placeholder={t("service.inbox.tagsPh")} />
          {saved && tags.isSuccess && <span className="text-[11px] text-emerald-600">{t("common.saved")}</span>}
        </Block>
        <Block title={t("service.inbox.details")} icon={Globe2}>
          <dl className="space-y-1.5 text-xs">
            {c.page_url && <Detail k={t("service.inbox.page")} v={<a href={c.page_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 break-all text-brand-ink hover:underline">{c.page_url.replace(/^https?:\/\//, "").slice(0, 60)}<ExternalLink className="size-3 shrink-0" /></a>} />}
            {c.country_iso2 && <Detail k={t("service.inbox.country")} v={c.country_iso2} />}
            <Detail k={t("service.inbox.messages")} v={String(c.messages_count)} />
            <Detail k={t("service.inbox.mood")} v={c.sentiment <= -0.4 ? `😟 ${c.sentiment.toFixed(2)}` : c.sentiment >= 0.3 ? `🙂 ${c.sentiment.toFixed(2)}` : `😐 ${c.sentiment.toFixed(2)}`} />
            {c.rating != null && <Detail k={t("service.inbox.rating")} v={<span className="text-amber-600">{"★".repeat(c.rating)}<span className="text-slate-300">{"★".repeat(5 - c.rating)}</span>{c.rating_comment ? ` “${c.rating_comment}”` : ""}</span>} />}
            {c.user_agent && <Detail k={t("service.inbox.device")} v={<span className="break-all text-slate-500">{c.user_agent.slice(0, 90)}</span>} />}
          </dl>
        </Block>
      </aside>
    </>
  );
}

function Bubble({ m }: { m: Message }) {
  const t = useT();
  const meta = m.meta as { internal?: boolean; via?: string; source?: string; model?: string; cards?: unknown[]; sources?: { title: string }[] };
  if (m.role === "system") {
    if (meta.internal) {
      return (
        <div className="mx-auto max-w-[80%] rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
          <span className="mb-0.5 flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-amber-700"><Lock className="size-3" />{t("service.inbox.noteBy", { who: m.author ?? "" })}</span>
          <span className="whitespace-pre-wrap">{m.body}</span>
        </div>
      );
    }
    return <p className="text-center text-xs text-slate-400">{m.body} · {ago(m.at)}</p>;
  }
  const mine = m.role === "visitor";
  return (
    <div className={cx("flex", mine ? "justify-start" : "justify-end")}>
      <div className={cx("max-w-[78%]")}>
        <div className={cx("mb-0.5 flex items-center gap-1.5 text-[11px] text-slate-400", !mine && "justify-end")}>
          {m.role === "bot" ? <><Bot className="size-3" />{t("service.inbox.bot")}{meta.source && <span className="rounded bg-slate-200/70 px-1 text-[10px] uppercase text-slate-600">{t(`service.source.${meta.source}`)}</span>}</>
            : m.role === "agent" ? <><Headphones className="size-3" />{m.author}{meta.via === "whatsapp" && <span className="rounded bg-[#25D366]/15 px-1 text-[10px] font-medium uppercase text-emerald-700">WhatsApp</span>}</> : <><User className="size-3" />{t("service.inbox.visitor")}</>}
          <span>· {new Date(m.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
          {m.sentiment != null && m.sentiment <= -0.4 && <span>😟</span>}
        </div>
        <div className={cx("whitespace-pre-wrap rounded-2xl px-3.5 py-2 text-sm",
          mine ? "rounded-tl-md bg-white text-slate-800 ring-1 ring-slate-200" : m.role === "agent" ? "rounded-tr-md bg-[var(--brand-primary)] text-white" : "rounded-tr-md bg-slate-800 text-slate-50")}>
          {m.body}
        </div>
        {(meta.cards?.length || meta.sources?.length || m.feedback) ? (
          <div className={cx("mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500", !mine && "justify-end")}>
            {meta.cards?.length ? <span className="rounded bg-white px-1.5 ring-1 ring-slate-200">{t("service.inbox.cards", { count: meta.cards.length })}</span> : null}
            {meta.sources?.map((s) => <span key={s.title} className="rounded bg-white px-1.5 ring-1 ring-slate-200">📄 {s.title}</span>)}
            {m.feedback === 1 && <ThumbsUp className="size-3 text-emerald-600" />}
            {m.feedback === -1 && <ThumbsDown className="size-3 text-red-500" />}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Block({ title, icon: Icon, action, children }: { title: string; icon: typeof User; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mb-5">
      <h4 className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500"><Icon className="size-3.5" />{title}{action && <span className="ml-auto normal-case tracking-normal">{action}</span>}</h4>
      {children}
    </section>
  );
}

function Detail({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="grid grid-cols-[80px_minmax(0,1fr)] gap-2"><dt className="text-slate-400">{k}</dt><dd className="text-slate-700">{v}</dd></div>;
}
