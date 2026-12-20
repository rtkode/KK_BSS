import type { Destination } from "./destinations";
import { offerLook, type OfferChoice } from "@kit/offers";
import { NO_FORM, checkoutBody, type Answers, type CustomerForm, type Service, type Visitor } from "@kit/customer";
import { ApiError, api, go, link, live, setting, store } from "./store";
import { tokenPayError, toTokens, type TokenCheckout, type TokenInfo } from "@kit/tokens";
import { DEMO_ESIM_CHOICE, DEMO_ORDER_ESIM, type EsimChoiceResult, type OrderEsim } from "@kit/esim";
import { accountToken } from "@kit/account";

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
  /** data: data only; full: with minutes and SMS (the shop may ask more details for these). */
  service: "data" | "full";
  catalogue: string;
  countries: number;
  /** The price in the shop's tokens, when it shows token prices. */
  tokens: number | null;
};

export type ApiPlan = {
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
  token_price?: number | null;
};

// Placeholder packages taken from the Figma "Choose plan" screen, for the demo.
const samplePlans: Plan[] = [
  { id: "1gb-7d", days: 7, data: "1 GB", minutes: 10, sms: 10, price: 7 },
  { id: "2gb-15d", days: 15, data: "2 GB", minutes: 20, sms: 20, price: 16 },
  { id: "5gb-30d", days: 30, data: "5 GB", minutes: 30, sms: 30, price: 35 },
  { id: "10gb-30d", days: 30, data: "10 GB", minutes: 100, sms: 100, price: 56 },
  { id: "20gb-30d", days: 30, data: "20 GB", minutes: 200, sms: 200, price: 89.1 },
].map((p) => ({ ...p, currency: "USD", kind: "single" as const, service: "full" as const, catalogue: "", countries: 1, tokens: Math.ceil(p.price) }));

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
    service: p.service,
    catalogue: p.catalogue_name,
    countries: p.countries,
    tokens: p.token_price ?? toTokens(p.price, tokenInfo()),
  };
}

/** The shop's subscriber tokens, when they are on (the demo shows sample ones). */
export const tokenInfo = (): TokenInfo | null => (live ? store.tokens ?? null : DEMO_TOKENS);
const DEMO_TOKENS: TokenInfo = {
  name: "Credits", symbol: "CR", value: 1, currency: "USD", decimals: 0, pay: true, show_prices: true, wallets: true,
  packs: [{ tokens: 10, bonus: 0, price: 10 }, { tokens: 25, bonus: 2, price: 25 }, { tokens: 50, bonus: 6, price: 50 }],
  custom: { min: 5, max: 200 }, max_balance: null,
};

/** The plans the page was rendered with: [country code, plans]. */
let primed: [string, Plan[]] | null = null;
export function primePlans(code: string | null, rows: ApiPlan[] | null) {
  primed = code && rows ? [code.toUpperCase(), rows.map(fromApi)] : null;
}
/** The country's plans when the page came with them (no call needed). */
export const knownPlans = (code: string): Plan[] | null =>
  primed && primed[0] === code.toUpperCase() ? primed[1] : null;

