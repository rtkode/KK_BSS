import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, call, type Schemas } from "@/api/client";

export type ServiceAccount = Schemas["ServiceAccount"];
export type Overview = Schemas["ServiceOverview"];
export type BotRow = Schemas["BotRow"];
export type Bot = Schemas["BotOut"];
export type Article = Schemas["ArticleOut"];
export type Answer = Schemas["AnswerOut"];
export type ConversationRow = Schemas["ConversationRow"];
export type Conversation = Schemas["ConversationOut"];
export type Message = Schemas["MessageOut"];
export type AlertRow = Schemas["ServiceAlertOut"];
export type AiSettings = Schemas["AiOut"];

/** Settings the widget reads; kept loose because they are JSON on the server. */
export type Appearance = {
  primary_color: string; text_on_primary: string; background: string; bot_bubble: string;
  theme: "light" | "dark" | "auto"; position: "right" | "left"; offset_x: number; offset_y: number;
  launcher_icon: "chat" | "bot" | "help" | "sparkle" | "headset"; launcher_style: "circle" | "pill"; launcher_label: string;
  header_style: "gradient" | "solid" | "minimal"; bubble_style: "rounded" | "square"; font: "system" | "inherit";
  radius: number; width: number; height: number; avatar_file: string | null; show_logo: boolean; show_branding: boolean;
  sound: boolean; open_on_load: boolean; proactive_delay: number; mobile_fullscreen: boolean;
};
export type Behaviour = {
  ai_enabled: boolean; model: string; effort: "low" | "medium" | "high"; persona: string; instructions: string;
  use_answers: boolean; use_flows: boolean; use_knowledge: boolean; use_catalogue: boolean; use_customer_data: boolean;
  handoff_enabled: boolean; handoff_words: string[];
  office_hours: { enabled: boolean; timezone: string; days: number[]; start: string; end: string };
  prechat: "off" | "optional" | "required"; verify_customers: boolean; solve_esim_issues?: boolean; max_words: number; show_sources: boolean;
  show_plan_cards: boolean; csat: boolean; store_url: string; auto_close_minutes: number;
};
export type Rules = {
  negative_sentiment: boolean; sentiment_threshold: number; keywords_on: boolean; keywords: string[];
  human_requested: boolean; waiting_minutes: number; unanswered_threshold: number; low_rating: number;
  volume_spike: boolean; service_failures: boolean; knowledge_gaps: boolean; ai_summaries: boolean;
};
export type Texts = { title: string; subtitle: string; greeting: string; proactive: string; placeholder: string; fallback: string; handoff: string; offline: string; starters: string[] };

export const LANGS = ["en", "es"] as const;
export const PERSONAS = ["friendly", "professional", "concise", "playful"] as const;
export const LAUNCHER_ICONS = ["chat", "bot", "help", "sparkle", "headset"] as const;
export const ALERT_KINDS = ["negative_sentiment", "keyword", "human_requested", "waiting_too_long", "unanswered", "low_rating", "volume_spike", "service_failed", "knowledge_gap", "ai_error", "whatsapp", "ticket"] as const;
export const SOURCES = ["answer", "knowledge", "catalogue", "account", "ai", "smalltalk", "handoff", "fallback"] as const;

export const skeys = {
  all: ["service"] as const,
  accounts: ["service", "accounts"] as const,
  overview: (tenant: string) => ["service", "overview", tenant] as const,
  bots: (tenant: string) => ["service", "bots", tenant] as const,
  bot: (id: string) => ["service", "bot", id] as const,
  knowledge: (tenant: string, bot: string, q: string) => ["service", "knowledge", tenant, bot, q] as const,
  answers: (tenant: string, bot: string) => ["service", "answers", tenant, bot] as const,
  conversations: (f: Record<string, unknown>) => ["service", "conversations", f] as const,
  conversation: (id: string) => ["service", "conversation", id] as const,
  alerts: (f: Record<string, string>) => ["service", "alerts", f] as const,
  pulse: ["service", "pulse"] as const,
  ai: (tenant: string) => ["service", "ai", tenant] as const,
};

const tp = (tenant: string) => (tenant ? { tenant_id: tenant } : {});

export const useServiceAccounts = () =>
  useQuery({ queryKey: skeys.accounts, queryFn: () => call(api.GET("/api/v1/service/accounts")) });

export const useServiceOverview = (tenant: string) =>
  useQuery({ queryKey: skeys.overview(tenant), queryFn: () => call(api.GET("/api/v1/service/overview", { params: { query: tp(tenant) } })) });

export const useBots = (tenant = "") =>
  useQuery({ queryKey: skeys.bots(tenant), queryFn: () => call(api.GET("/api/v1/service/bots", { params: { query: tp(tenant) } })) });

