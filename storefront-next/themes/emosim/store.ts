/**
 * The shop the Emosim pages are showing, and calls to its Store API.
 *
 * The Emosim template reads the shop from a script KK BSS puts in its page. Here the Next.js page
 * hands it over instead: `useShop(...)` runs at the top of every render, on the server (one
 * render at a time, start to finish, so requests never mix) and in the browser.
 *
 * Addresses are real paths, not the template's #/ routes, so every page can be rendered on the
 * server: `link("destinations/japan")` gives the shop's own address for it (/s/<shop>/... on the
 * platform's address, /... on its own domain), keeping a closed shop's preview token.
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
  customer_form?: CustomerForm;
  accounts?: boolean;
  tokens?: TokenInfo | null;
  mvno?: MvnoInfo | null;
};

export type Shop = { api: string; base: string; preview: string; store: StoreInfo };

/** Always a real shop here (the template's demo mode is not carried over). */
export const live = true;

let shop: Shop = {
  api: "", base: "/", preview: "",
  store: { slug: "", name: "", logo_url: null, favicon_url: null, primary_color: null, accent_color: null,
    support_email: null, currency: null, language: "en", settings: {}, open: true, checkout: false },
};
export let store: StoreInfo = shop.store;

export function setShop(s: Shop) {
  shop = s;
  store = s.store;
}

/** The theme's own files (pictures, flags, fonts), served through the API like the page. */
export const ASSETS = "/store-api/v1/next/theme/emosim/";

/** The shop's address for a page ("" home, "destinations", "destinations/japan", ...). */
export function link(path = "", query: Record<string, string> = {}): string {
  const q = new URLSearchParams(query);
  if (shop.preview) q.set("preview", shop.preview);
  const s = q.toString();
  const [p, hash] = path.split("#");
  return `${shop.base}${p.replace(/^\//, "")}${s ? `?${s}` : ""}${hash !== undefined ? `#${hash}` : ""}`;
}

/**
 * The real address for one of the template's own "#/..." routes, so its links keep their shape:
 * "#/destinations?q=ja" -> destinations?q=ja, "#/order/<id>/<key>" -> order?order=&key=,
 * "#/login" -> account. Anything else ("#contact", a full address) is left as it is.
 */
export function href(route: string): string {
  if (!route.startsWith("#/")) return route;
  const [path, qs = ""] = route.slice(2).split("?");
  const query = Object.fromEntries(new URLSearchParams(qs));
  const parts = path.split("/").filter(Boolean);
  if (parts[0] === "order" && parts.length >= 3) {
    return link("order", {
      order: decodeURIComponent(parts[1]), key: decodeURIComponent(parts[2]),
      ...(parts[3] === "cancelled" ? { cancelled: "1" } : {}),
    });
  }
  if (parts[0] === "login" || parts[0] === "signup") return link("account");
  if (parts[0] === "account") return link("account") + (parts.length > 1 ? `#/${path}` : "");
  return link(path, query);
}

/** Go to a page of the shop (a full page load: every page is rendered on the server). */
export function go(route: string) {
  window.location.assign(href(route));
}

export const accountClient = {
  live: true,
  get slug() { return store.slug; },
  call: api,
  status: (e: unknown) => (e instanceof ApiError ? e.status : null),
};

export class ApiError extends Error {
  constructor(public status: number, public detail: string | null = null) {
    super(detail ?? `Store API ${status}`);
  }
}

/** Call the shop's Store API from the browser: `api("/destinations")`. */
export async function api<T>(path: string, init?: { method?: string; body?: unknown; token?: string | null }): Promise<T> {
  const url = new URL(shop.api + path, window.location.href);
  if (shop.preview) url.searchParams.set("preview", shop.preview);
  const res = await fetch(url.toString(), {
    method: init?.method ?? "GET",
    headers: {
      ...(init?.body !== undefined ? { "content-type": "application/json" } : {}),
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
      else if (typeof d === "string" && d.includes(" ")) detail = d;
    } catch {
      /* no body */
    }
    throw new ApiError(res.status, detail);
  }
  return (await res.json()) as T;
}

/** A setting's value from the shop (KK BSS sends every setting, defaults filled in). */
export function setting<T>(key: string, fallback: T): T {
  const v = store.settings[key];
  if (Object.prototype.hasOwnProperty.call(store.settings, key)) {
    if (v === null || v === undefined) return (typeof fallback === "string" ? "" : fallback) as T;
    return v as T;
  }
  return v === undefined || v === null || v === "" ? fallback : (v as T);
}

/** The shop's colours, as the page's CSS variables (see the template's index.css :root). */
export function themeVars(): Record<string, string> {
  const vars: Record<string, string> = {
    "--navy": setting("color_dark", ""),
    "--blue": setting("color_main", ""),
    "--sky": setting("color_background", ""),
    "--yellow": setting("color_highlight", ""),
    "--pink": setting("color_accent", ""),
  };
  return Object.fromEntries(Object.entries(vars).filter(([, v]) => /^#[0-9a-fA-F]{3,8}$/.test(v)));
}

/** Address for something the API returns as a path (logo, favicon). */
export function apiUrl(path: string | null): string | null {
  return path;
}
