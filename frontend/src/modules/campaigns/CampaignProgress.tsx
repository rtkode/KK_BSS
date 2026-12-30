import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2, Clock, Mail, Pause, Play, RotateCw, Send, X, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router-dom";
import { api, call, type Schemas } from "@/api/client";
import { getLanguage, useT } from "@/i18n";
import { useFmt } from "@/modules/dashboard/widgets";
import { cx } from "@/ui";
import { useCampaignsChanged } from "./campaigns";

export type Running = Schemas["RunningCampaign"];
export type RunState = "sending" | "waiting" | "paused" | "done";

/** Campaigns going out now, paused part-way or finished today. Asks often only while one runs. */
export const useRunning = () =>
  useQuery({
    queryKey: ["campaigns", "running"],
    queryFn: () => call(api.GET("/api/v1/campaigns/running")),
    refetchInterval: (q) => {
      if (q.state.error) return 60_000;
      const rows = q.state.data ?? [];
      if (rows.some((c) => stateOf(c) === "sending")) return 4_000;
      return rows.some((c) => c.status === "sending") ? 15_000 : 45_000;
    },
  });

export const stateOf = (c: Running): RunState =>
  c.status === "sent" ? "done" : c.status === "paused" ? "paused" : c.waiting ? "waiting" : "sending";
export const doneOf = (c: Running) => c.sent + c.failed + c.bounced + c.skipped;
/** Whole percent, never 100 before the last one is out. */
export const percentOf = (done: number, total: number) => (done >= total ? 100 : Math.min(99, Math.floor((100 * done) / Math.max(1, total))));

const LOOK: Record<RunState, { icon: LucideIcon; color: string; text: string; pill: string }> = {
  sending: { icon: Send, color: "#4f46e5", text: "text-indigo-700", pill: "ring-indigo-300" },
  waiting: { icon: Clock, color: "#d97706", text: "text-amber-700", pill: "ring-amber-300" },
  paused: { icon: Pause, color: "#d97706", text: "text-amber-700", pill: "ring-amber-300" },
  done: { icon: CheckCircle2, color: "#059669", text: "text-emerald-700", pill: "ring-emerald-300" },
};

