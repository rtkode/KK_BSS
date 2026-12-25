import { flag, href, money, slugOf, text, type Ctx, type Destination, type StoreInfo } from "../lib/store";
import type { MobileShelf } from "@kit/mvno";
import { MobileSection } from "./Mobile";
import { Search } from "./Search";

export function Home({ ctx, store, destinations, mobile }: {
  ctx: Ctx; store: StoreInfo; destinations: Destination[]; mobile: MobileShelf | null;
}) {
  const popular = destinations.filter((d) => d.popular);
  const shown = (popular.length >= 4 ? popular : [...popular, ...destinations.filter((d) => !d.popular)]).slice(0, 12);
  const cheapest = destinations.reduce<number | null>((m, d) => (d.from_price != null && (m == null || d.from_price < m) ? d.from_price : m), null);
  return (
    <>
      <section className="hero">
        <div className="wrap">
          <p className="eyebrow">{destinations.length} destinations · plans from {money(cheapest, store.currency)}</p>
          <h1>{text(store, "hero_title", "Stay connected wherever you travel")}</h1>
          <p className="lead">{text(store, "hero_text", "Buy an eSIM before you fly, scan the QR code, and land with data. No roaming bills, no SIM swaps.")}</p>
          <Search ctx={ctx} destinations={destinations.map((d) => ({ code: d.code, name: d.name, slug: slugOf(d.name) }))} />
        </div>
      </section>
      <section className="wrap">
        <div className="section-head">
          <h2>Popular destinations</h2>
          <a href={href(ctx, "destinations")}>See all {destinations.length}</a>
        </div>
        {shown.length === 0 ? <p className="muted">No plans on sale yet. Check back soon.</p> : (
          <ul className="grid">
            {shown.map((d) => (
              <li key={d.code}>
                <a className="tile" href={href(ctx, `esim/${slugOf(d.name)}`)}>
                  <span className="flag" aria-hidden>{flag(d.code)}</span>
                  <span className="name">{d.name}</span>
                  <span className="from">from <b>{money(d.from_price, d.currency)}</b></span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
      <MobileSection ctx={ctx} store={store} shelf={mobile} />
      <section className="wrap steps">
        <h2>How it works</h2>
        <ol>
          <li><b>Pick a plan</b><span>Choose your destination and how much data you need.</span></li>
          <li><b>Get your QR code</b><span>We email it to you right after you pay.</span></li>
          <li><b>Scan and go</b><span>Install it before you leave; it switches on when you land.</span></li>
        </ol>
      </section>
    </>
  );
}
