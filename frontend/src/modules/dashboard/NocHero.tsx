import { Signature } from "@/app/Signature";
import { CountText } from "@/app/CountUp";
import { RefreshCw, type LucideIcon } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { getLanguage, useT } from "@/i18n";
import { cx } from "@/ui";
import type { Me } from "@/api/client";
import type { Tone } from "./widgets";
import { themeDef, themeMode } from "@/app/themes";

export type Light = { key: string; icon: LucideIcon; tone: Tone; text: string; to: string };
export type Station = { key: string; icon: LucideIcon; value: string; label: string; sub: string; tone: Tone; to: string };
export type Quick = { key: string; to: string; icon: LucideIcon };

// Status colours come from the look (see .salon[data-look] in index.css).
const JEWEL: Record<Tone, string> = { ok: "var(--s-ok)", warn: "var(--s-warn)", bad: "var(--s-bad)", off: "var(--s-off)" };

/**
 * Six looks for the dashboard's opening panel. Each has its own colours and its own layout:
 * Ivory is a flow from supplier to subscriber, Pearl a row of tiles, Sage an editorial spread,
 * Rosé a centred composition with rings, Midnight a route map running down the side, and Mono
 * the plainest: black on white tiles with no colour.
 */
export const BANNER_STYLES = ["ivory", "pearl", "sage", "rose", "midnight", "mono"] as const;
export type BannerStyle = (typeof BANNER_STYLES)[number];
/** The banner a person gets until they pick one: ivory, midnight on a dark theme,
 * pearl on the Tele and telko.lab themes (index.css paints pearl and midnight in their colours). */
export const defaultBanner = (theme: string | null | undefined): BannerStyle =>
  themeMode(themeDef(theme)) === "dark" ? "midnight" : theme === "tele" || theme === "telko" ? "pearl" : "ivory";
/** The look and size this person picked; the default look follows the theme they see (their own,
 * else the account's), as My appearance shows it. */
export const bannerOf = (me: Me, accountTheme: string | null | undefined): { look: BannerStyle; size: BannerSize } => ({
  look: (me.appearance?.dashboard_style as BannerStyle | null | undefined) ?? defaultBanner(me.appearance?.theme ?? accountTheme),
  size: (me.appearance?.dashboard_size as BannerSize | null | undefined) ?? "full",
});
/** Full shows the look's whole layout; compact folds it into one slim band. */
export const BANNER_SIZES = ["full", "compact"] as const;
export type BannerSize = (typeof BANNER_SIZES)[number];

type Props = {
  look?: BannerStyle; size?: BannerSize; name: string; overall?: Tone; stations: Station[]; health: Light[]; quick: Quick[];
  updated: string; fetching: boolean; onRefresh: () => void;
  /** Left out: the platform's wording. `status` replaces the system status line (null: none). */
  eyebrow?: string; caption?: string; status?: string | null;
};

