/** What a shop page knows about the shop, and small helpers. Runs in the browser too: anything
 *  that needs the shared secret is in server.ts. */
import type { CustomerForm } from "@kit/customer";
import type { MvnoInfo } from "@kit/mvno";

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
  mvno?: MvnoInfo | null;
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
