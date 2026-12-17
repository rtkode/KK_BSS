import { useEffect, useState } from "react";
import type { Destination } from "./destinations";
import { OffersStrip } from "@kit/offers";
import { extras, formatPrice, getCountryPlans, knownPlans, offersClient, offersLook, tokenInfo, type Plan } from "./plans";
import { TokenTag } from "@kit/tokens";
import { checkoutHref } from "./CheckoutPage";
import { countryHref, knownDestinations, loadDestinations, useCountry } from "./search";
import { href, setting, store } from "./store";
import { ShopLogo } from "./Brand";

type Props = { slug: string };

/** Other places to go: the shop's featured list if set, else the first few. */
function otherPlaces(all: Destination[], country: Destination): Destination[] {
  const wanted = setting<string>("featured_destinations", "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const pick = wanted.length
    ? all.filter((d) => wanted.includes(d.name.toLowerCase()) || wanted.includes(d.code.toLowerCase()))
    : all;
  return pick.filter((d) => d.name !== country.name).slice(0, 8);
}

const KIND = { single: "", regional: "Regional", global: "Global" } as const;

export default function CountryPlansPage({ slug }: Props) {
  const country = useCountry(slug);
  // The page comes with the country's plans and the destinations (rendered on the server).
  const [plans, setPlans] = useState<Plan[] | null>(() => (country ? knownPlans(country.code) : null));
  const [error, setError] = useState(false);
  const [others, setOthers] = useState<Destination[]>(() => {
    const all = knownDestinations();
    return all && country ? otherPlaces(all, country) : [];
  });

  useEffect(() => {
    if (!country) return;
    let current = true;
    const ready = knownPlans(country.code);
    setPlans(ready);
    setError(false);
    getCountryPlans(country)
      .then((p) => current && setPlans(p))
      .catch(() => current && setError(true));
    loadDestinations()
      .then((all) => current && setOthers(otherPlaces(all, country)))
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [country?.name]);

  if (country === undefined) {
    return (
      <main className="plans-page" aria-busy="true">
        <PlansLogo />
        <section className="plans-banner">
          <p className="plans-eyebrow">{store.name}</p>
          <h1>Loading plans…</h1>
        </section>
      </main>
    );
  }

  if (!country) {
    return (
      <main className="plans-page">
        <PlansLogo />
        <section className="plans-banner">
          <p className="plans-eyebrow">{store.name} • Destination not found</p>
          <h1>We couldn’t find that country.</h1>
          <p>Browse the full list to pick your destination.</p>
        </section>
        <a className="plans-directory-link" href={href("#/destinations")}>
          View destination directory →
        </a>
      </main>
    );
  }

  const currency = plans?.[0]?.currency ?? store.currency ?? "USD";

  return (
    <main className="plans-page">
      <PlansLogo />

      <section className="plans-banner">
        <p className="plans-eyebrow">
          <img src={country.flag} alt="" aria-hidden="true" />
          {store.name} • {country.name}
        </p>
        <h1>{setting("plans_title", "One plan. More of the world.")}</h1>
        <p>Choose a package for your trip to {country.name}.</p>
      </section>
      <div className="plans-offers"><OffersStrip client={offersClient} money={(a, c) => (a == null ? "" : formatPrice(a, c))} currency={store.currency} {...offersLook()} /></div>

      <section className="plans-section" aria-labelledby="plans-title">
        <div className="plans-heading">
          <h2 id="plans-title">Choose your {country.name} package</h2>
          <p className="plans-note">One time purchase • Prices in {currency}</p>
        </div>

        {error && (
          <p className="plans-message">Plans couldn’t be loaded. Please refresh and try again.</p>
        )}
        {plans && plans.length === 0 && (
          <p className="plans-message">No plans are on sale for {country.name} right now.</p>
        )}
        <div className="plan-grid" aria-busy={!plans && !error}>
          {(plans ?? Array.from({ length: 5 }, () => null)).map((plan, i) =>
            plan ? (
              <article className="plan-card" key={plan.id}>
                <small>
                  {plan.days} DAYS
                  {KIND[plan.kind] && ` • ${KIND[plan.kind].toUpperCase()}`}
                </small>
                <h3>{plan.data}</h3>
                <p className="plan-meta">
                  {extras(plan)}
                  {plan.kind !== "single" && (
                    <>
                      <br />
                      {plan.catalogue} • {plan.countries} countries
                    </>
                  )}
                </p>
                <strong className="plan-price">{formatPrice(plan.price, plan.currency)}</strong>
                <TokenTag info={tokenInfo()} tokens={plan.tokens} className="plan-tok" />
                <a
                  className="plan-choose"
                  href={checkoutHref(slug, plan.id, "review")}
                  aria-label={`Choose ${plan.data} for ${plan.days} days in ${country.name}, ${formatPrice(plan.price, plan.currency)}`}
                >
                  Choose {plan.data.replace(" ", "")}
                </a>
              </article>
            ) : (
              !error && <div className="plan-card plan-card--loading" key={i} aria-hidden="true" />
            ),
          )}
        </div>
      </section>

      {others.length > 0 && (
        <section className="plans-section" aria-labelledby="explore-title">
          <div className="plans-heading plans-heading--row">
            <h2 id="explore-title">Explore destinations</h2>
            <a className="plans-directory-link" href={href("#/destinations")}>
              View destination directory →
            </a>
          </div>
          <p className="plans-note">
            Country catalogue preview. Check destination eligibility for your selected package.
          </p>
          <div className="plans-countries">
            {others.map((d) => (
              <a className="plans-country" href={countryHref(d.name)} key={d.name}>
                <img src={d.flag} alt="" aria-hidden="true" />
                {d.name}
              </a>
            ))}
          </div>
          <p className="plans-note">
            Before you buy: confirm your phone supports eSIM and is network unlocked.
          </p>
        </section>
      )}
    </main>
  );
}

function PlansLogo() {
  return (
    <a className="plans-logo" href={href("#/")} aria-label={`${store.name} home`}>
      <ShopLogo variant="plans" />
    </a>
  );
}
