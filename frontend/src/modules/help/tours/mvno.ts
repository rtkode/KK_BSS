import { ArrowLeftRight, CardSim, Gauge, Package, Receipt, Tags, Users } from "lucide-react";
import { BODY, pageTour } from "./kit";

const tg = (name: string) => `[data-tour="${name}"]`;

export const mvnoOverview = pageTour({
  id: "mvnoOverview", module: "mvno", icon: Gauge, pages: ["/mvno"], need: ["mvno.view"], at: { path: "/mvno" },
  steps: [
    { id: "kpis", target: tg("mvno-kpis"), optional: true },
    { id: "attention", target: tg("mvno-attention"), optional: true },
    { id: "steps", target: tg("mvno-steps"), optional: true },
  ],
});

export const mvnoPackages = pageTour({
  id: "mvnoPackages", module: "mvno", icon: Package, pages: ["/mvno/packages"], need: ["mvno.packages"], at: { path: "/mvno/packages" },
  steps: [
    { id: "views", target: tg("mvno-package-views"), optional: true },
    { id: "list", target: tg("mvno-packages"), optional: true },
    { id: "roaming", target: tg("mvno-roaming"), optional: true },
  ],
});

export const mvnoRateCards = pageTour({
  id: "mvnoRateCards", module: "mvno", icon: Receipt, pages: ["/mvno/rate-cards", "/mvno/rate-cards/:tenantId"], need: ["mvno.view"], at: { path: "/mvno/rate-cards" },
  steps: [
    { id: "list", target: tg("mvno-cards"), optional: true },
    { id: "margin", target: tg("mvno-card-margin"), optional: true },
    { id: "lines", target: tg("mvno-card-lines"), optional: true },
  ],
});

export const mvnoSims = pageTour({
  id: "mvnoSims", module: "mvno", icon: CardSim, pages: ["/mvno/sims"], need: ["mvno.view", "mvno.stock"], at: { path: "/mvno/sims" },
  steps: [
    { id: "states", target: tg("mvno-sim-states"), optional: true },
    { id: "holders", target: tg("mvno-sim-holders"), optional: true },
    { id: "list", target: tg("mvno-sim-list"), optional: true },
  ],
});

export const mvnoPlans = pageTour({
  id: "mvnoPlans", module: "mvno", icon: Tags, pages: ["/mvno/plans"], need: ["mvno.view"], at: { path: "/mvno/plans" },
  steps: [
    { id: "partners", target: tg("mvno-plan-partners"), optional: true },
    { id: "state", target: tg("mvno-plan-state"), optional: true },
    { id: "card", target: tg("mvno-plan-card"), optional: true },
    { id: "list", target: tg("mvno-plan-list"), optional: true },
    { id: "roaming", target: tg("mvno-plan-roaming"), optional: true },
  ],
});

export const mvnoSubscribers = pageTour({
  id: "mvnoSubscribers", module: "mvno", icon: Users, pages: ["/mvno/subscribers", "/mvno/subscribers/:id"], need: ["mvno.view"], at: { path: "/mvno/subscribers" },
  steps: [
    { id: "states", target: tg("mvno-sub-states"), optional: true },
    { id: "list", target: tg("mvno-sub-list"), optional: true },
    { id: "summary", target: tg("mvno-sub-summary"), optional: true },
  ],
});

export const mvnoPorts = pageTour({
  id: "mvnoPorts", module: "mvno", icon: ArrowLeftRight, pages: ["/mvno/ports"], need: ["mvno.view"], at: { path: "/mvno/ports" },
  steps: [
    { id: "steps", target: tg("mvno-port-steps"), optional: true },
    { id: "list", target: BODY },
  ],
});
