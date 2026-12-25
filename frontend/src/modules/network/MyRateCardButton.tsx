import { useQuery } from "@tanstack/react-query";
import { Receipt } from "lucide-react";
import { Link } from "react-router-dom";
import { api, call, type Me } from "@/api/client";
import { useT } from "@/i18n";
import { cx } from "@/ui";

/** Same rights as the page itself (and its menu row). */
const RIGHTS = ["tenants.view", "tenants.rates", "catalogue.view"];

/** The platform has no account above it, and a reseller sells its parent's plans: neither has a card. */
function canSeeOwnCard(me: Me | null | undefined): me is Me {
  return !!me && me.tenant_type !== "platform" && me.tenant_type !== "reseller"
    && RIGHTS.some((p) => me.permissions.includes(p))
    && !(me.hidden_screens ?? []).includes("/my-rate-card");
}

/**
 * The icon at the top of a partner's home page that opens the rate card the account above
 * assigned to it. Says at a glance whether a card is in use: solid with its version, currency
 * and countries when it is, a dashed amber slot when nothing is assigned yet.
 */
export function MyRateCardButton({ me, className }: { me: Me | null | undefined; className?: string }) {
  if (!canSeeOwnCard(me)) return null;
  return <CardButton className={className} />;
}

function CardButton({ className }: { className?: string }) {
  const t = useT();
  // Shared with the My rate card page, so opening it shows the prices at once.
  const { data } = useQuery({
    queryKey: ["partner-rates", "me"],
    queryFn: () => call(api.GET("/api/v1/partners/me/rate-card")),
  });
  const card = data?.card ?? null;
  const none = !!data && !card;
  const state = card
    ? t("myRateCard.button.inUse", { version: card.version, currency: card.currency, count: card.countries })
    : none ? t("myRateCard.button.none") : "";
  const title = t("myRateCard.title");
  return (
    <Link to="/my-rate-card" data-testid="my-rate-card-button" data-tour="my-rate-card-button" data-state={card ? "live" : none ? "off" : "loading"}
      aria-label={state ? `${title}: ${state}` : title} title={t("myRateCard.button.hint")}
      className={cx(
        "group inline-flex shrink-0 items-center gap-3 rounded-2xl border bg-white p-2 text-left outline-none transition hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-brand/40 motion-reduce:transform-none sm:pr-4",
        none ? "border-dashed border-amber-400" : "shadow-card border-slate-200/80 hover:border-slate-300",
        className,
      )}>
      <span className={cx("flex size-10 shrink-0 items-center justify-center rounded-xl", none ? "bg-amber-50 text-amber-700" : "brand-tile-soft")}>
        <Receipt className="size-5" />
      </span>
      <span className="hidden min-w-0 sm:block">
        <span className="block text-sm font-semibold leading-tight text-slate-900">{title}</span>
        <span className={cx("mt-0.5 block min-h-4 text-xs leading-4", none ? "text-amber-700" : "text-slate-500")}>{state}</span>
      </span>
    </Link>
  );
}