export function NocHero(p: Props) {
  const look = p.look ?? "ivory";
  const compact = p.size === "compact";
  const Layout = compact ? Compact : { ivory: Chain, pearl: Tiles, sage: Editorial, rose: Rings, midnight: Route, mono: Tiles }[look];
  return (
    <section data-look={look} className={cx("salon relative overflow-hidden", compact ? "rounded-[20px]" : "rounded-[28px]")}>
      <div aria-hidden className="salon-grain absolute inset-0" />
      <div aria-hidden className={cx("pointer-events-none absolute ring-1 ring-[var(--s-frame)]", compact ? "inset-[6px] rounded-[15px]" : "inset-[10px] rounded-[20px]")} />
      {look !== "mono" && <Waves corner={look === "rose" ? "both" : look === "sage" ? "left" : "right"} small={compact} />}
      <div className={cx("relative", compact ? "px-5 py-4 sm:px-7" : "px-6 pb-6 pt-7 sm:px-10 sm:pt-9")}>
        <Layout {...p} look={look} />
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- the five layouts */

// Ivory: four stations on a line, from supplier to subscriber.
function Chain(p: Props) {
  const t = useT();
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
        <Intro {...p} />
        <QuickRow quick={p.quick} />
      </div>
      {p.stations.length > 0 && <div className="mt-9">
        <Caption>{p.caption ?? t("dashboard.ops.chain")}</Caption>
        <ol className="grid grid-cols-2 gap-x-4 gap-y-7 md:grid-cols-[auto_minmax(2rem,1fr)_auto_minmax(2rem,1fr)_auto_minmax(2rem,1fr)_auto] md:items-start md:gap-y-0">
          {p.stations.map((s, i) => (
            <Fragment key={s.key}>
              {i > 0 && (
                <li aria-hidden className="hidden px-4 pt-[27px] md:block lg:px-6">
                  <svg viewBox="0 0 80 8" className="h-2 w-full overflow-visible" preserveAspectRatio="none">
                    <line x1="0" y1="4" x2="76" y2="4" stroke="var(--s-accent)" strokeOpacity="0.4" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                    <line x1="0" y1="4" x2="76" y2="4" stroke="var(--s-run)" strokeWidth="1.5" pathLength={100} className="salon-run" style={{ animationDelay: `${i * 0.9}s` }} vectorEffect="non-scaling-stroke" />
                    <path d="M74 1 L79 4 L74 7" fill="none" stroke="var(--s-accent)" strokeOpacity="0.8" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                  </svg>
                </li>
              )}
              <li>
                <Link to={s.to} className="group flex flex-col items-start">
                  <span className="flex items-center gap-3">
                    <Medal s={s} />
                    <Big><CountText text={s.value} /></Big>
                  </span>
                  <Label className="mt-3">{s.label}</Label>
                  <Sub>{s.sub}</Sub>
                </Link>
              </li>
            </Fragment>
          ))}
        </ol>
      </div>}
      <HealthRow {...p} className="mt-8 border-t border-[var(--s-rule)] pt-4" />
    </>
  );
}

// Pearl: crisp tiles, each with a status bar along its top edge.
function Tiles(p: Props) {
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div>
          <Intro {...p} />
          <QuickRow quick={p.quick} className="mt-5" />
        </div>
        <div className="flex flex-col items-start gap-2 sm:items-end">
          {p.health.map((l) => <HealthChip key={l.key} l={l} />)}
          <Refresh {...p} />
        </div>
      </div>
      <ol className={cx("grid grid-cols-2 gap-3 lg:grid-cols-4", p.stations.length > 0 && "mt-8")}>
        {p.stations.map((s) => (
          <li key={s.key}>
            <Link to={s.to} className="salon-tile group relative block overflow-hidden rounded-2xl p-4 transition hover:-translate-y-0.5">
              <span aria-hidden className="absolute inset-x-0 top-0 h-1" style={{ background: JEWEL[s.tone] }} />
              <span className="flex items-center justify-between">
                <Label>{s.label}</Label>
                <s.icon className="h-4 w-4 text-[var(--s-icon)]" strokeWidth={1.5} />
              </span>
              <Big className="mt-3 block"><CountText text={s.value} /></Big>
              <Sub>{s.sub}</Sub>
            </Link>
          </li>
        ))}
      </ol>
    </>
  );
}

// Sage: a magazine spread, the words on the left and four large figures on the right.
function Editorial(p: Props) {
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-12">
      <div className="flex flex-col">
        <Intro {...p} large />
        <QuickRow quick={p.quick} className="mt-6" />
        {p.health.length > 0 && <ul className="mt-7 space-y-2 border-t border-[var(--s-rule)] pt-4 text-sm">
          {p.health.map((l) => <li key={l.key}><HealthItem l={l} /></li>)}
        </ul>}
        <Refresh {...p} className="mt-3 self-start" />
      </div>
      <ol className="grid grid-cols-2 self-center">
        {p.stations.map((s, i) => (
          <li key={s.key} className={cx("p-5", i % 2 === 1 && "border-l border-[var(--s-rule)]", i > 1 && "border-t border-[var(--s-rule)]")}>
            <Link to={s.to} className="group block">
              <span className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full" style={{ background: JEWEL[s.tone] }} />
                <Label>{s.label}</Label>
              </span>
              <Big className="mt-3 block text-[3rem]"><CountText text={s.value} /></Big>
              <Sub>{s.sub}</Sub>
            </Link>
          </li>
        ))}
      </ol>
    </div>
  );
}

