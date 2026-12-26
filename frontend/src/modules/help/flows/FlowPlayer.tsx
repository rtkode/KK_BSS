import { ArrowLeft, ArrowRight, ArrowUpRight, GitFork, Lightbulb, Pause, Play, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { cx } from "@/ui";
import { Scene, stepSeconds, useCalm } from "./Scene";
import { FlowTrack, type Stop } from "./FlowTrack";
import type { Flow, FlowStep } from "./types";

/**
 * Plays a workflow: the way at the top (click any stop), the words on the left, the picture on
 * the right. Steps follow each other by themselves; at a fork it waits for a choice.
 * Keys: ← → step, space play or pause.
 */
export function FlowPlayer({ flow, onClose, after }: { flow: Flow; onClose: () => void; /** what to offer at the end */ after?: ReactNode }) {
  const t = useT();
  const nav = useNavigate();
  const me = useMe().data;
  const calm = useCalm();
  const [lane, setLane] = useState<string | null>(null);
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(!calm);
  /** Counts replays, so the same step can start over. */
  const [round, setRound] = useState(0);

  const branch = flow.lanes?.find((l) => l.key === lane);
  const fork = flow.lanes ? flow.steps.length : -1;
  const stops: Stop[] = [
    ...flow.steps.map((s) => ({ key: s.id, icon: s.icon, label: t(`flows.${flow.key}.steps.${s.id}.title`) })),
    ...(flow.lanes ? [{ key: "fork", icon: GitFork, label: t(`flows.${flow.key}.fork.title`) }] : []),
    ...(branch?.steps.map((s) => ({ key: s.id, icon: s.icon, label: t(`flows.${flow.key}.${branch.key}.${s.id}.title`) })) ?? []),
  ];
  const step: FlowStep | undefined = i < flow.steps.length ? flow.steps[i] : branch?.steps[i - fork - 1];
  const base = !step ? `flows.${flow.key}.fork` : i < flow.steps.length ? `flows.${flow.key}.steps.${step.id}` : `flows.${flow.key}.${branch!.key}.${step.id}`;
  const lastStep = i === stops.length - 1 && i !== fork;

  const go = useCallback((n: number) => { setI(Math.max(0, n)); setRound((r) => r + 1); }, []);
  const pick = useCallback((key: string, at = 0) => { setLane(key); go(fork + 1 + at); }, [fork, go]);
  const next = useCallback(() => { if (i < stops.length - 1) go(i + 1); }, [i, stops.length, go]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowRight") { e.preventDefault(); next(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); if (i > 0) go(i - 1); }
      else if (e.key === " " && !(e.target as HTMLElement | null)?.closest("button, a")) { e.preventDefault(); setPlaying((v) => !v); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [i, next, go]);

  const body = t(`${base}.body`);
  const open = step?.open;
  const mayOpen = !!open && !!me && (!open.platform || me.tenant_type === "platform") && open.any.some((p) => me.permissions.includes(p))
    && !(me.hidden_screens ?? []).includes(open.to);

  return (
    <div className="flex flex-1 flex-col lg:min-h-0" data-flow-player={flow.key}>
      <FlowTrack flow={flow} stops={stops} index={i} lane={lane} onStop={go} onLane={pick} />

      <div className="grid flex-1 content-start gap-3 px-3 sm:px-5 lg:min-h-0 lg:grid-cols-[17rem_minmax(0,1fr)] lg:content-stretch xl:grid-cols-[21rem_minmax(0,1fr)] lg:gap-5">
        <section aria-live="polite" className="order-2 flex flex-col pb-2 lg:order-1 lg:justify-center lg:overflow-y-auto lg:pb-0">
          <div key={`${base}-${round}`} className="wf-caption">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">
              {branch && i > fork && <span className="mr-1.5 text-slate-800">{t(`flows.${flow.key}.${branch.key}.name`)} ·</span>}
              {t("flows.ui.stepOf", { n: i + 1, total: stops.length + (flow.lanes && !lane ? flow.lanes[0]!.steps.length : 0) })}
            </p>
            <h3 className="mt-1.5 font-display text-2xl leading-tight text-slate-900 lg:text-[1.8rem]">{t(`${base}.title`)}</h3>
            <p className="mt-2.5 text-[0.95rem] leading-relaxed text-slate-600">{body}</p>
            {step?.note && (
              <p className="mt-3 flex gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm leading-snug text-amber-900 ring-1 ring-amber-200">
                <Lightbulb className="mt-0.5 size-4 shrink-0" />{t(`${base}.note`)}
              </p>
            )}
            {mayOpen && (
              <button type="button" onClick={() => { onClose(); nav(open.to); }} className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-brand-ink hover:underline">
                {t("flows.ui.openPage")}<ArrowUpRight className="size-4" />
              </button>
            )}
          </div>
        </section>

        <section className={cx("wf-stage flow-grid order-1 lg:order-2", !playing && !calm && "wf-paused")}>
          {step ? <Scene key={`${base}-${round}`} step={step} /> : (
            <div className="grid h-full content-center gap-4 p-5 sm:grid-cols-2 sm:p-10">
              {flow.lanes!.map((l, n) => (
                <button key={l.key} type="button" onClick={() => pick(l.key)} data-flow-lane={l.key}
                  className={cx("wf-choice group", `kpi-${l.hue}`)} style={{ "--at": `${n * 0.18}s` } as React.CSSProperties}>
                  <span className="wf-tile"><l.icon className="size-7" strokeWidth={1.8} /></span>
                  <span className="mt-3 block font-display text-xl text-slate-900">{t(`flows.${flow.key}.${l.key}.name`)}</span>
                  <span className="mt-1 block text-sm leading-relaxed text-slate-600">{t(`flows.${flow.key}.${l.key}.summary`)}</span>
                  <span className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-slate-900">{t("flows.ui.seeThis")}<ArrowRight className="size-4 transition group-hover:translate-x-1" /></span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      <footer className="sticky bottom-0 z-10 flex shrink-0 bg-paper flex-wrap items-center gap-2 px-3 py-3 sm:px-5">
        <button type="button" onClick={() => go(i - 1)} disabled={i === 0} className="wf-btn"><ArrowLeft className="size-4" /><span className="hidden sm:inline">{t("help.ui.back")}</span></button>
        {!calm && (
          <button type="button" onClick={() => setPlaying((v) => !v)} className="wf-btn" data-flow-play aria-pressed={playing}>
            {playing ? <Pause className="size-4" /> : <Play className="size-4" />}{t(playing ? "flows.ui.pause" : "flows.ui.play")}
          </button>
        )}
        <button type="button" onClick={() => { setRound((r) => r + 1); if (!calm) setPlaying(true); }} aria-label={t("flows.ui.replay")} title={t("flows.ui.replay")} className="wf-btn"><RotateCcw className="size-4" /></button>
        <div className={cx("wf-progress", !playing && "wf-paused")} aria-hidden>
          {!calm && i !== fork && step && (
            <span key={`${base}-${round}`} style={{ animationDuration: `${stepSeconds(step, `${body} ${step.note ? t(`${base}.note`) : ""}`)}s` }} onAnimationEnd={next} />
          )}
        </div>
        {lastStep ? (
          <div className="flex flex-wrap gap-2">
            {flow.lanes?.filter((l) => l.key !== lane).map((l) => (
              <button key={l.key} type="button" onClick={() => pick(l.key)} className="wf-btn"><l.icon className="size-4" />{t("flows.ui.nowSee", { name: t(`flows.${flow.key}.${l.key}.name`) })}</button>
            ))}
            {after}
          </div>
        ) : i !== fork && (
          <button type="button" onClick={next} data-flow-next className="btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-medium text-white">{t("help.ui.next")}<ArrowRight className="size-4" /></button>
        )}
      </footer>
    </div>
  );
}
