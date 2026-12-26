import { Suspense, createContext, lazy, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useMe } from "@/app/queries";
import { type Active, matchPlace, paramsFromUrl, placeUrl, readActive, readDone, stepsFor, writeActive, writeDone } from "./engine";
import { TOURS } from "./tours";
import type { Tour, TourMode } from "./types";
import { TourLayer } from "./TourLayer";
import { HelpCenter } from "./HelpCenter";
import type { FlowKey } from "./flows/menu";

const FlowGuide = lazy(() => import("./flows/FlowGuide"));

type Help = {
  /** Guides this person may use (rights and account type). */
  tours: Tour[];
  active: Active | null;
  done: Set<string>;
  centerOpen: boolean;
  openCenter: (open: boolean) => void;
  /** Opens the animated workflows ("How the system works") on one of them. */
  openFlow: (flow: FlowKey) => void;
  /** Starts a guide. Resolves to false when it has nothing to show yet (e.g. no supplier). */
  start: (id: string, mode: TourMode) => Promise<boolean>;
  go: (i: number) => void;
  pause: (paused: boolean) => void;
  stop: (finished?: boolean) => void;
  resetProgress: () => void;
};

const Ctx = createContext<Help | null>(null);

export function useHelp(): Help {
  const v = useContext(Ctx);
  if (!v) throw new Error("useHelp outside HelpProvider");
  return v;
}

/**
 * Guides for the signed-in app: the Help centre (list of guides, page-aware) and the guide on
 * screen. A running guide survives navigation and reloads (session storage); finished guides
 * are remembered in this browser, so the Help centre doubles as a training checklist.
 */
export function HelpProvider({ children }: { children: ReactNode }) {
  const me = useMe().data;
  const nav = useNavigate();
  const { pathname, search } = useLocation();
  const [active, setActiveState] = useState<Active | null>(readActive);
  const [done, setDone] = useState<Set<string>>(() => new Set(readDone()));
  const [centerOpen, openCenter] = useState(false);
  const [flow, openFlow] = useState<FlowKey | null>(null);
  const closeFlow = useCallback(() => openFlow(null), []);

  const tours = useMemo(() => TOURS.filter((tr) => {
    if (!me) return false;
    if (tr.platform && me.tenant_type !== "platform") return false;
    return !tr.need || tr.need.some((p) => me.permissions.includes(p));
  }), [me]);

  const setActive = useCallback((a: Active | null) => { writeActive(a); setActiveState(a); }, []);
  const tour = active ? TOURS.find((x) => x.id === active.id) : undefined;
  const steps = tour && active ? stepsFor(tour, active.mode) : [];

  const start = useCallback(async (id: string, mode: TourMode) => {
    const tr = TOURS.find((x) => x.id === id);
    if (!tr) return false;
    let params = paramsFromUrl(tr, pathname, search);
    const first = stepsFor(tr, mode)[0];
    const needsIds = !!first?.at && !placeUrl(first.at, params);
    if (tr.example && (mode === "show" || needsIds)) {
      const found = await tr.example(params).catch(() => null);
      if (!found) return false;
      params = { ...params, ...found };
    }
    openCenter(false);
    setActive({ id, i: 0, mode, params, paused: false });
    return true;
  }, [pathname, search, setActive]);

  const stop = useCallback((finished?: boolean) => {
    if (finished && active) {
      const next = new Set(done).add(active.id);
      writeDone([...next]);
      setDone(next);
    }
    setActive(null);
  }, [active, done, setActive]);

  const go = useCallback((i: number) => {
    if (!active) return;
    if (i >= steps.length) return stop(true);
    setActive({ ...active, i: Math.max(0, i), paused: false });
  }, [active, steps.length, setActive, stop]);

  const pause = useCallback((paused: boolean) => { if (active) setActive({ ...active, paused }); }, [active, setActive]);

  const resetProgress = useCallback(() => { writeDone([]); setDone(new Set()); }, []);

  // A guide that no longer exists (or a corrupt saved state) just ends.
  useEffect(() => {
    if (active && (!tour || !steps[active.i])) setActive(null);
  }, [active, tour, steps, setActive]);

  // Learn ids from the address (a supplier saved in "do" mode gets its id here), and move on
  // when a step that waits for a screen sees it.
  const step = active ? steps[active.i] : undefined;
  useEffect(() => {
    if (!active || !tour || !step) return;
    const learned = paramsFromUrl(tour, pathname, search);
    const changed = Object.entries(learned).some(([k, v]) => active.params[k] !== v);
    const waitAt = active.mode === "do" ? step.waitFor?.at : undefined;
    if (waitAt && matchPlace(waitAt, pathname, search)) {
      setActive({ ...active, params: { ...active.params, ...learned }, i: active.i + 1, paused: false });
    } else if (changed) {
      setActive({ ...active, params: { ...active.params, ...learned } });
    }
  }, [pathname, search, active, tour, step, setActive]);

  // When a step starts, open its screen if the guide isn't there (once per step, so a person
  // who wanders off is asked, not dragged back).
  const opened = useRef<string>("");
  useEffect(() => {
    if (!active || !step?.at) return;
    const key = `${active.id}:${active.mode}:${active.i}`;
    if (opened.current === key) return;
    opened.current = key;
    if (matchPlace(step.at, pathname, search)) return;
    const url = placeUrl(step.at, active.params);
    if (url) nav(url);
  }, [active, step, pathname, search, nav]);

  // "?" opens the Help centre (not while typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
      if (e.key === "?" && !flow && !typing && !e.metaKey && !e.ctrlKey) { e.preventDefault(); openCenter((v) => !v); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flow]);

  const value = useMemo<Help>(() => ({ tours, active, done, centerOpen, openCenter, openFlow, start, go, pause, stop, resetProgress }),
    [tours, active, done, centerOpen, start, go, pause, stop, resetProgress]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {active && tour && step && <TourLayer tour={tour} steps={steps} active={active} />}
      {flow && <Suspense fallback={null}><FlowGuide start={flow} onClose={closeFlow} /></Suspense>}
      {centerOpen && <HelpCenter onClose={() => openCenter(false)} />}
    </Ctx.Provider>
  );
}