// Rosé: centred, with each figure held in a ring that takes its status colour.
function Rings(p: Props) {
  const t = useT();
  return (
    <div className="flex flex-col items-center text-center">
      <Intro {...p} center />
      <QuickRow quick={p.quick} className="mt-5 justify-center" />
      <ol className={cx("grid w-full grid-cols-2 justify-center gap-y-8 md:grid-cols-[repeat(auto-fit,minmax(0,14rem))]", p.stations.length > 0 && "mt-9")}>
        {p.stations.map((s) => (
          <li key={s.key}>
            <Link to={s.to} className="group flex flex-col items-center">
              <span className="salon-ring relative flex h-28 w-28 flex-col items-center justify-center rounded-full transition group-hover:scale-[1.03]"
                style={{ ["--ring" as string]: JEWEL[s.tone] }}>
                <s.icon className="h-4 w-4 text-[var(--s-icon)]" strokeWidth={1.5} />
                <span className="font-display mt-1 text-[1.75rem] leading-none tabular-nums text-[var(--s-text)]"><CountText text={s.value} /></span>
              </span>
              <Label className="mt-3">{s.label}</Label>
              <Sub className="max-w-[12rem]">{s.sub}</Sub>
            </Link>
          </li>
        ))}
      </ol>
      <div className="mt-8 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm">
        {p.health.map((l) => <HealthItem key={l.key} l={l} />)}
      </div>
      <Refresh {...p} className="mt-3" />
      <span className="sr-only">{p.caption ?? t("dashboard.ops.chain")}</span>
    </div>
  );
}

// Midnight: a route map running down the right, stops lit by status.
function Route(p: Props) {
  const t = useT();
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-14">
      <div className="flex flex-col">
        <Intro {...p} large />
        <QuickRow quick={p.quick} className="mt-6" />
        <div className="mt-auto pt-8">
          {p.health.length > 0 && <>
            <Caption>{t("dashboard.ops.systemsLabel")}</Caption>
            <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">{p.health.map((l) => <HealthItem key={l.key} l={l} />)}</div>
          </>}
          <Refresh {...p} className="mt-3" />
        </div>
      </div>
      {p.stations.length > 0 && <div>
        <Caption>{p.caption ?? t("dashboard.ops.chain")}</Caption>
        <ol className="relative">
          <svg aria-hidden className="absolute bottom-7 left-[27px] top-7 w-1 overflow-visible" preserveAspectRatio="none" viewBox="0 0 2 100">
            <line x1="1" y1="0" x2="1" y2="100" stroke="var(--s-accent)" strokeOpacity="0.35" strokeWidth="1" vectorEffect="non-scaling-stroke" />
            <line x1="1" y1="0" x2="1" y2="100" stroke="var(--s-run)" strokeWidth="1.5" pathLength={100} className="salon-run" vectorEffect="non-scaling-stroke" />
          </svg>
          {p.stations.map((s) => (
            <li key={s.key} className="relative py-2">
              <Link to={s.to} className="group flex items-center gap-4">
                <Medal s={s} />
                <Big className="w-28 shrink-0 text-right text-[1.9rem]"><CountText text={s.value} /></Big>
                <span className="min-w-0">
                  <Label>{s.label}</Label>
                  <Sub className="mt-0.5 truncate">{s.sub}</Sub>
                </span>
              </Link>
            </li>
          ))}
        </ol>
      </div>}
    </div>
  );
}

// Compact: any look folded into one slim band. Greeting and actions on top, the four
// figures and system health in a single line below, each figure drawn in the look's manner.
function Compact(p: Props) {
  const t = useT();
  const h = new Date().getHours();
  const hello = h < 12 ? "dashboard.morning" : h < 18 ? "dashboard.afternoon" : "dashboard.evening";
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
          <h1 className="font-display text-[1.4rem] font-normal leading-tight text-[var(--s-text)]"><Signature>{t(hello, { name: p.name })}</Signature></h1>
          <span className="inline-flex items-center gap-2 text-sm text-[var(--s-muted)]">
            {p.overall ? <>
              <span className="relative flex h-3.5 w-3.5 items-center justify-center self-center">
                <span className="salon-breathe absolute inset-0 rounded-full" style={{ background: JEWEL[p.overall] }} />
                <span className="relative h-1.5 w-1.5 rounded-full" style={{ background: JEWEL[p.overall] }} />
              </span>
              {t(`dashboard.ops.overall.${p.overall}`)}
            </> : [p.eyebrow, p.status].filter(Boolean).join(" · ")}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <QuickRow quick={p.quick} small />
          <Refresh {...p} />
        </div>
      </div>
      {(p.stations.length > 0 || p.health.length > 0) && <div className="mt-3.5 flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-[var(--s-rule)] pt-3.5">
        <ol className="flex flex-wrap items-center gap-x-5 gap-y-3" aria-label={p.caption ?? t("dashboard.ops.chain")}>
          {p.stations.map((s, i) => (
            <Fragment key={s.key}>
              {i > 0 && p.look === "ivory" && <li aria-hidden className="hidden h-px w-5 bg-[var(--s-accent)] opacity-50 sm:block" />}
              <li><MiniStation s={s} look={p.look ?? "ivory"} /></li>
            </Fragment>
          ))}
        </ol>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs lg:ml-auto">
          {p.health.map((l) => <HealthItem key={l.key} l={l} />)}
        </div>
      </div>}
    </>
  );
}

