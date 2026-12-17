/** Reading a shop on the server. The KK BSS API sends each page request here with the shop's
 *  short name (X-KK-Shop), where its links start on the address the visitor used (X-KK-Base),
 *  its main address (X-KK-Canonical) and, for a closed shop, a preview token (X-KK-Preview).
 *  Every request must carry the shared secret (X-KK-Secret = NEXTJS_STORE_SECRET), so nothing
 *  but the API can ask this server for a shop. */
import type { IncomingMessage } from "node:http";
import type { CustomerForm } from "@kit/customer";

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
  open: boolean;
  checkout: boolean;
  payment: { provider: string; mode: string } | null;
  customer_form?: CustomerForm | null;
  settings: Record<string, unknown>;
  template?: { key: string; version: string } | null;
  accounts?: boolean;
};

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
  kind: string;
  service: "data" | "full";
  data: string;
  validity_days: number;
  voice_minutes: number | null;
  sms_count: number | null;
  price: number;
  currency: string | null;
  countries: number;
  popular: boolean;
};

/** What every page gets about the request. */
export type Ctx = {
  slug: string;
  /** Where the shop's links start: "/s/acme/" on the platform's address, "/" on its own. */
  base: string;
  /** The shop's main address, for canonical links and the sitemap. */
  canonical: string;
  /** Preview token of a closed shop ("" when open): added to every link and call. */
  preview: string;
  /** The Store API as the browser reaches it (same host as the page). */
  api: string;
};

const API = (process.env.KK_API_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const SECRET = process.env.NEXTJS_STORE_SECRET || "";

export class NotForUs extends Error {}

function header(req: IncomingMessage, name: string): string {
  const v = req.headers[name];
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

export function ctxOf(req: IncomingMessage): Ctx {
  const secret = header(req, "x-kk-secret");
  const slug = header(req, "x-kk-shop");
  // In development (`npm run dev` with no secret) a shop can be opened at /?shop=<slug>.
  const devSlug = !SECRET && process.env.NODE_ENV !== "production"
    ? new URL(req.url ?? "/", "http://x").searchParams.get("shop") ?? "" : "";
  if (!devSlug && (!SECRET || secret !== SECRET || !/^[a-z0-9-]{1,63}$/.test(slug))) throw new NotForUs();
  const s = devSlug || slug;
  const base = header(req, "x-kk-base") || "/";
  return {
    slug: s,
    base: base.endsWith("/") ? base : `${base}/`,
    canonical: (header(req, "x-kk-canonical") || "/").replace(/\/?$/, "/"),
    preview: header(req, "x-kk-preview"),
    api: `/store-api/v1/stores/${s}`,
  };
}

/** A Store API call from the server, as the shop (not counted as one visitor). */
export async function storeApi<T>(ctx: Ctx, path = ""): Promise<T | null> {
  const q = ctx.preview ? `?preview=${encodeURIComponent(ctx.preview)}` : "";
  const r = await fetch(`${API}/store-api/v1/stores/${ctx.slug}${path}${q}`, {
    headers: { "x-kk-secret": SECRET, accept: "application/json" },
    cache: "no-store",
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Store API ${path || "/"}: ${r.status}`);
  return (await r.json()) as T;
}

/** A link inside the shop, keeping the preview token. */
export function href(ctx: Pick<Ctx, "base" | "preview">, path = ""): string {
  const p = `${ctx.base}${path.replace(/^\//, "")}`;
  return ctx.preview ? `${p}?preview=${encodeURIComponent(ctx.preview)}` : p;
}

export function money(amount: number | null | undefined, currency?: string | null): string {
  if (amount == null) return "";
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: currency || "USD",
      minimumFractionDigits: amount % 1 ? 2 : 0, maximumFractionDigits: 2 }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency ?? ""}`.trim();
  }
}

/** A country's flag as an emoji (no picture to load). */
export function flag(code: string): string {
  if (!/^[A-Za-z]{2}$/.test(code)) return "🌐";
  return String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1a5 + c.charCodeAt(0)));
}

export const slugOf = (name: string) =>
  name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** A shop setting the partner filled in (from its template), else the fallback. */
export function text(store: StoreInfo, key: string, fallback: string): string {
  const v = store.settings?.[key];
  return typeof v === "string" && v.trim() ? v : fallback;
}

export function brand(store: StoreInfo) {
  const ok = (c: string | null) => (c && /^#[0-9a-fA-F]{6}$/.test(c) ? c : null);
  return { main: ok(store.primary_color) ?? "#4f46e5", accent: ok(store.accent_color) ?? "#f59e0b" };
}
