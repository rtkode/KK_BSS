import { CountUp } from "@/app/CountUp";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowUpCircle, BadgeCheck, Bot, CheckCircle2, ChevronLeft, Clock, CreditCard, ExternalLink, Globe2, Hand, History, Inbox,
  Lightbulb, Lock, Mail, MessageSquare, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Phone, Plus, RotateCcw, Search, Send, Smartphone, Sparkles, Star, Ticket as TicketIcon,
  User, Wand2, Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useFocusLayout } from "@/app/focusLayout";
import { api, call } from "@/api/client";
import { PageHeader } from "@/app/AdminLayout";
import { CustomerMvnoCard } from "@/modules/mvno/CustomerMvnoCard";
import { useT } from "@/i18n";
import { Alert, Button, Modal, Spinner, cx, fmtDate } from "@/ui";
import {
  KINDS, PRIORITIES, VIEWS, initials, minutesUntil, priorityDot, priorityTone, span, statusTone, tkeys, toneCls, toneDot,
  useTicket, useTickets, useWorkspace, type Suggestion, type Ticket, type TicketRow, type TicketView,
} from "./support";

const VIEW_ICON = { mine: User, unassigned: Hand, open: Inbox, waiting: Clock, overdue: AlertTriangle, resolved: CheckCircle2, all: TicketIcon } as const;
const sel = "rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700";
const iconBtn = "inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-800";

/** A yes/no the agent sets once and keeps (ticket list folded, customer panel hidden). */
function useStoredFlag(key: string, initial = false): [boolean, (v: boolean) => void] {
  const [v, setV] = useState(() => { try { const x = localStorage.getItem(key); return x == null ? initial : x === "1"; } catch { return initial; } });
  const set = (x: boolean) => { setV(x); try { localStorage.setItem(key, x ? "1" : "0"); } catch { /* private window */ } };
  return [v, set];
}

/** /service/tickets — the support workspace. With no ticket open it is a queue. Opening a ticket
 * switches to focus: the main menu folds to icons, the queue can fold to a thin rail, and the
 * ticket gets the rest of the window. */
export function TicketsPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const ws = useWorkspace();
  const [view, setView] = useState<TicketView>((params.get("view") as TicketView) || "mine");
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("");
  const [priority, setPriority] = useState("");
  const [creating, setCreating] = useState(false);
  const [listMin, setListMin] = useStoredFlag("kkbss.tickets.listMin");
  const list = useTickets({ view, q, kind, priority, tenant: "" });
  const selected = params.get("t") ?? "";
  const focus = !!selected;
  useFocusLayout(focus);
  const pick = (id: string) => setParams((p) => { const x = new URLSearchParams(p); x.set("t", id); return x; });
  const close = () => setParams((p) => { const x = new URLSearchParams(p); x.delete("t"); return x; });
  const counts = list.data?.counts;
  const folded = focus && listMin;

  // An agent with nothing assigned starts on the shared queue.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !counts || params.get("view")) return;
    started.current = true;
    if (view === "mine" && counts.mine === 0) setView(counts.unassigned > 0 ? "unassigned" : "open");
  }, [counts]); // eslint-disable-line react-hooks/exhaustive-deps

  const newBtn = ws.data?.can_work && (
    <Button className={focus ? "px-3 py-1.5 text-xs" : undefined} onClick={() => setCreating(true)} data-tour="ticket-new"><Plus className="size-4" />{t("support.new")}</Button>
  );

  return (
    <div>
      {focus ? (
        // Focus: one slim line instead of the page title and the view buttons.
        <div className="mb-3 flex items-center gap-2">
          <button type="button" onClick={close} aria-label={t("support.focus.backToAll")} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900">
            <ChevronLeft className="size-4" /><TicketIcon className="size-4 text-brand" />{t("support.title")}
          </button>
          {counts && (counts.overdue ?? 0) > 0 && (
            <button type="button" onClick={() => { setView("overdue"); setListMin(false); }} className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700 ring-1 ring-red-200">
              <AlertTriangle className="size-3" />{t("support.view.overdue")} {counts.overdue}
            </button>
          )}
          <span className="ml-auto">{newBtn}</span>
        </div>
      ) : (
        <>
          <PageHeader refresh title={t("support.title")} subtitle={t("support.subtitle")} actions={newBtn} />
          {/* The queues as key figures: each one is also the filter for the list below. */}
          <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-[repeat(5,minmax(0,1fr))_auto]" data-tour="ticket-views">
            {VIEWS.filter((v) => v !== "resolved" && v !== "all").map((v) => {
              const Icon = VIEW_ICON[v];
              const n = counts?.[v];
              const hot = (v === "overdue" || v === "unassigned") && (n ?? 0) > 0;
              const on = view === v;
              return (
                <button key={v} type="button" onClick={() => setView(v)} aria-pressed={on}
                  className={cx("shadow-card relative flex flex-col overflow-hidden rounded-2xl px-4 py-3 text-left ring-1 transition hover:-translate-y-0.5",
                    on ? "bg-slate-900 text-white ring-slate-900" : hot ? (v === "overdue" ? "bg-red-50 ring-red-200" : "bg-amber-50 ring-amber-200") : "bg-white ring-slate-200/80 hover:ring-slate-300")}>
                  <span className={cx("flex items-center gap-1.5 text-[0.68rem] font-semibold uppercase tracking-[0.14em]", on ? "text-white/70" : hot ? (v === "overdue" ? "text-red-700" : "text-amber-700") : "text-slate-400")}>
                    <Icon className="size-3.5" />{t(`support.view.${v}`)}
                  </span>
                  <span className={cx("font-display mt-1 text-[2.4rem] leading-none tabular-nums", on ? "text-white" : hot ? (v === "overdue" ? "text-red-700" : "text-amber-700") : "text-slate-900")}><CountUp value={n} /></span>
                </button>
              );
            })}
            <div className="col-span-full flex items-center gap-1 lg:col-span-1 lg:flex-col lg:items-stretch lg:justify-center">
              {(["resolved", "all"] as const).map((v) => {
                const Icon = VIEW_ICON[v];
                return (
                  <button key={v} type="button" onClick={() => setView(v)} aria-pressed={view === v}
                    className={cx("inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ring-1 transition",
                      view === v ? "bg-slate-900 text-white ring-slate-900" : "bg-white text-slate-600 ring-slate-200 hover:bg-slate-50")}>
                    <Icon className="size-3.5" />{t(`support.view.${v}`)}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}

      <div className={cx("grid grid-cols-[minmax(0,1fr)] overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80 transition-[grid-template-columns] duration-300 ease-out",
        focus ? "h-[calc(100dvh-8.5rem)] min-h-[520px] lg:h-[calc(100dvh-9.5rem)]" : "h-[calc(100vh-19rem)] min-h-[560px]",
        !focus ? "lg:grid-cols-[360px_minmax(0,1fr)]" : folded ? "lg:grid-cols-[60px_minmax(0,1fr)]" : "lg:grid-cols-[320px_minmax(0,1fr)]")}>
        <aside className={cx("flex min-h-0 flex-col border-slate-100 lg:border-r", selected && "hidden lg:flex")} data-tour="ticket-list">
          {folded ? (
            <Rail rows={list.data?.rows ?? []} selected={selected} onPick={pick} onOpen={() => setListMin(false)} />
          ) : (
            <>
              <div className="space-y-2 border-b border-slate-100 p-3">
                {focus && (
                  <div className="flex items-center gap-2">
                    <select value={view} onChange={(e) => setView(e.target.value as TicketView)} className={cx(sel, "flex-1 py-1.5 text-sm font-medium")} aria-label={t("support.focus.views")}>
                      {VIEWS.map((v) => <option key={v} value={v}>{t(`support.view.${v}`)}{counts?.[v] != null && v !== "all" && v !== "resolved" ? ` (${counts[v]})` : ""}</option>)}
                    </select>
                    <button type="button" onClick={() => setListMin(true)} className={cx(iconBtn, "max-lg:hidden")} title={t("support.focus.hideList")} aria-label={t("support.focus.hideList")}>
                      <PanelLeftClose className="size-[18px]" />
                    </button>
                  </div>
                )}
                <label className="relative block">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("support.search")}
                    className="w-full rounded-lg border border-slate-300 py-2 pl-8 pr-3 text-sm" />
                </label>
                <div className="flex gap-2">
                  <select value={kind} onChange={(e) => setKind(e.target.value)} className={cx(sel, "min-w-0 flex-1")} aria-label={t("support.kindLabel")}>
                    <option value="">{t("support.anyKind")}</option>
                    {KINDS.map((k) => <option key={k} value={k}>{t(`support.kind.${k}`)}</option>)}
                  </select>
                  <select value={priority} onChange={(e) => setPriority(e.target.value)} className={cx(sel, "min-w-0 flex-1")} aria-label={t("support.priorityLabel")}>
                    <option value="">{t("support.anyPriority")}</option>
                    {PRIORITIES.map((k) => <option key={k} value={k}>{t(`support.priority.${k}`)}</option>)}
                  </select>
                </div>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                {list.isPending ? <div className="p-6"><Spinner /></div> : list.error ? <div className="p-3"><Alert>{list.error.message}</Alert></div>
                  : !list.data.rows.length ? (
                    <div className="p-10 text-center">
                      <BadgeCheck className="mx-auto mb-2 size-9 text-emerald-400" />
                      <p className="text-sm text-slate-500">{t(view === "mine" ? "support.emptyMine" : "support.empty")}</p>
                    </div>
                  ) : (
                    <ul className="divide-y divide-slate-100">
                      {list.data.rows.map((r) => <Row key={r.id} r={r} active={r.id === selected} onClick={() => pick(r.id)} />)}
                    </ul>
                  )}
              </div>
            </>
          )}
        </aside>
        <section className={cx("min-h-0 min-w-0", !selected && "hidden lg:block")}>
          {selected ? <TicketPane id={selected} />
            : (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-sm text-slate-400">
                <TicketIcon className="size-8 text-slate-300" />
                {t("support.pick")}
              </div>
            )}
        </section>
      </div>
      {creating && <NewTicket onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); pick(id); }} />}
    </div>
  );
}

