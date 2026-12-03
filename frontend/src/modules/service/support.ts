import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, call, type Schemas } from "@/api/client";

export type TicketRow = Schemas["TicketRow"];
export type Ticket = Schemas["TicketOut"];
export type Suggestion = Schemas["SuggestionOut"];
export type SupportCategory = Schemas["CategoryOut"];
export type SupportSettings = Schemas["SupportSettingsOut"];
export type SupportReport = Schemas["SupportReport"];
export type TicketView = "mine" | "unassigned" | "open" | "waiting" | "overdue" | "resolved" | "all";

export const VIEWS: TicketView[] = ["mine", "unassigned", "open", "waiting", "overdue", "resolved", "all"];
export const KINDS = ["network", "data", "esim", "activation", "billing", "refund", "plan", "account", "other"] as const;
export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const FIX_ACTIONS = ["resend_esim", "issue_esim", "send_how_to", "resume_service"] as const;

export const tkeys = {
  all: ["support"] as const,
  list: (f: Record<string, unknown>) => ["support", "list", f] as const,
  one: (id: string) => ["support", "ticket", id] as const,
  workspace: (tenant: string) => ["support", "workspace", tenant] as const,
  settings: (tenant: string) => ["support", "settings", tenant] as const,
  reports: (tenant: string, days: number) => ["support", "reports", tenant, days] as const,
};

export const useTickets = (f: { view: TicketView; q: string; kind: string; priority: string; tenant: string }) =>
  useQuery({
    queryKey: tkeys.list(f),
    refetchInterval: 20000,
    placeholderData: (prev) => prev,
    queryFn: () =>
      call(api.GET("/api/v1/support/tickets", {
        params: { query: { view: f.view, q: f.q || undefined, kind: (f.kind || undefined) as never, priority: (f.priority || undefined) as never, tenant_id: f.tenant || undefined } },
      })),
  });

export const useTicket = (id: string) =>
  useQuery({
    queryKey: tkeys.one(id),
    enabled: !!id,
    refetchInterval: 30000,
    queryFn: () => call(api.GET("/api/v1/support/tickets/{ticket_id}", { params: { path: { ticket_id: id } } })),
  });

export const useWorkspace = (tenant = "") =>
  useQuery({ queryKey: tkeys.workspace(tenant), queryFn: () => call(api.GET("/api/v1/support/workspace", { params: { query: { tenant_id: tenant || undefined } } })) });

export const useSupportSettings = (tenant = "") =>
  useQuery({ queryKey: tkeys.settings(tenant), queryFn: () => call(api.GET("/api/v1/support/settings", { params: { query: { tenant_id: tenant || undefined } } })) });

export const useSupportReport = (tenant: string, days: number) =>
  useQuery({ queryKey: tkeys.reports(tenant, days), queryFn: () => call(api.GET("/api/v1/support/reports", { params: { query: { tenant_id: tenant || undefined, days } } })) });

export function useSupportChanged() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: tkeys.all });
}

export const priorityTone: Record<string, string> = {
  urgent: "bg-red-600 text-white",
  high: "bg-orange-100 text-orange-800",
  normal: "bg-slate-100 text-slate-700",
  low: "bg-slate-50 text-slate-500",
};
export const priorityDot: Record<string, string> = { urgent: "bg-red-500", high: "bg-orange-400", normal: "bg-sky-400", low: "bg-slate-300" };
export const statusTone: Record<string, string> = {
  new: "bg-indigo-100 text-indigo-800",
  open: "bg-amber-100 text-amber-800",
  waiting_customer: "bg-sky-100 text-sky-800",
  resolved: "bg-emerald-100 text-emerald-800",
  closed: "bg-slate-100 text-slate-600",
};
export const toneCls: Record<string, string> = {
  bad: "border-red-200 bg-red-50/60",
  warn: "border-amber-200 bg-amber-50/60",
  ok: "border-emerald-200 bg-emerald-50/50",
  info: "border-slate-200 bg-white",
};
export const toneDot: Record<string, string> = { bad: "bg-red-500", warn: "bg-amber-500", ok: "bg-emerald-500", info: "bg-slate-400" };

/** "in 2 h", "3 h ago" from minutes; negative = past. */
export function minutesUntil(iso: string | null | undefined): number | null {
  if (!iso) return null;
  return Math.round((new Date(iso).getTime() - Date.now()) / 60000);
}
export function span(mins: number): string {
  const m = Math.abs(mins);
  if (m < 60) return `${m} min`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h`;
  return `${Math.round(m / 1440)} d`;
}
export const initials = (name: string | null | undefined) =>
  (name ?? "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
