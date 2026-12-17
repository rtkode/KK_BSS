import { useState } from "react";
import { flag, href, money, type Ctx, type Destination, type Plan, type StoreInfo } from "../lib/store";
import { BuyDialog } from "./BuyDialog";

/** A country's plans. Everything a search engine needs is in the HTML: the plans, prices and
 *  a JSON-LD product with one offer per plan. */
export function CountryPage({ ctx, store, country, plans }: { ctx: Ctx; store: StoreInfo; country: Destination; plans: Plan[] }) {
  const [buying, setBuying] = useState<Plan | null>(null);
  const ld = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: `${country.name} eSIM`,
    brand: { "@type": "Brand", name: store.name },
    description: `eSIM data plans for ${country.name}`,
    offers: plans.map((p) => ({
      "@type": "Offer", name: p.name, price: p.price.toFixed(2), priceCurrency: p.currency ?? store.currency ?? "USD",
      availability: "https://schema.org/InStock",
    })),
  };
  return (
    <section className="wrap">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(ld).replace(/</g, "\\u003c") }} />
      <p className="crumbs"><a href={href(ctx)}>Home</a> / <a href={href(ctx, "destinations")}>Destinations</a> / {country.name}</p>
      <h1 className="page-title"><span aria-hidden>{flag(country.code)}</span> {country.name} eSIM</h1>
      <p className="muted">{plans.length} plan{plans.length === 1 ? "" : "s"}. Installs in minutes, works the moment you land.</p>
      <ul className="plans">
        {plans.map((p) => (
          <li key={p.id} className={p.popular ? "plan popular" : "plan"}>
            {p.popular && <span className="badge">Popular</span>}
            <div className="data">{p.data}</div>
            <div className="days">{p.validity_days} day{p.validity_days === 1 ? "" : "s"}</div>
            {p.service === "full" && (
              <div className="extras">{[p.voice_minutes ? `${p.voice_minutes} min` : null, p.sms_count ? `${p.sms_count} SMS` : null].filter(Boolean).join(" · ")}</div>
            )}
            <div className="cover">{p.kind === "single" ? country.name : `${p.catalogue_name} · ${p.countries} countries`}</div>
            <div className="price">{money(p.price, p.currency)}</div>
            <button className="btn" type="button" disabled={!store.checkout} onClick={() => setBuying(p)}>
              {store.checkout ? "Buy now" : "Coming soon"}
            </button>
          </li>
        ))}
      </ul>
      {buying && <BuyDialog ctx={ctx} store={store} plan={buying} country={country.code} onClose={() => setBuying(null)} />}
    </section>
  );
}
