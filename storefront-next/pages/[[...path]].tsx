/** Every shop page. The API sends the path the visitor asked for; the page is rendered here, on
 *  the server, with the shop's plans and prices in the HTML (for search engines and link
 *  previews). Addresses:
 *    /                 home: headline, search, popular destinations
 *    /destinations     every country on sale, by continent
 *    /esim/<country>   a country's plans (e.g. /esim/japan or /esim/jp), with Buy
 *    /order            the order page after paying (?order=&key=)
 *    /sitemap.xml, /robots.txt
 */
import type { GetServerSideProps } from "next";
import type { ServerResponse } from "node:http";
import { Layout, type PageMeta } from "../components/Layout";
import { Home } from "../components/Home";
import { DestinationsPage } from "../components/Destinations";
import { CountryPage } from "../components/Country";
import { OrderPage } from "../components/Order";
import {
  NotForUs, ctxOf, slugOf, storeApi,
  type Ctx, type Destination, type Plan, type StoreInfo,
} from "../lib/store";

type View =
  | { kind: "home"; destinations: Destination[] }
  | { kind: "destinations"; destinations: Destination[] }
  | { kind: "country"; country: Destination; plans: Plan[] }
  | { kind: "order" }
  | { kind: "missing" };

type Props = { ctx: Ctx; store: StoreInfo; view: View };

export default function ShopPage({ ctx, store, view }: Props) {
  const meta = metaOf(store, view);
  return (
    <Layout ctx={ctx} store={store} meta={meta}>
      {view.kind === "home" && <Home ctx={ctx} store={store} destinations={view.destinations} />}
      {view.kind === "destinations" && <DestinationsPage ctx={ctx} store={store} destinations={view.destinations} />}
      {view.kind === "country" && <CountryPage ctx={ctx} store={store} country={view.country} plans={view.plans} />}
      {view.kind === "order" && <OrderPage ctx={ctx} store={store} />}
      {view.kind === "missing" && (
        <section className="wrap empty">
          <h1>We couldn’t find that page</h1>
          <p><a className="btn" href={ctx.base}>Go to the shop</a></p>
        </section>
      )}
    </Layout>
  );
}

function metaOf(store: StoreInfo, view: View): PageMeta {
  switch (view.kind) {
    case "country": {
      const c = view.country;
      return {
        title: `${c.name} eSIM: data plans from ${view.plans.length ? fmt(Math.min(...view.plans.map((p) => p.price)), store.currency) : ""} | ${store.name}`,
        description: `Buy an eSIM for ${c.name} from ${store.name}. ${view.plans.length} data plan${view.plans.length === 1 ? "" : "s"}, delivered by email in minutes. No roaming charges.`,
        path: `esim/${slugOf(c.name)}`,
      };
    }
    case "destinations":
      return {
        title: `eSIM data plans for ${view.destinations.length} destinations | ${store.name}`,
        description: `Travel eSIMs for ${view.destinations.length} countries from ${store.name}. Pick your destination and get connected in minutes.`,
        path: "destinations",
      };
    case "order":
      return { title: `Your order | ${store.name}`, description: "", path: "order", noindex: true };
    case "missing":
      return { title: `Page not found | ${store.name}`, description: "", path: "", noindex: true };
    default:
      return {
        title: `${store.name}: travel eSIMs for ${view.destinations.length} destinations`,
        description: `Stay connected abroad with ${store.name}. Data plans for ${view.destinations.length} destinations, delivered by email and installed in minutes.`,
        path: "",
      };
  }
}

const fmt = (n: number, cur: string | null) => {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: cur || "USD" }).format(n);
  } catch {
    return String(n);
  }
};

function sendText(res: ServerResponse, type: string, body: string) {
  res.statusCode = 200;
  res.setHeader("Content-Type", `${type}; charset=utf-8`);
  res.setHeader("Cache-Control", "public, max-age=600");
  res.end(body);
}

export const getServerSideProps: GetServerSideProps<Props> = async ({ req, res, params }) => {
  let ctx: Ctx;
  try {
    ctx = ctxOf(req);
  } catch (e) {
    if (e instanceof NotForUs) return { notFound: true };
    throw e;
  }
  const parts = ((params?.path as string[] | undefined) ?? []).filter(Boolean);
  const store = await storeApi<StoreInfo>(ctx);
  if (!store) return { notFound: true };
  const first = parts[0] ?? "";

  if (first === "robots.txt" && parts.length === 1) {
    sendText(res, "text/plain", ctx.preview ? "User-agent: *\nDisallow: /\n"
      : `User-agent: *\nAllow: /\nSitemap: ${ctx.canonical}sitemap.xml\n`);
    return { props: { ctx, store, view: { kind: "missing" } } };
  }
  if (first === "sitemap.xml" && parts.length === 1) {
    const all = (await storeApi<Destination[]>(ctx, "/destinations")) ?? [];
    const urls = ["", "destinations", ...all.map((d) => `esim/${slugOf(d.name)}`)];
    sendText(res, "application/xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${
      urls.map((u) => `  <url><loc>${ctx.canonical}${u}</loc></url>`).join("\n")}\n</urlset>\n`);
    return { props: { ctx, store, view: { kind: "missing" } } };
  }

  let view: View = { kind: "missing" };
  if (parts.length === 0) {
    view = { kind: "home", destinations: (await storeApi<Destination[]>(ctx, "/destinations")) ?? [] };
  } else if (first === "destinations" && parts.length === 1) {
    view = { kind: "destinations", destinations: (await storeApi<Destination[]>(ctx, "/destinations")) ?? [] };
  } else if (first === "order" && parts.length === 1) {
    view = { kind: "order" };
  } else if (first === "esim" && parts.length === 2) {
    const want = parts[1].toLowerCase();
    const all = (await storeApi<Destination[]>(ctx, "/destinations")) ?? [];
    const hit = all.find((d) => slugOf(d.name) === want || d.code.toLowerCase() === want);
    if (hit) {
      const r = await storeApi<{ plans: Plan[] }>(ctx, `/destinations/${hit.code}`);
      if (r) view = { kind: "country", country: hit, plans: r.plans };
    }
  }
  if (view.kind === "missing") res.statusCode = 404;
  return { props: { ctx, store, view } };
};
