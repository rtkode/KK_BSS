import { BellRing, PauseCircle } from "lucide-react";
import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import type { Me } from "@/api/client";
import { useT } from "@/i18n";
import { fmtMoney, useMyWallet } from "./wallets";

const HIDE_KEY = "kkbss.hideLowWallet";

/** The notice at the top of every page (but the home page, which shows the wallet itself) while the account's own prepaid wallet is low or has
 *  run out. "Low" can be hidden for this browser session; "sales paused" can't. */
export function WalletBanner({ me }: { me: Me | null | undefined }) {
  const t = useT();
  const { pathname } = useLocation();
  const can = !!me && me.tenant_type !== "platform" && me.permissions.includes("wallet.view");
  const q = useMyWallet(can);
  const [hidden, setHidden] = useState(() => { try { return sessionStorage.getItem(HIDE_KEY) === "1"; } catch { return false; } });
  const w = q.data;
  if (!can || !w?.on_wallet || !w.state || w.state === "ok" || w.currency == null || pathname === "/") return null;
  if (w.state === "low" && hidden) return null;
  const paused = w.state === "paused";
  const onWallet = pathname.startsWith("/wallets");
  const amount = fmtMoney(w.available ?? 0, w.currency);
  return (
    <div role={paused ? "alert" : "status"}
      className={paused
        ? "mb-6 flex flex-wrap items-center gap-3 rounded-2xl border border-red-200/80 bg-gradient-to-r from-red-50 to-rose-50/60 px-4 py-3 text-sm text-red-900 shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
        : "mb-6 flex flex-wrap items-center gap-3 rounded-2xl border border-amber-200/80 bg-gradient-to-r from-amber-50 to-orange-50/60 px-4 py-3 text-sm text-amber-900 shadow-[0_1px_2px_rgba(0,0,0,0.03)]"}>
      <span className={paused ? "flex h-8 w-8 items-center justify-center rounded-lg bg-red-100 text-red-700" : "flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100 text-amber-700"}>
        {paused ? <PauseCircle className="h-4 w-4" /> : <BellRing className="h-4 w-4" />}
      </span>
      <span className="flex-1">
        <b className="font-semibold">{paused ? t("wallets.banner.paused") : t("wallets.banner.low")}</b>{" "}
        {paused ? t("wallets.banner.pausedRest", { amount }) : t("wallets.banner.lowRest", { amount, threshold: fmtMoney(w.threshold ?? 0, w.currency) })}
      </span>
      {!onWallet && (
        <Link to="/wallets" className={paused ? "rounded-lg bg-white px-3 py-1.5 font-medium text-red-900 shadow-sm ring-1 ring-red-200 hover:bg-red-50" : "rounded-lg bg-white px-3 py-1.5 font-medium text-amber-900 shadow-sm ring-1 ring-amber-200 hover:bg-amber-50"}>
          {t("wallets.banner.open")}
        </Link>
      )}
      {!paused && (
        <button type="button" onClick={() => { try { sessionStorage.setItem(HIDE_KEY, "1"); } catch { /* private window */ } setHidden(true); }}
          className="rounded-lg px-3 py-1.5 font-medium text-amber-800 hover:bg-amber-100">{t("layout.hideReminder")}</button>
      )}
    </div>
  );
}
