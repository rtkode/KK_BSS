import { api, call } from "@/api/client";
import type { Place, Target, Tour, TourStep } from "../types";

/* Small helpers that keep guide definitions short. */

/** A button, link or tab by its text. */
export const btn = (key: string, sel?: string): Target => ({ text: key, ...(sel ? { sel } : {}) });
/** A card (ui Card) by its title. */
export const card = (key: string): Target => ({ text: key, sel: "section > header h2", closest: "section", exact: true });
/** A form section (wizard fieldset) by its heading. */
export const group = (key: string): Target => ({ text: key, sel: "fieldset h3", closest: "fieldset", exact: true });
/** A form field by its label. */
export const field = (key: string): Target => ({ text: key, sel: "label", closest: ".block" });
/** A search box or input by its placeholder. */
export const input = (key: string): Target => ({ text: key, attr: "placeholder", sel: "input, textarea" });
/** An area of the partner page: its widget on the hub, or its tab once inside an area. */
export const partnerTab = (tab: string): Target => ({ text: `partners.tabs.${tab}`, sel: "nav button, [data-hub-label]", closest: "article", exact: true });

export const HEADER = '[data-tour="page-title"]';
export const ACTIONS = '[data-tour="page-actions"]';
export const TABLE = "main table";
/** The page body: what follows the page title (else its first card or table). */
export const BODY = ['[data-tour="page-header"] ~ *:not([role=tablist])', "main section", "main table"];
/** What a partner page shows under its tabs. */
export const TAB_BODY = '[data-tour="partner-tabs"] ~ *';

/** The same step on a different screen in each mode (e.g. a new record vs. an existing one). */
export function twin(step: Omit<TourStep, "at" | "only">, doAt: Place, showAt: Place, waitAt?: Place): TourStep[] {
  return [
    { ...step, at: doAt, only: "do", ...(waitAt ? { waitFor: { at: waitAt } } : {}) },
    { ...step, at: showAt, only: "show" },
  ];
}

/** A tour of one screen: an introduction on the page title, then the given steps. */
export function pageTour(t: Omit<Tour, "kind" | "steps"> & { at: Place | null; steps: TourStep[] }): Tour {
  const { at, steps, ...rest } = t;
  const where = at ? { at } : {};
  return {
    ...rest,
    kind: "page",
    steps: [{ id: "intro", target: HEADER, ...where }, ...steps.map((s) => ({ ...where, ...s }))],
  };
}

/* ── Records to show around in "show" mode ── */

export async function exampleSupplier(known: Record<string, string>): Promise<Record<string, string> | null> {
  if (known.supplierId) return { supplierId: known.supplierId };
  const list = await call(api.GET("/api/v1/suppliers"));
  const best = [...list].sort((a, b) => (a.status === "draft" ? 1 : 0) - (b.status === "draft" ? 1 : 0) || b.setup_step - a.setup_step)[0];
  return best ? { supplierId: best.id } : null;
}

export async function examplePartner(known: Record<string, string>): Promise<Record<string, string> | null> {
  if (known.tenantId) return { tenantId: known.tenantId };
  const res = await call(api.GET("/api/v1/partners"));
  const rows = res.items.filter((p) => p.depth > 0);
  const best = [...rows].sort((a, b) => (a.status === "active" ? 0 : 1) - (b.status === "active" ? 0 : 1) || b.setup_step - a.setup_step)[0];
  return best ? { tenantId: best.id } : null;
}

/** A partner that went through the whole setup (every wizard step can be opened). */
export async function exampleSetUpPartner(known: Record<string, string>): Promise<Record<string, string> | null> {
  const res = await call(api.GET("/api/v1/partners"));
  const rows = res.items.filter((p) => p.depth > 0);
  const own = rows.find((p) => p.id === known.tenantId);
  const best = own ?? [...rows].sort((a, b) => b.setup_step - a.setup_step)[0];
  return best ? { tenantId: best.id } : null;
}
