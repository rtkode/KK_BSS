import { Brush, Mail, Send, Users } from "lucide-react";
import { ACTIONS, BODY, pageTour } from "./kit";

const at = (name: string) => `[data-tour="${name}"]`;

export const campaigns = pageTour({
  id: "campaigns", module: "marketing", icon: Send, pages: ["/campaigns"], need: ["campaigns.view"],
  at: { path: "/campaigns" },
  steps: [
    { id: "new", target: [at("campaigns-new"), ACTIONS], optional: true },
    { id: "kpis", target: at("campaigns-kpis"), optional: true },
    { id: "list", target: [at("campaigns-list"), ...BODY] },
    { id: "progress", target: at("campaign-progress"), optional: true },
  ],
});

export const campaignEditor = pageTour({
  id: "campaignEditor", module: "marketing", icon: Send, pages: ["/campaigns/new", "/campaigns/:campaignId"], need: ["campaigns.manage"], contextOnly: true,
  at: null,
  steps: [
    { id: "steps", target: at("campaign-steps") },
    { id: "form", target: "main fieldset" },
  ],
});

export const contacts = pageTour({
  id: "contacts", module: "marketing", icon: Users, pages: ["/campaigns/contacts"], need: ["campaigns.view"],
  at: { path: "/campaigns/contacts" },
  steps: [
    { id: "kpis", target: at("contacts-kpis") },
    { id: "add", target: [at("contacts-add"), ACTIONS], optional: true },
    { id: "import", target: at("contacts-import"), optional: true },
    { id: "filters", target: at("contacts-filters"), optional: true },
  ],
});

export const templates = pageTour({
  id: "templates", module: "marketing", icon: Brush, pages: ["/campaigns/templates"], need: ["campaigns.view"],
  at: { path: "/campaigns/templates" },
  steps: [
    { id: "new", target: [at("templates-new"), ACTIONS], optional: true },
    { id: "filters", target: at("templates-filters") },
    { id: "grid", target: [at("templates-grid"), ...BODY], optional: true },
  ],
});

export const designer = pageTour({
  id: "designer", module: "marketing", icon: Brush, pages: ["/campaigns/templates/:templateId"], need: ["campaigns.view"], contextOnly: true,
  at: null,
  steps: [
    { id: "palette", target: at("designer-palette") },
    { id: "canvas", target: at("designer-canvas") },
    { id: "inspector", target: at("designer-inspector") },
    { id: "subject", target: at("designer-subject") },
    { id: "device", target: at("designer-device") },
    { id: "submit", target: [at("designer-submit"), at("designer-bar")], optional: true },
  ],
});

export const marketingMail = pageTour({
  id: "marketingMail", module: "marketing", icon: Mail, pages: ["/campaigns/mail-settings"], need: ["campaigns.view"],
  at: { path: "/campaigns/mail-settings" },
  steps: [
    { id: "inUse", target: at("mm-in-use") },
    { id: "logos", target: at("mm-logos"), optional: true },
    { id: "details", target: at("mm-details"), optional: true },
    { id: "tabs", target: at("mm-tabs") },
    { id: "limit", target: at("mm-limit"), optional: true },
    { id: "bounces", target: at("mm-bounces"), optional: true },
    { id: "test", target: at("mm-test"), optional: true },
  ],
});
