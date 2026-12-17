import { useEffect, useState } from "react";
import type { Destination } from "./destinations";
import { countryHref, destinationsHref, knownDestinations, loadDestinations, searchDestinations, searchKnown } from "./search";
import { href, store } from "./store";

type Props = {
  initialQuery: string;
  onBack: () => void;
};

export default function DestinationsPage({ initialQuery, onBack }: Props) {
  const [query, setQuery] = useState(initialQuery);
  const [list, setList] = useState<Destination[]>(() => searchKnown(initialQuery) ?? []);
  const [total, setTotal] = useState(() => knownDestinations()?.length ?? 0);
  const [error, setError] = useState(false);

  useEffect(() => {
    loadDestinations()
      .then((all) => setTotal(all.length))
      .catch(() => setError(true));
  }, []);

  // Follow the URL if the hero search sends a new query while this page is open.
  useEffect(() => setQuery(initialQuery), [initialQuery]);

  useEffect(() => {
    let current = true;
    searchDestinations(query)
      .then((found) => current && setList(found))
      .catch(() => current && setError(true));
    // Keep the address in sync so the filtered view can be shared/bookmarked.
    const next = destinationsHref(query);
    const now = new URL(window.location.href);
    if (now.pathname + now.search !== next) {
      try {
        window.history.replaceState(null, "", next);
      } catch {
        /* sandboxed page: the address can't be rewritten */
      }
    }
    return () => {
      current = false;
    };
  }, [query]);

  const q = query.trim();

  return (
    <main className="destinations-page">
      <a className="destinations-home" href={href("#/")}>
        <span aria-hidden="true">←</span> Back to {store.name}
      </a>
      <h1>{store.name} worldwide destinations</h1>
      <p className="destinations-subtitle">{total ? `${total} countries • ` : ""}Browse our destination catalogue</p>

      <div className="destinations-search">
        <input
          type="search"
          value={query}
          placeholder="Search a country"
          aria-label="Search destinations"
          autoComplete="off"
          onChange={(e) => setQuery(e.target.value)}
        />
        <span className="destinations-count" aria-live="polite">
          {q ? `${list.length} of ${total} destinations` : `${total} destinations`}
        </span>
      </div>

      <section className="destinations-directory" aria-label="Destinations">
        {list.map((destination) => (
          <a className="destination-card" href={countryHref(destination.name)} key={destination.name}>
            <span className="destination-flag">
              <img src={destination.flag} alt={`${destination.name} flag`} loading="lazy" />
            </span>
            <span className="destination-copy">
              <strong>{destination.name}</strong>
              <small>{destination.plans}</small>
            </span>
          </a>
        ))}
        {error && <p className="destinations-empty">Destinations couldn’t be loaded. Please refresh.</p>}
        {!error && total > 0 && list.length === 0 && (
          <p className="destinations-empty">
            No destinations match “{q}”.{" "}
            <button type="button" onClick={() => setQuery("")}>
              Show all destinations
            </button>
          </p>
        )}
      </section>

      <button className="destinations-back" type="button" onClick={onBack}>
        Back to global plans
      </button>
    </main>
  );
}
