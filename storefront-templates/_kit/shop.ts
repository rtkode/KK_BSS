/** What the shop sells, from the Store API (or sample data in the demo). */
import { useEffect, useState } from "react";
import { DEMO_COUNTRIES, demoPlans } from "./demo";
import { NO_FORM, type Answers, type CustomerForm, type Service, type Visitor, checkoutBody } from "./customer";
import type { OfferChoice } from "./offers";
import { DEMO_ESIM_CHOICE, DEMO_ORDER_ESIM, type EsimChoiceResult, type OrderEsim } from "./esim";
import { ApiError, api, live, store } from "./store";
import { accountToken } from "./account";
import { tokenPayError, toTokens, type TokenCheckout, type TokenInfo } from "./tokens";

export type Destination = {
  code: string;
  name: string;
  continent: string | null;
  popular: boolean;
  plans: number;
  from_price: number | null;
  currency: string | null;
};

export type Plan = {
  id: string;
  name: string;
  catalogue_name: string;
  kind: "single" | "regional" | "global";
  service: "data" | "full";
  data: string;
  data_amount: number;
  data_unit: string;
  validity_days: number;
  voice_minutes: number | null;
  sms_count: number | null;
  price: number;
  currency: string | null;
  countries: number;
  popular: boolean;
  /** The price in the shop's tokens, when it shows token prices. */
  token_price?: number | null;
};

export type Quote = {
  ok: boolean;
  message: string | null;
  price: number;
  discount: number;
  final: number;
  currency: string | null;
  promotion: { name: string; badge: string | null } | null;
};

let cache: Promise<Destination[]> | null = null;

export function loadDestinations(): Promise<Destination[]> {
  if (!live) return Promise.resolve(DEMO_COUNTRIES);
  cache ??= api<Destination[]>("/destinations").catch((e) => {
    cache = null;
    throw e;
  });
  return cache;
}

export async function countryPlans(code: string): Promise<Plan[]> {
  if (!live) return demoPlans(code);
  return (await api<{ plans: Plan[] }>(`/destinations/${encodeURIComponent(code)}`)).plans;
}

export async function quote(planId: string, code: string | null): Promise<Quote> {
  if (!live) {
    const p = (await demoPlans("US")).find((x) => x.id === planId) ?? (await demoPlans("US"))[0];
    const ok = !!code && code.toUpperCase() === "WELCOME10";
    const discount = ok ? Math.round(p.price * 10) / 100 : 0;
    return { ok: ok || !code, message: code && !ok ? "That code isn't valid." : null, price: p.price, discount,
      final: p.price - discount, currency: p.currency, promotion: ok ? { name: "Welcome offer", badge: "10% off" } : null };
  }
  return api<Quote>("/quote", { method: "POST", body: { plan_id: planId, code } });
}

/** What the checkout asks the buyer, per kind of plan. */
export const customerForm = (): CustomerForm => store.customer_form ?? NO_FORM;

/** Whether this visitor may buy here (shops that sell to some countries only). */
export function getVisitor(): Promise<Visitor> {
  if (!live) return Promise.resolve({ country: null, allowed: true, message: null });
  return api<Visitor>("/visitor");
}

/** The shop takes payments online (a payment gateway is switched on). */
export const checkoutOpen = () => store.checkout;
/** Payments are test payments (test cards, no real money). */
export const testMode = () => store.payment?.mode === "test";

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
  /** "tokens" when paid from the customer's token wallet (`tokens` says how many), "split" when
   *  the wallet paid part (`tokens`) and the card the rest (`card_amount`). */
  paid_with?: "card" | "tokens" | "split";
  tokens?: number | null;
  card_amount?: number | null;
  /** Once issued: the eSIM's ICCID and every plan on it (missing on older servers). */
  esim?: OrderEsim | null;
};

/** The eSIMs the customer already has from this plan's supplier (see _kit/esim.tsx). The
 *  demo asks for any email with "again" in it, to show the question. */
/** esimChoice with the signed-in customer's session, if any (then full ICCIDs and plans). */
export const loadOwnEsims = (planId: string, email: string) => esimChoice(planId, email, live ? accountToken(store.slug) : null);

export async function esimChoice(planId: string, email: string, token?: string | null): Promise<EsimChoiceResult> {
  if (!live) return email.includes("again") ? DEMO_ESIM_CHOICE : { ask: false, esims: [], detail: false };
  return api<EsimChoiceResult>("/esim-choice", { method: "POST", body: { plan_id: planId, email }, token });
}

/** The shop's subscriber tokens, when they are on. */
export const tokenInfo = (): TokenInfo | null => store.tokens ?? null;
/** A plan's price in tokens (the server's, else worked out the same way). */
export const planTokens = (p: Pick<Plan, "price" | "token_price">): number | null => p.token_price ?? toTokens(p.price, tokenInfo());

/** Start paying: the order is made and the browser goes to the payment page (Stripe). It
 *  comes back to this page with ?order=<id>&key=<key>, which opens the order page. */
