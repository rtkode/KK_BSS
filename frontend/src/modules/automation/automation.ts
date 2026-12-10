import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertOctagon, AlertTriangle, CardSim, CircleCheck, CircleDashed, CircleOff, CreditCard, Handshake, Headphones, Info, Megaphone, Plug, Receipt, Server, UserPlus, Wallet,
  type LucideIcon,
} from "lucide-react";
import { useCallback } from "react";
import { api, call, type Schemas } from "@/api/client";

export type Overview = Schemas["AutomationOverview"];
export type Agent = Schemas["AutomationAgentOut"];
export type AgentCheck = Schemas["AutomationCheckOut"];
export type Issue = Schemas["AutomationIssueOut"];
export type Run = Schemas["AutomationRunOut"];
export type Report = Schemas["AutomationReportOut"];

/** One line of the Daily SIM sales report: the account's own shop, or a partner below it. */
export type SalesLine = { id: string; name: string; own: boolean; sims: number; plans: number; takings: Record<string, number> };
type T = (key: string, vars?: Record<string, string | number | null | undefined>) => string;

export const akeys = {
  all: ["automation"] as const,
  overview: ["automation", "overview"] as const,
  issues: (f: Record<string, string>) => ["automation", "issues", f] as const,
  runs: (key: string) => ["automation", "runs", key] as const,
};

export function useOverview() {
  return useQuery({ queryKey: akeys.overview, queryFn: () => call(api.GET("/api/v1/automation")), retry: false,
    refetchInterval: (q) => (q.state.error ? false : 60_000) });
}

export function useAutomationChanged() {
  const qc = useQueryClient();
  return useCallback(() => qc.invalidateQueries({ queryKey: akeys.all }), [qc]);
}

export const AGENT_ICON: Record<string, LucideIcon> = {
  customers: UserPlus, support: Headphones, campaigns: Megaphone,
  partners: Handshake, stock: CardSim, wallets: Wallet,
  suppliers: Plug, payments: CreditCard, platform: Server, sales: Receipt,
};

export const LANES = ["customers", "partners", "operations"] as const;

/** Colours by state: the card's ring and tint, the tick, the line out of it. */
export const TONE: Record<string, { ring: string; tick: string; text: string; soft: string; stroke: string; icon: LucideIcon }> = {
  ok: { ring: "border-emerald-400/80", tick: "bg-emerald-500 text-white", text: "text-emerald-700", soft: "bg-emerald-50 text-emerald-700", stroke: "#10b981", icon: CircleCheck },
  info: { ring: "border-sky-300", tick: "bg-sky-500 text-white", text: "text-sky-700", soft: "bg-sky-50 text-sky-700", stroke: "#0ea5e9", icon: Info },
  warning: { ring: "border-amber-400", tick: "bg-amber-400 text-amber-950", text: "text-amber-700", soft: "bg-amber-50 text-amber-800", stroke: "#f59e0b", icon: AlertTriangle },
  critical: { ring: "border-red-400", tick: "bg-red-500 text-white", text: "text-red-700", soft: "bg-red-50 text-red-700", stroke: "#ef4444", icon: AlertOctagon },
  error: { ring: "border-rose-300", tick: "bg-rose-500 text-white", text: "text-rose-700", soft: "bg-rose-50 text-rose-700", stroke: "#f43f5e", icon: AlertOctagon },
  idle: { ring: "border-slate-300", tick: "bg-slate-300 text-slate-700", text: "text-slate-500", soft: "bg-slate-100 text-slate-600", stroke: "#94a3b8", icon: CircleDashed },
  off: { ring: "border-dashed border-slate-300", tick: "bg-slate-200 text-slate-500", text: "text-slate-400", soft: "bg-slate-100 text-slate-500", stroke: "#cbd5e1", icon: CircleOff },
};
export const tone = (s: string | null | undefined) => TONE[s ?? "idle"] ?? TONE.idle!;

export const GRADE_TONE: Record<string, string> = {
  A: "text-emerald-600 ring-emerald-200 bg-emerald-50",
  B: "text-lime-700 ring-lime-200 bg-lime-50",
  C: "text-amber-700 ring-amber-200 bg-amber-50",
  D: "text-orange-700 ring-orange-200 bg-orange-50",
  F: "text-red-700 ring-red-200 bg-red-50",
};

/** The agent's figures that are plain numbers (a report's lists and day are shown apart). */
export function numberStats(a: Agent): [string, number][] {
  return Object.entries(a.stats ?? {}).filter((e): e is [string, number] => typeof e[1] === "number");
}

/** The agent's figures for its card, in words ("12 new in 7 days"), skipping the empty ones. */
export function statLines(t: T, a: Agent): string[] {
  return numberStats(a)
    .map(([k, v]) => t(`automation.stats.${k}`, { v: v as number }));
}

/** An issue in the user's language, from its check and figures (the English title if unknown). */
export function issueText(t: T, i: Issue): string {
  const key = `automation.issue.${i.check_key}`;
  const out = t(key, { ...(i.data as Record<string, string | number>), account: i.account_name ?? (i.data as Record<string, string>).account ?? "" });
  return out === key ? i.title : out;
}

/** A check's limits in words: "over 24 h", "at 25% of at least 5 calls". */
export function checkHint(t: T, agent: string, c: AgentCheck): string {
  const vars: Record<string, number> = {};
  for (const l of c.limits) vars[l.key] = l.value;
  return t(`automation.checks.${agent}.${c.key}.desc`, vars);
}

/** Takings by currency in one line: "USD 1,284.50 · EUR 20.00". */
export function moneyLine(takings: Record<string, number> | undefined): string {
  const list = Object.entries(takings ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (!list.length) return "0";
  return list.map(([cur, v]) => `${cur} ${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`).join(" · ");
}
