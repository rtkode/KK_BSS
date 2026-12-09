import { useQuery } from "@tanstack/react-query";
import {
  CircleStop, ClipboardList, ExternalLink, Flag, GitBranch, Headphones, MessageSquare, MessagesSquare, Play, ShoppingBag, Star, Tag, Ticket, UserRound, Workflow,
  type LucideIcon,
} from "lucide-react";
import { api, call, type Schemas } from "@/api/client";

export type FlowRow = Schemas["FlowRow"];
export type Flow = Schemas["FlowOut"];
export type FlowNode = Schemas["FlowNode"];
export type FlowOption = Schemas["FlowOption"];
export type NodeType = FlowNode["type"];
export type ActionKind = NonNullable<FlowNode["action"]>;
export type InputKind = NonNullable<FlowNode["input"]>;
export type CheckKind = NonNullable<FlowNode["check"]>;

export const ACTIONS: ActionKind[] = ["handoff", "ticket", "link", "plans", "account", "tag", "rate", "flow"];
/** Actions after which the flow carries on; the others end it. */
export const PASS_THROUGH: ActionKind[] = ["link", "tag", "plans"];
export const INPUTS: InputKind[] = ["name", "email", "phone", "number", "country", "text"];
export const CHECKS: CheckKind[] = ["has_email", "verified", "agents_online", "answer"];
export const TEMPLATES = ["menu", "lead", "yes_no", "blank"] as const;
export const NODE_W = 248;

export const fkeys = {
  list: (tenant: string, bot: string) => ["service", "flows", tenant, bot] as const,
  one: (id: string) => ["service", "flow", id] as const,
};

export const useFlows = (tenant: string, bot: string) =>
  useQuery({
    queryKey: fkeys.list(tenant, bot),
    queryFn: () => call(api.GET("/api/v1/service/flows", { params: { query: { ...(tenant ? { tenant_id: tenant } : {}), bot_id: bot || undefined } } })),
  });

export const useFlow = (id: string) =>
  useQuery({ queryKey: fkeys.one(id), enabled: !!id, queryFn: () => call(api.GET("/api/v1/service/flows/{flow_id}", { params: { path: { flow_id: id } } })) });

/** How each kind of step looks: icon, tint and the colour of the lines out of it. */
export const LOOK: Record<string, { icon: LucideIcon; tile: string; ring: string; stroke: string }> = {
  start: { icon: Play, tile: "bg-emerald-50 text-emerald-700", ring: "border-emerald-300", stroke: "#10b981" },
  message: { icon: MessageSquare, tile: "bg-sky-50 text-sky-700", ring: "border-sky-200", stroke: "#0ea5e9" },
  question: { icon: MessagesSquare, tile: "bg-violet-50 text-violet-700", ring: "border-violet-300", stroke: "#8b5cf6" },
  ask: { icon: ClipboardList, tile: "bg-cyan-50 text-cyan-700", ring: "border-cyan-300", stroke: "#06b6d4" },
  condition: { icon: GitBranch, tile: "bg-orange-50 text-orange-700", ring: "border-orange-300", stroke: "#f97316" },
  end: { icon: Flag, tile: "bg-slate-100 text-slate-600", ring: "border-slate-300", stroke: "#94a3b8" },
  "action:handoff": { icon: Headphones, tile: "bg-rose-50 text-rose-600", ring: "border-rose-200", stroke: "#f43f5e" },
  "action:ticket": { icon: Ticket, tile: "bg-amber-50 text-amber-700", ring: "border-amber-200", stroke: "#f59e0b" },
  "action:link": { icon: ExternalLink, tile: "bg-teal-50 text-teal-700", ring: "border-teal-200", stroke: "#14b8a6" },
  "action:account": { icon: UserRound, tile: "bg-indigo-50 text-indigo-700", ring: "border-indigo-200", stroke: "#6366f1" },
  "action:tag": { icon: Tag, tile: "bg-lime-50 text-lime-700", ring: "border-lime-200", stroke: "#84cc16" },
  "action:rate": { icon: Star, tile: "bg-yellow-50 text-yellow-700", ring: "border-yellow-200", stroke: "#eab308" },
  "action:plans": { icon: ShoppingBag, tile: "bg-emerald-50 text-emerald-700", ring: "border-emerald-200", stroke: "#10b981" },
  "action:flow": { icon: Workflow, tile: "bg-fuchsia-50 text-fuchsia-700", ring: "border-fuchsia-200", stroke: "#d946ef" },
  "action:": { icon: CircleStop, tile: "bg-slate-100 text-slate-500", ring: "border-slate-200", stroke: "#94a3b8" },
};
export const look = (n: Pick<FlowNode, "type" | "action">) => LOOK[n.type === "action" ? `action:${n.action ?? ""}` : n.type] ?? LOOK.message!;

