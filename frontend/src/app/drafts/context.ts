import { createContext, useContext, useRef } from "react";

/**
 * Which page instance a component sits in. A page left with unsaved work is kept alive but
 * hidden (minimised to the drafts tray), so anything that reaches outside the page (a dialog
 * portalled to <body>, a window key handler, the folded menu) asks here whether it is on screen.
 * Outside the admin pages there is no instance: everything counts as on screen.
 */
export type PageCtx = {
  id: string;
  /** On screen now (not minimised). */
  active: boolean;
  /** Its dialog was minimised while the page stays open. */
  parked: boolean;
  /** Minimise the open dialog to the tray (the page stays). */
  park: () => void;
};

export const PageContext = createContext<PageCtx | null>(null);

export const usePageCtx = () => useContext(PageContext);

/** True while this page is on screen. */
export const usePageActive = () => useContext(PageContext)?.active ?? true;

/** The same, for window listeners set up once: read `.current` inside the handler. */
export function usePageActiveRef() {
  const active = usePageActive();
  const ref = useRef(active);
  ref.current = active;
  return ref;
}

/** Props for a dialog's portal root: hidden while its page is minimised or the dialog is, and
 * tagged so the page's draft copy includes what is typed in it. */
export function usePortalProps() {
  const ctx = useContext(PageContext);
  return ctx ? { "data-draft-owner": ctx.id, hidden: !ctx.active || ctx.parked } : {};
}
