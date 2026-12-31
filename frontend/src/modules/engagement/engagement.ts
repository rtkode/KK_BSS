import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BadgePercent, Bell, Cake, Compass, Gauge, Heart, Hourglass, MailCheck, MapPin, Moon, PackageOpen, PlugZap, QrCode, ReceiptText, ShoppingBag, ShoppingCart, Star, TimerOff,
  type LucideIcon,
} from "lucide-react";
import { api, call, type Schemas } from "@/api/client";
import type { CardState } from "@/app/CardState";
import { hubKey } from "@/modules/network/PartnerHub";

export type Overview = Schemas["EngagementOverviewOut"];
export type Journey = Schemas["EngagementJourneyOut"];
export type Rules = Schemas["EngagementRulesOut"];
export type JourneyBody = Schemas["EngagementJourneyIn"];

/** The stages of a customer's life, in order; each journey belongs to one. */
export const STAGES: { key: string; icon: LucideIcon }[] = [
  { key: "welcome", icon: Heart },
  { key: "order", icon: ShoppingBag },
  { key: "plan", icon: Gauge },
  { key: "winback", icon: Moon },
];

export const JOURNEY_ICON: Record<string, LucideIcon> = {
  welcome: Heart, never_bought: Compass, checkout_left: ShoppingCart, order: ReceiptText, esim: QrCode, how_to: MailCheck,
  unused: PackageOpen, activated: PlugZap, arrived: MapPin, usage: Gauge, used_up: TimerOff, expiring: Hourglass, expired: Bell,
  feedback: Star, inactive_login: Moon, no_purchase: BadgePercent, birthday: Cake,
};

/** Emails that can only be as fast as the supplier's usage files. */
export const FROM_USAGE = new Set(["arrived", "usage", "used_up"]);

export const engagementKeys = {
  all: ["engagement"] as const,
  one: (tenant: string) => ["engagement", tenant] as const,
};

const query = (tenantId: string) => ({ params: { query: { tenant_id: tenantId } } });

export function useEngagement(tenantId: string) {
  return useQuery({ queryKey: engagementKeys.one(tenantId), enabled: !!tenantId, queryFn: () => call(api.GET("/api/v1/engagement", query(tenantId))) });
}

/** Changes that answer with the whole section, so the screen follows at once. */
export function useEngagementActions(tenantId: string) {
  const qc = useQueryClient();
  const onSuccess = (o: Overview) => {
    qc.setQueryData(engagementKeys.one(tenantId), o);
    void qc.invalidateQueries({ queryKey: hubKey(tenantId) });
  };
  return {
    journey: useMutation({
      mutationFn: ({ key, body }: { key: string; body: JourneyBody }) =>
        call(api.PUT("/api/v1/engagement/journeys/{key}", { params: { path: { key }, query: { tenant_id: tenantId } }, body })),
      onSuccess,
    }),
    rules: useMutation({ mutationFn: (body: Rules) => call(api.PUT("/api/v1/engagement/rules", { ...query(tenantId), body })), onSuccess }),
    recommended: useMutation({ mutationFn: () => call(api.POST("/api/v1/engagement/recommended", query(tenantId))), onSuccess }),
  };
}

/** Why an email that is switched on can't go out as set, as a text key; null when it can. */
export function problemOf(o: Overview, j: Journey): string | null {
  if (!j.on) return null;
  if (j.kind === "marketing" ? !o.marketing_ready : !o.mail_ready) return "noMail";
  if (j.blocked) return "blocked";
  if (j.key === "feedback" && !o.rules.review_url) return "noReview";
  if (j.code_problem) return "code";
  if (j.kind === "marketing" && !o.asks_consent && !o.reachable) return "consent";
  return null;
}

export function stateOf(o: Overview, j: Journey): CardState {
  if (!j.on) return "off";
  // The order, eSIM and how-to emails go out as part of the order, also while the rest is paused.
  if (problemOf(o, j) || (!o.rules.enabled && j.kind !== "existing")) return "part";
  return "live";
}

export const share = (part: number, of: number) => (of ? Math.round((part / of) * 100) : null);
