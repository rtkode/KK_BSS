import type { Place, Target, Tour, TourMode, TourStep } from "./types";

/* Pure helpers for guides: matching screens, finding targets, remembering progress. */

/** An id in an address: a uuid or anything with a digit, never a word like "new" or "rates". */
const looksLikeId = (s: string) => /\d/.test(s);

/** The values a place's ":name" parts take in this address, or null when it is another screen. */
export function matchPlace(place: Place, pathname: string, search: string): Record<string, string> | null {
  const want = place.path.split("/").filter(Boolean);
  const have = pathname.split("/").filter(Boolean);
  if (want.length !== have.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const w = want[i]!;
    const h = decodeURIComponent(have[i]!);
    if (w.startsWith(":")) {
      if (!looksLikeId(h)) return null;
      params[w.slice(1)] = h;
    } else if (w !== h) return null;
  }
  if (place.query) {
    const q = new URLSearchParams(search);
    for (const [k, v] of Object.entries(place.query)) if (q.get(k) !== v) return null;
  }
  return params;
}

/** The address of a place, or null while an id it needs is unknown. */
export function placeUrl(place: Place, params: Record<string, string>): string | null {
  let missing = false;
  const path = place.path.replace(/:(\w+)/g, (_, k: string) => {
    const v = params[k];
    if (!v) missing = true;
    return encodeURIComponent(v ?? "");
  });
  if (missing) return null;
  const q = place.query ? `?${new URLSearchParams(place.query).toString()}` : "";
  return path + q;
}

export const samePlace = (a?: Place, b?: Place) =>
  (a?.path ?? "") === (b?.path ?? "") && JSON.stringify(a?.query ?? {}) === JSON.stringify(b?.query ?? {});

/** Ids the guide can read from the current address (any of its screens that matches). */
export function paramsFromUrl(tour: Tour, pathname: string, search: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of tour.steps) {
    for (const p of [s.at, s.waitFor?.at]) {
      if (!p) continue;
      const m = matchPlace({ path: p.path }, pathname, search);
      if (m) Object.assign(out, m);
    }
  }
  return out;
}

/** Whether a guide is suggested on this screen. */
export const onPage = (tour: Tour, pathname: string) => tour.pages.some((p) => matchPlace({ path: p }, pathname, "") !== null);

export const stepsFor = (tour: Tour, mode: TourMode): TourStep[] => tour.steps.filter((s) => !s.only || s.only === mode);

export const modesOf = (tour: Tour): TourMode[] => tour.modes ?? ["show"];

/* ── Finding what a step points at ── */

function visible(el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return false;
  const st = getComputedStyle(el);
  return st.visibility !== "hidden" && st.display !== "none" && Number(st.opacity) > 0.05;
}

const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/** Elements of the guide's own layer never count as targets. */
const outsideGuide = (el: Element) => !el.closest("[data-help-layer]");

export function findTarget(target: Target | Target[] | undefined, tr: (key: string) => string): HTMLElement | null {
  if (!target) return null;
  const list = Array.isArray(target) ? target : [target];
  for (const t of list) {
    if (typeof t === "string") {
      const hit = [...document.querySelectorAll(t)].find((el) => outsideGuide(el) && visible(el));
      if (hit) return hit as HTMLElement;
      continue;
    }
    const want = norm(tr(t.text));
    if (!want) continue;
    const found = [...document.querySelectorAll(t.sel ?? "button, a, [role=tab], summary")]
      .filter((el) => outsideGuide(el) && visible(el))
      .map((el) => ({ el, text: norm(t.attr ? el.getAttribute(t.attr) : el.textContent) }))
      .filter((x) => (t.exact ? x.text === want : x.text.includes(want)))
      .sort((a, b) => a.text.length - b.text.length)[0];
    if (!found) continue;
    const el = t.closest ? found.el.closest(t.closest) ?? found.el : found.el;
    return el as HTMLElement;
  }
  return null;
}

/* ── Progress kept in this browser ── */

export type Active = {
  id: string;
  /** Position in the steps of this mode. */
  i: number;
  mode: TourMode;
  params: Record<string, string>;
  /** Paused: the bubble is folded into a small pill so the person can work freely. */
  paused: boolean;
};

const ACTIVE_KEY = "kkbss.help.active";
const DONE_KEY = "kkbss.help.done";

export function readActive(): Active | null {
  try {
    const raw = sessionStorage.getItem(ACTIVE_KEY);
    return raw ? (JSON.parse(raw) as Active) : null;
  } catch {
    return null;
  }
}

export function writeActive(a: Active | null) {
  try {
    if (a) sessionStorage.setItem(ACTIVE_KEY, JSON.stringify(a));
    else sessionStorage.removeItem(ACTIVE_KEY);
  } catch {
    /* private window: the guide lasts until reload */
  }
}

export function readDone(): string[] {
  try {
    const raw = localStorage.getItem(DONE_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function writeDone(ids: string[]) {
  try {
    localStorage.setItem(DONE_KEY, JSON.stringify(ids));
  } catch {
    /* private window */
  }
}
