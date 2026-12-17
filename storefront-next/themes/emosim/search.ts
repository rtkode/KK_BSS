import { useEffect, useState } from "react";
import type { Destination } from "./destinations";
import { formatPrice } from "./plans";
import { ASSETS, api, link } from "./store";

export type ApiDestination = {
  code: string;
  name: string;
  continent: string | null;
  popular: boolean;
  plans: number;
  from_price: number | null;
  currency: string | null;
};

let cache: Promise<Destination[]> | null = null;
/** The list as the server rendered the page with it (so the first render needs no call). */
let known: Destination[] | null = null;

const fromApi = (rows: ApiDestination[]): Destination[] =>
  rows.map((d) => ({
    name: d.name,
    code: d.code,
    flag: flagUrl(d.code),
    plans: `${d.plans} ${d.plans === 1 ? "plan" : "plans"}${
      d.from_price != null ? ` • From ${formatPrice(d.from_price, d.currency)}` : ""
    }`,
  }));

/** The destinations the page was rendered with (server and browser alike). */
export function primeDestinations(rows: ApiDestination[] | null) {
  known = rows ? fromApi(rows) : null;
  cache = known ? Promise.resolve(known) : null;
}

/** searchDestinations on the list the page was rendered with (null without one). */
export function searchKnown(query: string, limit?: number): Destination[] | null {
  return known ? pick(known, query, limit) : null;
}

export const knownDestinations = () => known;

/** Every destination the shop sells. Loaded once. */
export function loadDestinations(): Promise<Destination[]> {
  cache ??= api<ApiDestination[]>("/destinations")
    .then(fromApi)
    .catch((e) => {
      cache = null; // try again next time
      throw e;
    });
  return cache;
}

/** Flags come with the template (public/flags, from flag-icons). */
export function flagUrl(code: string) {
  return `${ASSETS}flags/${code.toLowerCase()}.svg`;
}

/**
 * Destination search used by the hero "Where to?" box and the destinations page.
 * The UI already awaits this function, ignores stale responses and handles errors.
 */
export async function searchDestinations(query: string, limit?: number): Promise<Destination[]> {
  return pick(await loadDestinations(), query, limit);
}

function pick(all: Destination[], query: string, limit?: number): Destination[] {
  const q = normalize(query);
  if (!q) return limit ? all.slice(0, limit) : all;

  const starts: Destination[] = [];
  const wordStarts: Destination[] = [];
  const contains: Destination[] = [];
  for (const d of all) {
    const name = normalize(d.name);
    if (name.startsWith(q) || normalize(d.code) === q) starts.push(d);
    else if (name.split(/\s+/).some((w) => w.startsWith(q))) wordStarts.push(d);
    else if (name.includes(q)) contains.push(d);
  }
  const results = [...starts, ...wordStarts, ...contains];
  return limit ? results.slice(0, limit) : results;
}

function normalize(value: string) {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

/** Builds the link to the destinations page, optionally pre-filtered. */
export function destinationsHref(query = "") {
  const q = query.trim();
  return link("destinations", q ? { q } : {});
}

/** URL-friendly id for a country, e.g. "United Kingdom" -> "united-kingdom". */
export function countrySlug(name: string) {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Link to a single country's plans page. */
export function countryHref(name: string) {
  return link(`destinations/${countrySlug(name)}`);
}

export async function findCountryBySlug(slug: string): Promise<Destination | undefined> {
  return (await loadDestinations()).find((d) => countrySlug(d.name) === slug);
}

export async function findCountryByName(name: string): Promise<Destination | undefined> {
  const q = normalize(name);
  return (await loadDestinations()).find((d) => normalize(d.name) === q);
}

/** The destination for a #/destinations/<slug> link: undefined while loading, null if none. */
export function useCountry(slug: string): Destination | null | undefined {
  const first = () => (known ? (known.find((d) => countrySlug(d.name) === slug) ?? null) : undefined);
  const [found, setFound] = useState<Destination | null | undefined>(first);
  useEffect(() => {
    let current = true;
    if (known) {
      setFound(first());
      return;
    }
    findCountryBySlug(slug)
      .then((d) => current && setFound(d ?? null))
      .catch(() => current && setFound(null));
    return () => {
      current = false;
    };
  }, [slug]);
  return found;
}