/** The ticket list folded to a thin rail: one dot per ticket, so the agent can still hop between them. */
function Rail({ rows, selected, onPick, onOpen }: { rows: TicketRow[]; selected: string; onPick: (id: string) => void; onOpen: () => void }) {
  const t = useT();
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center">
      <button type="button" onClick={onOpen} className={cx(iconBtn, "my-3")} title={t("support.focus.showList")} aria-label={t("support.focus.showList")}>
        <PanelLeftOpen className="size-[18px]" />
      </button>
      <ul className="flex min-h-0 w-full flex-1 flex-col items-center gap-3 overflow-y-auto border-t border-slate-100 py-3">
        {rows.map((r) => {
          const m = minutesUntil(r.due_at);
          return (
            <li key={r.id}>
              <button type="button" onClick={() => onPick(r.id)} title={`${r.number} · ${r.subject} · ${r.customer_name || r.customer_email}`}
                className={cx("relative flex size-10 items-center justify-center rounded-xl text-[0.7rem] font-semibold transition",
                  r.id === selected ? "bg-brand text-white shadow-sm" : "bg-slate-100 text-slate-600 hover:bg-slate-200")}>
                {initials(r.customer_name || r.customer_email)}
                <span className={cx("absolute -right-0.5 -top-0.5 size-2.5 rounded-full ring-2 ring-white", priorityDot[r.priority])} />
                {r.unread > 0 && <span className="absolute -left-1 -top-1 rounded-full bg-brand px-1 text-[0.6rem] font-bold leading-4 text-white ring-2 ring-white">{r.unread}</span>}
                {m != null && m < 0 && <span className="absolute -bottom-1 -left-1 flex size-4 items-center justify-center rounded-full bg-red-600 text-white ring-2 ring-white"><Clock className="size-2.5" /></span>}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Due({ r }: { r: Pick<TicketRow, "due_at" | "due_kind" | "status"> }) {
  const t = useT();
  const m = minutesUntil(r.due_at);
  if (m == null) return null;
  const late = m < 0;
  return (
    <span className={cx("inline-flex items-center gap-1 text-xs", late ? "font-semibold text-red-600" : m < 60 ? "text-amber-600" : "text-slate-500")}>
      <Clock className="size-3" />
      {late ? t("support.lateBy", { span: span(m) }) : t(r.due_kind === "first_response" ? "support.replyIn" : "support.fixIn", { span: span(m) })}
    </span>
  );
}

function Row({ r, active, onClick }: { r: TicketRow; active: boolean; onClick: () => void }) {
  const t = useT();
  return (
    <li>
      <button type="button" onClick={onClick} className={cx("block w-full px-4 py-3 text-left transition", active ? "bg-brand/5" : "hover:bg-slate-50")}>
        <div className="flex items-center gap-2">
          <span className={cx("size-2 shrink-0 rounded-full", priorityDot[r.priority])} title={t(`support.priority.${r.priority}`)} />
          <span className="font-mono text-xs text-slate-500">{r.number}</span>
          <span className={cx("rounded-full px-2 py-0.5 text-[0.68rem] font-semibold", statusTone[r.status])}>{t(`support.status.${r.status}`)}</span>
          {r.unread > 0 && <span className="rounded-full bg-brand px-1.5 text-[0.68rem] font-semibold text-white">{r.unread}</span>}
          {r.escalation_level > 0 && <ArrowUpCircle className="size-3.5 text-red-500" aria-label={t("support.escalated")} />}
          <span className="ml-auto text-[0.7rem] text-slate-400">{fmtShort(r.updated_at)}</span>
        </div>
        <p className="mt-1 truncate text-sm font-medium text-slate-900">{r.subject}</p>
        <div className="mt-1 flex items-center gap-2">
          <span className="truncate text-xs text-slate-500">{r.customer_name || r.customer_email}</span>
          <span className="text-xs text-slate-300">·</span>
          <span className="truncate text-xs text-slate-500">{r.category_name ?? t(`support.kind.${r.kind}`)}</span>
          <span className="ml-auto shrink-0"><Due r={r} /></span>
        </div>
      </button>
    </li>
  );
}

const fmtShort = (s: string) => {
  const d = new Date(s);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString([], { day: "numeric", month: "short" });
};

// ======================================================================== one ticket

type Draft = { body: string; fix: string | null };

type SideTab = "info" | "esims" | "payments" | "similar";
type PaneTab = "talk" | "fixes" | SideTab;

/** One ticket. Header with the few buttons that move it on; tabs for the conversation and the
 * customer's data; the customer and the ticket's settings in a side panel that can be hidden. */
function TicketPane({ id }: { id: string }) {
  const t = useT();
  const qc = useQueryClient();
  const ws = useWorkspace();
  const q = useTicket(id);
  const [draft, setDraft] = useState<Draft>({ body: "", fix: null });
  const [internal, setInternal] = useState(false);
  const [tab, setTab] = useState<PaneTab>("talk");
  const [resolving, setResolving] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [panelOff, setPanelOff] = useStoredFlag("kkbss.tickets.panelOff");
  const [sideTab, setSideTab] = useState<SideTab>("info");
  const replyRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { setDraft({ body: "", fix: null }); setInternal(false); setNote(null); setTab("talk"); setSideTab("info"); }, [id]);

  const done = (x: Ticket) => {
    qc.setQueryData(tkeys.one(id), x);
    void qc.invalidateQueries({ queryKey: ["support", "list"] });
  };
  const send = useMutation({
    mutationFn: (then: "waiting_customer" | "resolved" | null) =>
      call(api.POST("/api/v1/support/tickets/{ticket_id}/reply", {
        params: { path: { ticket_id: id } },
        body: { body: draft.body, internal, then, resolution: then === "resolved" ? draft.body : null, fix_key: draft.fix },
      })),
    onSuccess: (x) => { done(x); setDraft({ body: "", fix: null }); },
  });
  const act = useMutation({
    mutationFn: (body: { status: "new" | "open" | "waiting_customer" | "resolved" | "closed"; resolution?: string | null; fix_key?: string | null }) =>
      call(api.POST("/api/v1/support/tickets/{ticket_id}/status", { params: { path: { ticket_id: id } }, body: { resolution: null, fix_key: null, ...body } })),
    onSuccess: (x) => { done(x); setResolving(false); },
  });
  const take = useMutation({ mutationFn: () => call(api.POST("/api/v1/support/tickets/{ticket_id}/take", { params: { path: { ticket_id: id } } })), onSuccess: done });
  const update = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      call(api.PUT("/api/v1/support/tickets/{ticket_id}", { params: { path: { ticket_id: id } }, body: { unassign: false, ...body } as never })),
    onSuccess: done,
  });
  const fix = useMutation({
    mutationFn: (b: { key: string; service_id: string }) =>
      call(api.POST("/api/v1/support/tickets/{ticket_id}/fix", { params: { path: { ticket_id: id } }, body: b as never })),
    onSuccess: (r) => { done(r.ticket); setNote({ ok: r.ok, text: r.message }); },
  });
  const escalate = useMutation({
    mutationFn: (reason: string) => call(api.POST("/api/v1/support/tickets/{ticket_id}/escalate", { params: { path: { ticket_id: id } }, body: { reason } })),
    onSuccess: done,
  });

  if (q.isPending) return <div className="p-8"><Spinner /></div>;
  if (q.error) return <div className="p-4"><Alert>{q.error.message}</Alert></div>;
  const tk = q.data;
  const d = tk.diagnosis;
  const work = tk.can_work;
  const mine = tk.assignee_id === ws.data?.me;
  const closed = tk.status === "resolved" || tk.status === "closed";
  const useReply = (s: Suggestion) => {
    setDraft({ body: s.reply ?? "", fix: s.key });
    setInternal(false);
    setTab("talk");
    setTimeout(() => replyRef.current?.focus(), 50);
  };
  const onFix = (key: string, service_id: string) => fix.mutate({ key, service_id });
  const onSolve = (s: Suggestion) => { setDraft({ body: s.reply ?? "", fix: s.key }); setResolving(true); };
  const err = send.error ?? act.error ?? take.error ?? update.error ?? fix.error ?? escalate.error;
  const fixes = closed ? 0 : d.suggestions.length;
  // The customer's data (who they are, eSIMs, orders, past tickets) lives in the right panel's own
  // tabs, next to the conversation. With the panel hidden, or on smaller screens, those tabs join the main ones.
  const sideTabs: { k: SideTab; n?: number }[] = [
    { k: "info" }, { k: "esims", n: d.services.length }, { k: "payments", n: d.orders.length }, { k: "similar", n: d.similar.length },
  ];
  const tabs: { k: PaneTab; n?: number; only?: string }[] = [
    { k: "talk" }, ...(fixes ? [{ k: "fixes" as const, n: fixes }] : []), ...sideTabs.map((x) => ({ ...x, only: panelOff ? undefined : "xl:hidden" })),
  ];
  const togglePanel = () => {
    if (panelOff && tab !== "talk" && tab !== "fixes") { setSideTab(tab); setTab("talk"); }
    setPanelOff(!panelOff);
  };
  const sideBody = (k: SideTab) => (
    k === "info" ? (
      <div className="space-y-5">
        <CustomerCard tk={tk} />
        <TicketDetails tk={tk} work={work && !closed} onUpdate={(b) => update.mutate(b)} onStatus={(s) => act.mutate({ status: s })}
          onEscalate={(r) => escalate.mutate(r)} />
      </div>
    ) : k === "esims" ? <Esims tk={tk} work={work} busy={fix.isPending} onFix={onFix} onPick={(sid) => update.mutate({ service_id: sid })} />
      : k === "payments" ? <Payments tk={tk} /> : <SimilarList tk={tk} />
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* header: what it is, how urgent, and the buttons that move it on */}
      <div className="border-b border-slate-100 px-4 py-3 sm:px-5">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              <span className="font-mono text-slate-500">{tk.number}</span>
              <span className={cx("rounded-full px-2 py-0.5 font-semibold", statusTone[tk.status])}>{t(`support.status.${tk.status}`)}</span>
              <span className={cx("rounded-full px-2 py-0.5 font-semibold", priorityTone[tk.priority])}>{t(`support.priority.${tk.priority}`)}</span>
              {tk.escalation_level > 0 && <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 font-semibold text-red-700 ring-1 ring-red-200"><ArrowUpCircle className="size-3" />{t("support.level", { n: tk.escalation_level })}</span>}
              <Due r={tk} />
            </div>
            <h2 className="mt-1 truncate text-lg font-semibold leading-snug text-slate-900" title={tk.subject}>{tk.subject}</h2>
            <p className="truncate text-xs text-slate-500">
              <span className="font-medium text-slate-700">{tk.customer_name || tk.customer_email}</span>
              {" · "}{t(`support.channel.${tk.channel}`)} · {fmtDate(tk.created_at)}
              {tk.assignee_name && <> · {t("support.owner")}: {tk.assignee_name}</>}
              {tk.handler_tenant_id !== tk.tenant_id && <> · {t("support.handledBy", { name: tk.handler_name })}</>}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2" data-tour="ticket-buttons">
            {work && !mine && !closed && <Button className="px-3 py-1.5 text-sm" busy={take.isPending} onClick={() => take.mutate()}><Hand className="size-4" /><span className="hidden sm:inline">{t("support.take")}</span></Button>}
            {work && !closed && <Button variant="secondary" className="px-3 py-1.5 text-sm" busy={act.isPending} onClick={() => setResolving(true)}><CheckCircle2 className="size-4 text-emerald-600" /><span className="hidden sm:inline">{t("support.solve")}</span></Button>}
            {work && closed && <Button variant="secondary" className="px-3 py-1.5 text-sm" busy={act.isPending} onClick={() => act.mutate({ status: "open" })}><RotateCcw className="size-4" />{t("support.reopen")}</Button>}
            <button type="button" onClick={togglePanel} className={cx(iconBtn, "max-xl:hidden", !panelOff && "bg-slate-100 text-slate-800")}
              title={t(panelOff ? "support.focus.showPanel" : "support.focus.hidePanel")} aria-label={t(panelOff ? "support.focus.showPanel" : "support.focus.hidePanel")} aria-pressed={!panelOff}>
              {panelOff ? <PanelRightOpen className="size-[18px]" /> : <PanelRightClose className="size-[18px]" />}
            </button>
          </div>
        </div>
        {err && <div className="mt-3"><Alert>{err.message}</Alert></div>}
        {note && <div className="mt-3"><Alert tone={note.ok ? "success" : "error"}>{note.text}</Alert></div>}
      </div>

      <div className="flex min-h-0 flex-1">
        {/* main: tabs over the ticket's own data */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-100 px-3 sm:px-4" role="tablist">
            {tabs.map(({ k, n, only }) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                className={cx("-mb-px shrink-0 border-b-2 px-3 py-2.5 text-sm font-medium", only, tab === k ? "border-brand text-slate-900" : "border-transparent text-slate-500 hover:text-slate-800")}>
                {k === "fixes" && <Sparkles className="mr-1 inline size-3.5 text-violet-500" />}
                {t(`support.tab.${k}`)}
                {n != null && <span className={cx("ml-1.5 rounded-full px-1.5 text-xs tabular-nums", tab === k ? "bg-brand/10 text-brand-ink" : "bg-slate-100 text-slate-500")}>{n}</span>}
              </button>
            ))}
          </div>
          {tab === "talk" && !closed && d.suggestions.length > 0 && (
            <BestFix tk={tk} work={work} busy={fix.isPending} onUse={useReply} onFix={onFix} onSolve={onSolve} onAll={() => setTab("fixes")} />
          )}
          <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
            {tab === "talk" && (
              <div className="space-y-4">
                {tk.resolution && closed && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 text-sm">
                    <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-emerald-700">{t("support.howSolved")}</p>
                    <p className="whitespace-pre-wrap text-slate-800">{tk.resolution}</p>
                    {tk.rating && <p className="mt-2 text-amber-500">{"★".repeat(tk.rating)}<span className="text-slate-300">{"★".repeat(5 - tk.rating)}</span> <span className="text-xs text-slate-600">{tk.rating_comment}</span></p>}
                  </div>
                )}
                <Timeline tk={tk} />
              </div>
            )}
            {tab === "fixes" && <Suggestions tk={tk} work={work} busy={fix.isPending} onUse={useReply} onFix={onFix} onSolve={onSolve} />}
            {tab !== "talk" && tab !== "fixes" && sideBody(tab)}
          </div>

          {work && tab === "talk" && (
            <div className={cx("shrink-0 border-t px-3 pb-3 pt-2.5 sm:px-4", internal ? "border-amber-200 bg-amber-50/60" : "border-slate-100")} data-tour="ticket-reply">
              <textarea ref={replyRef} value={draft.body} onChange={(e) => setDraft((x) => ({ ...x, body: e.target.value }))} rows={2}
                placeholder={internal ? t("support.notePh") : t("support.replyPh", { name: tk.customer_name || tk.customer_email })}
                className="max-h-60 min-h-[3.5rem] w-full resize-y rounded-xl border border-slate-300 px-3 py-2 text-sm" />
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                <button type="button" onClick={() => setInternal(false)} className={cx("rounded-lg px-2.5 py-1 font-medium", !internal ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100")}><Mail className="mr-1 inline size-3.5" />{t("support.toCustomer")}</button>
                <button type="button" onClick={() => setInternal(true)} className={cx("rounded-lg px-2.5 py-1 font-medium", internal ? "bg-amber-600 text-white" : "text-slate-600 hover:bg-slate-100")}><Lock className="mr-1 inline size-3.5" />{t("support.internal")}</button>
                {draft.fix && <span className="inline-flex items-center gap-1 text-slate-500"><Wand2 className="size-3.5 text-violet-500" />{t("support.fromSuggestion")}</span>}
                <div className="ml-auto flex items-center justify-end gap-2">
                  {!internal && !closed && <Button variant="secondary" className="px-3 py-1.5 text-xs" disabled={!draft.body.trim()} busy={send.isPending} onClick={() => send.mutate("waiting_customer")}><Clock className="size-3.5" /><span className="max-sm:sr-only">{t("support.sendWait")}</span></Button>}
                  {!internal && !closed && <Button variant="secondary" className="px-3 py-1.5 text-xs" disabled={!draft.body.trim()} busy={send.isPending} onClick={() => send.mutate("resolved")}><CheckCircle2 className="size-3.5 text-emerald-600" /><span className="max-sm:sr-only">{t("support.sendSolve")}</span></Button>}
                  <Button className="px-3 py-1.5 text-xs" disabled={!draft.body.trim()} busy={send.isPending} onClick={() => send.mutate(null)}><Send className="size-3.5" />{internal ? t("support.addNote") : t("support.send")}</Button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* side: the customer at a glance and the ticket's settings (a tab on smaller screens) */}
        {!panelOff && (
          <aside className="hidden w-[40%] min-w-[380px] max-w-[680px] shrink-0 flex-col border-l border-slate-100 bg-slate-50/50 xl:flex" data-tour="ticket-panel">
            <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-100 px-3" role="tablist">
              {sideTabs.map(({ k, n }) => (
                <button key={k} type="button" role="tab" aria-selected={sideTab === k} onClick={() => setSideTab(k)}
                  className={cx("-mb-px shrink-0 border-b-2 px-3 py-2.5 text-sm font-medium", sideTab === k ? "border-brand text-slate-900" : "border-transparent text-slate-500 hover:text-slate-800")}>
                  {t(`support.tab.${k}`)}
                  {n != null && <span className={cx("ml-1.5 rounded-full px-1.5 text-xs tabular-nums", sideTab === k ? "bg-brand/10 text-brand-ink" : "bg-slate-100 text-slate-500")}>{n}</span>}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-5">{sideBody(sideTab)}</div>
          </aside>
        )}
      </div>
      {resolving && <ResolveModal tk={tk} draft={draft} busy={act.isPending} error={act.error?.message}
        onClose={() => setResolving(false)} onSave={(resolution, fix_key) => act.mutate({ status: "resolved", resolution, fix_key })} />}
    </div>
  );
}

/** The best suggestion, as one slim strip over the conversation; the rest wait in the Fixes tab. */
function BestFix({ tk, work, busy, onUse, onFix, onSolve, onAll }: {
  tk: Ticket; work: boolean; busy: boolean; onUse: (s: Suggestion) => void; onFix: (key: string, sid: string) => void; onSolve: (s: Suggestion) => void; onAll: () => void;
}) {
  const t = useT();
  const s = tk.diagnosis.suggestions[0]!;
  const rest = tk.diagnosis.suggestions.length - 1;
  return (
    <div className={cx("mx-3 mt-3 shrink-0 rounded-xl border px-3 py-2.5 sm:mx-4", toneCls[s.tone])} data-tour="ticket-suggestions">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <Sparkles className="mt-0.5 size-4 shrink-0 text-violet-500" />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-900">
              <span className="mr-1.5 rounded bg-violet-600 px-1.5 py-0.5 text-[0.62rem] font-bold uppercase text-white">{t("support.best")}</span>{s.title}
            </p>
            <p className="truncate text-xs text-slate-600" title={s.detail}>{s.detail}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 max-sm:[&>:not(:last-child)]:hidden">
          {work && s.actions.map((a) => {
            const Icon = ACTION_ICON[a.key] ?? Zap;
            return <Button key={a.key} className="px-2.5 py-1 text-xs" busy={busy} onClick={() => a.service_id && onFix(a.key, a.service_id)}><Icon className="size-3.5" />{a.label}</Button>;
          })}
          {work && s.reply && <Button variant="secondary" className="px-2.5 py-1 text-xs" onClick={() => onUse(s)}><MessageSquare className="size-3.5" />{s.asks ? t("support.askCustomer") : t("support.useReply")}</Button>}
          {work && <Button variant="secondary" className="px-2.5 py-1 text-xs" onClick={() => onSolve(s)}><CheckCircle2 className="size-3.5 text-emerald-600" />{t("support.solvedThis")}</Button>}
          <button type="button" onClick={onAll} className="px-1.5 text-xs font-medium text-violet-700 hover:underline">
            {rest > 0 ? t("support.focus.allFixes", { n: tk.diagnosis.suggestions.length }) : t("support.focus.details")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The ticket's own settings: priority, category, owner, waiting, escalate. */
function TicketDetails({ tk, work, onUpdate, onStatus, onEscalate }: {
  tk: Ticket; work: boolean; onUpdate: (b: Record<string, unknown>) => void; onStatus: (s: "open" | "waiting_customer") => void; onEscalate: (reason: string) => void;
}) {
  const t = useT();
  const ws = useWorkspace();
  if (!work) return null;
  const field = "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700";
  return (
    <div>
      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("support.focus.ticket")}</p>
      <div className="space-y-2.5">
        <label className="block text-xs text-slate-500">{t("support.priorityLabel")}
          <select className={cx(field, "mt-1")} value={tk.priority} onChange={(e) => onUpdate({ priority: e.target.value })}>
            {PRIORITIES.map((p) => <option key={p} value={p}>{t(`support.priority.${p}`)}</option>)}
          </select>
        </label>
        <label className="block text-xs text-slate-500">{t("support.kindLabel")}
          <select className={cx(field, "mt-1")} value={tk.category_id ?? ""} onChange={(e) => onUpdate({ category_id: e.target.value })}>
            {!tk.category_id && <option value="">{t(`support.kind.${tk.kind}`)}</option>}
            {ws.data?.categories.filter((c) => c.active && c.tenant_id === tk.tenant_id || c.id === tk.category_id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="block text-xs text-slate-500">{t("support.owner")}
          <select className={cx(field, "mt-1")} value={tk.assignee_id ?? ""} onChange={(e) => onUpdate(e.target.value ? { assignee_id: e.target.value } : { unassign: true })}>
            <option value="">{t("support.nobody")}</option>
            {ws.data?.agents.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.open})</option>)}
            {tk.assignee_id && !ws.data?.agents.some((a) => a.id === tk.assignee_id) && <option value={tk.assignee_id}>{tk.assignee_name}</option>}
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1">
          {tk.status !== "waiting_customer" ? (
            <button type="button" className="text-xs font-medium text-sky-700 hover:underline" onClick={() => onStatus("waiting_customer")}><Clock className="mr-1 inline size-3.5" />{t("support.markWaiting")}</button>
          ) : (
            <button type="button" className="text-xs font-medium text-amber-700 hover:underline" onClick={() => onStatus("open")}><RotateCcw className="mr-1 inline size-3.5" />{t("support.markOpen")}</button>
          )}
          <button type="button" className="text-xs font-medium text-red-600 hover:underline"
            onClick={() => { const r = prompt(t("support.escalateWhy")); if (r && r.trim().length >= 3) onEscalate(r.trim()); }}>
            <ArrowUpCircle className="mr-1 inline size-3.5" />{t("support.escalate")}
          </button>
        </div>
      </div>
    </div>
  );
}

const ACTION_ICON: Record<string, typeof Zap> = { resend_esim: Mail, issue_esim: Smartphone, send_how_to: Lightbulb, resume_service: Zap };

function Suggestions({ tk, work, busy, onUse, onFix, onSolve }: {
  tk: Ticket; work: boolean; busy: boolean; onUse: (s: Suggestion) => void; onFix: (key: string, sid: string) => void; onSolve: (s: Suggestion) => void;
}) {
  const t = useT();
  const list = tk.diagnosis.suggestions;
  if (!list.length) return null;
  return (
    <section data-tour="ticket-suggestions">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-900"><Sparkles className="size-4 text-violet-500" />{t("support.suggested")}</h3>
      {tk.diagnosis.outage > 0 && <div className="mb-2"><Alert>{t("support.outage", { n: tk.diagnosis.outage, country: tk.diagnosis.country_name })}</Alert></div>}
      <div className="space-y-2">
        {list.map((s, i) => (
          <div key={s.key} className={cx("rounded-xl border p-3", toneCls[s.tone])}>
            <div className="flex items-start gap-2">
              <span className={cx("mt-1.5 size-2 shrink-0 rounded-full", toneDot[s.tone])} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-slate-900">
                  {i === 0 && <span className="mr-1.5 rounded bg-violet-600 px-1.5 py-0.5 text-[0.65rem] font-bold uppercase text-white">{t("support.best")}</span>}
                  {s.title}
                </p>
                <p className="mt-0.5 text-sm text-slate-600">{s.detail}</p>
                {s.fixed > 0 && <p className="mt-1 text-xs text-violet-700"><History className="mr-1 inline size-3" />{t("support.fixedBefore", { count: s.fixed })}{s.fixed_rating ? ` · ${s.fixed_rating.toFixed(1)} ★` : ""}</p>}
                {s.plans.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {s.plans.map((p) => <span key={p.id} className="rounded-lg bg-white px-2 py-1 text-xs ring-1 ring-slate-200">{p.title} · {p.data} · {p.days} d · <b>{p.price} {p.currency}</b></span>)}
                  </div>
                )}
                {work && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {s.actions.map((a) => {
                      const Icon = ACTION_ICON[a.key] ?? Zap;
                      return <Button key={a.key} className="px-3 py-1.5 text-xs" busy={busy} onClick={() => a.service_id && onFix(a.key, a.service_id)}><Icon className="size-3.5" />{a.label}</Button>;
                    })}
                    {s.reply && <Button variant="secondary" className="px-3 py-1.5 text-xs" onClick={() => onUse(s)}><MessageSquare className="size-3.5" />{s.asks ? t("support.askCustomer") : t("support.useReply")}</Button>}
                    <Button variant="secondary" className="px-3 py-1.5 text-xs" onClick={() => onSolve(s)}><CheckCircle2 className="size-3.5 text-emerald-600" />{t("support.solvedThis")}</Button>
                    {s.url && <a href={s.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 px-2 text-xs text-slate-500 hover:text-slate-800"><ExternalLink className="size-3.5" />{t("support.article")}</a>}
                  </div>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function Timeline({ tk }: { tk: Ticket }) {
  const t = useT();
  const end = useRef<HTMLDivElement>(null);
  const seen = useRef(tk.events.length);
  // Follow new messages as they arrive, but don't jump the page when a ticket opens.
  useEffect(() => {
    if (tk.events.length > seen.current) end.current?.scrollIntoView({ block: "nearest" });
    seen.current = tk.events.length;
  }, [tk.events.length]);
  return (
    <div className="space-y-3">
      {tk.events.map((e) => {
        if (e.kind === "created" || e.kind === "customer") {
          return (
            <div key={e.id} className="max-w-[85%] rounded-2xl rounded-tl-sm bg-slate-100 px-4 py-2.5">
              <p className="mb-0.5 text-xs text-slate-500"><User className="mr-1 inline size-3" />{e.author} · {fmtDate(e.created_at)}</p>
              <p className="whitespace-pre-wrap text-sm text-slate-800">{e.body}</p>
            </div>
          );
        }
        if (e.kind === "reply" || e.kind === "note") {
          const note = e.kind === "note";
          return (
            <div key={e.id} className={cx("ml-auto max-w-[85%] rounded-2xl rounded-tr-sm px-4 py-2.5", note ? "bg-amber-50 ring-1 ring-amber-200" : "bg-brand/10")}>
              <p className="mb-0.5 text-xs text-slate-500">{note ? <Lock className="mr-1 inline size-3" /> : <Mail className="mr-1 inline size-3" />}{e.author} · {fmtDate(e.created_at)}{note && ` · ${t("support.internal")}`}</p>
              <p className="whitespace-pre-wrap text-sm text-slate-800">{e.body}</p>
            </div>
          );
        }
        return (
          <p key={e.id} className="text-center text-xs text-slate-400">
            {eventText(t, e)} · {e.author ?? ""} · {fmtDate(e.created_at)}
          </p>
        );
      })}
      <div ref={end} />
    </div>
  );
}

function eventText(t: ReturnType<typeof useT>, e: Ticket["events"][number]): string {
  const x = e.data as Record<string, unknown>;
  switch (e.kind) {
    case "status": return t("support.ev.status", { to: t(`support.status.${String(x.to)}`) });
    case "assign": return x.to ? t("support.ev.assign", { to: String(x.to) }) : t("support.ev.unassign");
    case "priority": return t("support.ev.priority", { to: t(`support.priority.${String(x.to)}`) });
    case "category": return t("support.ev.category", { to: String(x.to) });
    case "escalated": return t("support.ev.escalated", { n: Number(x.level ?? 1) }) + (e.body ? `: ${e.body}` : "");
    case "handler": return t("support.ev.handler", { to: String(x.to ?? "") });
    case "action": return (x.ok ? "✓ " : "✗ ") + (e.body ?? "");
    case "rating": return t("support.ev.rating", { n: Number(x.rating ?? 0) }) + (e.body ? `: “${e.body}”` : "");
    default: return e.body ?? e.kind;
  }
}

function CustomerCard({ tk }: { tk: Ticket }) {
  const t = useT();
  const d = tk.diagnosis;
  return (
    <>
      <div>
        <div className="flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-full bg-brand/10 text-sm font-semibold text-brand-ink">{tk.customer_name ? tk.customer_name.split(" ").map((w) => w[0]).join("").slice(0, 2) : "?"}</span>
          <div className="min-w-0">
            <p className="truncate font-medium text-slate-900">{tk.customer_name || tk.customer_email}</p>
            <p className="truncate text-xs text-slate-500">{tk.tenant_name}</p>
          </div>
        </div>
        <dl className="mt-3 space-y-1.5 text-sm">
          <Item icon={Mail}><a className="hover:underline" href={`mailto:${tk.customer_email}`}>{tk.customer_email}</a></Item>
          {tk.customer_phone && <Item icon={Phone}>{tk.customer_phone}</Item>}
          <Item icon={Globe2}>{d.country_name || <span className="text-slate-400">{t("support.whereUnknown")}</span>}{d.country_source && <span className="ml-1 text-xs text-slate-400">({t(`support.from.${d.country_source}`)})</span>}</Item>
          {!tk.customer_id && <Item icon={AlertTriangle}><span className="text-amber-700">{t("support.noCustomer")}</span></Item>}
        </dl>
        <a href={tk.customer_url} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"><ExternalLink className="size-3" />{t("support.customerView")}</a>
      </div>
      {tk.customer_id && <CustomerMvnoCard compact customerId={tk.customer_id} ticketId={tk.id} />}
      {d.facts.length > 0 && (
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t("support.atGlance")}</p>
          <ul className="space-y-1.5">
            {d.facts.filter((f) => f.label !== "location").map((f, i) => (
              <li key={i} className="flex items-center gap-2 text-sm">
                <span className={cx("size-2 shrink-0 rounded-full", toneDot[f.tone])} />
                <span className="text-slate-500">{t(`support.fact.${f.label}`)}</span>
                <span className="ml-auto truncate text-right font-medium text-slate-800">{factValue(t, f.label, f.value)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {tk.rating == null && tk.status === "resolved" && <p className="rounded-lg bg-white p-2 text-xs text-slate-500 ring-1 ring-slate-200"><Star className="mr-1 inline size-3.5 text-amber-400" />{t("support.waitingRating")}</p>}
    </>
  );
}

function factValue(t: ReturnType<typeof useT>, label: string, v: string): string {
  if (label === "service_status") return t(`customers.status.${v}`);
  if (label === "kyc") return t(`support.kyc.${v}`);
  if (label === "customer") return t("support.noCustomerShort");
  return v;
}

function Item({ icon: Icon, children }: { icon: typeof Mail; children: React.ReactNode }) {
  return <div className="flex items-center gap-2 text-slate-700"><Icon className="size-4 shrink-0 text-slate-400" /><span className="min-w-0 truncate">{children}</span></div>;
}

function Esims({ tk, work, busy, onFix, onPick }: { tk: Ticket; work: boolean; busy: boolean; onFix: (k: string, sid: string) => void; onPick: (sid: string) => void }) {
  const t = useT();
  const rows = tk.diagnosis.services as Array<Record<string, unknown>>;
  if (!rows.length) return <p className="py-6 text-center text-sm text-slate-400">{t("support.noEsims")}</p>;
  return (
    <ul className="space-y-2">
      {rows.map((s) => {
        const used = Number(s.data_used_mb ?? 0), total = Number(s.data_mb ?? 0);
        const pct = total ? Math.min(100, Math.round((used / total) * 100)) : 0;
        return (
          <li key={String(s.id)} className={cx("rounded-xl border p-3", s.selected ? "border-brand/40 bg-brand/5" : "border-slate-200")}>
            <div className="flex flex-wrap items-center gap-2">
              <Smartphone className="size-4 text-slate-400" />
              <span className="font-medium text-slate-900">{String(s.title)}</span>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{String(s.status_text ?? s.status)}</span>
              {s.covers_here === false && <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs text-red-700">{t("support.notHere", { country: tk.diagnosis.country_name })}</span>}
              {s.covers_here === true && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700">{t("support.worksHere", { country: tk.diagnosis.country_name })}</span>}
              {s.selected ? <span className="ml-auto text-xs font-medium text-brand-ink">{t("support.thisOne")}</span>
                : work && <button type="button" className="ml-auto text-xs text-slate-500 hover:underline" onClick={() => onPick(String(s.id))}>{t("support.aboutThis")}</button>}
            </div>
            <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-slate-500 sm:grid-cols-4">
              <span>ICCID {String(s.iccid ?? "—")}</span>
              <span>{t("support.countriesN", { count: Number(s.countries ?? 0) })}</span>
              <span>{s.days_left != null ? t("support.daysLeft", { count: Number(s.days_left) }) : "—"}</span>
              <span>{s.esim_sent_at ? t("support.qrSent", { date: new Date(String(s.esim_sent_at)).toLocaleDateString() }) : t("support.qrNotSent")}</span>
            </div>
            {total > 0 && <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100"><div className={cx("h-full rounded-full", pct >= 98 ? "bg-red-500" : pct >= 85 ? "bg-amber-500" : "bg-emerald-500")} style={{ width: `${pct}%` }} /></div>}
            {work && (
              <div className="mt-2 flex flex-wrap gap-2">
                {s.status === "awaiting_stock" && <Button className="px-3 py-1.5 text-xs" busy={busy} onClick={() => onFix("issue_esim", String(s.id))}><Smartphone className="size-3.5" />{t("support.fix.issue_esim")}</Button>}
                {["ready", "active"].includes(String(s.status)) && <Button variant="secondary" className="px-3 py-1.5 text-xs" busy={busy} onClick={() => onFix("resend_esim", String(s.id))}><Mail className="size-3.5" />{t("support.fix.resend_esim")}</Button>}
                {["ready", "active"].includes(String(s.status)) && <Button variant="secondary" className="px-3 py-1.5 text-xs" busy={busy} onClick={() => onFix("send_how_to", String(s.id))}><Lightbulb className="size-3.5" />{t("support.fix.send_how_to")}</Button>}
                {s.status === "suspended" && <Button className="px-3 py-1.5 text-xs" busy={busy} onClick={() => onFix("resume_service", String(s.id))}><Zap className="size-3.5" />{t("support.fix.resume_service")}</Button>}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Payments({ tk }: { tk: Ticket }) {
  const t = useT();
  const rows = tk.diagnosis.orders as Array<Record<string, string | null>>;
  if (!rows.length) return <p className="py-6 text-center text-sm text-slate-400">{t("support.noOrders")}</p>;
  const tone: Record<string, string> = { paid: "bg-emerald-50 text-emerald-700", failed: "bg-red-50 text-red-700", pending: "bg-amber-50 text-amber-700", refunded: "bg-slate-100 text-slate-600", expired: "bg-slate-100 text-slate-500" };
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr className="text-left text-xs text-slate-500"><th className="py-1.5 pr-3 font-medium">{t("support.order")}</th><th className="pr-3 font-medium">{t("support.plan")}</th><th className="pr-3 font-medium">{t("support.amount")}</th><th className="pr-3 font-medium">{t("support.paymentStatus")}</th><th className="font-medium">{t("support.date")}</th></tr></thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((o) => (
            <tr key={o.number!}>
              <td className="py-2 pr-3 font-mono text-xs">{o.number}</td>
              <td className="pr-3">{o.plan}</td>
              <td className="pr-3 tabular-nums">{o.total} {o.currency}</td>
              <td className="pr-3"><span className={cx("rounded-full px-2 py-0.5 text-xs font-medium", tone[o.status!] ?? "bg-slate-100")}><CreditCard className="mr-1 inline size-3" />{o.status}</span>{o.failure && <p className="mt-0.5 text-xs text-red-600">{o.failure}</p>}{o.fulfilment && <p className="mt-0.5 text-xs text-slate-400">{o.fulfilment}</p>}</td>
              <td className="text-xs text-slate-500">{fmtDate(o.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SimilarList({ tk }: { tk: Ticket }) {
  const t = useT();
  const [, setParams] = useSearchParams();
  if (!tk.diagnosis.similar.length) return <p className="py-6 text-center text-sm text-slate-400">{t("support.noSimilar")}</p>;
  return (
    <ul className="space-y-2">
      {tk.diagnosis.similar.map((s) => (
        <li key={s.id}>
          <button type="button" onClick={() => setParams((p) => { const x = new URLSearchParams(p); x.set("t", s.id); return x; })} className="block w-full rounded-xl border border-slate-200 p-3 text-left hover:bg-slate-50">
            <p className="text-sm font-medium text-slate-900"><span className="mr-2 font-mono text-xs text-slate-500">{s.number}</span>{s.subject}{s.rating ? <span className="ml-2 text-amber-500">{"★".repeat(s.rating)}</span> : null}</p>
            {s.resolution && <p className="mt-1 line-clamp-2 text-sm text-slate-600"><CheckCircle2 className="mr-1 inline size-3.5 text-emerald-600" />{s.resolution}</p>}
          </button>
        </li>
      ))}
    </ul>
  );
}

function ResolveModal({ tk, draft, busy, error, onClose, onSave }: {
  tk: Ticket; draft: Draft; busy: boolean; error?: string; onClose: () => void; onSave: (resolution: string, fix: string | null) => void;
}) {
  const t = useT();
  const [text, setText] = useState(draft.body);
  const [fix, setFix] = useState<string>(draft.fix ?? "");
  return (
    <Modal title={t("support.solveTitle", { number: tk.number })} onClose={onClose}>
      <p className="mb-3 text-sm text-slate-600">{t("support.solveHint")}</p>
      <label className="mb-1 block text-sm font-medium text-slate-700" htmlFor="res">{t("support.resolution")}</label>
      <textarea id="res" value={text} onChange={(e) => setText(e.target.value)} rows={5} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
      <label className="mb-1 mt-3 block text-sm font-medium text-slate-700" htmlFor="fixk">{t("support.whatFixed")}</label>
      <select id="fixk" value={fix} onChange={(e) => setFix(e.target.value)} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm">
        <option value="">{t("support.otherFix")}</option>
        {tk.diagnosis.suggestions.map((s) => <option key={s.key} value={s.key}>{s.title}</option>)}
      </select>
      <p className="mt-1 text-xs text-slate-500"><Bot className="mr-1 inline size-3" />{t("support.learnHint")}</p>
      {error && <div className="mt-3"><Alert>{error}</Alert></div>}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
        <Button disabled={!text.trim()} busy={busy} onClick={() => onSave(text.trim(), fix || null)}><CheckCircle2 className="size-4" />{t("support.markSolved")}</Button>
      </div>
    </Modal>
  );
}

// ======================================================================== new ticket

function NewTicket({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const t = useT();
  const ws = useWorkspace();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ id: string; email: string; name: string; tenant_id: string; tenant_name: string; esims: number }[]>([]);
  const [customer, setCustomer] = useState<(typeof found)[number] | null>(null);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [cat, setCat] = useState("");
  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");
  const [order, setOrder] = useState("");
  const [channel, setChannel] = useState<"phone" | "email" | "agent" | "whatsapp">("phone");
  useEffect(() => {
    if (q.trim().length < 2) { setFound([]); return; }
    const h = setTimeout(() => {
      void call(api.GET("/api/v1/support/customers", { params: { query: { q } } })).then(setFound).catch(() => setFound([]));
    }, 250);
    return () => clearTimeout(h);
  }, [q]);
  const cats = useMemo(() => (ws.data?.categories ?? []).filter((c) => c.active), [ws.data]);
  const save = useMutation({
    mutationFn: () => call(api.POST("/api/v1/support/tickets", {
      body: {
        tenant_id: customer?.tenant_id ?? null, customer_id: customer?.id ?? null, email: customer?.email ?? email, name: name || null, phone: phone || null,
        subject: subject || text.slice(0, 80), description: text, category_id: cat || null, priority: null, order_number: order || null,
        service_id: null, country: null, channel, assign_to_me: true,
      },
    })),
    onSuccess: (x) => onDone(x.id),
  });
  return (
    <Modal title={t("support.newTitle")} onClose={onClose} wide>
      <div className="space-y-4">
        <div>
          <label className="mb-1 block text-sm font-medium text-slate-700">{t("support.who")}</label>
          {customer ? (
            <div className="flex items-center gap-3 rounded-xl border border-brand/30 bg-brand/5 p-3">
              <span className="flex size-9 items-center justify-center rounded-full bg-white text-xs font-semibold">{initials(customer.name || customer.email)}</span>
              <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{customer.name || customer.email}</p><p className="truncate text-xs text-slate-500">{customer.email} · {customer.tenant_name} · {t("support.esimsN", { count: customer.esims })}</p></div>
              <button type="button" className="text-xs text-slate-500 hover:underline" onClick={() => setCustomer(null)}>{t("support.change")}</button>
            </div>
          ) : (
            <>
              <input value={q} onChange={(e) => { setQ(e.target.value); setEmail(e.target.value.includes("@") ? e.target.value : email); }}
                placeholder={t("support.findCustomer")} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" autoFocus />
              {found.length > 0 && (
                <ul className="mt-1 divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {found.map((c) => (
                    <li key={c.id}><button type="button" className="block w-full px-3 py-2 text-left text-sm hover:bg-slate-50" onClick={() => setCustomer(c)}>
                      <b>{c.name || c.email}</b> <span className="text-slate-500">{c.email} · {c.tenant_name}</span></button></li>
                  ))}
                </ul>
              )}
              {!found.length && q.includes("@") && (
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("support.nameOpt")} className="rounded-xl border border-slate-300 px-3 py-2 text-sm" />
                  <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={t("support.phoneOpt")} className="rounded-xl border border-slate-300 px-3 py-2 text-sm" />
                </div>
              )}
            </>
          )}
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium text-slate-700">{t("support.about")}</label>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {cats.map((c) => (
              <button key={c.id} type="button" onClick={() => setCat(cat === c.id ? "" : c.id)}
                className={cx("rounded-xl border px-3 py-2 text-left text-sm", cat === c.id ? "border-brand bg-brand/5 ring-1 ring-brand" : "border-slate-200 hover:bg-slate-50")}>
                <b className="block text-slate-900">{c.name}</b><span className="text-xs text-slate-500">{c.description}</span>
              </button>
            ))}
          </div>
          <p className="mt-1 text-xs text-slate-500"><Wand2 className="mr-1 inline size-3 text-violet-500" />{t("support.autoCategory")}</p>
        </div>
        <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder={t("support.subjectPh")} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} placeholder={t("support.describePh")} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
        <div className="grid gap-2 sm:grid-cols-2">
          <input value={order} onChange={(e) => setOrder(e.target.value)} placeholder={t("support.orderOpt")} className="rounded-xl border border-slate-300 px-3 py-2 text-sm" />
          <select value={channel} onChange={(e) => setChannel(e.target.value as typeof channel)} className="rounded-xl border border-slate-300 px-3 py-2 text-sm" aria-label={t("support.channelLabel")}>
            {(["phone", "email", "whatsapp", "agent"] as const).map((c) => <option key={c} value={c}>{t(`support.channel.${c}`)}</option>)}
          </select>
        </div>
        {save.error && <Alert>{save.error.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button disabled={!(customer || email.includes("@")) || text.trim().length < 3} busy={save.isPending} onClick={() => save.mutate()}><Plus className="size-4" />{t("support.create")}</Button>
        </div>
      </div>
    </Modal>
  );
}
