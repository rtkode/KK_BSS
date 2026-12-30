import { BadgeCheck, CalendarX2, CircleDashed, Mail, MailX, Undo2, type LucideIcon } from "lucide-react";
import { useT } from "@/i18n";
import { cx } from "@/ui";

/** The look of each customer status, shared by the pills, the cards and the audience picker. */
export const STATE_STYLE: Record<string, { icon: LucideIcon; pill: string; icon_bg: string; on: string; card: string }> = {
  active: {
    icon: BadgeCheck,
    pill: "bg-emerald-50 text-emerald-800 ring-emerald-300/70",
    icon_bg: "bg-emerald-500 text-white",
    on: "bg-emerald-600 text-white ring-emerald-600",
    card: "from-emerald-500 to-teal-500",
  },
  expired: {
    icon: CalendarX2,
    pill: "bg-amber-50 text-amber-900 ring-amber-300/80",
    icon_bg: "bg-amber-500 text-white",
    on: "bg-amber-500 text-white ring-amber-500",
    card: "from-amber-500 to-orange-400",
  },
  none: {
    icon: CircleDashed,
    pill: "bg-slate-50 text-slate-700 ring-slate-300",
    icon_bg: "bg-slate-400 text-white",
    on: "bg-slate-700 text-white ring-slate-700",
    card: "from-slate-500 to-slate-400",
  },
};

/** Where the contact stands as a customer: a coloured pill with its own icon. */
export function CustomerPill({ state, size = "sm", note }: { state: string; size?: "sm" | "md"; note?: string }) {
  const t = useT();
  const s = STATE_STYLE[state] ?? STATE_STYLE.none!;
  const Icon = s.icon;
  return (
    <span className={cx("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full font-medium ring-1 ring-inset", s.pill,
      size === "md" ? "py-1 pl-1 pr-3 text-sm" : "py-0.5 pl-0.5 pr-2.5 text-xs")}>
      <span className={cx("inline-flex items-center justify-center rounded-full", s.icon_bg, size === "md" ? "size-6" : "size-[18px]")}>
        <Icon className={size === "md" ? "size-3.5" : "size-3"} strokeWidth={2.5} />
      </span>
      {t(`campaigns.cstate.${state}`)}
      {state === "active" && (
        <span className="relative ml-0.5 flex size-1.5">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-75" />
          <span className="relative inline-flex size-1.5 rounded-full bg-emerald-500" />
        </span>
      )}
      {note && <span className="font-normal opacity-70">· {note}</span>}
    </span>
  );
}

/** Whether the contact accepts marketing email. */
export function EmailPill({ on, size = "sm" }: { on: boolean; size?: "sm" | "md" }) {
  const t = useT();
  const Icon = on ? Mail : MailX;
  return (
    <span className={cx("inline-flex items-center gap-1 whitespace-nowrap rounded-md font-medium",
      size === "md" ? "px-2.5 py-1 text-sm" : "px-1.5 py-0.5 text-[11px]",
      on ? "bg-sky-50 text-sky-700" : "bg-rose-50 text-rose-700")}>
      <Icon className={size === "md" ? "size-4" : "size-3"} />
      {t(on ? "campaigns.contacts.subscribed" : "campaigns.contacts.unsubscribed")}
    </span>
  );
}

/** The last email to the address came back, so campaigns leave it out. */
export function BouncedPill({ kind }: { kind?: string | null }) {
  const t = useT();
  return (
    <span title={kind ? t(`campaigns.bounce.kind.${kind}`) : undefined}
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-orange-50 px-1.5 py-0.5 text-[11px] font-medium text-orange-800">
      <Undo2 className="size-3" />{t("campaigns.bounce.pill")}
    </span>
  );
}
