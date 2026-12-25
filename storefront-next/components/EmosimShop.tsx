/** A shop on the Emosim template, rendered here: the template's own pages (themes/emosim), with
 *  the shop, its destinations and the country's plans handed over before the page renders, so
 *  the HTML already holds them (for search engines and link previews). */
import Head from "next/head";
import App, { primeMobile, routeOf } from "../themes/emosim/App";
import { ASSETS, setShop, setting, themeVars, type StoreInfo as EmosimStore } from "../themes/emosim/store";
import { countrySlug, primeDestinations } from "../themes/emosim/search";
import { primePlans, type ApiPlan } from "../themes/emosim/plans";
import type { MobileShelf } from "@kit/mvno";
import type { Ctx, Destination, StoreInfo } from "../lib/store";

export type EmosimData = {
  path: string;
  query: Record<string, string>;
  destinations: Destination[] | null;
  plans: { code: string; rows: ApiPlan[] } | null;
  mobile: MobileShelf | null;
};

/** The address of each page the shop has (for the sitemap). */
export const emosimPages = (all: Destination[], mobile = false) => ["", ...(mobile ? ["mobile"] : []), "destinations", ...all.map((d) => `destinations/${countrySlug(d.name)}`)];

/** The country a "destinations/<slug>" address names. */
export const emosimCountry = (all: Destination[], slug: string) =>
  all.find((d) => countrySlug(d.name) === slug.toLowerCase() || d.code.toLowerCase() === slug.toLowerCase()) ?? null;

export function EmosimShop({ ctx, store, data }: { ctx: Ctx; store: StoreInfo; data: EmosimData }) {
  // Hand the shop to the template's modules first: one render runs start to finish, so two
  // shops never mix on the server.
  setShop({ api: ctx.api, base: ctx.base, preview: ctx.preview, store: store as unknown as EmosimStore });
  primeDestinations(data.destinations);
  primePlans(data.plans?.code ?? null, data.plans?.rows ?? null);
  primeMobile(data.mobile);
  const route = routeOf(data.path, data.query);
  const meta = metaOf(store, route, data);
  const url = `${ctx.canonical}${meta.path}`;
  const vars = Object.entries(themeVars()).map(([k, v]) => `${k}:${v}`).join(";");
  return (
    <>
      <Head>
        <title>{meta.title}</title>
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        {meta.description && <meta name="description" content={meta.description} />}
        {meta.noindex || ctx.preview ? <meta name="robots" content="noindex" /> : <link rel="canonical" href={url} />}
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content={store.name} />
        <meta property="og:title" content={meta.title} />
        {meta.description && <meta property="og:description" content={meta.description} />}
        <meta property="og:url" content={url} />
        {store.logo_url && <meta property="og:image" content={new URL(store.logo_url, ctx.canonical).toString()} />}
        <link rel="icon" href={store.favicon_url ?? `${ASSETS}favicon.png`} />
        <link rel="stylesheet" href={`${ASSETS}build/emosim.css`} />
        {vars && <style dangerouslySetInnerHTML={{ __html: `:root{${vars}}` }} />}
      </Head>
      <App route={route} />
    </>
  );
}

/** The mobile plans page, as search engines see it. Also for the default pages. */
export const mobileMeta = (store: StoreInfo, path: string): Meta => ({
  title: `${store.mvno?.title || "Mobile plans"} | ${store.name}`,
  description: `Mobile plans from ${store.name}: a number that’s yours, with data, calls and texts every month. Bring your number or get a new one.`,
  path,
});

type Meta = { title: string; description: string; path: string; noindex?: boolean };

function metaOf(store: StoreInfo, route: ReturnType<typeof routeOf>, data: EmosimData): Meta {
  const all = data.destinations ?? [];
  const own = setting<string>("page_title", "");
  const money = (n: number, cur: string | null) => {
    try {
      return new Intl.NumberFormat("en", { style: "currency", currency: cur || store.currency || "USD" }).format(n);
    } catch {
      return String(n);
    }
  };
  switch (route.page) {
    case "country": {
      const c = emosimCountry(all, route.slug);
      if (!c) return { title: `Destination not found | ${store.name}`, description: "", path: "", noindex: true };
      const plans = data.plans?.rows ?? [];
      const from = plans.length ? ` from ${money(Math.min(...plans.map((p) => p.price)), plans[0].currency)}` : "";
      return {
        title: `${c.name} eSIM: data plans${from} | ${store.name}`,
        description: `Buy an eSIM for ${c.name} from ${store.name}. ${plans.length} plan${plans.length === 1 ? "" : "s"}, delivered by email in minutes. No roaming charges.`,
        path: `destinations/${countrySlug(c.name)}`,
      };
    }
    case "destinations":
      return {
        title: `eSIM data plans for ${all.length} destinations | ${store.name}`,
        description: `Travel eSIMs for ${all.length} countries from ${store.name}. Pick your destination and get connected in minutes.`,
        path: "destinations",
      };
    case "mobile":
      return mobileMeta(store, "mobile");
    case "home":
      if (store.mvno && !store.mvno.travel) return { ...mobileMeta(store, ""), ...(own ? { title: own } : {}) };
      return {
        title: own || `${store.name} | eSIM data for travellers`,
        description: setting<string>("hero_lead", "") ||
          `Stay connected abroad with ${store.name}. Data plans for ${all.length} destinations, delivered by email and installed in minutes.`,
        path: "",
      };
    case "account":
      return { title: `Your account | ${store.name}`, description: "", path: "account", noindex: true };
    case "order":
      return { title: `Your order | ${store.name}`, description: "", path: "order", noindex: true };
    default:
      return { title: `Checkout | ${store.name}`, description: "", path: "", noindex: true };
  }
}
