/** Shop data the blocks need beyond _kit/shop.ts: catalogues, and the anchor links ("#help"). */
import { useEffect, useState } from "react";
import { api, live, store } from "@kit/store";
import { demoPlans } from "@kit/demo";
import type { Plan } from "@kit/shop";

export type Catalogue = {
  id: string; name: string; description: string | null; kind: "single" | "regional" | "global";
  image_url: string | null; popular: boolean; countries: { code: string; name: string }[]; plans: Plan[];
};

let cache: Promise<Catalogue[]> | null = null;

async function demoCatalogues(): Promise<Catalogue[]> {
  const base = await demoPlans("FR");
  const mk = (id: string, name: string, kind: Catalogue["kind"], n: number, mult: number): Catalogue => ({
    id, name, description: null, kind, image_url: null, popular: kind !== "single",
    countries: Array.from({ length: n }, (_, i) => ({ code: `X${i}`, name: `Country ${i + 1}` })),
    plans: base.slice(0, 4).map((p) => ({ ...p, id: `${id}-${p.id}`, kind, catalogue_name: name, countries: n, price: Math.round(p.price * mult * 100) / 100 })),
  });
  return [mk("eu", "Europe 39", "regional", 39, 1.4), mk("asia", "Asia 14", "regional", 14, 1.6), mk("world", "Global 120", "global", 120, 3.2), mk("jp", "Japan", "single", 1, 1)];
}

export function loadCatalogues(): Promise<Catalogue[]> {
  if (!live) return demoCatalogues();
  cache ??= api<Catalogue[]>("/catalogues").catch((e) => { cache = null; throw e; });
  return cache;
}

export function useCatalogues() {
  const [all, setAll] = useState<Catalogue[] | null>(null);
  useEffect(() => { loadCatalogues().then(setAll).catch(() => setAll([])); }, []);
  return all;
}

/** A picture's address: "asset:<name>" (uploaded in the builder) or an https:// link. */
export function imageUrl(v: unknown): string | null {
  if (typeof v !== "string" || !v) return null;
  if (v.startsWith("asset:")) {
    const name = v.slice(6);
    if (!live) return null;
    const cfg = document.getElementById("kk-store")?.textContent;
    const base = cfg ? (JSON.parse(cfg) as { api: string }).api : `/store-api/v1/stores/${store.slug}`;
    return new URL(`${base}/media/${encodeURIComponent(name)}`, window.location.href).toString();
  }
  return /^https:\/\//.test(v) ? v : null;
}

/** "#help" jumps to the block named help (on the home page when it isn't on this one);
 *  "#/..." links are the shop's pages. */
export function onAnchorClick(e: MouseEvent) {
  const a = (e.target as HTMLElement).closest("a");
  const href = a?.getAttribute("href") ?? "";
  if (!/^#[A-Za-z0-9_-]+$/.test(href)) return;
  e.preventDefault();
  const id = href.slice(1);
  const go = () => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  if (document.getElementById(id)) go();
  else {
    window.location.hash = "#/";
    setTimeout(go, 120);
  }
}
