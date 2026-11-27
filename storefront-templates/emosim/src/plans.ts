import type { Destination } from "./destinations";
import { api, live, store } from "./store";

export type Plan = {
  id: string;
  days: number;
  data: string; // e.g. "1 GB"
  /** Data only plans have no minutes or SMS. */
  minutes: number | null;
  sms: number | null;
  price: number;
  currency: string | null;
  /** Regional and global plans cover more countries than the one picked. */
  kind: "single" | "regional" | "global";
  catalogue: string;
  countries: number;
};

type ApiPlan = {
  id: string;
  name: string;
  catalogue_name: string;
  kind: Plan["kind"];
  service: "data" | "full";
  data: string;
  validity_days: number;
  voice_minutes: number | null;
  sms_count: number | null;
  price: number;
  currency: string | null;
  countries: number;
};

// Placeholder packages taken from the Figma "Choose plan" screen, for the demo.
const samplePlans: Plan[] = [
  { id: "1gb-7d", days: 7, data: "1 GB", minutes: 10, sms: 10, price: 7 },
  { id: "2gb-15d", days: 15, data: "2 GB", minutes: 20, sms: 20, price: 16 },
  { id: "5gb-30d", days: 30, data: "5 GB", minutes: 30, sms: 30, price: 35 },
  { id: "10gb-30d", days: 30, data: "10 GB", minutes: 100, sms: 100, price: 56 },
  { id: "20gb-30d", days: 30, data: "20 GB", minutes: 200, sms: 200, price: 89.1 },
].map((p) => ({ ...p, currency: "USD", kind: "single" as const, catalogue: "", countries: 1 }));

function fromApi(p: ApiPlan): Plan {
  return {
    id: p.id,
    days: p.validity_days,
    data: p.data,
    minutes: p.service === "full" ? p.voice_minutes : null,
    sms: p.service === "full" ? p.sms_count : null,
    price: p.price,
    currency: p.currency,
    kind: p.kind,
    catalogue: p.catalogue_name,
    countries: p.countries,
  };
}

/** Packages available for a country, the country's own first, cheapest first. */
export async function getCountryPlans(country: Destination): Promise<Plan[]> {
  if (!live) return samplePlans;
  const out = await api<{ plans: ApiPlan[] }>(`/destinations/${encodeURIComponent(country.code)}`);
  return out.plans.map(fromApi);
}

export function formatPrice(amount: number, currency?: string | null) {
  const code = currency || store.currency || "USD";
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: code }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${code}`;
  }
}

/** "100 minutes • 50 SMS", or "Data only". */
export function extras(plan: Plan) {
  if (plan.minutes == null && plan.sms == null) return "Data only";
  return `${plan.minutes ?? 0} minutes • ${plan.sms ?? 0} SMS`;
}

export type Quote = {
  ok: boolean;
  message: string | null;
  price: number;
  discount: number;
  final: number;
  currency: string | null;
  promotion: { name: string; badge: string | null } | null;
};

/** What a plan costs with a promo code (or the best automatic offer with none). */
export async function quote(planId: string, code: string | null): Promise<Quote> {
  return api<Quote>("/quote", { method: "POST", body: { plan_id: planId, code } });
}

export type PaymentRequest = {
  planId: string;
  country: string;
  email: string;
  nameOnCard: string;
  cardNumber: string;
  expiry: string;
  cvc: string;
};

/** Online payment is not switched on yet (store.checkout); the demo pretends it worked. */
export const checkoutOpen = () => !live || store.checkout;

/**
 * Placeholder payment for the demo: waits a moment and succeeds.
 * Real payment goes through KK BSS and the shop's payment provider (next phase);
 * card details are never kept in the browser.
 */
export async function submitPayment(_request: PaymentRequest): Promise<{ orderId: string }> {
  if (live) throw new Error("Online payment isn't open yet.");
  await new Promise((resolve) => setTimeout(resolve, 900));
  return { orderId: `EMO-${Date.now().toString(36).toUpperCase()}` };
}
