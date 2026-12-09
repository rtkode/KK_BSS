import { Settings2, Siren, Workflow } from "lucide-react";
import { ACTIONS, BODY, pageTour } from "./kit";

const at = (name: string) => `[data-tour="${name}"]`;

/* ── Automation: monitoring agents, the issues they raise, their settings ── */

export const automationAgents = pageTour({
  id: "automationAgents", module: "automation", icon: Workflow, pages: ["/automation"], need: ["automation.view"],
  at: { path: "/automation" },
  steps: [
    { id: "power", target: at("automation-power"), optional: true },
    { id: "run", target: at("automation-run"), optional: true },
    { id: "summary", target: at("automation-summary"), optional: true },
    { id: "board", target: [at("automation-board"), ...BODY] },
    { id: "issues", target: [at("automation-issues"), ACTIONS], optional: true },
  ],
});

export const automationIssues = pageTour({
  id: "automationIssues", module: "automation", icon: Siren, pages: ["/automation/issues"], need: ["automation.view"],
  at: { path: "/automation/issues" },
  steps: [
    { id: "accounts", target: at("issues-accounts"), optional: true },
    { id: "filters", target: at("issues-filters") },
    { id: "list", target: [at("issues-list"), ...BODY] },
  ],
});

export const automationSettings = pageTour({
  id: "automationSettings", module: "automation", icon: Settings2, pages: ["/automation/settings"], need: ["automation.view"],
  at: { path: "/automation/settings" },
  steps: [
    { id: "power", target: at("automation-power"), optional: true },
    { id: "email", target: at("automation-email"), optional: true },
    { id: "agents", target: [at("automation-agents"), ...BODY] },
  ],
});
