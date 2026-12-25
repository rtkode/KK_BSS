/**
 * The shop this page belongs to, and calls to its Store API.
 *
 * KK BSS puts the shop's data into the page as `<script id="kk-store" type="application/json">`:
 * the API address, a preview token (while the shop is closed) and the shop itself (name, logo,
 * colours, currency and the values of the settings listed in public/storefront.json).
 *
 * Without it (opening the template on its own with `npm run dev`) the page runs as a demo with
 * the sample data in destinations.ts and plans.ts. `?store=<partner>` in dev loads a real shop
 * through the Vite proxy instead.
 */

import type { CustomerForm } from "@kit/customer";
import type { MvnoInfo } from "@kit/mvno";
import type { TokenInfo } from "@kit/tokens";

export type StoreSettings = Record<string, unknown>;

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
  settings: StoreSettings;
  open: boolean;
  checkout: boolean;
  payment?: { provider: string; mode: "test" | "live" } | null;
  /** What the checkout asks the buyer (set in KK BSS, Customers > Settings). Missing on older servers. */
  customer_form?: CustomerForm;
  /** Customers can sign in (email + code) to see their eSIMs and orders. */
  accounts?: boolean;
  /** The shop's subscriber tokens, when they are on (see ../_kit/tokens.tsx). */
  tokens?: TokenInfo | null;
  /** Mobile plans with a permanent number, when the shop sells them (see ../_kit/mvno.tsx). */
  mvno?: MvnoInfo | null;
};

type Config = { api: string; preview: string | null; store: StoreInfo };

function readConfig(): Config | null {
  try {
    const el = document.getElementById("kk-store");
    if (el?.textContent) return JSON.parse(el.textContent) as Config;
  } catch {
    /* fall through to demo */
  }
  const dev = new URLSearchParams(window.location.search).get("store");
  if (dev && import.meta.env.DEV) {
    return { api: `/store-api/v1/stores/${encodeURIComponent(dev)}`, preview: null, store: { ...DEMO, slug: dev } };
  }
  return null;
}

const DEMO: StoreInfo = {
  slug: "demo",
  name: "EMOSIM",
  logo_url: null,
  favicon_url: null,
  primary_color: null,
  accent_color: null,
  support_email: "emosim.ng@gmail.com",
  currency: "USD",
  language: "en",
  settings: {},
  open: true,
  checkout: false,
  accounts: true,
};

const config = readConfig();

/** True when the page runs as a real shop (data from KK BSS), false for the demo. */
export const live = config !== null;

/** The customer area's link to the Store API (see ../_kit/account.tsx). */
export const accountClient = {
  live: config !== null,
  get slug() { return store.slug; },
  call: api,
  status: (e: unknown) => (e instanceof ApiError ? e.status : null),
};

export let store: StoreInfo = config?.store ?? DEMO;

/** Load the shop's details when only the API address is known (dev with ?store=). */
export async function refreshStore(): Promise<StoreInfo> {
  if (!config) return store;
  store = await api<StoreInfo>("");
  return store;
}

export class ApiError extends Error {
  /** The server's reason, when it gave one people can read. */
  constructor(public status: number, public detail: string | null = null) {
    super(detail ?? `Store API ${status}`);
  }
}

/** Call the shop's Store API: `api("/destinations")`. */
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

/** A setting's value from the shop, else the given default (the manifest's defaults come
 * filled in by KK BSS; the fallback is for the demo). */
export function setting<T>(key: string, fallback: T): T {
  const v = store.settings[key];
  if (live && Object.prototype.hasOwnProperty.call(store.settings, key)) {
    // A real shop sends every setting; one left empty stays empty (text) or off.
    if (v === null || v === undefined) return (typeof fallback === "string" ? "" : fallback) as T;
    return v as T;
  }
  return v === undefined || v === null || v === "" ? fallback : (v as T);
}

/** The shop's colours onto the page's CSS variables (see index.css :root). */
export function applyTheme() {
  const vars: Record<string, string> = {
    "--navy": setting("color_dark", ""),
    "--blue": setting("color_main", ""),
    "--sky": setting("color_background", ""),
    "--yellow": setting("color_highlight", ""),
    "--pink": setting("color_accent", ""),
  };
  for (const [name, value] of Object.entries(vars)) {
    if (value) document.documentElement.style.setProperty(name, value);
  }
  document.title = setting("page_title", "") || `${store.name} | eSIM data for travellers`;
  if (store.favicon_url) {
    const link = document.querySelector<HTMLLinkElement>("link[rel='icon']");
    if (link) link.href = new URL(store.favicon_url, window.location.href).toString();
  }
  document.documentElement.lang = store.language || "en";
}

/** Absolute address for something the API returns as a path (logo, favicon). */
export function apiUrl(path: string | null): string | null {
  return path ? new URL(path, window.location.href).toString() : null;
}
