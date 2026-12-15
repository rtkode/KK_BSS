import { ArrowLeft } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useLocation, useNavigate, useNavigationType, type Location } from "react-router-dom";
import { useT } from "@/i18n";
import { useNav } from "./nav";

/**
 * The back button on every page that was opened from another page (a dashboard card, a row, a
 * link inside a page), taking the user back to where they came from.
 *
 * One tracker (`useBackTrail`, mounted once in AdminLayout) watches every move. A move counts as
 * "opened from a page" when the last click or key press before it was inside the page area or a
 * dialog, not in the menu, the header, quick search or the drafts tray (those parts carry
 * `data-nav-chrome`, or sit outside <main>). For such a move it remembers, against the new
 * history entry, the address and the title of the page left behind. Moves that keep the same
 * path (a tab, a filter) and redirects keep the back target they already had, so the button
 * still leads to the page before the tabs.
 *
 * `BackButton` (shown by PageHeader) reads that entry. It steps back through the browser history
 * when it can, so the page comes back with its own filters and scroll; otherwise it opens the
 * remembered address. Pages that know their parent can pass a fallback for when the page was
 * opened directly (a bookmark, a reload of the first page, a menu click).
 */

type Trail = { to: string; idx: number | null; title: string | null };

const STORE = "kkbss.backTrail";
const MAX = 200;

let lastInPage = false;
let lastTitle: string | null = null;

function readAll(): Record<string, Trail> {
  try { return JSON.parse(sessionStorage.getItem(STORE) ?? "{}") as Record<string, Trail>; } catch { return {}; }
}
function writeAll(all: Record<string, Trail>) {
  const keys = Object.keys(all);
  if (keys.length > MAX) for (const k of keys.slice(0, keys.length - MAX)) delete all[k];
  try { sessionStorage.setItem(STORE, JSON.stringify(all)); } catch { /* private window */ }
}
const readTrail = (key: string): Trail | undefined => readAll()[key];
const listeners = new Set<() => void>();
let version = 0;
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
function writeTrail(key: string, trail: Trail | undefined) {
  const all = readAll();
  if (trail) all[key] = trail; else delete all[key];
  writeAll(all);
  version += 1;
  for (const fn of listeners) fn();
}

/** The history position React Router keeps in history.state, if any. */
function historyIdx(): number | null {
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === "number" ? idx : null;
}

/** The title of the page on screen (drafts keep hidden pages mounted, so take the visible one). */
function visibleTitle(): string | null {
  for (const h of document.querySelectorAll<HTMLElement>("main h1")) {
    if (h.offsetParent !== null) return h.textContent?.trim() || null;
  }
  return null;
}

function note(e: Event) {
  const el = e.target instanceof Element ? e.target : null;
  lastInPage = !!el && !el.closest("[data-nav-chrome]") && !!el.closest("main, [role='dialog'], [role='alertdialog']");
  if (lastInPage) lastTitle = visibleTitle();
}

const pathOf = (l: Location) => `${l.pathname}${l.search}${l.hash}`;

/** Mount once, in the admin layout. */
export function useBackTrail() {
  const location = useLocation();
  const type = useNavigationType();
  const prev = useRef<{ loc: Location; idx: number | null } | null>(null);

  useEffect(() => {
    document.addEventListener("pointerdown", note, true);
    document.addEventListener("keydown", note, true);
    return () => {
      document.removeEventListener("pointerdown", note, true);
      document.removeEventListener("keydown", note, true);
    };
  }, []);

  useEffect(() => {
    const before = prev.current;
    const idx = historyIdx();
    prev.current = { loc: location, idx };
    if (!before || before.loc.key === location.key || type === "POP") return;
    if (type === "REPLACE" || before.loc.pathname === location.pathname) {
      // A redirect, a tab or a filter: keep the way back the page already had.
      writeTrail(location.key, readTrail(before.loc.key));
    } else if (lastInPage) {
      writeTrail(location.key, { to: pathOf(before.loc), idx: before.idx, title: lastTitle });
    }
    lastInPage = false;
  }, [location, type]);
}

/** Where the back button of the page on screen leads, if anywhere. */
function useBackTarget(fallback?: BackFallback) {
  const location = useLocation();
  useSyncExternalStore(subscribe, () => version);
  const trail = readTrail(location.key);
  const nav = useNav();
  if (fallback?.fixed && fallback.to !== pathOf(location)) {
    // A page with a fixed place (inside a partner): always one level up. Step back through the
    // history only when that is where the user came from, so the page returns as it was left.
    const label = fallback.label ?? nav.find(fallback.to.split(/[?#]/)[0] ?? "/")?.item.label ?? null;
    return { to: fallback.to, idx: trail?.to === fallback.to ? trail.idx : null, title: label };
  }
  if (trail) {
    const path = trail.to.split(/[?#]/)[0] ?? "/";
    return { ...trail, title: trail.title ?? nav.find(path)?.item.label ?? null };
  }
  if (fallback && fallback.to !== pathOf(location)) {
    return { to: fallback.to, idx: null, title: fallback.label ?? nav.find(fallback.to.split(/[?#]/)[0] ?? "/")?.item.label ?? null };
  }
  return null;
}

/** `fixed`: always lead here, whatever page the user came from (pages inside a partner). */
export type BackFallback = { to: string; label?: string; fixed?: boolean };

export function BackButton({ fallback, className }: { fallback?: BackFallback; className?: string }) {
  const t = useT();
  const navigate = useNavigate();
  const target = useBackTarget(fallback);
  if (!target) return null;
  const label = target.title ? t("layout.backTo", { name: target.title }) : t("layout.back");
  const go = () => {
    const now = historyIdx();
    if (target.idx !== null && now !== null && target.idx < now) navigate(target.idx - now);
    else navigate(target.to);
  };
  return (
    <button type="button" onClick={go} title={label} aria-label={label} data-back-button
      className={className ?? "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200/80 bg-white/80 text-slate-600 shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition hover:border-slate-300 hover:bg-white hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"}>
      <ArrowLeft className="h-[1.1rem] w-[1.1rem]" />
    </button>
  );
}
