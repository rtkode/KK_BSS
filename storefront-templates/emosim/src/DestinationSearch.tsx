import { FormEvent, KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { Destination } from "./destinations";
import { countryHref, destinationsHref, findCountryByName, searchDestinations } from "./search";
import { setting } from "./store";

type Props = {
  /** Icons from the hero, passed in so this component stays asset-agnostic */
  pinIcon: string;
  calendarIcon: string;
  arrowIcon: string;
};

export default function DestinationSearch({ pinIcon, calendarIcon, arrowIcon }: Props) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Destination[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [error, setError] = useState(false);
  const listId = useId();
  const boxRef = useRef<HTMLFormElement>(null);
  const requestId = useRef(0);

  // Run the search whenever the text changes (ignores out-of-order responses).
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      setActive(-1);
      return;
    }
    const id = ++requestId.current;
    const timer = window.setTimeout(() => {
      searchDestinations(q, 6)
        .then((found) => {
          if (id !== requestId.current) return;
          setResults(found);
          setError(false);
          setActive(-1);
        })
        .catch(() => {
          if (id !== requestId.current) return;
          setResults([]);
          setError(true);
        });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [query]);

  // Close the list when clicking outside.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  // Free text opens the filtered list; an exact country name opens that country's plans.
  const go = async (value: string) => {
    setOpen(false);
    const country = await findCountryByName(value).catch(() => undefined);
    window.location.hash = country ? countryHref(country.name) : destinationsHref(value);
  };

  const goList = (value: string) => {
    setOpen(false);
    window.location.hash = destinationsHref(value);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    go(active >= 0 && results[active] ? results[active].name : query);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((i) => (results.length ? (i + 1) % results.length : -1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (results.length ? (i <= 0 ? results.length - 1 : i - 1) : -1));
    } else if (e.key === "Escape") {
      setOpen(false);
      setActive(-1);
    }
  };

  const showList = open && query.trim().length > 0;

  return (
    <form className="search-box" role="search" onSubmit={submit} ref={boxRef}>
      <label className="search-where">
        <img src={pinIcon} alt="" aria-hidden="true" />
        <span>
          <small>DESTINATION</small>
          <input
            type="text"
            value={query}
            placeholder="Where to?"
            aria-label="Destination"
            role="combobox"
            aria-expanded={showList}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={onKeyDown}
          />
        </span>
        {query && (
          <button
            type="button"
            className="search-clear"
            aria-label="Clear destination"
            onClick={() => {
              setQuery("");
              setOpen(false);
            }}
          >
            ×
          </button>
        )}
      </label>
      <i />
      <label>
        <img src={calendarIcon} alt="" aria-hidden="true" />
        <span>
          <small>DURATION</small>
          <b>{setting("search_duration", "7 days")}</b>
        </span>
      </label>
      <button type="submit" className="search-submit">
        Find plans <img src={arrowIcon} alt="" aria-hidden="true" />
      </button>

      {showList && (
        <ul className="search-results" id={listId} role="listbox">
          {error && <li className="search-empty">Search is unavailable right now. Please try again.</li>}
          {!error && results.length === 0 && (
            <li className="search-empty">No destinations match “{query.trim()}”.</li>
          )}
          {results.map((d, i) => (
            <li
              key={d.name}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? "active" : ""}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => {
                e.preventDefault(); // keep focus; select on click
                go(d.name);
              }}
            >
              <img src={d.flag} alt="" aria-hidden="true" />
              <span>
                <strong>{d.name}</strong>
                <small>{d.plans}</small>
              </span>
            </li>
          ))}
          {results.length > 0 && (
            <li
              className="search-all"
              onMouseDown={(e) => {
                e.preventDefault();
                goList(query);
              }}
            >
              See all results for “{query.trim()}”
            </li>
          )}
        </ul>
      )}
    </form>
  );
}
