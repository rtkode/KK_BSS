import { CountText } from "@/app/CountUp";
import { ArrowUpRight, type LucideIcon } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { getLanguage } from "@/i18n";
import { cx } from "@/ui";

/** Number, byte, time and "5 min ago" formatting in the user's language. */
export function useFmt() {
  const lang = getLanguage();
  return useMemo(() => {
    const nf = new Intl.NumberFormat(lang);
    const compact = new Intl.NumberFormat(lang, { notation: "compact", maximumFractionDigits: 1 });
    const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
    return {
      num: (v: number) => nf.format(v),
      compact: (v: number) => (v >= 10000 ? compact.format(v) : nf.format(v)),
      bytes: (v: number | null | undefined) => {
        if (v == null) return "—";
        const u = ["B", "KB", "MB", "GB", "TB"];
        let i = 0;
        let n = v;
        while (n >= 1024 && i < u.length - 1) { n /= 1024; i += 1; }
        return `${new Intl.NumberFormat(lang, { maximumFractionDigits: n < 10 ? 1 : 0 }).format(n)} ${u[i]}`;
      },
      time: (d: string | Date) => new Date(d).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" }),
      day: (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(lang, { day: "numeric", month: "short" }),
      hour: (d: string) => new Date(d).toLocaleTimeString(lang, { hour: "numeric" }),
      ago: (d: string | null | undefined) => {
        if (!d) return "—";
        const s = (Date.now() - new Date(d).getTime()) / 1000;
        if (Math.abs(s) < 60) return rtf.format(0, "second");
        if (Math.abs(s) < 3600) return rtf.format(-Math.round(s / 60), "minute");
        if (Math.abs(s) < 86400) return rtf.format(-Math.round(s / 3600), "hour");
        return rtf.format(-Math.round(s / 86400), "day");
      },
    };
  }, [lang]);
}

export function Panel({ title, icon: Icon, note, action, children, className }: {
  title: string; icon: LucideIcon; note?: ReactNode; action?: { label: string; to: string }; children: ReactNode; className?: string;
}) {
  return (
    <section className={cx("shadow-card flex flex-col rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-5", className)}>
      <header className="mb-4 flex items-center gap-2">
        <Icon className="h-4 w-4 text-slate-400" />
        <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
        {note && <span className="truncate text-xs text-slate-400">· {note}</span>}
        {action && (
          <Link to={action.to} className="ml-auto inline-flex shrink-0 items-center gap-0.5 text-xs font-medium text-brand-ink opacity-80 hover:opacity-100">
            {action.label} <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        )}
      </header>
      {children}
    </section>
  );
}

export type Tone = "ok" | "warn" | "bad" | "off";
export const TONE: Record<Tone, { dot: string; text: string; soft: string }> = {
  ok: { dot: "bg-emerald-500", text: "text-emerald-700", soft: "bg-emerald-50 ring-emerald-200/70" },
  warn: { dot: "bg-amber-500", text: "text-amber-700", soft: "bg-amber-50 ring-amber-200/70" },
  bad: { dot: "bg-red-500", text: "text-red-700", soft: "bg-red-50 ring-red-200/70" },
  off: { dot: "bg-slate-300", text: "text-slate-500", soft: "bg-slate-50 ring-slate-200/70" },
};

export function Dot({ tone, pulse }: { tone: Tone; pulse?: boolean }) {
  return (
    <span className="relative inline-flex h-2.5 w-2.5 shrink-0">
      {pulse && <span className={cx("absolute inset-0 animate-ping rounded-full opacity-60 motion-reduce:animate-none", TONE[tone].dot)} />}
      <span className={cx("relative inline-flex h-2.5 w-2.5 rounded-full", TONE[tone].dot)} />
    </span>
  );
}

/** The colour a KPI tile is themed in (see `.kpi-*` in index.css). */
export type KpiHue = "indigo" | "sky" | "teal" | "emerald" | "violet" | "amber" | "blue" | "rose" | "orange";

/** The themed card a KPI sits in: tinted corner, top bar in its hue, faint watermark of its icon. */
export function KpiCard({ icon: Icon, hue, label, to, hero, children }: {
  icon: LucideIcon; hue: KpiHue; label: string; to: string; hero?: boolean; children: ReactNode;
}) {
  return (
    <Link to={to} className={cx("kpi-tile shadow-card group flex min-w-0 flex-col rounded-2xl border bg-white p-4 transition hover:-translate-y-0.5", `kpi-${hue}`, hero && "kpi-hero")}>
      <Icon aria-hidden className="kpi-mark" strokeWidth={1.5} />
      <div className="flex items-center justify-between gap-2">
        <p className="line-clamp-2 min-w-0 text-[0.7rem] font-semibold uppercase leading-tight tracking-[0.12em] text-slate-500">{label}</p>
        <span className="kpi-chip flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"><Icon className="h-4 w-4" /></span>
      </div>
      {children}
    </Link>
  );
}

/** A KPI tile: big number, what it counts, and one line of context. */
export function Kpi({ icon, label, value, sub, to, hue }: {
  icon: LucideIcon; label: string; value: string; sub: ReactNode; to: string; hue: KpiHue;
}) {
  return (
    <KpiCard icon={icon} hue={hue} label={label} to={to}>
      <p className="kpi-value font-display mt-2 truncate text-[1.7rem] leading-none tabular-nums text-slate-900"><CountText text={value} /></p>
      <div className="mt-2 truncate text-xs text-slate-500">{sub}</div>
    </KpiCard>
  );
}

export type Series = { key: string; label: string; color: string };

/**
 * Grouped or stacked columns with a hover readout. Values are drawn on one axis from zero;
 * the readout above the chart names the hovered column and every series' value.
 */
export function Columns({ points, series, label, stacked, height = 140, ariaLabel }: {
  points: Record<string, number | string>[]; series: Series[]; label: (p: Record<string, number | string>) => string;
  stacked?: boolean; height?: number; ariaLabel: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...points.map((p) => (stacked ? series.reduce((a, s) => a + Number(p[s.key] ?? 0), 0) : Math.max(...series.map((s) => Number(p[s.key] ?? 0))))));
  const shown = hover ?? points.length - 1;
  const cur = points[shown];
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="font-medium text-slate-700">{cur ? label(cur) : ""}</span>
        {series.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-1.5 text-slate-500">
            <span className="h-2 w-2 rounded-sm" style={{ background: s.color }} />
            {s.label}
            <b className="font-semibold tabular-nums text-slate-900">{cur ? Number(cur[s.key] ?? 0) : 0}</b>
          </span>
        ))}
      </div>
      <div role="img" aria-label={ariaLabel} className="relative flex items-end gap-[3px] border-b border-slate-200" style={{ height }} onMouseLeave={() => setHover(null)}>
        {[0.5, 1].map((g) => <div key={g} aria-hidden className="pointer-events-none absolute inset-x-0 border-t border-dashed border-slate-100" style={{ bottom: `${g * 100}%` }} />)}
        {points.map((p, i) => (
          <div key={i} onMouseEnter={() => setHover(i)} className={cx("relative flex h-full min-w-0 flex-1 items-end justify-center gap-[2px] rounded-t transition", i === shown && "bg-slate-50")}>
            {stacked ? (
              <div className="flex w-full max-w-[18px] flex-col-reverse gap-[2px]">
                {series.map((s) => {
                  const v = Number(p[s.key] ?? 0);
                  return v > 0 ? <div key={s.key} className="w-full rounded-[3px]" style={{ height: `${(v / max) * (height - 4)}px`, background: s.color }} /> : null;
                })}
              </div>
            ) : series.map((s) => {
              const v = Number(p[s.key] ?? 0);
              return <div key={s.key} className="w-full max-w-[10px] rounded-t-[3px]" style={{ height: `${Math.max(v ? 3 : 0, (v / max) * (height - 4))}px`, background: s.color }} />;
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

/** A slim proportional bar with a legend underneath. */
export function Split({ parts, total }: { parts: { label: string; value: number; color: string }[]; total: number }) {
  const fmt = useFmt();
  const shown = parts.filter((p) => p.value > 0);
  return (
    <div>
      <div className="flex h-2.5 gap-[2px] overflow-hidden rounded-full bg-slate-100">
        {shown.map((p) => <div key={p.label} title={`${p.label}: ${fmt.num(p.value)}`} style={{ width: `${(100 * p.value) / Math.max(1, total)}%`, background: p.color }} />)}
      </div>
      <ul className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
        {parts.map((p) => (
          <li key={p.label} className="flex min-w-0 items-center gap-1.5 text-slate-500">
            <span className="h-2 w-2 shrink-0 rounded-sm" style={{ background: p.color }} />
            <span className="truncate">{p.label}</span>
            <b className="ml-auto font-semibold tabular-nums text-slate-800">{fmt.num(p.value)}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Score ring 0-100. */
export function Ring({ value, tone, size = 76 }: { value: number | null; tone: Tone; size?: number }) {
  const r = (size - 10) / 2;
  const c = 2 * Math.PI * r;
  const color = { ok: "#10b981", warn: "#f59e0b", bad: "#ef4444", off: "#cbd5e1" }[tone];
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0" aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#f1f5f9" strokeWidth={8} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={8} strokeLinecap="round"
        strokeDasharray={`${(c * (value ?? 0)) / 100} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      <text x="50%" y="50%" dominantBaseline="central" textAnchor="middle" className="fill-slate-900 text-[1.1rem] font-semibold">{value ?? "—"}</text>
    </svg>
  );
}