/** Packages available for a country, the country's own first, cheapest first. */
export async function getCountryPlans(country: Destination): Promise<Plan[]> {
  if (!live) return samplePlans;
  const ready = knownPlans(country.code);
  if (ready) return ready;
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

/** Online payment: on for a real shop when a payment gateway is switched on; the demo pretends. */
export const checkoutOpen = () => !live || store.checkout;
/** Test payments (test cards, no real money). */
export const testMode = () => !live || store.payment?.mode === "test";

export type Order = {
  id: string;
  number: string;
  status: "pending" | "paid" | "failed" | "expired" | "refunded";
  fulfilment: string | null;
  email: string;
  plan_name: string;
  data: string | null;
  validity_days: number | null;
  country: string | null;
  price: number;
  discount: number;
  total: number;
  currency: string;
  promo_code: string | null;
  mode: "test" | "live";
  paid_at: string | null;
  checkout_url: string | null;
  /** "tokens" when paid from the customer's token wallet (`tokens` says how many). */
  paid_with?: "card" | "tokens" | "split";
  tokens?: number | null;
  card_amount?: number | null;
  /** Once issued: the eSIM's ICCID and every plan on it (missing on older servers). */
  esim?: OrderEsim | null;
};

/** The eSIMs the customer already has from this plan's supplier (see _kit/esim.tsx). The demo
 *  asks for any email with "again" in it. */
export async function loadOwnEsims(planId: string, email: string): Promise<EsimChoiceResult> {
  if (!live) return email.includes("again") ? DEMO_ESIM_CHOICE : { ask: false, esims: [], detail: false };
  return api<EsimChoiceResult>("/esim-choice", { method: "POST", body: { plan_id: planId, email }, token: accountToken(store.slug) });
}

/**
 * Pay on the payment provider's own secure page (Stripe Checkout): KK BSS makes the order and
 * the browser goes there. Card details are never typed into the shop. The customer comes back
 * with ?order=<id>&key=<key>, which opens the order page. The demo goes straight to it.
 */
/** What the checkout asks the buyer, per kind of plan. */
export const customerForm = (): CustomerForm => store.customer_form ?? NO_FORM;

/** Whether this visitor may buy here (shops that sell to some countries only). */
export function getVisitor(): Promise<Visitor> {
  if (!live) return Promise.resolve({ country: null, allowed: true, message: null });
  return api<Visitor>("/visitor");
}

export async function startCheckout(o: { planId: string; email: string; code: string | null; country: string;
  service?: Service; answers?: Answers; offer?: OfferChoice;
  /** Pay from the signed-in customer's token wallet (`token`: their sign-in) instead of by card,
   *  or "split": the wallet's free tokens first and the rest by card. */
  payWith?: "card" | "tokens" | "split"; token?: string | null;
  /** Which eSIM: "new" or one the customer has (see _kit/esim.tsx); null when not asked. */
  esim?: string | null }) {
  if (!live) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    go(o.payWith === "tokens" ? "#/order/demo/demo-tokens" : o.payWith === "split" ? "#/order/demo/demo-split" : "#/order/demo/demo");
    return;
  }
  // Back from paying: the order page (KK BSS adds ?order=&key=, and &cancelled=1).
  const back = new URL(link("order"), window.location.href);
  if (o.payWith === "tokens") {
    try {
      const r = await api<TokenCheckout>("/checkout", {
        method: "POST", token: o.token,
        body: {
          plan_id: o.planId, email: o.email.trim(), code: o.offer?.code ?? o.code, offer_id: o.offer?.offer_id ?? null,
          no_offer: o.offer?.no_offer ?? false, country: o.country, return_url: back.toString(), pay_with: "tokens", esim: o.esim ?? null,
          ...(o.answers ? checkoutBody(customerForm(), o.service ?? "data", o.answers) : {}),
        },
      });
      go(`#/order/${encodeURIComponent(r.order_id)}/${encodeURIComponent(r.key)}`);
    } catch (e) {
      throw new Error(tokenPayError(e instanceof ApiError ? e.status : null, e instanceof ApiError ? e.detail : null));
    }
    return;
  }
  try {
    const split = o.payWith === "split";
    const r = await api<{ checkout_url: string }>("/checkout", {
      method: "POST", token: split ? o.token : accountToken(store.slug),
      body: {
        plan_id: o.planId, email: o.email.trim(), code: o.offer?.code ?? o.code, offer_id: o.offer?.offer_id ?? null,
        no_offer: o.offer?.no_offer ?? false, country: o.country, return_url: back.toString(), esim: o.esim ?? null,
        ...(split ? { pay_with: "split" } : {}),
        ...(o.answers ? checkoutBody(customerForm(), o.service ?? "data", o.answers) : {}),
      },
    });
    window.location.assign(r.checkout_url);
  } catch (e) {
    if (o.payWith === "split" && e instanceof ApiError && (e.status === 401 || (e.status === 409 && e.detail))) {
      throw new Error(tokenPayError(e.status, e.detail));
    }
    if (e instanceof ApiError && e.status === 422 && !e.detail) throw new Error("Check your email address.");
    if (e instanceof ApiError && e.status === 409) throw new Error("Online payment isn’t open right now.");
    if (e instanceof ApiError && e.status === 429) throw new Error("Too many tries. Wait a minute and try again.");
    throw new Error(e instanceof ApiError && e.detail ? e.detail : "The payment page couldn’t be opened. Please try again.");
  }
}

const DEMO_ORDER: Order = {
  id: "demo", number: "EMO-7K3M9Q", status: "paid", fulfilment: "delivered", email: "you@example.com",
  plan_name: "5 GB", data: "5 GB", validity_days: 30, country: null, price: 12, discount: 0, total: 12,
  currency: "USD", promo_code: null, mode: "test", paid_at: new Date().toISOString(), checkout_url: null,
  esim: DEMO_ORDER_ESIM,
};

export async function getOrder(id: string, key: string): Promise<Order> {
  if (!live || id === "demo") return key === "demo-tokens" ? { ...DEMO_ORDER, paid_with: "tokens", tokens: 12 } : key === "demo-split" ? { ...DEMO_ORDER, paid_with: "split", tokens: 8, card_amount: 4 } : DEMO_ORDER;
  return api<Order>(`/orders/${encodeURIComponent(id)}?key=${encodeURIComponent(key)}`);
}

/** The offers at checkout's link to the Store API (see _kit/offers.tsx). */
export const offersClient = { live, call: api };
/** The shop's offers look and motion (settings `offers_look`, `offers_animate`). */
export const offersLook = () => {
  // The demo takes ?offers=<look> to try each one.
  const tryLook = null as string | null;
  return {
    look: offerLook((tryLook || String(setting<string>("offers_look", "ticket") || "ticket")).toLowerCase()),
    animate: setting<boolean>("offers_animate", true) !== false,
  };
};
