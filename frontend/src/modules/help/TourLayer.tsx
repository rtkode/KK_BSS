import { ArrowLeft, ArrowRight, Check, Compass, Minimize2, MousePointerClick, Play, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { useT } from "@/i18n";
import { cx } from "@/ui";
import { type Active, findTarget, matchPlace, placeUrl, samePlace } from "./engine";
import { useHelp } from "./HelpProvider";
import type { Tour, TourStep } from "./types";

type Rect = { x: number; y: number; w: number; h: number };
type Status = "seeking" | "found" | "missing";

const SEEK_MS = 2200;
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * The guide on screen: the page dimmed and blurred except for a spotlight on the step's target,
 * and a bubble next to it. In "do" mode the spotlight stays usable (type, pick, click); in
 * "show" mode it is look-only, so a tour of real records can never change them.
 */
export function TourLayer({ tour, steps, active }: { tour: Tour; steps: TourStep[]; active: Active }) {
  const t = useT();
  const help = useHelp();
  const nav = useNavigate();
  const { pathname, search } = useLocation();
  const step = steps[active.i]!;
  const key = `${tour.id}.${active.mode}.${active.i}`;
  const text = (part: "title" | "body") => t(`help.tours.${tour.id}.steps.${step.id}.${part}`);
  const waiting = active.mode === "do" && !!step.waitFor;
  const interactive = active.mode === "do";
  const last = active.i === steps.length - 1;
  const canBack = active.i > 0 && (active.mode === "show" || samePlace(steps[active.i - 1]!.at, step.at));
  const here = !step.at || !!matchPlace(step.at, pathname, search);

  // ── Find the target (it may appear a moment after the screen loads, or move).
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [status, setStatus] = useState<Status>(step.target ? "seeking" : "found");
  const lastIndex = useRef(active.i);
  const dir = active.i >= lastIndex.current ? 1 : -1;
  useEffect(() => { lastIndex.current = active.i; }, [active.i]);

  useEffect(() => {
    if (!step.target) { setEl(null); setStatus("found"); return; }
    setEl(null);
    setStatus("seeking");
    const began = Date.now();
    let current: HTMLElement | null = null;
    let scrolled = false;
    const look = () => {
      if (current && current.isConnected && current.getBoundingClientRect().width > 0) return;
      const hit = findTarget(step.target, t);
      if (hit) {
        current = hit;
        setEl(hit);
        setStatus("found");
        if (!scrolled) {
          scrolled = true;
          const r = hit.getBoundingClientRect();
          if (r.top < 72 || r.bottom > window.innerHeight - 24) hit.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
        }
      } else {
        current = null;
        setEl(null);
        if (Date.now() - began > SEEK_MS) setStatus("missing");
      }
    };
    look();
    const timer = window.setInterval(look, 180);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, pathname, search]);

  // A part some accounts don't have: skip it quietly.
  useEffect(() => {
    if (status === "missing" && step.optional && here) help.go(active.i + dir);
  }, [status, step.optional, here, help, active.i, dir]);

  // "Click this" steps move on when the spotlight is clicked.
  useEffect(() => {
    if (!waiting || !step.waitFor?.click || !el) return;
    const onClick = (e: MouseEvent) => {
      if (el.contains(e.target as Node)) window.setTimeout(() => help.go(active.i + 1), 60);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [waiting, step.waitFor, el, help, active.i]);

  // Keys: arrows move, Escape ends (not while typing in a form field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = !!target && !target.closest("[data-help-layer]") && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      if (active.paused) return;
      if (e.key === "Escape") { e.preventDefault(); help.stop(); }
      else if (typing) return;
      else if (e.key === "ArrowRight" && !waiting) { e.preventDefault(); help.go(active.i + 1); }
      else if (e.key === "ArrowLeft" && canBack) { e.preventDefault(); help.go(active.i - 1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, waiting, canBack, help]);

  // ── Draw: spotlight, ring, blocker and bubble follow the target every frame.
  const overlay = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const blocker = useRef<HTMLDivElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const arrow = useRef<HTMLDivElement>(null);
  const hole = useRef<Rect | null>(null);
  const [docked, setDocked] = useState(false);
  const showSpot = status === "found" && !!el;

  useLayoutEffect(() => {
    if (active.paused) return;
    let frame = 0;
    const pad = step.padding ?? 8;
    const smooth = !reducedMotion();
    const tick = () => {
      frame = requestAnimationFrame(tick);
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let goal: Rect | null = null;
      if (showSpot && el && el.isConnected) {
        const r = el.getBoundingClientRect();
        goal = { x: r.left - pad, y: r.top - pad, w: r.width + pad * 2, h: r.height + pad * 2 };
      }
      const cur = hole.current;
      if (goal) {
        if (!cur || !smooth) hole.current = goal;
        else {
          const k = 0.28;
          hole.current = { x: cur.x + (goal.x - cur.x) * k, y: cur.y + (goal.y - cur.y) * k, w: cur.w + (goal.w - cur.w) * k, h: cur.h + (goal.h - cur.h) * k };
        }
      } else hole.current = null;
      const h = hole.current;

      if (overlay.current) {
        if (h) {
          const rad = Math.max(0, Math.min(12, h.w / 2, h.h / 2));
          const { x, y, w, h: hh } = h;
          const inner = `M${x + rad} ${y}H${x + w - rad}A${rad} ${rad} 0 0 1 ${x + w} ${y + rad}V${y + hh - rad}A${rad} ${rad} 0 0 1 ${x + w - rad} ${y + hh}H${x + rad}A${rad} ${rad} 0 0 1 ${x} ${y + hh - rad}V${y + rad}A${rad} ${rad} 0 0 1 ${x + rad} ${y}Z`;
          overlay.current.style.clipPath = `path(evenodd, "M0 0H${vw}V${vh}H0Z ${inner}")`;
        } else overlay.current.style.clipPath = "none";
      }
      for (const box of [ring.current, blocker.current]) {
        if (!box) continue;
        if (h) Object.assign(box.style, { display: "block", left: `${h.x}px`, top: `${h.y}px`, width: `${h.w}px`, height: `${h.h}px` });
        else box.style.display = "none";
      }

      const b = bubble.current;
      if (!b) return;
      const bw = b.offsetWidth;
      const bh = b.offsetHeight;
      const m = 12;
      const gap = 16;
      const phone = vw < 640;
      let left: number;
      let top: number;
      let side: "top" | "bottom" | "left" | "right" | null = null;
      if (!h) {
        left = (vw - bw) / 2;
        top = Math.max(m, (vh - bh) / 2);
      } else if (phone) {
        // On a phone the bubble docks to the edge away from the spotlight.
        left = m;
        top = h.y + h.h / 2 < vh * 0.55 ? vh - bh - m : m;
      } else {
        const fits = {
          bottom: h.y + h.h + gap + bh <= vh - m,
          top: h.y - gap - bh >= m,
          right: h.x + h.w + gap + bw <= vw - m,
          left: h.x - gap - bw >= m,
        };
        const order = [step.placement, "bottom", "top", "right", "left"].filter(Boolean) as (keyof typeof fits)[];
        side = order.find((s) => fits[s]) ?? null;
        const cx = h.x + h.w / 2;
        const cy = h.y + h.h / 2;
        if (side === "bottom" || side === "top") {
          left = cx - bw / 2;
          top = side === "bottom" ? h.y + h.h + gap : h.y - gap - bh;
        } else if (side === "right" || side === "left") {
          left = side === "right" ? h.x + h.w + gap : h.x - gap - bw;
          top = cy - bh / 2;
        } else {
          // A target as big as the screen: float over its lower part.
          left = Math.min(vw - bw - m, Math.max(m, h.x + h.w - bw - 24));
          top = Math.max(m, Math.min(vh - bh - m, h.y + h.h - bh - 24));
        }
        left = Math.max(m, Math.min(vw - bw - m, left));
        top = Math.max(m, Math.min(vh - bh - m, top));
      }
      b.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
      const a = arrow.current;
      if (a) {
        if (h && side) {
          const s = 12;
          let ax: number;
          let ay: number;
          if (side === "bottom" || side === "top") {
            ax = Math.max(18, Math.min(bw - 18, h.x + h.w / 2 - left)) - s / 2;
            ay = side === "bottom" ? -s / 2 : bh - s / 2;
          } else {
            ay = Math.max(18, Math.min(bh - 18, h.y + h.h / 2 - top)) - s / 2;
            ax = side === "right" ? -s / 2 : bw - s / 2;
          }
          Object.assign(a.style, { display: "block", left: `${ax}px`, top: `${ay}px` });
        } else a.style.display = "none";
      }
      if (phone !== docked) setDocked(phone);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [showSpot, el, step.padding, step.placement, active.paused, docked]);

  // The bubble takes focus at each step (so screen readers announce it), except while the
  // person is filling in the form in "do" mode.
  useEffect(() => {
    if (active.paused || status === "seeking") return;
    const focused = document.activeElement as HTMLElement | null;
    const busyTyping = interactive && !!focused && !focused.closest("[data-help-layer]") && ["INPUT", "TEXTAREA", "SELECT"].includes(focused.tagName);
    if (!busyTyping) bubble.current?.focus({ preventScroll: true });
  }, [key, status, active.paused, interactive]);

  const n = steps.length;
  const progress = `${t("help.ui.stepOf", { n: active.i + 1, total: n })}`;

  if (active.paused) {
    return createPortal(
      <div data-help-layer className="pop-in fixed bottom-4 right-4 z-[96] flex max-w-[calc(100vw-2rem)] items-center gap-2 rounded-full bg-white py-1.5 pl-2 pr-1.5 shadow-[0_18px_50px_-12px_rgba(15,20,35,0.45)] ring-1 ring-slate-900/10">
        <span className="brand-tile flex size-8 shrink-0 items-center justify-center rounded-full text-white"><Compass className="size-4" /></span>
        <span className="min-w-0 px-1 text-sm">
          <span className="block truncate font-medium text-slate-900">{t(`help.tours.${tour.id}.title`)}</span>
          <span className="block truncate text-xs text-slate-500">{waiting ? t("help.ui.pausedWaiting") : progress}</span>
        </span>
        <button type="button" onClick={() => help.pause(false)} className="btn-primary inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium text-white">
          <Play className="size-3.5" />{t("help.ui.resume")}
        </button>
        <button type="button" aria-label={t("help.ui.end")} onClick={() => help.stop()} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="size-4" /></button>
      </div>,
      document.body,
    );
  }

  const wrongScreen = status === "missing" && !here;
  const backUrl = wrongScreen && step.at ? placeUrl(step.at, active.params) : null;
  const body = text("body");

  return createPortal(
    <div data-help-layer>
      {/* The dimmed, blurred page with a hole over the target. Clicks outside the hole stop here. */}
      <div ref={overlay} className="help-veil fade-in fixed inset-0 z-[94]" aria-hidden onMouseDown={(e) => e.preventDefault()} />
      <div ref={ring} aria-hidden className={cx("help-ring pointer-events-none fixed z-[95] rounded-[12px]", waiting && "help-ring-wait")} style={{ display: "none" }} />
      {/* In "show" mode the spotlight is look-only. */}
      {!interactive && <div ref={blocker} aria-hidden className="fixed z-[95] cursor-default" style={{ display: "none" }} />}

      <div ref={bubble} role="dialog" aria-modal="false" aria-labelledby="help-step-title" tabIndex={-1}
        className={cx(
          "help-bubble fixed left-0 top-0 z-[96] rounded-2xl bg-white text-slate-900 shadow-[0_24px_70px_-18px_rgba(15,20,35,0.55)] ring-1 ring-slate-900/[0.07] outline-none transition-opacity duration-200",
          docked ? "w-[calc(100vw-1.5rem)]" : step.target && showSpot ? "w-[22.5rem]" : "w-[min(27rem,calc(100vw-1.5rem))]",
          status === "seeking" ? "opacity-0" : "opacity-100",
        )}>
        <div ref={arrow} aria-hidden className="absolute size-3 rotate-45 bg-white" style={{ display: "none" }} />
        <div className="relative p-5">
          <div className="mb-3 flex items-center gap-2">
            <span className="brand-tile-soft inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[0.68rem] font-semibold uppercase tracking-[0.12em]">
              <Compass className="size-3" />{progress}
            </span>
            <span className="min-w-0 flex-1 truncate text-xs text-slate-500">{t(`help.tours.${tour.id}.title`)}</span>
            <button type="button" title={t("help.ui.pauseHint")} aria-label={t("help.ui.pause")} onClick={() => help.pause(true)}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><Minimize2 className="size-4" /></button>
            <button type="button" aria-label={t("help.ui.end")} onClick={() => help.stop()}
              className="-mr-1 rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="size-4" /></button>
          </div>
          <h3 id="help-step-title" className="font-display text-[1.15rem] leading-snug text-slate-900">{text("title")}</h3>
          <div className="mt-1.5 space-y-2 text-sm leading-relaxed text-slate-600">
            {body.split("\n").filter(Boolean).map((p, i) => <p key={i}>{p}</p>)}
          </div>

          {waiting && !wrongScreen && (
            <div className="mt-3 flex items-start gap-2.5 rounded-xl bg-slate-50 px-3 py-2.5 text-[0.8rem] text-slate-700 ring-1 ring-slate-200/70">
              <span className="relative mt-1 flex size-2.5 shrink-0">
                <span className="help-ping absolute inline-flex size-full rounded-full bg-brand opacity-60" />
                <span className="relative inline-flex size-2.5 rounded-full bg-brand" />
              </span>
              <span className="flex-1">
                {step.waitFor?.click ? <><MousePointerClick className="mr-1 inline size-3.5 align-[-2px]" />{t("help.ui.waitClick")}</> : t("help.ui.waitSave")}
              </span>
            </div>
          )}
          {status === "missing" && !step.optional && (
            <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-[0.8rem] text-amber-900 ring-1 ring-amber-200">
              {wrongScreen ? t("help.ui.offTrack") : t("help.ui.missing")}
            </p>
          )}

          <div className="mt-4 flex items-center gap-1" aria-hidden>
            {steps.map((_, i) => (
              <span key={i} className={cx("h-1 flex-1 rounded-full transition-colors", i <= active.i ? "bg-brand" : "bg-slate-200")} />
            ))}
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            {canBack && (
              <button type="button" onClick={() => help.go(active.i - 1)} className="mr-auto inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900">
                <ArrowLeft className="size-4" />{t("help.ui.back")}
              </button>
            )}
            {wrongScreen && backUrl && (
              <button type="button" onClick={() => nav(backUrl)} className="rounded-xl px-3 py-2 text-sm font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50">{t("help.ui.takeMeBack")}</button>
            )}
            {waiting ? (
              <button type="button" onClick={() => help.pause(true)} className="rounded-xl px-3 py-2 text-sm font-medium text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50">{t("help.ui.pause")}</button>
            ) : (
              <button type="button" onClick={() => help.go(active.i + 1)}
                className="btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-medium text-white hover:brightness-110">
                {last ? <><Check className="size-4" />{t("help.ui.finish")}</> : <>{active.i === 0 ? t("help.ui.letsGo") : t("help.ui.next")}<ArrowRight className="size-4" /></>}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
