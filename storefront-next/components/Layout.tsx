import Head from "next/head";
import type { CSSProperties, ReactNode } from "react";
import { sellsTravel } from "@kit/mvno";
import { Arrival } from "./Mobile";
import { brand, href, type Ctx, type StoreInfo } from "../lib/store";

export type PageMeta = { title: string; description: string; path: string; noindex?: boolean };

/** Header, footer and the page's head tags (title, description, canonical, Open Graph). */
export function Layout({ ctx, store, meta, children }: { ctx: Ctx; store: StoreInfo; meta: PageMeta; children: ReactNode }) {
  const c = brand(store);
  const url = `${ctx.canonical}${meta.path}`;
  const style = { "--brand": c.main, "--accent": c.accent } as CSSProperties;
  return (
    <div className="shop" style={style}>
      <Head>
        <title>{meta.title}</title>
        {meta.description && <meta name="description" content={meta.description} />}
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <meta name="theme-color" content={c.main} />
        <link rel="stylesheet" href="/store-api/v1/next/theme/default/shop.css" />
        {store.mvno && ["account", "mvno"].map((k) => <link key={k} rel="stylesheet" href={`/store-api/v1/next/theme/kit/${k}.css`} />)}
        {meta.noindex || ctx.preview ? <meta name="robots" content="noindex" /> : <link rel="canonical" href={url} />}
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content={store.name} />
        <meta property="og:title" content={meta.title} />
        {meta.description && <meta property="og:description" content={meta.description} />}
        <meta property="og:url" content={url} />
        {store.logo_url && <meta property="og:image" content={new URL(store.logo_url, ctx.canonical).toString()} />}
        {store.favicon_url && <link rel="icon" href={store.favicon_url} />}
      </Head>
      {ctx.preview && <div className="preview-bar">Preview: this shop isn’t open to customers yet.</div>}
      {store.payment?.mode === "test" && !ctx.preview && <div className="preview-bar test">Test mode: no real money is taken.</div>}
      <header className="top">
        <div className="wrap row">
          <a className="logo" href={href(ctx)}>
            {store.logo_url ? <img src={store.logo_url} alt={store.name} /> : <span>{store.name}</span>}
          </a>
          <nav>
            {sellsTravel(store.mvno) && <a href={href(ctx, "destinations")}>Destinations</a>}
            {store.mvno && <a href={href(ctx, "mobile")}>{store.mvno.title || "Mobile plans"}</a>}
            {store.mvno && store.accounts && <a href={href(ctx, "account")}>My account</a>}
            {store.support_email && <a href={`mailto:${store.support_email}`}>Help</a>}
          </nav>
        </div>
      </header>
      <main>{children}</main>
      <footer className="foot">
        <div className="wrap row">
          <span>© {new Date().getFullYear()} {store.name}</span>
          <span className="muted">{sellsTravel(store.mvno) ? "Travel eSIMs, delivered by email in minutes." : "Mobile plans with a number that’s yours."}</span>
        </div>
      </footer>
      {store.mvno && <Arrival ctx={ctx} />}
    </div>
  );
}
