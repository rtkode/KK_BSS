/**
 * Builder mode: the shop inside KK BSS's builder (a preview link framed with ?builder=1).
 *
 * The builder (the parent page) sends the layout being edited and what is selected; the shop
 * draws it, reports where each block sits so the builder can show where a dragged block will
 * land, and tells the builder when a block is clicked, edited in place or moved with its toolbar.
 *
 * parent -> shop   {type: "kk-builder-layout", layout, route?, selected?}
 *                  {type: "kk-builder-select", id}       {type: "kk-builder-scroll-to", id}
 *                  {type: "kk-builder-scroll", dy}       {type: "kk-builder-measure"}
 * shop -> parent   {type: "kk-builder-ready"}            {type: "kk-builder-select", id}
 *                  {type: "kk-builder-rects", blocks: [{id, area, type, top, bottom}], height, scroll}
 *                  {type: "kk-builder-action", id, action: up|down|duplicate|delete|hide}
 *                  {type: "kk-builder-edit", id, key, value}  (a text changed in place)
 *                  {type: "kk-builder-drag", phase: start|move|end, id, x, y}
 *
 * Only messages from the parent frame are read. Nothing here works outside the builder.
 */
import { useSyncExternalStore } from "react";
import type { Layout } from "./spec";

export const inBuilder = (() => {
  try {
    return new URLSearchParams(window.location.search).get("builder") === "1" && window.parent !== window;
  } catch {
    return false;
  }
})();

type State = { layout: Layout | null; selected: string | null; device: string };
let state: State = { layout: null, selected: null, device: "desktop" };
const subs = new Set<() => void>();
const set = (next: Partial<State>) => {
  state = { ...state, ...next };
  subs.forEach((f) => f());
};

export function useBuilderState(): State {
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => state);
}

export function post(msg: Record<string, unknown>) {
  if (inBuilder) window.parent.postMessage(msg, "*");
}

let frame = 0;
/** Tell the builder where every block is (after a render, a scroll, a resize). */
export function measure() {
  if (!inBuilder || frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const blocks = [...document.querySelectorAll<HTMLElement>("[data-kk-block]")].map((el) => {
      const r = el.getBoundingClientRect();
      return { id: el.dataset.kkBlock, area: el.dataset.kkArea, type: el.dataset.kkType, top: r.top, bottom: r.bottom };
    });
    post({ type: "kk-builder-rects", blocks, height: document.documentElement.scrollHeight, scroll: window.scrollY, view: window.innerHeight });
  });
}

if (inBuilder) {
  document.documentElement.classList.add("kk-builder");
  window.addEventListener("message", (e) => {
    if (e.source !== window.parent) return;
    const d = e.data as Record<string, unknown> | null;
    if (!d || typeof d.type !== "string") return;
    if (d.type === "kk-builder-layout") {
      set({ layout: d.layout as Layout, ...(d.selected !== undefined ? { selected: (d.selected as string) || null } : {}),
        ...(typeof d.device === "string" ? { device: d.device } : {}) });
      if (typeof d.route === "string" && d.route !== window.location.hash) window.location.hash = d.route;
      setTimeout(measure, 50);
    } else if (d.type === "kk-builder-select") {
      set({ selected: (d.id as string) || null });
    } else if (d.type === "kk-builder-scroll-to") {
      const el = document.querySelector(`[data-kk-block="${CSS.escape(String(d.id))}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    } else if (d.type === "kk-builder-scroll") {
      window.scrollBy({ top: Number(d.dy) || 0 });
    } else if (d.type === "kk-builder-measure") {
      measure();
    }
  });
  window.addEventListener("scroll", measure, { passive: true });
  window.addEventListener("resize", measure);
  new ResizeObserver(measure).observe(document.documentElement);
  // Links don't leave the page being edited: the builder switches pages itself.
  document.addEventListener("click", (e) => {
    const a = (e.target as HTMLElement).closest("a");
    if (a && !(e.target as HTMLElement).closest("[data-kk-chrome]")) e.preventDefault();
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-kk-block]");
    if (el && !(e.target as HTMLElement).closest("[data-kk-chrome]")) {
      post({ type: "kk-builder-select", id: el.dataset.kkBlock });
      set({ selected: el.dataset.kkBlock ?? null });
    }
  }, true);
  document.addEventListener("submit", (e) => e.preventDefault(), true);
  post({ type: "kk-builder-ready" });
}

/** A drag that starts on a block's handle in the page; the builder follows it. */
export function startDrag(id: string, e: React.PointerEvent) {
  e.preventDefault();
  e.stopPropagation();
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  post({ type: "kk-builder-drag", phase: "start", id, x: e.clientX, y: e.clientY });
  const move = (ev: PointerEvent) => post({ type: "kk-builder-drag", phase: "move", id, x: ev.clientX, y: ev.clientY });
  const end = (ev: PointerEvent) => {
    post({ type: "kk-builder-drag", phase: ev.type === "pointercancel" ? "cancel" : "end", id, x: ev.clientX, y: ev.clientY });
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", end);
    el.removeEventListener("pointercancel", end);
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
}
