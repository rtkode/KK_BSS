import { Bell, Bot, BookOpen, Code, LifeBuoy, MessageSquare, Zap } from "lucide-react";
import { ACTIONS, BODY, pageTour } from "./kit";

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
