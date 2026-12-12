import { getLanguage, useT } from "@/i18n";
import { usePageCtx, usePortalProps } from "@/app/drafts/context";
import { createPortal } from "react-dom";
import { useLayoutEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";

export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger";
  busy?: boolean;
};

export function Button({ variant = "primary", busy, className, children, disabled, ...rest }: ButtonProps) {
  const styles = {
    primary: "btn-primary text-white hover:brightness-110 active:brightness-95",
    secondary: "bg-white text-slate-800 shadow-[0_1px_2px_rgba(20,20,30,0.06)] ring-1 ring-slate-200 hover:bg-slate-50 hover:ring-slate-300",
    danger: "bg-white text-red-700 ring-1 ring-red-300 hover:bg-red-50",
  }[variant];
  return (
    <button
      className={cx(
        "inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition outline-none focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:ring-offset-2 focus-visible:ring-offset-paper disabled:cursor-not-allowed disabled:opacity-50",
        styles,
        className,
      )}
      disabled={disabled || busy}
      {...rest}
    >
      {busy && <Spinner className="h-4 w-4" />}
      {children}
    </button>
  );
}

type FieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, "size"> & {
  label: string;
  hint?: string;
  /** Something shown next to the label on the right, e.g. a "Forgot?" link. */
  aside?: ReactNode;
  /** Something placed inside the input on the right, e.g. a show/hide button. */
  trailing?: ReactNode;
  size?: "md" | "lg";
};

export function Field({ label, hint, aside, trailing, size = "md", id, className, ...rest }: FieldProps) {
  const autoId = useId();
  const inputId = id ?? rest.name ?? autoId;
  return (
    <div className={cx("block", className)}>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <label htmlFor={inputId} className="text-sm font-medium text-slate-700">{label}</label>
        {aside}
      </div>
      <div className="relative">
        <input
          id={inputId}
          className={cx(
            "block w-full rounded-lg border border-slate-300 bg-white text-sm text-slate-900 shadow-[0_1px_2px_rgba(30,25,15,0.05)] outline-none transition placeholder:text-slate-400 hover:border-slate-400 focus:border-brand focus:ring-4 focus:ring-brand/15",
            size === "lg" ? "h-11 px-3.5" : "px-3 py-2",
            trailing ? "pr-11" : null,
          )}
          {...rest}
        />
        {trailing && <div className="absolute inset-y-0 right-0 flex items-center pr-1.5">{trailing}</div>}
      </div>
      {hint && <span className="mt-1.5 block text-xs text-slate-500">{hint}</span>}
    </div>
  );
}

export function Card({ title, children, actions, className }: { title?: string; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section className={cx("shadow-card rounded-2xl border border-slate-200/80 bg-white", className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-6 py-4">
          <h2 className="text-[0.95rem] font-semibold tracking-tight text-slate-900">{title}</h2>
          {actions}
        </header>
      )}
      <div className="p-6">{children}</div>
    </section>
  );
}

