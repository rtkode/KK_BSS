import { BarChart3, Bell, Bot, BookOpen, Code, LifeBuoy, MessageSquare, SlidersHorizontal, Ticket, Workflow, Zap } from "lucide-react";
import type { Tour } from "../types";
import { ACTIONS, BODY, HEADER, card, pageTour } from "./kit";

const at = (name: string) => `[data-tour="${name}"]`;

export const serviceOverview = pageTour({
  id: "serviceOverview", module: "service", icon: LifeBuoy, pages: ["/service"], need: ["service.view"],
  at: { path: "/service" },
  steps: [
    { id: "kpis", target: at("service-kpis"), optional: true },
    { id: "body", target: BODY, optional: true },
  ],
});

export const serviceInbox = pageTour({
  id: "serviceInbox", module: "service", icon: MessageSquare, pages: ["/service/inbox"], need: ["service.view"],
  at: { path: "/service/inbox" },
  steps: [
    { id: "filters", target: at("inbox-filters") },
    { id: "list", target: at("inbox-list") },
    { id: "chat", target: at("inbox-chat"), optional: true },
    { id: "actions", target: at("inbox-actions"), optional: true },
    { id: "composer", target: at("inbox-composer"), optional: true },
    { id: "side", target: at("inbox-side"), optional: true },
  ],
});

export const serviceBots = pageTour({
  id: "serviceBots", module: "service", icon: Bot, pages: ["/service/bots"], need: ["service.view"],
  at: { path: "/service/bots" },
  steps: [
    { id: "new", target: [at("bots-new"), ACTIONS], optional: true },
    { id: "grid", target: [at("bots-grid"), ...BODY], optional: true },
  ],
});

export const serviceBotEditor = pageTour({
  id: "serviceBotEditor", module: "service", icon: Bot, pages: ["/service/bots/:botId"], need: ["service.view"], contextOnly: true,
  at: null,
  steps: [
    { id: "tabs", target: at("bot-tabs") },
    { id: "preview", target: at("bot-preview") },
    { id: "save", target: at("bot-save"), optional: true },
  ],
});

export const serviceKnowledge = pageTour({
  id: "serviceKnowledge", module: "service", icon: BookOpen, pages: ["/service/knowledge"], need: ["service.view"],
  at: { path: "/service/knowledge" },
  steps: [
    { id: "new", target: [at("kb-new"), ACTIONS], optional: true },
    { id: "library", target: at("kb-library"), optional: true },
    { id: "catalogue", target: at("kb-catalogue"), optional: true },
    { id: "try", target: at("kb-try") },
    { id: "list", target: at("kb-list") },
  ],
});

export const serviceAnswers = pageTour({
  id: "serviceAnswers", module: "service", icon: Zap, pages: ["/service/answers"], need: ["service.view"],
  at: { path: "/service/answers" },
  steps: [
    { id: "new", target: at("answers-new"), optional: true },
    { id: "list", target: at("answers-list") },
  ],
});

export const serviceAlerts = pageTour({
  id: "serviceAlerts", module: "service", icon: Bell, pages: ["/service/alerts"], need: ["service.view"],
  at: { path: "/service/alerts" },
  steps: [
    { id: "kpis", target: at("alerts-kpis") },
    { id: "list", target: at("alerts-list") },
    { id: "run", target: at("alerts-run"), optional: true },
  ],
});

export const serviceSettings = pageTour({
  id: "serviceSettings", module: "service", icon: Code, pages: ["/service/settings"], need: ["service.view"],
  at: { path: "/service/settings" },
  steps: [
    { id: "scripts", target: at("settings-scripts") },
    { id: "ai", target: at("settings-ai") },
  ],
});

/* ── Chatbot automation flows ── */

export const serviceFlows = pageTour({
  id: "serviceFlows", module: "service", icon: Workflow, pages: ["/service/flows"], need: ["service.view"],
  at: { path: "/service/flows" },
  steps: [
    { id: "new", target: at("flows-new"), optional: true },
    { id: "grid", target: [at("flows-grid"), ...BODY], optional: true },
  ],
});

/** The flow editor has its own header (no page title), so its guide starts on that header. */
export const serviceFlowEditor: Tour = {
  id: "serviceFlowEditor", module: "service", icon: Workflow, kind: "page", pages: ["/service/flows/:flowId"], need: ["service.view"], contextOnly: true,
  steps: [
    { id: "intro", target: at("flow-header") },
    { id: "palette", target: at("flow-palette"), optional: true },
    { id: "canvas", target: at("flow-canvas") },
    { id: "tools", target: at("flow-tools"), optional: true },
    { id: "side", target: at("flow-side") },
    { id: "save", target: at("flow-save"), optional: true },
  ],
};

/* ── Tickets (complaints) ── */

const ticketsTour = pageTour({
  id: "tickets", module: "service", icon: Ticket, pages: ["/service/tickets"], need: ["tickets.view"],
  at: { path: "/service/tickets" },
  steps: [
    { id: "new", target: at("ticket-new"), optional: true },
    { id: "views", target: at("ticket-views"), optional: true },
    { id: "list", target: [at("ticket-list"), ...BODY] },
    { id: "suggestions", target: at("ticket-suggestions"), optional: true },
    { id: "buttons", target: at("ticket-buttons"), optional: true },
    { id: "reply", target: at("ticket-reply"), optional: true },
    { id: "panel", target: at("ticket-panel"), optional: true },
  ],
});

/** With a ticket open the page title folds away, so the introduction falls back to the queue. */
export const tickets: Tour = {
  ...ticketsTour,
  steps: ticketsTour.steps.map((s) => (s.id === "intro" ? { ...s, target: [HEADER, at("ticket-list")] } : s)),
};

export const supportReports = pageTour({
  id: "supportReports", module: "service", icon: BarChart3, pages: ["/service/tickets/reports"], need: ["tickets.manage"],
  at: { path: "/service/tickets/reports" },
  steps: [
    { id: "period", target: ACTIONS, optional: true },
    { id: "kpis", target: at("support-kpis"), optional: true },
    { id: "perDay", target: card("support.reports.perDay"), optional: true },
    { id: "fixes", target: card("support.reports.fixes"), optional: true },
    { id: "low", target: card("support.reports.low"), optional: true },
  ],
});

export const supportSettings = pageTour({
  id: "supportSettings", module: "service", icon: SlidersHorizontal, pages: ["/service/tickets/settings"], need: ["tickets.manage"],
  at: { path: "/service/tickets/settings" },
  steps: [
    { id: "account", target: ACTIONS, optional: true },
    { id: "rules", target: card("support.settings.rules"), optional: true },
    { id: "categories", target: card("support.settings.categories"), optional: true },
    { id: "form", target: card("support.settings.formTitle"), optional: true },
    { id: "below", target: card("support.settings.below"), optional: true },
  ],
});
