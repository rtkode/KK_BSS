import { Check as CheckIcon, Copy, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useT } from "@/i18n";
import { cx } from "@/ui";
import { useBots, useServiceAccounts } from "./service";

const selectCls = "rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm";

/** Choose an account when the user sees more than one (partners with accounts below). */
export function AccountPicker({ value, onChange, all = true }: { value: string; onChange: (v: string) => void; all?: boolean }) {
  const t = useT();
  const accounts = useServiceAccounts();
  if ((accounts.data?.length ?? 0) < 2) return null;
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={selectCls} aria-label={t("service.account")} data-tour="service-account">
      {all && <option value="">{t("service.allAccounts")}</option>}
      {accounts.data?.map((a) => <option key={a.id} value={a.id}>{a.name}{a.enabled ? "" : ` (${t("service.off")})`}</option>)}
    </select>
  );
}

export function BotPicker({ tenant, value, onChange, allLabel }: { tenant: string; value: string; onChange: (v: string) => void; allLabel?: string }) {
  const t = useT();
  const bots = useBots(tenant);
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={selectCls} aria-label={t("service.bot")}>
      <option value="">{allLabel ?? t("service.allBots")}</option>
      {bots.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
    </select>
  );
}

export function Toggle({ label, hint, checked, onChange, disabled }: { label: ReactNode; hint?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={cx("flex cursor-pointer items-start justify-between gap-4 py-2", disabled && "cursor-not-allowed opacity-50")}>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-slate-800">{label}</span>
        {hint && <span className="block text-xs text-slate-500">{hint}</span>}
      </span>
      <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}
        className={cx("relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition", checked ? "bg-[var(--brand-primary)]" : "bg-slate-300")}>
        <span className={cx("absolute top-0.5 size-5 rounded-full bg-white shadow transition-all", checked ? "left-[22px]" : "left-0.5")} />
      </button>
    </label>
  );
}

/** A list of short words or phrases, added with Enter or a comma. */
export function ListInput({ label, hint, value, onChange, placeholder, max = 30 }: { label: string; hint?: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string; max?: number }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const parts = draft.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return;
    onChange([...value, ...parts.filter((p) => !value.includes(p))].slice(0, max));
    setDraft("");
  };
  return (
    <div>
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-300 bg-white p-1.5 focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/20">
        {value.map((v) => (
          <span key={v} className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-700">
            {v}
            <button type="button" aria-label="×" onClick={() => onChange(value.filter((x) => x !== v))} className="text-slate-400 hover:text-slate-700"><X className="size-3" /></button>
          </span>
        ))}
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={value.length ? "" : placeholder}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(); } else if (e.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1)); }}
          onBlur={add} className="min-w-[8rem] flex-1 border-0 bg-transparent px-1 py-1 text-sm outline-none" />
      </div>
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </div>
  );
}

export function TextArea({ label, hint, value, onChange, rows = 3, placeholder, maxLength }: { label: string; hint?: string; value: string; onChange: (v: string) => void; rows?: number; placeholder?: string; maxLength?: number }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      <textarea value={value} rows={rows} placeholder={placeholder} maxLength={maxLength} onChange={(e) => onChange(e.target.value)}
        className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" />
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

export function ColorInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      <span className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-2 py-1.5">
        <input type="color" value={value} onChange={(e) => onChange(e.target.value.toUpperCase())} className="size-7 cursor-pointer rounded border-0 bg-transparent p-0" />
        <input value={value} onChange={(e) => onChange(e.target.value)} className="w-full border-0 bg-transparent font-mono text-sm uppercase outline-none" maxLength={7} />
      </span>
    </label>
  );
}

export function Range({ label, value, onChange, min, max, step = 1, unit = "" }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; step?: number; unit?: string }) {
  return (
    <label className="block">
      <span className="mb-1 flex justify-between text-sm font-medium text-slate-700"><span>{label}</span><span className="tabular-nums text-slate-500">{value}{unit}</span></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-[var(--brand-primary)]" />
    </label>
  );
}

/** Pick one of a few options shown as buttons with an optional icon. */
export function Choice<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (v: T) => void; options: { value: T; label: string; icon?: ReactNode }[] }) {
  return (
    <div>
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)}
            className={cx("inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ring-1 transition",
              value === o.value ? "bg-[var(--brand-primary)] text-white ring-transparent" : "bg-white text-slate-700 ring-slate-200 hover:ring-slate-300")}>
            {o.icon}{o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function CopyBox({ value, label, multiline }: { value: string; label?: string; multiline?: boolean }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div>
      {label && <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>}
      <div className="flex items-start gap-2 rounded-xl bg-slate-900 p-3 text-slate-100">
        <code className={cx("min-w-0 flex-1 font-mono text-[12.5px] leading-relaxed", multiline ? "whitespace-pre-wrap break-all" : "truncate")}>{value}</code>
        <button type="button" onClick={() => { void navigator.clipboard?.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1.5 text-xs font-medium hover:bg-white/20">
          {copied ? <CheckIcon className="size-3.5" /> : <Copy className="size-3.5" />}{copied ? t("common.copied") : t("common.copy")}
        </button>
      </div>
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { id: T; label: string; icon?: typeof X; badge?: ReactNode }[] }) {
  return (
    <nav className="-mb-px flex gap-1 overflow-x-auto border-b border-slate-200" role="tablist" data-tour="bot-tabs">
      {tabs.map(({ id, label, icon: Icon, badge }) => (
        <button key={id} type="button" role="tab" aria-selected={value === id} onClick={() => onChange(id)}
          className={cx("inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-medium transition",
            value === id ? "border-[var(--brand-primary)] text-slate-900" : "border-transparent text-slate-500 hover:text-slate-800")}>
          {Icon && <Icon className="size-4" />}{label}{badge}
        </button>
      ))}
    </nav>
  );
}

export function Section({ title, hint, children, actions }: { title: string; hint?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-card">
      <header className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
          {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
        </div>
        {actions}
      </header>
      <div className="space-y-4">{children}</div>
    </section>
  );
}
