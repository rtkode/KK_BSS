import { BellPlus, ChevronRight, EyeOff, Plus, RadioTower, Smartphone, Wallet } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useMe } from "@/app/queries";
import { useT } from "@/i18n";
import { cx } from "@/ui";
import { SettingsDialog, TopUpDialog } from "./dialogs";
import { SERVICES, STATE_TONE, fillPct, fmtMoney, moodOf, useWallet, useWallets, walletLink, type Service, type WalletRow } from "./wallets";

/** Which business a transaction belongs to: a travel eSIM order or an MVNO bill. */
export function ServiceTag({ service }: { service: Service }) {
  const t = useT();
  const Icon = service === "mvno" ? RadioTower : Smartphone;
  return (
    <span data-service={service} className={cx("inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset",
      service === "mvno" ? "bg-violet-50 text-violet-700 ring-violet-200" : "bg-sky-50 text-sky-700 ring-sky-200")}>
      <Icon className="size-3" />{t(`wallets.service.${service}`)}
    </span>
  );
}

const TONE = {
  ok: { band: "bg-emerald-50/70 ring-emerald-200", icon: "bg-emerald-100 text-emerald-700", note: "text-emerald-800" },
  low: { band: "bg-amber-50 ring-amber-300", icon: "bg-amber-100 text-amber-800", note: "text-amber-900" },
  paused: { band: "bg-red-50 ring-red-300", icon: "bg-red-100 text-red-700", note: "text-red-800" },
  empty: { band: "bg-red-50 ring-red-300", icon: "bg-red-100 text-red-700", note: "text-red-800" },
} as const;

function useNote() {
  const t = useT();
  return (w: WalletRow) => {
    const mood = moodOf(w);
    if (mood === "ok") return w.threshold != null ? t("wallets.band.ok", { amount: fmtMoney(w.threshold, w.currency) }) : t("wallets.band.noLimit");
    return t(`wallets.band.${mood}`, { amount: fmtMoney(w.threshold ?? 0, w.currency) });
  };
}

/** The buttons of the account that keeps the wallet: refill, and the warning limit while there
 *  is none. */
function Refill({ w, small }: { w: WalletRow; small?: boolean }) {
  const t = useT();
  const [dialog, setDialog] = useState<null | "topup" | "limit">(null);
  if (!w.can_manage) return null;
  const size = small ? "px-2.5 py-1.5 text-xs" : "px-3.5 py-2 text-sm";
  return (
    <>
      {w.threshold == null && (
        <button type="button" onClick={() => setDialog("limit")} className={cx("inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-white font-semibold text-amber-800 ring-1 ring-amber-300 hover:bg-amber-50", size)}>
          <BellPlus className="size-3.5" />{t("wallets.band.setLimit")}
        </button>
      )}
      <button type="button" data-testid="wallet-refill" onClick={() => setDialog("topup")} className={cx("inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-brand font-semibold text-white shadow-sm hover:brightness-95", size)}>
        <Plus className="size-3.5" />{t("wallets.band.refill")}
      </button>
      {dialog === "topup" && <TopUpDialog w={w} onClose={() => setDialog(null)} />}
      {dialog === "limit" && <SettingsDialog w={w} onClose={() => setDialog(null)} />}
    </>
  );
}

/** One account's prepaid wallet as a strip: the balance (a click opens its orders) and Refill for
 *  the account above. On partner cards and at the top of a partner's page. Nothing for an account
 *  that doesn't pay by wallet. */