export async function startCheckout(o: { planId: string; email: string; code: string | null; country: string | null;
  service?: Service; answers?: Answers; offer?: OfferChoice;
  /** Pay from the signed-in customer's token wallet (`token`: their sign-in) instead of by card,
   *  or "split": the wallet's free tokens first and the rest by card. */
  payWith?: "card" | "tokens" | "split"; token?: string | null;
  /** Which eSIM: "new" or one the customer has (see _kit/esim.tsx); null when not asked. */
  esim?: string | null }) {
  if (!live) {
    window.location.hash = o.payWith === "tokens" ? "#/order/demo/demo-tokens" : o.payWith === "split" ? "#/order/demo/demo-split" : "#/order/demo/demo";
    return;
  }
  const back = new URL(window.location.href);
  back.hash = "";
  for (const k of ["order", "key", "cancelled"]) back.searchParams.delete(k);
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
      window.location.hash = `#/order/${encodeURIComponent(r.order_id)}/${encodeURIComponent(r.key)}`;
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
    if (e instanceof ApiError && e.status === 409) throw new Error("Online payment isn't open right now.");
    if (e instanceof ApiError && e.status === 429) throw new Error("Too many tries. Wait a minute and try again.");
    throw new Error(e instanceof ApiError && e.detail ? e.detail : "The payment page couldn't be opened. Please try again.");
  }
}

const DEMO_ORDER: Order = {
  id: "demo", number: "DEMO-7K3M9Q", status: "paid", fulfilment: "delivered", email: "you@example.com",
  plan_name: "5 GB", data: "5 GB", validity_days: 30, country: "US", price: 12, discount: 0, total: 12, currency: "USD",
  promo_code: null, mode: "test", paid_at: new Date().toISOString(), checkout_url: null, esim: DEMO_ORDER_ESIM,
};

export async function getOrder(id: string, key: string): Promise<Order> {
  if (!live || id === "demo") return key === "demo-tokens" ? { ...DEMO_ORDER, paid_with: "tokens", tokens: 12 } : key === "demo-split" ? { ...DEMO_ORDER, paid_with: "split", tokens: 8, card_amount: 4 } : DEMO_ORDER;
  return api<Order>(`/orders/${encodeURIComponent(id)}?key=${encodeURIComponent(key)}`);
}

/** An order, checked again every 2 seconds for a little while if the payment isn't confirmed
 *  yet (the provider can take a moment). null while loading, "missing" when not found. */
export function useOrder(id: string, key: string) {
  const [order, setOrder] = useState<Order | null | "missing">(null);
  useEffect(() => {
    let tries = 0;
    let stop = false;
    let timer: number | undefined;
    const load = () => {
      getOrder(id, key).then((o) => {
        if (stop) return;
        setOrder(o);
        const busy = o.status === "pending" || (o.status === "paid" && (o.fulfilment ?? "waiting") === "waiting");
        if (busy && tries++ < 15) timer = window.setTimeout(load, 2000);
      }).catch(() => !stop && setOrder("missing"));
    };
    load();
    return () => { stop = true; window.clearTimeout(timer); };
  }, [id, key]);
  return order;
}

export function money(amount: number | null | undefined, currency?: string | null) {
  if (amount == null) return "";
  const code = currency || store.currency || "USD";
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: code }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${code}`;
  }
}

export const flagUrl = (code: string) => `flags/${code.toLowerCase()}.svg`;

export function slugOf(name: string) {
  return name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

export function search(all: Destination[], q: string): Destination[] {
  const n = norm(q);
  if (!n) return all;
  const starts = all.filter((d) => norm(d.name).startsWith(n) || norm(d.code) === n);
  const rest = all.filter((d) => !starts.includes(d) && norm(d.name).includes(n));
  return [...starts, ...rest];
}

/** "1 GB", "Unlimited calls"... */
export function extras(p: Plan) {
  if (p.service !== "full") return "Data only";
  return `${p.voice_minutes ?? 0} min · ${p.sms_count ?? 0} SMS`;
}

/** Destinations once loaded (null while loading, [] on error). */
export function useDestinations() {
  const [all, setAll] = useState<Destination[] | null>(null);
  useEffect(() => {
    loadDestinations().then(setAll).catch(() => setAll([]));
  }, []);
  return all;
}

/** The shop's featured destinations (a setting with names or codes), else popular ones. */
export function featured(all: Destination[], wanted: string, n: number) {
  const keys = wanted.split(",").map((s) => norm(s)).filter(Boolean);
  const pick = keys.length
    ? keys.map((k) => all.find((d) => norm(d.name) === k || norm(d.code) === k)).filter((d): d is Destination => !!d)
    : [...all.filter((d) => d.popular), ...all.filter((d) => !d.popular)];
  return pick.slice(0, n);
}

/** Back from the payment page (?order=&key=, and &cancelled=1 when the customer gave up):
 *  read once when the page loads, then the order page shows it. */
const returned = (() => {
  const q = new URLSearchParams(window.location.search);
  const order = q.get("order");
  const key = q.get("key");
  if (!order || !key) return null;
  const route = `#/order/${encodeURIComponent(order)}/${encodeURIComponent(key)}${q.get("cancelled") ? "/cancelled" : ""}`;
  try {
    const url = new URL(window.location.href);
    for (const k of ["order", "key", "cancelled"]) url.searchParams.delete(k);
    url.hash = route;
    window.history.replaceState(null, "", url.toString());
  } catch {
    window.location.hash = route; // sandboxed page: the address can't be rewritten
  }
  return route;
})();

/** Hash routes: #/ , #/destinations?q= , #/d/<code> , #/checkout/<code>/<plan id> ,
 *  #/order/<id>/<key>[/cancelled] */
export function useRoute(): string[] {
  const read = () => (window.location.hash || returned || "").replace(/^#\/?/, "").split("?")[0].split("/").filter(Boolean).map(decodeURIComponent);
  const [parts, setParts] = useState(read);
  useEffect(() => {
    const on = () => {
      setParts(read());
      if (!window.location.hash.startsWith("#/#")) window.scrollTo({ top: 0 });
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return parts;
}

export const hashQuery = (name: string) => new URLSearchParams(window.location.hash.split("?")[1] ?? "").get(name) ?? "";
