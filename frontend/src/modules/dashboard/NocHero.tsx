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

/**
 * The dashboard's opening panel: an ink-and-champagne "operations salon". Each system is a row in
 * a gold-ruled register, set over faint signal waves. Typography is serif and spacious, and motion is slow and quiet.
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

        {/* Right: the system register, over faint signal waves */}
        <div className="relative px-6 pb-7 sm:px-10 lg:py-10 lg:pl-0">
          <svg aria-hidden className="pointer-events-none absolute -bottom-10 -right-10 h-[460px] w-[460px] text-[#c9a96e]" viewBox="0 0 200 200">
            {[30, 55, 80, 105, 130, 155, 180].map((r, i) => (
              <circle key={r} cx="200" cy="200" r={r} fill="none" stroke="currentColor" strokeOpacity={0.22 - i * 0.025} strokeWidth="0.5" />
            ))}
            <circle cx="200" cy="200" r="5" fill="currentColor" fillOpacity="0.5" />
          </svg>
          <div className="relative rounded-[22px] border border-[#c9a96e]/20 bg-white/[0.025] p-2 backdrop-blur-sm">
            <div className="flex items-baseline justify-between px-4 pb-2 pt-3">
              <span className="text-[0.64rem] font-medium uppercase tracking-[0.28em] text-[#c9a96e]">{t("dashboard.ops.systems")}</span>
              <span className="font-display text-lg text-[#f8f4ea]">{up}<span className="text-sm text-[#c9a96e]"> / {lights.length}</span></span>
            </div>
            <ul>
              {lights.map((l, i) => (
                <li key={l.key}>
                  <Link to={l.to} className={cx("group flex items-center gap-4 rounded-2xl px-4 py-3 transition hover:bg-white/[0.04]", i > 0 && "border-t border-[#c9a96e]/10")}>
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#c9a96e]/35 bg-[#111217] transition group-hover:border-[#c9a96e]/80">
                      <l.icon className="h-4 w-4 text-[#e8dcc0]" strokeWidth={1.5} />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-sm text-[#f4efe4]/85">{t(`dashboard.ops.light.${l.key}`)}</span>
                    <span className="font-display truncate text-[0.95rem] italic" style={{ color: l.tone === "off" ? "#a8abb3" : JEWEL[l.tone] }}>{l.text}</span>
                    <span className="relative flex h-3 w-3 shrink-0 items-center justify-center">
                      {l.tone !== "off" && <span className="absolute inset-0 rounded-full opacity-30 blur-[3px]" style={{ background: JEWEL[l.tone] }} />}
                      <span className="relative h-2 w-2 rounded-full" style={{ background: JEWEL[l.tone] }} />
                    </span>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[#f4efe4]/25 transition group-hover:text-[#c9a96e]" />
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}
