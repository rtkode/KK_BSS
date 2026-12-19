import { useEffect, useRef, useState, type ReactNode } from "react";
import { getLanguage } from "@/i18n";

const DURATION = 900;
const ease = (p: number) => 1 - Math.pow(1 - p, 3);

function reduced() {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Rolls a number towards `value`: from 0 when the page opens, from the old value when fresh
 * data changes it. `flash` goes up by one each time the value changes after the first show.
 * Whole numbers stay whole while they roll.
 */
function useTween(value: number | null) {
  const [shown, setShown] = useState<number | null>(() => (value == null || reduced() ? value : 0));
  const [flash, setFlash] = useState(0);
  const at = useRef(0);
  const target = useRef<number | null>(null);

  useEffect(() => {
    if (value == null || !Number.isFinite(value)) { setShown(null); return; }
    const start = at.current;
    if (target.current != null && target.current !== value) setFlash((f) => f + 1);
    target.current = value;
    if (reduced() || start === value) { at.current = value; setShown(value); return; }
    const whole = Number.isInteger(value);
    let raf = 0;
    const t0 = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / DURATION);
      const v = p >= 1 ? value : start + (value - start) * ease(p);
      at.current = v;
      setShown(p >= 1 ? value : whole ? Math.round(v) : Math.round(v * 100) / 100);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);

  return { shown, flash };
}

function Shell({ flash, full, now, className }: { flash: number; full: string; now: ReactNode; className?: string }) {
  return (
    <span key={flash} className={[flash ? "count-flash" : "", className].filter(Boolean).join(" ") || undefined}>
      <span className="sr-only">{full}</span>
      <span aria-hidden>{now}</span>
    </span>
  );
}

/**
 * A key figure that counts up to its value when the page opens, and rolls from the old value
 * to the new one (with a short glow) whenever fresh data changes it. `format` turns the number
 * into the text shown (money, percent...); by default a plain number in the user's language.
 * Nothing moves for people who asked their system for reduced motion.
 */
export function CountUp({ value, format, fallback = "—", className }: {
  value: number | null | undefined; format?: (n: number) => string; fallback?: string; className?: string;
}) {
  const { shown, flash } = useTween(value ?? null);
  if (value == null || shown == null) return <>{fallback}</>;
  const f = format ?? ((n: number) => new Intl.NumberFormat(getLanguage()).format(n));
  return <Shell flash={flash} full={f(value)} now={f(shown)} className={className} />;
}

type Parsed = { head: string; int: string; dec: string; mark: string; tail: string; scaled: number; decs: number };

/** Splits "$12,345.67 /mo" into its number and the text around it (any language's separators). */
export function parseFigure(text: string): Parsed | null {
  const m = /\d(?:[\d.,\u00a0\u202f' ]*\d)?/.exec(text);
  if (!m) return null;
  const tok = m[0];
  const head = text.slice(0, m.index);
  const tail = text.slice(m.index + tok.length);
  const seps = tok.replace(/\d/g, "");
  let cut = -1;
  const last = Math.max(tok.lastIndexOf("."), tok.lastIndexOf(","));
  if (last >= 0) {
    const ch = tok[last]!;
    const after = tok.length - last - 1;
    const kinds = new Set(seps.replace(/[\u00a0\u202f' ]/g, ""));
    if (kinds.size > 1) cut = last; // "1.234,5" or "1,234.5": the last one is the decimal mark
    else if (seps.split(ch).length - 1 === 1 && after !== 3) cut = last; // "1.5", "12,30"
  }
  const int = cut >= 0 ? tok.slice(0, cut) : tok;
  const dec = cut >= 0 ? tok.slice(cut + 1) : "";
  const mark = cut >= 0 ? tok[cut]! : "";
  const digits = (int + dec).replace(/\D/g, "");
  if (digits.length > 15) return null;
  return { head, int, dec, mark, tail, scaled: Number(digits), decs: dec.length };
}

/** The figure's text with its number replaced by `n` (scaled by its decimals), keeping its grouping. */
export function rebuildFigure(p: Parsed, n: number) {
  const all = String(Math.max(0, Math.round(n))).padStart(p.decs + 1, "0");
  const decDigits = p.decs ? all.slice(-p.decs) : "";
  const intDigits = (p.decs ? all.slice(0, -p.decs) : all).replace(/^0+(?=\d)/, "");
  // Fill the template's integer part from the right, so "12,345" keeps its group marks.
  let out = "";
  let i = intDigits.length - 1;
  let sepRun = "";
  for (let k = p.int.length - 1; k >= 0 && i >= 0; k--) {
    const ch = p.int[k]!;
    if (/\d/.test(ch)) { out = intDigits[i--] + sepRun + out; sepRun = ""; } else sepRun = ch + sepRun;
  }
  if (i >= 0) out = intDigits.slice(0, i + 1) + out;
  return `${p.head}${out}${p.mark}${decDigits}${p.tail}`;
}

/**
 * Like CountUp, for a figure that is already text ("$1,234.50", "98 %", "1.2K"): the number
 * inside it rolls, the rest stays. Text with no number is shown as it is.
 */
export function CountText({ text, className }: { text: string | null | undefined; className?: string }) {
  const p = text ? parseFigure(text) : null;
  const { shown, flash } = useTween(p ? p.scaled : null);
  if (!text) return <>{text ?? ""}</>;
  if (!p || shown == null) return <>{text}</>;
  return <Shell flash={flash} full={text} now={rebuildFigure(p, shown)} className={className} />;
}
