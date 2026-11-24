import { RadioTower, RefreshCw, type LucideIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { getLanguage, useT } from "@/i18n";
import { cx } from "@/ui";
import type { Tone } from "./widgets";

export type Light = { key: string; icon: LucideIcon; tone: Tone; text: string; to: string };
export type Stat = { label: string; value: string };
export type Quick = { key: string; to: string; icon: LucideIcon };

const GLOW: Record<Tone, string> = { ok: "#34d399", warn: "#fbbf24", bad: "#f87171", off: "#64748b" };

// The five systems sit on a pentagon around the core (percent of the map area).
const SPOTS = [0, 1, 2, 3, 4].map((i) => {
  const a = ((-90 + i * 72) * Math.PI) / 180;
  return { x: 50 + 39 * Math.cos(a), y: 52 + 38 * Math.sin(a) };
});

/**
 * The dashboard's opening panel, styled as a network operations console: the platform core in
 * the middle with each system (database, partner API, supplier links, stock, email) as a node on
 * its orbit. Links carry moving packets when healthy, slow amber ones on a warning, red when
 * down, and go quiet and dashed when switched off.
 */
export function NocHero({ name, overall, lights, stats, quick, updated, fetching, onRefresh }: {
  name: string; overall: Tone; lights: Light[]; stats: Stat[]; quick: Quick[]; updated: string; fetching: boolean; onRefresh: () => void;
}) {
  const t = useT();
  const up = lights.filter((l) => l.tone === "ok").length;
  const bars = Math.max(1, Math.round((up / Math.max(1, lights.length)) * 5) - (overall === "bad" ? 1 : 0));
  const h = new Date().getHours();
  const hello = h < 12 ? "dashboard.morning" : h < 18 ? "dashboard.afternoon" : "dashboard.evening";

  return (
    <section className="noc relative overflow-hidden rounded-3xl text-white">
      <div aria-hidden className="noc-dots absolute inset-0" />
      <div aria-hidden className="noc-scan absolute inset-0" />
      <div className="relative grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        {/* Left: who, state, numbers, actions */}
        <div className="flex flex-col gap-5 p-5 sm:p-7">
          <div className="flex items-center gap-2 font-mono text-[0.68rem] uppercase tracking-[0.22em] text-cyan-200/70">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-cyan-300 shadow-[0_0_8px_#67e8f9]" />
            {t("dashboard.ops.title")} · {new Date().toLocaleDateString(getLanguage(), { weekday: "short", day: "numeric", month: "short" })}
          </div>
          <div>
            <h1 className="font-display text-[1.9rem] leading-tight">{t(hello, { name })}</h1>
            <div className="mt-3 flex items-center gap-3">
              <SignalBars on={bars} tone={overall} />
              <div>
                <p className="text-sm font-medium" style={{ color: GLOW[overall] }}>{t(`dashboard.ops.overall.${overall}`)}</p>
                <p className="font-mono text-[0.7rem] text-white/50">{t("dashboard.ops.nodesUp", { up, total: lights.length })}</p>
              </div>
            </div>
          </div>
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl bg-white/10 ring-1 ring-white/10 sm:grid-cols-4">
            {stats.map((s) => (
              <div key={s.label} className="bg-[#0b1224]/70 px-3 py-2.5">
                <dd className="font-mono text-xl font-semibold tabular-nums text-white">{s.value}</dd>
                <dt className="text-[0.66rem] uppercase leading-tight tracking-wider text-white/50">{s.label}</dt>
              </div>
            ))}
          </dl>
          <div className="mt-auto flex flex-wrap items-center gap-2">
            {quick.map((a) => (
              <Link key={a.to} to={a.to} className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3.5 py-1.5 text-sm font-medium ring-1 ring-white/15 backdrop-blur transition hover:bg-white/20 hover:ring-cyan-300/40">
                <a.icon className="h-4 w-4 text-cyan-200" /> {t(`dashboard.ops.quick.${a.key}`)}
              </Link>
            ))}
            <button type="button" onClick={onRefresh} className="ml-auto inline-flex items-center gap-1.5 font-mono text-[0.7rem] text-white/50 hover:text-white">
              <RefreshCw className={cx("h-3.5 w-3.5", fetching && "animate-spin")} /> {t("dashboard.ops.updated", { time: updated })}
            </button>
          </div>
        </div>

        {/* Right: the live topology (from md up) */}
        <div className="relative hidden h-[300px] md:block lg:h-auto lg:min-h-[320px]">
          <div aria-hidden className="noc-sweep absolute left-1/2 top-[52%] h-[260px] w-[260px] -translate-x-1/2 -translate-y-1/2 rounded-full" />
          <svg aria-hidden className="absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none">
            <ellipse cx="50" cy="52" rx="39" ry="38" fill="none" stroke="rgba(148,163,184,.18)" strokeWidth="1" vectorEffect="non-scaling-stroke" strokeDasharray="2 5" />
            <ellipse cx="50" cy="52" rx="22" ry="21" fill="none" stroke="rgba(148,163,184,.12)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
            {lights.map((l, i) => {
              const p = SPOTS[i]!;
              const d = `M50 52 Q ${(50 + p.x) / 2 + (p.y - 52) * 0.15} ${(52 + p.y) / 2 - (p.x - 50) * 0.15} ${p.x} ${p.y}`;
              return (
                <g key={l.key}>
                  <path d={d} fill="none" stroke={GLOW[l.tone]} strokeOpacity={0.22} strokeWidth="2" vectorEffect="non-scaling-stroke" />
                  <path d={d} fill="none" stroke={GLOW[l.tone]} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round"
                    className={cx(l.tone === "off" ? "noc-idle" : "noc-flow", l.tone === "warn" && "noc-slow", l.tone === "bad" && "noc-fast")} />
                </g>
              );
            })}
          </svg>

          {/* Core */}
          <div className="absolute left-1/2 top-[52%] -translate-x-1/2 -translate-y-1/2">
            <span aria-hidden className="noc-ripple absolute inset-0 rounded-full" />
            <span aria-hidden className="noc-ripple noc-ripple-2 absolute inset-0 rounded-full" />
            <div className="noc-core relative flex h-20 w-20 flex-col items-center justify-center rounded-full">
              <RadioTower className="h-6 w-6 text-white" />
              <span className="mt-0.5 font-mono text-[0.6rem] uppercase tracking-widest text-white/80">{t("dashboard.ops.core")}</span>
            </div>
          </div>

          {/* Nodes */}
          {lights.map((l, i) => {
            const p = SPOTS[i]!;
            return (
              <Link key={l.key} to={l.to} style={{ left: `${p.x}%`, top: `${p.y}%` }}
                className="group absolute flex -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-2xl bg-[#0b1224]/85 py-1.5 pl-1.5 pr-3 ring-1 ring-white/10 backdrop-blur transition hover:ring-white/30">
                <span className="relative flex h-8 w-8 items-center justify-center rounded-xl bg-white/5" style={{ boxShadow: `0 0 0 1.5px ${GLOW[l.tone]}, 0 0 16px -2px ${GLOW[l.tone]}` }}>
                  <l.icon className="h-4 w-4 text-white/90" />
                </span>
                <span className="min-w-0">
                  <span className="block whitespace-nowrap text-[0.62rem] uppercase tracking-wider text-white/55">{t(`dashboard.ops.light.${l.key}`)}</span>
                  <span className="block max-w-[9.5rem] truncate text-[0.8rem] font-medium" style={{ color: l.tone === "off" ? "#cbd5e1" : GLOW[l.tone] }}>{l.text}</span>
                </span>
              </Link>
            );
          })}
        </div>

        {/* Below md: the same systems as a list */}
        <ul className="grid grid-cols-1 gap-1.5 px-5 pb-5 sm:grid-cols-2 md:hidden">
          {lights.map((l) => (
            <li key={l.key}>
              <Link to={l.to} className="flex items-center gap-2.5 rounded-xl bg-white/5 px-3 py-2 ring-1 ring-white/10">
                <l.icon className="h-4 w-4 text-white/70" />
                <span className="min-w-0 flex-1 truncate text-sm">{t(`dashboard.ops.light.${l.key}`)}</span>
                <span className="truncate text-xs" style={{ color: GLOW[l.tone] }}>{l.text}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function SignalBars({ on, tone }: { on: number; tone: Tone }) {
  return (
    <span aria-hidden className="flex h-7 items-end gap-[3px]">
      {[1, 2, 3, 4, 5].map((i) => (
        <span key={i} className="w-[5px] rounded-sm" style={{ height: `${i * 20}%`, background: i <= on ? GLOW[tone] : "rgba(255,255,255,.15)", boxShadow: i <= on ? `0 0 8px ${GLOW[tone]}` : undefined }} />
      ))}
    </span>
  );
}
