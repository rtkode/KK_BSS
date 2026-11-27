/** What the shop sells, from the Store API (or sample data in the demo). */
import { useEffect, useState } from "react";
import { DEMO_COUNTRIES, demoPlans } from "./demo";
import { api, live, store } from "./store";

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

/** Online payment is not open yet for real shops (store.checkout). */
export const checkoutOpen = () => store.checkout;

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

/** Hash routes: #/ , #/destinations?q= , #/d/<code> , #/checkout/<code>/<plan id> */
export function useRoute(): string[] {
  const read = () => window.location.hash.replace(/^#\/?/, "").split("?")[0].split("/").filter(Boolean).map(decodeURIComponent);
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