/** Yes/no answers get green and red lines. */
const YES = /^(yes|y|si|sí|yeah|yep|sure|ok|okay|correct|claro|vale)\b/i;
const NO = /^(no|nope|nah|not|nunca)\b/i;
export const optionColor = (label: string, fallback: string) => (YES.test(label.trim()) ? "#10b981" : NO.test(label.trim()) ? "#f43f5e" : fallback);

export const newId = (prefix: string, taken: Set<string>) => {
  for (;;) {
    const id = `${prefix}${Math.random().toString(36).slice(2, 7)}`;
    if (!taken.has(id)) return id;
  }
};

/** Whether a step leads on by itself (one line out), rather than by its answers or not at all. */
export const hasNext = (n: Pick<FlowNode, "type" | "action">) =>
  n.type === "start" || n.type === "message" || n.type === "ask" || (n.type === "action" && !!n.action && PASS_THROUGH.includes(n.action));

/** Steps that branch by their answers (a question's options, a check's Yes and No). */
export const branches = (n: Pick<FlowNode, "type">) => n.type === "question" || n.type === "condition";

/** The ways out of a step: its answers, or its one "next" line. */
export type Out = { port: string; next: string | null; index: number };
export const outputs = (n: FlowNode): Out[] =>
  branches(n) ? (n.options ?? []).map((o, index) => ({ port: o.id, next: o.next ?? null, index }))
    : hasNext(n) ? [{ port: "next", next: n.next ?? null, index: 0 }] : [];

/** Where to hang a new step on a step it was dropped on: its first open way out, else after its line. */
export const dropPort = (n: FlowNode): Out | null => outputs(n).find((o) => !o.next) ?? (hasNext(n) ? outputs(n)[0]! : null);

/** Put a new child to the right of its parent, beside the answer it hangs on, away from other steps. */
export function childSpot(parent: FlowNode, index: number, nodes: FlowNode[]): { x: number; y: number } {
  const x = parent.x + NODE_W + 110;
  let y = parent.y + index * 150 - (branches(parent) ? 40 : 0);
  const clash = (yy: number) => nodes.some((m) => Math.abs(m.x - x) < NODE_W + 20 && Math.abs(m.y - yy) < 130);
  for (let i = 0; i < 40 && clash(y); i++) y += 40;
  return { x, y: Math.max(0, y) };
}

/** Every line of the chart: from a step (or one of its answers) to the step it leads to. */
export type Link = { from: string; port: string; to: string; color: string };
export function links(nodes: FlowNode[]): Link[] {
  const ids = new Set(nodes.map((n) => n.id));
  const out: Link[] = [];
  for (const n of nodes) {
    const c = look(n).stroke;
    if (branches(n)) {
      for (const o of n.options ?? []) if (o.next && ids.has(o.next)) out.push({ from: n.id, port: o.id, to: o.next, color: optionColor(o.label, c) });
    } else if (n.next && ids.has(n.next) && hasNext(n)) out.push({ from: n.id, port: "next", to: n.next, color: c });
  }
  return out;
}