export const useBot = (id: string) =>
  useQuery({ queryKey: skeys.bot(id), enabled: !!id, queryFn: () => call(api.GET("/api/v1/service/bots/{bot_id}", { params: { path: { bot_id: id } } })) });

export const useKnowledge = (tenant: string, bot: string, q: string) =>
  useQuery({
    queryKey: skeys.knowledge(tenant, bot, q),
    queryFn: () => call(api.GET("/api/v1/service/knowledge", { params: { query: { ...tp(tenant), bot_id: bot || undefined, q: q || undefined } } })),
  });

export const useAnswers = (tenant: string, bot: string) =>
  useQuery({
    queryKey: skeys.answers(tenant, bot),
    queryFn: () => call(api.GET("/api/v1/service/answers", { params: { query: { ...tp(tenant), bot_id: bot || undefined } } })),
  });

export const useConversations = (f: { tenant: string; bot: string; status: string; q: string; tests: boolean }) =>
  useQuery({
    queryKey: skeys.conversations(f), refetchInterval: 5000,
    queryFn: () => call(api.GET("/api/v1/service/conversations", {
      params: { query: { ...tp(f.tenant), bot_id: f.bot || undefined, status: f.status || undefined, q: f.q || undefined, tests: f.tests, size: 60 } },
    })),
  });

export const useConversation = (id: string) =>
  useQuery({
    queryKey: skeys.conversation(id), enabled: !!id, refetchInterval: 3000,
    queryFn: () => call(api.GET("/api/v1/service/conversations/{conv_id}", { params: { path: { conv_id: id } } })),
  });

export const useAlerts = (f: { tenant: string; status: string; kind: string; severity: string }) =>
  useQuery({
    queryKey: skeys.alerts(f), refetchInterval: 20_000,
    queryFn: () => call(api.GET("/api/v1/service/alerts", {
      params: { query: { ...tp(f.tenant), status: f.status || undefined, kind: f.kind || undefined, severity: f.severity || undefined } },
    })),
  });

export const usePulse = (enabled = true) =>
  useQuery({ queryKey: skeys.pulse, enabled, refetchInterval: 15_000, queryFn: () => call(api.GET("/api/v1/service/pulse")) });

export const useAi = (tenant: string) =>
  useQuery({ queryKey: skeys.ai(tenant), queryFn: () => call(api.GET("/api/v1/service/ai", { params: { query: tp(tenant) } })) });

export function useServiceChanged() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: skeys.all });
}

export const pct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v * 100)}%`);

export const severityTone = (s: string) => (s === "critical" ? "red" : s === "warning" ? "amber" : "blue") as "red" | "amber" | "blue";

export const statusTone = (s: string) =>
  ({ bot: "blue", waiting: "amber", agent: "green", closed: "slate", live: "green", draft: "slate", paused: "amber" } as const)[s] ?? "slate";

/** Since when, in the reader's words ("3 min", "2 h", "5 d"). */
export function ago(iso: string | null | undefined): string {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86400)} d`;
}

/** What the widget reads from GET /store-api/v1/chat/{key}, built from a bot being edited so
 * the preview follows every change before it is saved. */
export function widgetConfig(bot: Bot, draft: { appearance: Appearance; behaviour: Behaviour; texts: Record<string, Texts>; languages: string[]; default_language: string; name: string }) {
  const a = draft.appearance;
  return {
    key: bot.public_key, name: draft.name, status: bot.status, brand: bot.brand_name,
    languages: draft.languages, default_language: draft.default_language, texts: draft.texts,
    appearance: { ...a, avatar_url: bot.avatar_url, logo_url: a.show_logo ? bot.logo_url : null },
    features: {
      handoff: draft.behaviour.handoff_enabled, online: draft.behaviour.handoff_enabled && bot.live_chat_allowed,
      prechat: draft.behaviour.prechat, csat: draft.behaviour.csat,
      verify: draft.behaviour.verify_customers && draft.behaviour.use_customer_data, sources: draft.behaviour.show_sources,
    },
  };
}

type KKWidget = { update: (cfg: unknown) => void; destroy: () => void };
type KKChatApi = { preview: (el: HTMLElement, o: { key: string; preview: string; config: unknown; open?: boolean }) => KKWidget };

let loading: Promise<KKChatApi> | null = null;
/** Loads the real chat widget script once (the same file customers' pages load). */
export function loadWidget(src: string): Promise<KKChatApi> {
  const w = window as unknown as { KKChat?: KKChatApi };
  if (w.KKChat) return Promise.resolve(w.KKChat);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      // Same origin as the admin in development (Vite proxies /store-api) and production.
      s.src = new URL(src).pathname + "?v=" + Date.now();
      s.async = true;
      s.onload = () => (w.KKChat ? resolve(w.KKChat) : reject(new Error("widget")));
      s.onerror = () => { loading = null; reject(new Error("widget")); };
      document.head.appendChild(s);
    });
  }
  return loading;
}
