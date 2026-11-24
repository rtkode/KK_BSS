import { ArrowUpRight, RefreshCw, type LucideIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { getLanguage, useT } from "@/i18n";
import { cx } from "@/ui";
import type { Tone } from "./widgets";

export type Light = { key: string; icon: LucideIcon; tone: Tone; text: string; to: string };
export type Stat = { label: string; value: string };
export type Quick = { key: string; to: string; icon: LucideIcon };

// Muted, jewel-like status colours that sit well on ink and gold.
const JEWEL: Record<Tone, string> = { ok: "#9fd3b1", warn: "#e2c07a", bad: "#e59a8c", off: "#7c808c" };

// The five systems sit on the outer orbit around the core (percent of the map area).
const SPOTS = [0, 1, 2, 3, 4].map((i) => {
  const a = ((-90 + i * 72) * Math.PI) / 180;
  return { x: 50 + 28 * Math.cos(a), y: 53 + 33 * Math.sin(a), right: Math.cos(a) > 0.2, left: Math.cos(a) < -0.2 };
});

/**
 * The dashboard's opening panel: an ink-and-champagne "operations salon". The platform sits at
 * the centre of a hairline orbit with each system as a small jewel on it; a soft light travels
 * along every healthy link. Typography is serif and spacious, and motion is slow and quiet.
 */
export function NocHero({ name, overall, lights, stats, quick, updated, fetching, onRefresh }: {
  name: string; overall: Tone; lights: Light[]; stats: Stat[]; quick: Quick[]; updated: string; fetching: boolean; onRefresh: () => void;
}) {
  const t = useT();
  const up = lights.filter((l) => l.tone === "ok").length;
  const h = new Date().getHours();
  const hello = h < 12 ? "dashboard.morning" : h < 18 ? "dashboard.afternoon" : "dashboard.evening";

  return (
    <section className="salon relative overflow-hidden rounded-[28px] text-[#f4efe4]">
      <div aria-hidden className="salon-grain absolute inset-0" />
      <div aria-hidden className="pointer-events-none absolute inset-[10px] rounded-[20px] ring-1 ring-[#c9a96e]/20" />
      <div className="relative grid lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
        {/* Left: greeting, state, figures, actions */}
        <div className="flex flex-col p-7 sm:p-10">
          <p className="flex items-center gap-3 text-[0.68rem] font-medium uppercase tracking-[0.32em] text-[#c9a96e]">
            <span className="h-px w-8 bg-gradient-to-r from-transparent to-[#c9a96e]" />
            {t("dashboard.ops.title")}
          </p>
          <h1 className="font-display mt-4 text-[2.35rem] font-normal leading-[1.08] tracking-[-0.01em] text-[#f8f4ea]">
            {t(hello, { name })}
          </h1>
          <p className="mt-2 text-sm text-[#f4efe4]/55">
            {new Date().toLocaleDateString(getLanguage(), { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
          </p>

          <div className="mt-6 inline-flex w-fit items-center gap-3 rounded-full border border-[#c9a96e]/25 bg-white/[0.03] py-1.5 pl-2 pr-4">
            <span className="relative flex h-5 w-5 items-center justify-center">
              <span className="salon-breathe absolute inset-0 rounded-full" style={{ background: JEWEL[overall] }} />
              <span className="relative h-2 w-2 rounded-full" style={{ background: JEWEL[overall] }} />
            </span>
            <span className="whitespace-nowrap text-sm text-[#f8f4ea]">{t(`dashboard.ops.overall.${overall}`)}</span>
            <span className="hidden h-3.5 w-px bg-[#c9a96e]/30 sm:inline" />
            <span className="hidden text-xs text-[#f4efe4]/55 sm:inline">{t("dashboard.ops.nodesUp", { up, total: lights.length })}</span>
          </div>

          <dl className="mt-8 grid grid-cols-2 gap-y-6 sm:grid-cols-4">
            {stats.map((s, i) => (
              <div key={s.label} className={cx("pr-4", i > 0 && "sm:border-l sm:border-[#c9a96e]/20 sm:pl-5", i % 2 === 1 && "border-l border-[#c9a96e]/20 pl-5")}>
                <dd className="font-display text-[2rem] font-normal leading-none tabular-nums text-[#f8f4ea]">{s.value}</dd>
                <dt className="mt-2 text-[0.64rem] font-medium uppercase leading-snug tracking-[0.18em] text-[#f4efe4]/50">{s.label}</dt>
              </div>
            ))}
          </dl>

          <div className="mt-9 flex flex-wrap items-center gap-2.5">
            {quick.map((a, i) => (
              <Link key={a.to} to={a.to}
                className={cx("group inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm transition",
                  i === 0 ? "salon-gold font-medium text-[#1a1610] hover:brightness-110" : "border border-[#c9a96e]/35 text-[#f4efe4]/90 hover:border-[#c9a96e]/70 hover:bg-[#c9a96e]/10")}>
                <a.icon className={cx("h-4 w-4", i === 0 ? "text-[#1a1610]/80" : "text-[#c9a96e]")} strokeWidth={1.6} />
                {t(`dashboard.ops.quick.${a.key}`)}
              </Link>
            ))}
            <button type="button" onClick={onRefresh} className="ml-auto inline-flex items-center gap-1.5 text-xs text-[#f4efe4]/45 transition hover:text-[#f4efe4]/80">
              <RefreshCw className={cx("h-3.5 w-3.5", fetching && "animate-spin")} strokeWidth={1.6} /> {t("dashboard.ops.updated", { time: updated })}
            </button>
          </div>
        </div>

        {/* Right: the orbit (from md up) */}
        <div className="relative hidden min-h-[380px] md:block">
          <div aria-hidden className="salon-halo absolute left-1/2 top-[53%] h-[340px] w-[340px] -translate-x-1/2 -translate-y-1/2 rounded-full" />
          <svg aria-hidden className="absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none">
            <defs>
              <linearGradient id="salon-line" x1="0" x2="1">
                <stop offset="0" stopColor="#c9a96e" stopOpacity="0.05" />
                <stop offset="0.5" stopColor="#c9a96e" stopOpacity="0.45" />
                <stop offset="1" stopColor="#c9a96e" stopOpacity="0.05" />
              </linearGradient>
            </defs>
            {[28, 18, 9].map((r, i) => (
              <ellipse key={r} cx="50" cy="53" rx={r} ry={r * 1.18} fill="none" stroke="#c9a96e" strokeOpacity={[0.28, 0.16, 0.12][i]} strokeWidth="1"
                vectorEffect="non-scaling-stroke" strokeDasharray={i === 1 ? "1 4" : undefined} />
            ))}
            {lights.map((l, i) => {
              const p = SPOTS[i]!;
              const d = `M50 53 L ${p.x} ${p.y}`;
              return (
                <g key={l.key}>
                  <path d={d} stroke="url(#salon-line)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                  {l.tone !== "off" && (
                    <path d={d} stroke={JEWEL[l.tone]} strokeWidth="1.6" strokeLinecap="round" vectorEffect="non-scaling-stroke"
                      pathLength={100} className={cx("salon-pulse", l.tone === "bad" && "salon-pulse-fast")} style={{ animationDelay: `${i * 0.7}s` }} />
                  )}
                </g>
              );
            })}
          </svg>

          {/* Core emblem */}
          <div className="absolute left-1/2 top-[53%] -translate-x-1/2 -translate-y-1/2">
            <div className="salon-core flex h-[88px] w-[88px] flex-col items-center justify-center rounded-full">
              <span className="font-display text-[1.6rem] leading-none text-[#f8f4ea]">{up}<span className="text-base text-[#c9a96e]">/{lights.length}</span></span>
              <span className="mt-1 text-[0.55rem] font-medium uppercase tracking-[0.28em] text-[#c9a96e]">{t("dashboard.ops.core")}</span>
            </div>
          </div>

          {/* Systems */}
          {lights.map((l, i) => {
            const p = SPOTS[i]!;
            return (
              <Link key={l.key} to={l.to} style={{ left: `${p.x}%`, top: `${p.y}%` }}
                className={cx("group absolute flex -translate-y-1/2 items-center gap-3",
                  p.right ? "-translate-x-[18px]" : p.left ? "-translate-x-[calc(100%-18px)] flex-row-reverse text-right" : "-translate-x-1/2 flex-col-reverse !gap-1.5 text-center")}>
                <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#c9a96e]/40 bg-[#111217] transition group-hover:border-[#c9a96e]">
                  <l.icon className="h-4 w-4 text-[#e8dcc0]" strokeWidth={1.5} />
                  <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#111217]" style={{ background: JEWEL[l.tone] }} />
                </span>
                <span className="min-w-0">
                  <span className="block whitespace-nowrap text-[0.6rem] font-medium uppercase tracking-[0.22em] text-[#f4efe4]/50">{t(`dashboard.ops.light.${l.key}`)}</span>
                  <span className="font-display block whitespace-nowrap text-[0.95rem] italic" style={{ color: l.tone === "off" ? "#a8abb3" : JEWEL[l.tone] }}>{l.text}</span>
                </span>
              </Link>
            );
          })}
        </div>

        {/* Below md: the same systems as a list */}
        <ul className="divide-y divide-[#c9a96e]/15 border-t border-[#c9a96e]/15 px-7 md:hidden">
          {lights.map((l) => (
            <li key={l.key}>
              <Link to={l.to} className="flex items-center gap-3 py-3">
                <l.icon className="h-4 w-4 text-[#c9a96e]" strokeWidth={1.5} />
                <span className="min-w-0 flex-1 truncate text-sm text-[#f4efe4]/85">{t(`dashboard.ops.light.${l.key}`)}</span>
                <span className="font-display truncate text-sm italic" style={{ color: JEWEL[l.tone] }}>{l.text}</span>
                <ArrowUpRight className="h-3.5 w-3.5 text-[#f4efe4]/30" />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