export function PartnerWallet({ tenantId, className }: { tenantId: string; className?: string }) {
  const t = useT();
  const note = useNote();
  const { data: me } = useMe();
  const q = useWallets(!!me?.permissions.includes("wallet.view"));
  const w = q.data?.wallets.find((x) => x.tenant_id === tenantId);
  if (!w?.on_wallet) return null;
  const mood = moodOf(w);
  const tone = TONE[mood];
  return (
    // Its pop-ups are drawn elsewhere on the page, but their clicks still pass through here:
    // they mustn't open the card this sits on.
    <div data-testid="partner-wallet" data-mood={mood} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}
      className={cx("flex flex-wrap items-center gap-2 rounded-xl px-2.5 py-2 ring-1", tone.band, className)}>
      <Link to={walletLink(w)} title={t("wallets.band.open")} className="group/w flex min-w-0 flex-1 items-center gap-2.5 rounded-lg">
        <span className={cx("grid size-9 shrink-0 place-items-center rounded-lg", tone.icon)}><Wallet className="size-[18px]" /></span>
        <span className="min-w-0">
          <span className="flex items-center gap-1 text-[11px] font-medium text-slate-600">{t("wallets.band.title")}<ChevronRight className="size-3 transition group-hover/w:translate-x-0.5" /></span>
          <span className={cx("block truncate text-lg font-semibold leading-tight tabular-nums", w.balance <= 0 ? "text-red-700" : "text-slate-900")}>{fmtMoney(w.balance, w.currency)}</span>
          <span className={cx("block truncate text-[11px] font-medium", tone.note)}>{note(w)}</span>
        </span>
      </Link>
      <Refill w={w} small />
    </div>
  );
}

/** The signed-in account's own wallet at the top of its home page, with what its eSIM and MVNO
 *  sales took from it. Only for an account that pays by wallet. */
export function OwnWallet({ className }: { className?: string }) {
  const { data: me } = useMe();
  const can = !!me && me.tenant_type !== "platform" && me.permissions.includes("wallet.view");
  const q = useWallets(can);
  const w = q.data?.wallets.find((x) => x.own);
  return can && w?.on_wallet ? <Own w={w} className={className} /> : null;
}

function Own({ w, className }: { w: WalletRow; className?: string }) {
  const t = useT();
  const note = useNote();
  const d = useWallet(w.tenant_id).data;
  const mood = moodOf(w);
  const tone = TONE[mood];
  const above = w.parent_name ?? t("wallets.thePlatform");
  return (
    <section data-testid="own-wallet" data-mood={mood} aria-label={t("wallets.yourWallet")}
      className={cx("grid gap-x-6 gap-y-3 rounded-2xl px-5 py-4 ring-1 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] md:items-center", tone.band, className)}>
      <div className="min-w-0">
        <Link to={walletLink(w)} title={t("wallets.band.open")} className="group/w flex min-w-0 items-center gap-3.5">
          <span className={cx("grid size-12 shrink-0 place-items-center rounded-xl", tone.icon)}><Wallet className="size-6" /></span>
          <span className="min-w-0">
            <span className="flex items-center gap-1 text-sm font-medium text-slate-600">{t("wallets.yourWallet")}<ChevronRight className="size-4 transition group-hover/w:translate-x-0.5" /></span>
            <span className={cx("block truncate text-3xl font-semibold leading-tight tracking-tight tabular-nums", w.balance <= 0 ? "text-red-700" : "text-slate-900")}>{fmtMoney(w.balance, w.currency)}</span>
          </span>
        </Link>
        <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-white/80 ring-1 ring-inset ring-slate-900/5"><div className={cx("h-full rounded-full", STATE_TONE[w.state].bar)} style={{ width: `${fillPct(w)}%` }} /></div>
        <p className={cx("mt-1.5 text-xs font-medium", tone.note)}>
          {note(w)}{mood !== "ok" && <>. {t("wallets.band.askAbove", { name: above })}</>}
        </p>
        {d?.plans && d.plans.hidden > 0 && (
          <p className="mt-1 flex items-center gap-1.5 text-xs font-semibold text-red-700"><EyeOff className="size-3.5 shrink-0" />{t("wallets.plansHidden", { hidden: d.plans.hidden, total: d.plans.total })}</p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        {SERVICES.map((s) => (
          <Link key={s} to={walletLink(w, s)} className="min-w-0 rounded-xl bg-white px-3.5 py-2.5 ring-1 ring-slate-900/5 transition hover:shadow-md">
            <ServiceTag service={s} />
            <span className="mt-1 block truncate text-lg font-semibold tabular-nums text-slate-900">{d ? fmtMoney(d.period[s].amount, w.currency) : "…"}</span>
            <span className="block truncate text-[11px] text-slate-500">{d ? t("wallets.ledger.spent", { count: d.period[s].count, days: d.period.days }) : ""}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