function MiniStation({ s, look }: { s: Station; look: BannerStyle }) {
  // Figure over label, so four stations and the health line share one row.
  const text = (
    <span className="flex flex-col">
      <span className="font-display text-[1.3rem] leading-none tabular-nums text-[var(--s-text)]"><CountText text={s.value} /></span>
      <span className="mt-1 text-[0.58rem] font-medium uppercase tracking-[0.16em] text-[var(--s-accent)]">{s.label}</span>
    </span>
  );
  if (look === "pearl") {
    return (
      <Link to={s.to} title={s.sub} className="salon-tile relative flex items-center gap-2.5 overflow-hidden rounded-xl py-2 pl-3 pr-3.5 transition hover:-translate-y-0.5">
        <span aria-hidden className="absolute inset-y-0 left-0 w-1" style={{ background: JEWEL[s.tone] }} />
        <s.icon className="h-4 w-4 text-[var(--s-icon)]" strokeWidth={1.5} />
        {text}
      </Link>
    );
  }
  if (look === "rose") {
    return (
      <Link to={s.to} title={s.sub} className="group flex items-center gap-2.5">
        <span className="salon-ring flex h-9 w-9 items-center justify-center rounded-full transition group-hover:scale-105" style={{ ["--ring" as string]: JEWEL[s.tone] }}>
          <s.icon className="h-3.5 w-3.5 text-[var(--s-icon)]" strokeWidth={1.5} />
        </span>
        {text}
      </Link>
    );
  }
  if (look === "sage") {
    return (
      <Link to={s.to} title={s.sub} className="group flex items-center gap-2">
        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: JEWEL[s.tone] }} />
        {text}
      </Link>
    );
  }
  // Ivory and Midnight: a small medal with its status jewel.
  return (
    <Link to={s.to} title={s.sub} className="group flex items-center gap-2.5">
      <span className="salon-medal relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full">
        <s.icon className="h-4 w-4 text-[var(--s-icon)]" strokeWidth={1.4} />
        <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full ring-2 ring-[var(--s-medal)]" style={{ background: JEWEL[s.tone] }} />
      </span>
      {text}
    </Link>
  );
}

/* ---------------------------------------------------------------- shared pieces */

function Intro({ name, overall, eyebrow, status, large, center }: Props & { large?: boolean; center?: boolean }) {
  const t = useT();
  const h = new Date().getHours();
  const hello = h < 12 ? "dashboard.morning" : h < 18 ? "dashboard.afternoon" : "dashboard.evening";
  return (
    <div className={cx("min-w-0", center && "flex flex-col items-center")}>
      <p className="flex items-center gap-3 text-[0.68rem] font-medium uppercase tracking-[0.32em] text-[var(--s-accent)]">
        <span className="h-px w-8 bg-gradient-to-r from-transparent to-[var(--s-accent)]" />
        {eyebrow ?? t("dashboard.ops.title")}
        {center && <span className="h-px w-8 bg-gradient-to-l from-transparent to-[var(--s-accent)]" />}
      </p>
      <h1 className={cx("font-display mt-3 font-normal leading-[1.08] tracking-[-0.01em] text-[var(--s-text)]", large ? "text-[2.6rem]" : "text-[2.2rem]")}><Signature>{t(hello, { name })}</Signature></h1>
      <p className={cx("mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[var(--s-muted)]", center && "justify-center")}>
        {new Date().toLocaleDateString(getLanguage(), { weekday: "long", day: "numeric", month: "long" })}
        {(overall || status) && <span className="h-1 w-1 rounded-full bg-[var(--s-accent)]" />}
        {!overall && status && <span className="text-[var(--s-text)]">{status}</span>}
        {overall && <span className="inline-flex items-center gap-2 text-[var(--s-text)]">
          <span className="relative flex h-4 w-4 items-center justify-center">
            <span className="salon-breathe absolute inset-0 rounded-full" style={{ background: JEWEL[overall] }} />
            <span className="relative h-1.5 w-1.5 rounded-full" style={{ background: JEWEL[overall] }} />
          </span>
          {t(`dashboard.ops.overall.${overall}`)}
        </span>}
      </p>
    </div>
  );
}

