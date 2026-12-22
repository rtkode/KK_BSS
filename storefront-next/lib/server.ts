/** Reading a shop on the server. The KK BSS API sends each page request here with the shop's
 *  short name (X-KK-Shop), where its links start on the address the visitor used (X-KK-Base),
 *  its main address (X-KK-Canonical) and, for a closed shop, a preview token (X-KK-Preview).
 *  Every request must carry the shared secret (X-KK-Secret = NEXTJS_STORE_SECRET), so nothing
 *  but the API can ask this server for a shop. */
import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Ctx } from "./store";

const API = (process.env.KK_API_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const SECRET = process.env.NEXTJS_STORE_SECRET || "";

export class NotForUs extends Error {}

function header(req: IncomingMessage, name: string): string {
  const v = req.headers[name];
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

/** Compares in constant time, so the secret can't be guessed letter by letter. */
function sameSecret(given: string): boolean {
  const a = Buffer.from(given), b = Buffer.from(SECRET);
  return b.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

export function ctxOf(req: IncomingMessage): Ctx {
  const secret = header(req, "x-kk-secret");
  const slug = header(req, "x-kk-shop");
  // In development (`npm run dev` with no secret) a shop can be opened at /?shop=<slug>.
  const devSlug = !SECRET && process.env.NODE_ENV !== "production"
    ? new URL(req.url ?? "/", "http://x").searchParams.get("shop") ?? "" : "";
  if (!devSlug && (!sameSecret(secret) || !/^[a-z0-9-]{1,63}$/.test(slug))) throw new NotForUs();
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
