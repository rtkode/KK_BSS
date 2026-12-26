import type { LucideIcon } from "lucide-react";
import type { KpiHue } from "@/modules/dashboard/widgets";

/**
 * "How the system works": animated workflows. A step is a small picture made of nodes and the
 * links between them; the player works out where they stand and in which order they appear, so
 * a new step is only data (supplier.ts, partner.ts) plus its words under flows.* in every
 * locale file.
 */
export type FlowNode = {
  id: string;
  icon: LucideIcon;
  hue: KpiHue;
  /** Its name: flows.n.<label>. Left out: the id. */
  label?: string;
  /** A figure under the name, shown as written ("$8.00"). */
  value?: string;
  /** The same, in words: flows.n.<words>. */
  words?: string;
  /** Lines ticked off one by one: flows.n.<item>. */
  items?: string[];
  /** Countries, as flags. */
  flags?: string[];
  /** A green tick once its part is done. */
  tick?: boolean;
  /** A switch that turns on. */
  toggle?: boolean;
  /** A bar that fills to this percentage. */
  meter?: number;
};

export type FlowLink = {
  from: string;
  to: string;
  /** What passes: flows.n.<label>. */
  label?: string;
  carry?: LucideIcon;
  /** An answer going back: drawn under the way out, after everything else. */
  back?: boolean;
};

export type FlowStep = {
  /** Words: flows.<flow>.steps.<id>.title / .body, and .note when `note` is set. */
  id: string;
  icon: LucideIcon;
  nodes: FlowNode[];
  links: FlowLink[];
  note?: boolean;
  /** The screen where this is done, offered only to people who may open it. */
  open?: { to: string; any: string[]; platform?: boolean };
};

export type FlowLane = { key: string; icon: LucideIcon; hue: KpiHue; steps: FlowStep[] };

export type Flow = {
  key: string;
  icon: LucideIcon;
  hue: KpiHue;
  steps: FlowStep[];
  /** After the shared steps the way splits: the viewer picks one. */
  lanes?: FlowLane[];
};