/** Lay the chart out in columns by how many steps from the start, keeping the order of answers. */
export function tidy(nodes: FlowNode[]): FlowNode[] {
  const by = new Map(nodes.map((n) => [n.id, n]));
  const start = nodes.find((n) => n.type === "start");
  const col = new Map<string, number>();
  const order: string[] = [];
  const queue: [string, number][] = start ? [[start.id, 0]] : [];
  while (queue.length) {
    const [id, c] = queue.shift()!;
    if (col.has(id)) continue;
    col.set(id, c);
    order.push(id);
    const n = by.get(id)!;
    const outs = branches(n) ? (n.options ?? []).map((o) => o.next) : [n.next];
    for (const nx of outs) if (nx && by.has(nx) && !col.has(nx)) queue.push([nx, c + 1]);
  }
  const maxCol = Math.max(0, ...col.values());
  for (const n of nodes) if (!col.has(n.id)) { col.set(n.id, maxCol + 1); order.push(n.id); }
  const rows = new Map<number, number>();
  const placed = new Map<string, { x: number; y: number }>();
  for (const id of order) {
    const c = col.get(id)!;
    const r = rows.get(c) ?? 0;
    const n = by.get(id)!;
    const h = branches(n) ? 120 + 34 * (n.options?.length ?? 0) : 120;
    placed.set(id, { x: 40 + c * (NODE_W + 90), y: 40 + r });
    rows.set(c, r + h + 40);
  }
  return nodes.map((n) => ({ ...n, ...placed.get(n.id)! }));
}

/** The test chat in the editor: walks the chart like the bot does, without saving anything. */
export type SimLine = { who: "bot" | "you"; text: string; links?: { label: string; url: string }[]; note?: string };
export type Sim = {
  lines: SimLine[]; at: string | null; options: FlowOption[]; visited: string[]; path: string[];
  /** Answers collected so far, by name. */
  data?: Record<string, string>;
  /** Waiting for a typed answer to a collect-info step. */
  asking?: boolean;
};

/** Earlier answers put into a text: "Thanks {name}!". */
export const fill = (text: string, data: Record<string, string> | undefined) =>
  text.replace(/\{([a-z][a-z0-9_]{0,23})\}/g, (m, k: string) => data?.[k] ?? m);

export function simulate(nodes: FlowNode[], from: string | null, prev: Sim, noteFor: (n: FlowNode, data: Record<string, string>) => string): Sim {
  const by = new Map(nodes.map((n) => [n.id, n]));
  const lines = [...prev.lines];
  const visited = [...prev.visited];
  const path = [...prev.path];
  const data = { ...(prev.data ?? {}) };
  let cur = from;
  let steps = 0;
  const say: SimLine = { who: "bot", text: "", links: [] };
  const push = (text: string) => { say.text = say.text ? `${say.text}\n\n${text}` : text; };
  while (cur && steps++ < 30) {
    const n = by.get(cur);
    if (!n) break;
    visited.push(n.id);
    if (n.type === "question" || n.type === "ask") {
      push(fill(n.text, data));
      lines.push(say);
      return { lines, at: n.id, options: n.type === "question" ? n.options ?? [] : [], visited, path, data, asking: n.type === "ask" };
    }
    if (n.type === "condition") {
      // The test can't know the answer to a check: the tester picks Yes or No.
      say.note = noteFor(n, data);
      lines.push(say);
      return { lines, at: n.id, options: n.options ?? [], visited, path, data };
    }
    if (n.text) push(fill(n.text, data));
    if (n.type === "action") {
      if (n.action === "link" && n.url) say.links!.push({ label: n.label || n.url, url: n.url });
      else say.note = noteFor(n, data);
    }
    if (n.type === "end" || !hasNext(n)) break;
    if (n.next) path.push(`${n.id}>next`);
    cur = n.next ?? null;
  }
  if (say.text || say.note || say.links?.length) lines.push(say);
  return { lines, at: null, options: [], visited, path, data };
}