export function Alert({ tone = "error", children }: { tone?: "error" | "success" | "info"; children: ReactNode }) {
  const styles = {
    error: "border-red-200 bg-red-50 text-red-800",
    success: "border-emerald-200 bg-emerald-50 text-emerald-800",
    info: "border-slate-200 bg-slate-50 text-slate-700",
  }[tone];
  return <div role={tone === "error" ? "alert" : "status"} className={cx("rounded-lg border px-3 py-2 text-sm", styles)}>{children}</div>;
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg className={cx("animate-spin", className ?? "h-5 w-5")} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeOpacity="0.25" strokeWidth="4" />
      <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

export function FullPageSpinner() {
  return (
    <div className="flex min-h-screen items-center justify-center text-slate-400">
      <Spinner className="h-8 w-8" />
    </div>
  );
}

export function Badge({ tone = "slate", children }: { tone?: "slate" | "green" | "red" | "amber" | "blue"; children: ReactNode }) {
  const styles = {
    slate: "bg-slate-100 text-slate-700",
    green: "bg-emerald-50 text-emerald-700 ring-emerald-200",
    red: "bg-red-50 text-red-700 ring-red-200",
    amber: "bg-amber-50 text-amber-800 ring-amber-200",
    blue: "bg-blue-50 text-blue-700 ring-blue-200",
  }[tone];
  return <span className={cx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ring-transparent", styles)}>{children}</span>;
}

/** A centred dialog. Closes on Escape or a click on the backdrop. */
export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean | "xl" }) {
  const t = useT();
  // On an admin page, a dialog with fields can be minimised to the drafts tray (app/drafts).
  const page = usePageCtx();
  const portal = usePortalProps();
  const body = useRef<HTMLDivElement>(null);
  const [fields, setFields] = useState(false);
  useLayoutEffect(() => { setFields(!!body.current?.querySelector("input:not([type=hidden]), select, textarea")); });
  // Portalled to <body> so a card's transform or overflow never clips it.
  return createPortal(
    <div {...portal}>
    <div className="fade-in fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-950/35 p-4 pt-16 backdrop-blur-sm"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title} className={cx("pop-in w-full rounded-2xl bg-white shadow-[0_30px_80px_-20px_rgba(15,20,35,0.45)] ring-1 ring-slate-900/5", wide === "xl" ? "max-w-5xl" : wide ? "max-w-2xl" : "max-w-lg")}>
        <header className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <h2 className="text-base font-semibold">{title}</h2>
          <span className="flex items-center gap-3">
            {page && fields && (
              <button type="button" aria-label={t("drafts.minimise")} title={t("drafts.minimiseHint")} onClick={page.park}
                className="flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                <span aria-hidden className="mt-1.5 block h-[2px] w-3 rounded-full bg-current" />
              </button>
            )}
            <button type="button" aria-label={t("common.closeDialog")} className="text-slate-400 hover:text-slate-700" onClick={onClose}>✕</button>
          </span>
        </header>
        <div ref={body} className="p-6">{children}</div>
      </div>
    </div>
    </div>,
    document.body,
  );
}

type SelectProps = React.SelectHTMLAttributes<HTMLSelectElement> & { label: string; options: { value: string; label: string }[] };

export function Select({ label, options, id, className, ...rest }: SelectProps) {
  const selectId = id ?? rest.name;
  return (
    <label htmlFor={selectId} className={cx("block", className)}>
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      <select id={selectId} className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30" {...rest}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}

export function Check({ label, hint, checked, onChange, disabled }: { label: ReactNode; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={cx("flex items-start gap-2 text-sm", disabled && "opacity-50")}>
      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--brand-primary)]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="font-medium text-slate-800">{label}</span>
        {hint && <span className="block text-xs text-slate-500">{hint}</span>}
      </span>
    </label>
  );
}

/** A secret shown exactly once (temporary password, API key), with a copy button. */
export function SecretOnce({ label, value, note }: { label: string; value: string; note: string }) {
  const [copied, setCopied] = useState(false);
  const t = useT();
  return (
    <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
      <p className="text-sm font-medium text-amber-900">{label}</p>
      <div className="flex items-center gap-2">
        <code data-testid="secret" className="block flex-1 break-all rounded bg-white px-2 py-1.5 font-mono text-sm ring-1 ring-amber-200">{value}</code>
        <Button type="button" variant="secondary" onClick={() => { void navigator.clipboard?.writeText(value); setCopied(true); }}>
          {copied ? t("common.copied") : t("common.copy")}
        </Button>
      </div>
      <p className="text-xs text-amber-800">{note}</p>
    </div>
  );
}

export function EmptyRow({ cols, children }: { cols: number; children: ReactNode }) {
  return <tr><td colSpan={cols} className="py-6 text-center text-sm text-slate-500">{children}</td></tr>;
}

export const fmtDate = (s: string | null | undefined) => (s ? new Date(s).toLocaleString(getLanguage()) : "—");
