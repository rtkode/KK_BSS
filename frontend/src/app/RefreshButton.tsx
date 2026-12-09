import { useIsFetching, useQueryClient, type Query } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { getLanguage, useT } from "@/i18n";
import { cx } from "@/ui";

// Queries the layout itself keeps (who is signed in, the menu, the look): a page refresh leaves
// them alone so the press only fetches what the page shows.
const LAYOUT = new Set(["me", "menu", "branding", "setup-status", "system-status"]);
const pageQuery = (q: Query) => !LAYOUT.has(String(q.queryKey[0]));

function ago(ms: number, lang: string, justNow: string) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 10) return justNow;
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
  if (s < 60) return rtf.format(-s, "second");
  if (s < 3600) return rtf.format(-Math.floor(s / 60), "minute");
  if (s < 86400) return rtf.format(-Math.floor(s / 3600), "hour");
  return new Date(ms).toLocaleString(lang);
}

/** Refetches every query the open page is showing (not the layout's own). */
export function useRefreshPage() {
  const qc = useQueryClient();
  return () => qc.refetchQueries({ type: "active", predicate: pageQuery });
}

/**
 * Fetches the data on the open page again without reloading it: every query the page is
 * showing right now is refetched, so a list picks up rows added since it was opened. Spins while
 * the page's data loads; the tooltip says when it was last fetched.
 */
export function RefreshButton({ className, tone = "plain" }: { className?: string; tone?: "plain" | "onDark" }) {
  const t = useT();
  const refreshPage = useRefreshPage();
  const { pathname } = useLocation();
  const fetching = useIsFetching({ type: "active", predicate: pageQuery }) > 0;
  const [busy, setBusy] = useState(false);
  const [at, setAt] = useState(() => Date.now());
  const [, tick] = useState(0);

  // A new page starts its own clock; the tooltip re-reads the time every half minute.
  useEffect(() => setAt(Date.now()), [pathname]);
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);
  // Data the page fetched by itself (a filter change, a save) counts as an update too.
  useEffect(() => { if (!fetching) setAt(Date.now()); }, [fetching]);

  // Only a press spins the icon: pages that poll (the inbox, tickets) would keep it turning.
  const spin = busy;
  const refresh = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await refreshPage();
    } finally {
      setBusy(false);
      setAt(Date.now());
    }
  };
  const label = t("refresh.button");
  const tip = spin ? t("refresh.loading") : t("refresh.updated", { when: ago(at, getLanguage(), t("refresh.justNow")) });
  return (
    <button type="button" onClick={refresh} disabled={busy} aria-label={label} title={`${label} · ${tip}`} aria-busy={spin}
      data-tour="page-refresh"
      className={cx(
        "inline-flex size-10 shrink-0 items-center justify-center rounded-xl transition outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:cursor-progress",
        tone === "onDark"
          ? "bg-white/15 text-white/85 ring-1 ring-white/25 hover:bg-white/25 hover:text-white"
          : "bg-white text-slate-600 shadow-[0_1px_2px_rgba(20,20,30,0.06)] ring-1 ring-slate-200 hover:bg-slate-50 hover:text-slate-900 hover:ring-slate-300",
        className,
      )}>
      <RefreshCw className={cx("size-4", spin && "animate-spin")} strokeWidth={2} />
      <span className="sr-only" aria-live="polite">{spin ? t("refresh.loading") : ""}</span>
    </button>
  );
}
