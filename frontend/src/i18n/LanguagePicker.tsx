import { useState } from "react";
import { cx } from "@/ui";
import { useI18n } from ".";

/**
 * Choose the language. `compact`: a small globe menu for the sign-in page and the top bar.
 * Otherwise a full list that also offers "Account default" (for the profile menu / settings).
 */
export function LanguagePicker({ compact, className }: { compact?: boolean; className?: string }) {
  const { lang, languages, setLanguage, choice, accountLanguage, t } = useI18n();
  const [busy, setBusy] = useState(false);
  if (languages.length < 2) return null;
  const change = async (code: string | null) => {
    setBusy(true);
    try {
      await setLanguage(code);
    } finally {
      setBusy(false);
    }
  };
  const accountName = languages.find((l) => l.code === accountLanguage)?.name ?? accountLanguage;
  return (
    <label className={cx("inline-flex items-center gap-1.5", compact ? "text-xs" : "text-sm", className)}>
      <GlobeIcon className={compact ? "h-3.5 w-3.5" : "h-4 w-4"} />
      <span className="sr-only">{t("language.label")}</span>
      <select
        aria-label={t("language.label")}
        disabled={busy}
        value={compact ? lang : choice ?? ""}
        onChange={(e) => void change(e.target.value || null)}
        className={cx(
          "cursor-pointer rounded-md bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
          compact ? "border-0 py-0.5 pr-1 hover:text-slate-700" : "border border-slate-300 px-2 py-1.5",
        )}>
        {!compact && <option value="">{t("language.accountDefault", { name: accountName })}</option>}
        {languages.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
      </select>
    </label>
  );
}

export function GlobeIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </svg>
  );
}