/** A day and time, without the day when it is today. */
export function whenText(at: string): string {
  const d = new Date(at);
  const today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString(getLanguage(), today
    ? { hour: "numeric", minute: "2-digit" }
    : { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

/** Why it stands still or how fast it goes, in one or two plain sentences. */
export function RunNote({ c }: { c: Running }) {
  const t = useT();
  const fmt = useFmt();
  const st = stateOf(c);
  if (st === "done") return <>{t("campaigns.run.doneAt", { at: c.finished_at ? whenText(c.finished_at) : "", sent: fmt.num(c.sent) })}{c.failed > 0 && ` ${t("campaigns.run.failed", { count: c.failed })}`}{c.bounced > 0 && ` ${t("campaigns.run.bounced", { count: c.bounced })}`}</>;
  if (st === "paused") return <>{c.note || t("campaigns.r.paused")}</>;
  const end = c.finish_at ? ` ${t("campaigns.run.finish", { at: whenText(c.finish_at) })}` : "";
  if (st === "waiting") {
    return (
      <>
        {t(`campaigns.run.wait.${c.waiting}`, { limit: fmt.num(c.daily_limit ?? 0), at: c.waiting_until ? whenText(c.waiting_until) : "" })}{end}
        {c.waiting_error && c.waiting !== "daily_cap" && <span className="mt-1 block break-words font-mono text-[10px] opacity-70">{c.waiting_error}</span>}
      </>
    );
  }
  return <>{c.per_minute > 0 ? t("campaigns.run.speed", { count: c.per_minute }) : t("campaigns.run.starting")}{end}</>;
}

export function RunBar({ c, className }: { c: Running; className?: string }) {
  const st = stateOf(c);
  const pct = percentOf(doneOf(c), c.total);
  return (
    <div role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={c.name}
      className={cx("overflow-hidden rounded-full bg-slate-200/70", className ?? "h-2")}>
      <div className={cx("h-full rounded-full transition-[width] duration-700", st === "sending" && "run-moving")} style={{ width: `${Math.max(pct, 1)}%`, backgroundColor: LOOK[st].color }} />
    </div>
  );
}

const SEEN = "kkbss.campaigns.seen";
const readSeen = (): string[] => { try { return JSON.parse(localStorage.getItem(SEEN) ?? "[]") as string[]; } catch { return []; } };
/** A finished or paused campaign can be put away; it shows again if it changes. */
const seenKey = (c: Running) => `${c.id}:${c.status}:${doneOf(c)}`;

/** The running campaign's progress in the header, on every page, so you can work elsewhere
 * while it goes out. Opens a panel with each campaign, why one waits, and pause / resume. */
export function CampaignProgress({ permissions }: { permissions: string[] }) {
  return permissions.includes("campaigns.view") ? <Widget canManage={permissions.includes("campaigns.manage")} /> : null;
}

function Widget({ canManage }: { canManage: boolean }) {
  const t = useT();
  const fmt = useFmt();
  const q = useRunning();
  const [seen, setSeen] = useState(readSeen);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      const n = e.target as Node;
      if (!ref.current?.contains(n) && !panel.current?.contains(n)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = ref.current?.getBoundingClientRect();
      if (!r) return;
      const vw = window.innerWidth;
      const width = Math.min(vw * 0.92, 400);
      setPos({ top: r.bottom + 8, right: Math.max(8, Math.min(vw - r.right, vw - width - 8)) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  const rows = (q.data ?? []).filter((c) => c.status === "sending" || !seen.includes(seenKey(c)));
  const first = rows[0];
  if (!first) return null;
  // The pill shows the ones going out; without any, the paused or finished one.
  const going = rows.filter((c) => c.status === "sending");
  const shown = going.length ? going : [first];
  const st: RunState = going.length ? (going.some((c) => stateOf(c) === "sending") ? "sending" : "waiting") : stateOf(first);
  const pct = percentOf(shown.reduce((n, c) => n + doneOf(c), 0), shown.reduce((n, c) => n + c.total, 0));
  const look = LOOK[st];
  const name = shown.length > 1 ? t("campaigns.run.many", { count: shown.length }) : shown[0]!.name;
  const putAway = (c: Running) => {
    const next = [...seen.slice(-49), seenKey(c)];
    setSeen(next);
    try { localStorage.setItem(SEEN, JSON.stringify(next)); } catch { /* private window */ }
  };
  return (
    <div ref={ref} className="relative shrink-0">
      <button type="button" data-tour="campaign-progress" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}
        aria-label={`${name}: ${t(`campaigns.run.state.${st}`)}, ${pct}%`} title={`${name} · ${t(`campaigns.run.state.${st}`)}`}
        className={cx("flex items-center gap-2 rounded-full bg-white/80 py-1 pl-1 pr-3 text-sm ring-1 transition hover:bg-white", look.pill, look.text)}>
        <Ring pct={pct} color={look.color} icon={look.icon} moving={st === "sending"} />
        <span className="hidden max-w-36 truncate text-slate-700 xl:inline">{name}</span>
        <span className="font-semibold tabular-nums">{pct}%</span>
      </button>
      {open && pos && createPortal(
        <div ref={panel} role="dialog" aria-label={t("campaigns.run.title")} style={{ top: pos.top, right: pos.right }}
          className="pop-in fixed z-50 max-h-[80vh] w-[min(92vw,400px)] overflow-y-auto rounded-2xl border border-slate-200/80 bg-white p-2 text-slate-900 shadow-[0_18px_48px_-12px_rgba(15,20,35,0.28)]">
          <p className="flex items-center gap-2 px-2.5 pb-1 pt-1.5 text-sm font-semibold"><Mail className="size-4 text-slate-400" />{t("campaigns.run.title")}</p>
          <ul className="divide-y divide-slate-100">
            {rows.map((c) => <Row key={c.id} c={c} canManage={canManage} onAway={c.status === "sending" ? undefined : () => putAway(c)} num={fmt.num} />)}
          </ul>
          {going.length > 0 && <p className="border-t border-slate-100 px-2.5 pb-1 pt-2.5 text-xs text-slate-500">{t("campaigns.run.keepWorking")}</p>}
        </div>,
        document.body,
      )}
    </div>
  );
}

function Row({ c, canManage, onAway, num }: { c: Running; canManage: boolean; onAway?: () => void; num: (v: number) => string }) {
  const t = useT();
  const st = stateOf(c);
  const look = LOOK[st];
  return (
    <li className="px-2.5 py-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <Link to={`/campaigns/${c.id}`} className="block truncate text-sm font-medium hover:text-brand">{c.name}</Link>
          <p className={cx("text-xs font-medium", look.text)}>{t(`campaigns.run.state.${st}`)}</p>
        </div>
        <span className="text-xl font-semibold tabular-nums">{percentOf(doneOf(c), c.total)}%</span>
        {onAway && <button type="button" onClick={onAway} aria-label={t("campaigns.run.away")} title={t("campaigns.run.away")} className="-mr-1 rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="size-4" /></button>}
      </div>
      <RunBar c={c} className="mt-2 h-2" />
      <p className="mt-1.5 text-xs tabular-nums text-slate-700">{t("campaigns.run.count", { done: num(doneOf(c)), total: num(c.total) })}</p>
      <div className="mt-0.5 text-xs text-slate-500"><RunNote c={c} /></div>
      {canManage && st !== "done" && <div className="mt-2 flex gap-2"><RunActions c={c} /></div>}
    </li>
  );
}

const SMALL = "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50 disabled:opacity-50";

/** Pause or resume, and "try now" while it waits for the mail server. */
export function RunActions({ c, only }: { c: Running; only?: "try" }) {
  const t = useT();
  const changed = useCampaignsChanged();
  const act = useMutation({
    mutationFn: (a: "pause" | "resume" | "try-now") =>
      call(api.POST(`/api/v1/campaigns/{campaign_id}/${a}` as "/api/v1/campaigns/{campaign_id}/pause", { params: { path: { campaign_id: c.id } } })),
    onSettled: changed,
  });
  return (
    <>
      {c.status === "sending" && !only && <button type="button" className={SMALL} disabled={act.isPending} onClick={() => act.mutate("pause")}><Pause className="size-3.5" />{t("campaigns.pause")}</button>}
      {c.status === "paused" && !only && <button type="button" className={SMALL} disabled={act.isPending} onClick={() => act.mutate("resume")}><Play className="size-3.5" />{t("campaigns.resume")}</button>}
      {c.status === "sending" && c.waiting && c.waiting !== "daily_cap" && <button type="button" className={SMALL} disabled={act.isPending} onClick={() => act.mutate("try-now")}><RotateCw className="size-3.5" />{t("campaigns.run.tryNow")}</button>}
      {act.error && <span className="text-xs text-red-600">{act.error.message}</span>}
    </>
  );
}

function Ring({ pct, color, icon: Icon, moving }: { pct: number; color: string; icon: LucideIcon; moving: boolean }) {
  const r = 11;
  const len = 2 * Math.PI * r;
  return (
    <span className="relative flex size-7 items-center justify-center">
      <svg viewBox="0 0 28 28" className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx="14" cy="14" r={r} fill="none" stroke={color} strokeOpacity="0.18" strokeWidth="3" />
        <circle cx="14" cy="14" r={r} fill="none" stroke={color} strokeWidth="3" strokeLinecap="round"
          strokeDasharray={`${(len * Math.max(pct, 2)) / 100} ${len}`} className="transition-[stroke-dasharray] duration-700" />
      </svg>
      <Icon className={cx("size-3", moving && "run-icon")} strokeWidth={2.4} />
    </span>
  );
}
