import { useEffect, useId, useState, type ReactNode } from "react";
import { cx } from "@/ui";

export const INPUT = "block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 outline-none transition hover:border-slate-400 focus:border-brand focus:ring-2 focus:ring-brand/25 disabled:opacity-50";

export function Label({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return <label className={cx("block min-w-0", className)}><span className="mb-1 block truncate text-xs font-medium text-slate-600">{label}</span>{children}</label>;
}

/** A number that takes effect once it makes sense, so half-typed values don't jump the design. */
export function Num({ label, value, onChange, unit = "mm", min = -1000, max = 1000, step = 0.5, disabled, className }: {
  label: string; value: number; onChange: (v: number) => void; unit?: string; min?: number; max?: number; step?: number; disabled?: boolean; className?: string;
}) {
  const shown = String(Math.round(value * 100) / 100);
  const [draft, setDraft] = useState(shown);
  const [typing, setTyping] = useState(false);
  useEffect(() => { if (!typing) setDraft(shown); }, [shown, typing]);
  const put = (s: string) => { setDraft(s); const v = Number(s.replace(",", ".")); if (s.trim() && Number.isFinite(v) && v >= min && v <= max) onChange(v); };
  return (
    <Label label={label} className={className}>
      <span className="relative block">
        <input inputMode="decimal" aria-label={label} className={cx(INPUT, "pr-8 tabular-nums")} disabled={disabled} value={draft} onFocus={(e) => { setTyping(true); e.target.select(); }} onBlur={() => { setTyping(false); setDraft(shown); }}
          onChange={(e) => put(e.target.value)}
          onKeyDown={(e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); const v = Math.min(max, Math.max(min, Math.round((value + (e.key === "ArrowUp" ? step : -step) * (e.shiftKey ? 10 : 1)) * 100) / 100)); onChange(v); setDraft(String(v)); } }} />
        {unit && <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-xs text-slate-400">{unit}</span>}
      </span>
    </Label>
  );
}

export function Pick<T extends string | number>({ label, value, options, onChange, className }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void; className?: string }) {
  return (
    <Label label={label} className={className}>
      <select aria-label={label} className={INPUT} value={value} onChange={(e) => onChange(options.find(([v]) => String(v) === e.target.value)![0])}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
    </Label>
  );
}

export function Toggle({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-700">
      <input type="checkbox" className="mt-0.5 size-4 accent-[var(--brand-primary)]" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}{hint && <span className="block text-xs text-slate-500">{hint}</span>}</span>
    </label>
  );
}

const HEX = /^#[0-9a-f]{6}$/i;

/** A colour: the partner's own first, then any other. */
export function Colour({ label, value, onChange, brand, none }: { label: string; value: string | null; onChange: (v: string | null) => void; brand: string[]; none?: string }) {
  const id = useId();
  const [draft, setDraft] = useState(value ?? "");
  useEffect(() => setDraft(value ?? ""), [value]);
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-slate-600">{label}</label>
      <div className="flex flex-wrap items-center gap-1">
        <span className="relative size-8 shrink-0 overflow-hidden rounded-lg ring-1 ring-slate-300" style={value ? { background: value } : { background: "repeating-conic-gradient(#e2e8f0 0 25%, #fff 0 50%) 0 0 / 10px 10px" }}>
          <input type="color" aria-label={label} className="absolute -inset-2 h-14 w-14 cursor-pointer opacity-0" value={value ?? "#ffffff"} onChange={(e) => onChange(e.target.value.toUpperCase())} /></span>
        <input id={id} className={cx(INPUT, "!w-[5.3rem] !px-2 text-xs tabular-nums")} value={draft} placeholder={none ?? "#"} maxLength={7} onChange={(e) => { setDraft(e.target.value); if (HEX.test(e.target.value)) onChange(e.target.value.toUpperCase()); }} onBlur={() => setDraft(value ?? "")} />
        {[...new Set(brand.map((c) => c.toUpperCase()))].map((c) => <button key={c} type="button" title={c} aria-label={c} onClick={() => onChange(c)} className={cx("size-5 rounded-full ring-1 ring-slate-300 transition hover:scale-110", value?.toUpperCase() === c && "outline outline-2 outline-offset-1 outline-brand")} style={{ background: c }} />)}
        {none && value && <button type="button" onClick={() => onChange(null)} className="text-xs font-medium text-slate-500 hover:text-slate-900">{none}</button>}
      </div>
    </div>
  );
}

export function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return <section className="space-y-3 border-b border-slate-100 p-4 last:border-0"><header className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold text-slate-900">{title}</h3>{aside}</header>{children}</section>;
}