function QuickRow({ quick, className, small }: { quick: Quick[]; className?: string; small?: boolean }) {
  const t = useT();
  return (
    <div className={cx("flex flex-wrap items-center gap-2.5", className)}>
      {quick.map((a, i) => (
        <Link key={a.to} to={a.to} className={cx("inline-flex items-center gap-2 rounded-full transition", small ? "px-3 py-1.5 text-xs" : "px-4 py-2 text-sm", i === 0 ? "salon-gold font-medium hover:brightness-105" : "salon-ghost")}>
          <a.icon className={cx("h-4 w-4", i === 0 ? "opacity-80" : "text-[var(--s-accent)]")} strokeWidth={1.6} />
          {t(`dashboard.ops.quick.${a.key}`)}
        </Link>
      ))}
    </div>
  );
}

function HealthRow(p: Props & { className?: string }) {
  return (
    <div className={cx("flex flex-wrap items-center gap-x-6 gap-y-2 text-sm", p.className)}>
      {p.health.map((l) => <HealthItem key={l.key} l={l} />)}
      <Refresh {...p} className="ml-auto" />
    </div>
  );
}

function HealthItem({ l }: { l: Light }) {
  const t = useT();
  return (
    <Link to={l.to} className="group inline-flex items-center gap-2">
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: JEWEL[l.tone], boxShadow: l.tone === "off" ? undefined : `0 0 8px ${JEWEL[l.tone]}` }} />
      <span className="text-[var(--s-muted)] transition group-hover:text-[var(--s-text)]">{t(`dashboard.ops.light.${l.key}`)}</span>
      <span className="font-display italic" style={{ color: JEWEL[l.tone] }}>{l.text}</span>
    </Link>
  );
}

function HealthChip({ l }: { l: Light }) {
  const t = useT();
  return (
    <Link to={l.to} className="salon-tile inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs">
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: JEWEL[l.tone] }} />
      <span className="text-[var(--s-muted)]">{t(`dashboard.ops.light.${l.key}`)}</span>
      <span className="font-medium" style={{ color: JEWEL[l.tone] }}>{l.text}</span>
    </Link>
  );
}

function Refresh({ updated, fetching, onRefresh, className }: Props & { className?: string }) {
  const t = useT();
  return (
    <button type="button" onClick={onRefresh} className={cx("inline-flex items-center gap-1.5 text-xs text-[var(--s-faint)] transition hover:text-[var(--s-text)]", className)}>
      <RefreshCw className={cx("h-3.5 w-3.5", fetching && "animate-spin")} strokeWidth={1.6} /> {t("dashboard.ops.updated", { time: updated })}
    </button>
  );
}

function Medal({ s }: { s: Station }) {
  return (
    <span className="salon-medal relative flex h-14 w-14 shrink-0 items-center justify-center rounded-full transition">
      <s.icon className="h-5 w-5 text-[var(--s-icon)]" strokeWidth={1.4} />
      <span className="absolute right-0.5 top-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[var(--s-medal)]" style={{ background: JEWEL[s.tone] }} />
    </span>
  );
}

const Big = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span className={cx("font-display text-[2.1rem] font-normal leading-none tabular-nums text-[var(--s-text)]", className)}>{children}</span>
);
const Label = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span className={cx("block text-[0.66rem] font-medium uppercase tracking-[0.2em] text-[var(--s-accent)]", className)}>{children}</span>
);
const Sub = ({ children, className }: { children: ReactNode; className?: string }) => (
  <span className={cx("mt-1 block text-[0.8rem] leading-snug text-[var(--s-muted)]", className)}>{children}</span>
);
const Caption = ({ children }: { children: ReactNode }) => (
  <p className="mb-5 text-[0.62rem] font-medium uppercase tracking-[0.3em] text-[var(--s-faint)]">{children}</p>
);

function Waves({ corner, small }: { corner: "right" | "left" | "both"; small?: boolean }) {
  const arcs = (cx: number) => [30, 55, 80, 105, 130, 155].map((r, i) => (
    <circle key={`${cx}-${r}`} cx={cx} cy="0" r={r} fill="none" stroke="currentColor" strokeOpacity={0.2 - i * 0.028} strokeWidth="0.5" />
  ));
  return (
    <>
      {corner !== "left" && <svg aria-hidden className={`pointer-events-none absolute -right-16 -top-24 ${small ? "h-[260px] w-[260px]" : "h-[420px] w-[420px]"} text-[var(--s-accent)]`} viewBox="0 0 200 200">{arcs(200)}</svg>}
      {corner !== "right" && <svg aria-hidden className={`pointer-events-none absolute -left-16 -top-24 ${small ? "h-[260px] w-[260px]" : "h-[420px] w-[420px]"} text-[var(--s-accent)]`} viewBox="0 0 200 200">{arcs(0)}</svg>}
    </>
  );
}
