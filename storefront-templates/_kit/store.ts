/**
 * Shared by the storefront templates in this folder (copied into each build by Vite).
 *
 * KK BSS puts the shop into the page as `<script id="kk-store" type="application/json">`:
 * the Store API address, a preview token (while the shop is closed) and the shop itself.
 * Without it (the template opened on its own with `npm run dev`) the page runs as a demo.
 * `?store=<shop>` in dev loads a real shop through the Vite proxy.
 */
import type { CustomerForm } from "./customer";
import type { MvnoInfo } from "./mvno";
import { offerLook } from "./offers";
import type { TokenInfo } from "./tokens";

export type StoreInfo = {
  slug: string;
  name: string;
  logo_url: string | null;
  favicon_url: string | null;
  primary_color: string | null;
  accent_color: string | null;
  support_email: string | null;
  currency: string | null;
  language: string;
  settings: Record<string, unknown>;
  open: boolean;
  /** The shop takes payments (a gateway is switched on). */
  checkout: boolean;
  payment?: { provider: string; mode: "test" | "live" } | null;
  /** What the checkout asks the buyer (set in KK BSS, Customers > Settings). Missing on older servers. */
  customer_form?: CustomerForm;
  /** Customers can sign in (email + code) to see their eSIMs and orders. */
  accounts?: boolean;
  /** The shop's subscriber tokens, when they are on (see _kit/tokens.tsx). */
  tokens?: TokenInfo | null;
  /** Mobile plans with a permanent number, when the shop sells them (see _kit/mvno.tsx). */
  mvno?: MvnoInfo | null;
  /** The builder's pages and blocks, for templates with a builder (see studio/). */
  layout?: unknown;
};

type Config = { api: string; preview: string | null; store: StoreInfo };

const DEMO: StoreInfo = {
  slug: "demo", name: "Demo Mobile", logo_url: null, favicon_url: null, primary_color: null,
  accent_color: null, support_email: "help@example.com", currency: "USD", language: "en",
  settings: {}, open: true, checkout: true, payment: { provider: "stripe", mode: "test" },
  customer_form: {
    fields: {
      data: [
        { key: "first_name", label: "First name", type: "text", required: true },
        { key: "last_name", label: "Last name", type: "text", required: true },
      ],
      full: [
        { key: "first_name", label: "First name", type: "text", required: true },
        { key: "last_name", label: "Last name", type: "text", required: true },
        { key: "country", label: "Country", type: "country", required: true },
      ],
    },
    kyc: { data: false, full: false, documents: [{ key: "passport", label: "Passport" }] },
    allowed_countries: null,
    terms: { required: true, url: null },
    marketing: true,
  },
  accounts: true,
  tokens: {
    name: "Credits", symbol: "CR", value: 1, currency: "USD", decimals: 0, pay: true, show_prices: true, wallets: true,
    packs: [{ tokens: 10, bonus: 0, price: 10 }, { tokens: 25, bonus: 2, price: 25 }, { tokens: 50, bonus: 6, price: 50 }],
    custom: { min: 5, max: 200 }, max_balance: null,
  },
};

function readConfig(): Config | null {
  try {
    const el = document.getElementById("kk-store");
    if (el?.textContent) return JSON.parse(el.textContent) as Config;
  } catch {
    /* demo */
  }
  const dev = new URLSearchParams(window.location.search).get("store");
  if (dev && import.meta.env.DEV) {
    return { api: `/store-api/v1/stores/${encodeURIComponent(dev)}`, preview: null, store: { ...DEMO, slug: dev } };
  }
  return null;
}

const config = readConfig();

/** True for a real shop (data from KK BSS), false for the demo. */
export const live = config !== null;
export let store: StoreInfo = config?.store ?? DEMO;

/** Dev with ?store=: the page only knows the API address, so load the shop first. */
export async function loadStore(): Promise<StoreInfo> {
  if (config && import.meta.env.DEV && !document.getElementById("kk-store")) store = await api<StoreInfo>("");
  return store;
}

export class ApiError extends Error {
  /** The server's reason, when it gave one people can read. */
  constructor(public status: number, public detail: string | null = null) {
    super(detail ?? `Store API ${status}`);
  }
}

export async function api<T>(path: string, init?: { method?: string; body?: unknown; token?: string | null }): Promise<T> {
  if (!config) throw new Error("No shop: the page runs as a demo.");
  const url = new URL(config.api + path, window.location.href);
  if (config.preview) url.searchParams.set("preview", config.preview);
  const res = await fetch(url.toString(), {
    method: init?.method ?? "GET",
    headers: {
      ...(init?.body !== undefined ? { "content-type": "application/json" } : {}),
      // A signed-in customer (the customer area): see _kit/account.tsx.
      ...(init?.token ? { authorization: `Bearer ${init.token}` } : {}),
    },
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    credentials: "omit",
  });
  if (!res.ok) {
    let detail: string | null = null;
    try {
      const d = ((await res.json()) as { detail?: unknown }).detail;
      if (Array.isArray(d) && typeof d[0] === "string") detail = d[0];
      // A sentence (not a code like "not_found") is meant for people.
      else if (typeof d === "string" && d.includes(" ")) detail = d;
    } catch {
      /* no body */
    }
    throw new ApiError(res.status, detail);
  }
  return (await res.json()) as T;
}

/** A setting's value. A real shop sends every setting (defaults filled in), so an empty one
 *  stays empty; the fallback is for the demo. */
export function setting<T>(key: string, fallback: T): T {
  const v = store.settings[key];
  if (live && Object.prototype.hasOwnProperty.call(store.settings, key)) {
    if (v === null || v === undefined) return (typeof fallback === "string" ? "" : fallback) as T;
    return v as T;
  }
  return v === undefined || v === null || v === "" ? fallback : (v as T);
}

export const text = (key: string, fallback: string) => setting<string>(key, fallback);
export const on = (key: string, fallback = true) => setting<boolean>(key, fallback);
export function rows<T extends Record<string, string>>(key: string, fallback: T[]): T[] {
  const v = setting<T[]>(key, fallback);
  return Array.isArray(v) ? v.filter((r) => Object.values(r).some((x) => x && String(x).trim())) : fallback;
}

/** Page title, favicon, language, and colour settings onto CSS variables. */
export function applyTheme(vars: Record<string, string>, title: string) {
  for (const [name, key] of Object.entries(vars)) {
    const value = setting(key, "");
    if (value) document.documentElement.style.setProperty(name, value);
  }
  document.title = text("page_title", "") || title;
  if (store.favicon_url) {
    const link = document.querySelector<HTMLLinkElement>("link[rel='icon']");
    if (link) link.href = new URL(store.favicon_url, window.location.href).toString();
  }
  document.documentElement.lang = store.language || "en";
}

export const logoUrl = () => (store.logo_url ? new URL(store.logo_url, window.location.href).toString() : null);

/** The customer area's link to the Store API (see _kit/account.tsx). */
export const accountClient = {
  live,
  get slug() { return store.slug; },
  call: api,
  status: (e: unknown) => (e instanceof ApiError ? e.status : null),
};

/** The offers at checkout's link to the Store API (see _kit/offers.tsx). */
export const offersClient = { live, call: api };
/** The shop's offers look and motion (settings `offers_look`, `offers_animate`). */
export const offersLook = () => {
  // The demo takes ?offers=<look> to try each one.
  const tryLook = !live ? new URLSearchParams(window.location.search).get("offers") : null;
  return {
    look: offerLook((tryLook || String(setting<string>("offers_look", "ticket") || "ticket")).toLowerCase()),
    animate: setting<boolean>("offers_animate", true) !== false,
  };
};
