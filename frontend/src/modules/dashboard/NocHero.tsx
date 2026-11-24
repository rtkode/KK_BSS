import { RefreshCw, type LucideIcon } from "lucide-react";
import { Fragment } from "react";
import { Link } from "react-router-dom";
import { getLanguage, useT } from "@/i18n";
import { cx } from "@/ui";
import type { Tone } from "./widgets";

export type Light = { key: string; icon: LucideIcon; tone: Tone; text: string; to: string };
export type Station = { key: string; icon: LucideIcon; value: string; label: string; sub: string; tone: Tone; to: string };
export type Quick = { key: string; to: string; icon: LucideIcon };

// Muted, jewel-like status colours that sit well on ink and gold.
const JEWEL: Record<Tone, string> = { ok: "#9fd3b1", warn: "#e2c07a", bad: "#e59a8c", off: "#7c808c" };

/**
 * The dashboard's opening panel: the business as one flow. SIMs come from suppliers, sit in
 * stock, go to partners and end up in service with subscribers; each stage is a station on a
 * gold line, and a soft light travels along it. The systems that keep it running (database,
 * partner API, email) sit in a quiet line at the foot.
 */
export function NocHero({ name, overall, stations, health, quick, updated, fetching, onRefresh }: {
  name: string; overall: Tone; stations: Station[]; health: Light[]; quick: Quick[]; updated: string; fetching: boolean; onRefresh: () => void;
}) {
  const t = useT();
  const h = new Date().getHours();
  const hello = h < 12 ? "dashboard.morning" : h < 18 ? "dashboard.afternoon" : "dashboard.evening";

  return (
    <section className="salon relative overflow-hidden rounded-[28px] text-[#f4efe4]">
      <div aria-hidden className="salon-grain absolute inset-0" />
      <div aria-hidden className="pointer-events-none absolute inset-[10px] rounded-[20px] ring-1 ring-[#c9a96e]/20" />
      <svg aria-hidden className="pointer-events-none absolute -right-16 -top-24 h-[420px] w-[420px] text-[#c9a96e]" viewBox="0 0 200 200">
        {[30, 55, 80, 105, 130, 155].map((r, i) => (
          <circle key={r} cx="200" cy="0" r={r} fill="none" stroke="currentColor" strokeOpacity={0.2 - i * 0.028} strokeWidth="0.5" />
        ))}
      </svg>

      <div className="relative px-6 pb-6 pt-7 sm:px-10 sm:pt-9">
        {/* Greeting and actions */}
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
          <div className="min-w-0">
            <p className="flex items-center gap-3 text-[0.68rem] font-medium uppercase tracking-[0.32em] text-[#c9a96e]">
              <span className="h-px w-8 bg-gradient-to-r from-transparent to-[#c9a96e]" />
              {t("dashboard.ops.title")}
            </p>
            <h1 className="font-display mt-3 text-[2.2rem] font-normal leading-[1.08] tracking-[-0.01em] text-[#f8f4ea]">{t(hello, { name })}</h1>
            <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[#f4efe4]/55">
              {new Date().toLocaleDateString(getLanguage(), { weekday: "long", day: "numeric", month: "long" })}
              <span className="h-1 w-1 rounded-full bg-[#c9a96e]/60" />
              <span className="inline-flex items-center gap-2 text-[#f8f4ea]">
                <span className="relative flex h-4 w-4 items-center justify-center">
                  <span className="salon-breathe absolute inset-0 rounded-full" style={{ background: JEWEL[overall] }} />
                  <span className="relative h-1.5 w-1.5 rounded-full" style={{ background: JEWEL[overall] }} />
                </span>
                {t(`dashboard.ops.overall.${overall}`)}
              </span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {quick.map((a, i) => (
              <Link key={a.to} to={a.to}
                className={cx("inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm transition",
                  i === 0 ? "salon-gold font-medium text-[#1a1610] hover:brightness-110" : "border border-[#c9a96e]/35 text-[#f4efe4]/90 hover:border-[#c9a96e]/70 hover:bg-[#c9a96e]/10")}>
                <a.icon className={cx("h-4 w-4", i === 0 ? "text-[#1a1610]/80" : "text-[#c9a96e]")} strokeWidth={1.6} />
                {t(`dashboard.ops.quick.${a.key}`)}
              </Link>
            ))}
          </div>
        </div>

        {/* The service chain */}
        <div className="mt-9">
          <p className="mb-5 text-[0.62rem] font-medium uppercase tracking-[0.3em] text-[#f4efe4]/40">{t("dashboard.ops.chain")}</p>
          <ol className="grid grid-cols-2 gap-x-4 gap-y-7 md:grid-cols-[auto_minmax(2rem,1fr)_auto_minmax(2rem,1fr)_auto_minmax(2rem,1fr)_auto] md:items-start md:gap-y-0">
            {stations.map((s, i) => (
              <Fragment key={s.key}>
                {i > 0 && (
                  <li aria-hidden className="hidden px-4 pt-[27px] md:block lg:px-6">
                    <svg viewBox="0 0 80 8" className="h-2 w-full overflow-visible" preserveAspectRatio="none">
                      <line x1="0" y1="4" x2="76" y2="4" stroke="#c9a96e" strokeOpacity="0.35" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                      <line x1="0" y1="4" x2="76" y2="4" stroke="#ecd9a8" strokeWidth="1.5" pathLength={100} className="salon-run" style={{ animationDelay: `${i * 0.9}s` }} vectorEffect="non-scaling-stroke" />
                      <path d="M74 1 L79 4 L74 7" fill="none" stroke="#c9a96e" strokeOpacity="0.7" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                    </svg>
                  </li>
                )}
                <li>
                  <Link to={s.to} className="group flex flex-col items-start">
                    <span className="flex items-center gap-3">
                      <span className="relative flex h-14 w-14 shrink-0 items-center justify-center rounded-full border border-[#c9a96e]/40 bg-[#111217] shadow-[0_0_0_6px_rgba(201,169,110,0.05)] transition group-hover:border-[#c9a96e]">
                        <s.icon className="h-5 w-5 text-[#e8dcc0]" strokeWidth={1.4} />
                        <span className="absolute right-0.5 top-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#111217]" style={{ background: JEWEL[s.tone] }} />
                      </span>
                      <span className="font-display text-[2.1rem] font-normal leading-none tabular-nums text-[#f8f4ea]">{s.value}</span>
                    </span>
                    <span className="mt-3 text-[0.66rem] font-medium uppercase tracking-[0.2em] text-[#c9a96e]">{s.label}</span>
                    <span className="mt-1 text-[0.8rem] leading-snug text-[#f4efe4]/55">{s.sub}</span>
                  </Link>
                </li>
              </Fragment>
            ))}
          </ol>
        </div>

        {/* Health line */}
        <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-[#c9a96e]/15 pt-4 text-sm">
          {health.map((l) => (
            <Link key={l.key} to={l.to} className="group inline-flex items-center gap-2">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: JEWEL[l.tone], boxShadow: l.tone === "off" ? undefined : `0 0 8px ${JEWEL[l.tone]}` }} />
              <span className="text-[#f4efe4]/60 transition group-hover:text-[#f4efe4]">{t(`dashboard.ops.light.${l.key}`)}</span>
              <span className="font-display italic" style={{ color: l.tone === "off" ? "#a8abb3" : JEWEL[l.tone] }}>{l.text}</span>
            </Link>
          ))}
          <button type="button" onClick={onRefresh} className="ml-auto inline-flex items-center gap-1.5 text-xs text-[#f4efe4]/40 transition hover:text-[#f4efe4]/80">
            <RefreshCw className={cx("h-3.5 w-3.5", fetching && "animate-spin")} strokeWidth={1.6} /> {t("dashboard.ops.updated", { time: updated })}
          </button>
        </div>
      </div>
    </section>
  );
}
