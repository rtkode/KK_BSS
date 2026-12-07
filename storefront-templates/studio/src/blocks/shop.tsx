/** Shop blocks: they show what the account has on sale, from the Store API (or sample data). */
import { useEffect, useMemo, useState } from "react";
import { offersClient, store } from "@kit/store";
import { OffersStrip, offerLook, useShopOffers } from "@kit/offers";
import { TokenTag, fmtTokens } from "@kit/tokens";
import { useSignedIn } from "@kit/account";
import {
  countryPlans, extras, featured, flagUrl, money, planTokens, search, tokenInfo, useDestinations,
  type Destination, type Plan,
} from "@kit/shop";
import { inBuilder } from "../builder";
import { useCatalogues } from "../data";
import { Icon } from "../icons";
import { tr } from "../i18n";
import { Txt } from "../Section";
import { prop, str, type Block } from "../spec";
import { Head, Placeholder, useEnv } from "./common";

/* ------------------------------------------------------------------ pieces */

export function Finder({ compact, title, placeholder, popular = true, look = "card" }: {
  compact?: boolean; title?: string; placeholder?: string; popular?: boolean; look?: string;
}) {
  const all = useDestinations();
  const [q, setQ] = useState("");
  const hits = useMemo(() => (all && q.trim() ? search(all, q).slice(0, 6) : []), [all, q]);
  const quick = all && popular ? featured(all, "", 5) : [];
  const go = (d?: Destination) => { if (d && !inBuilder) window.location.hash = `#/d/${d.code}`; };
  return (
    <form className={`finder look-${look}${compact ? " compact" : ""}`} onSubmit={(e) => { e.preventDefault(); go(hits[0]); }}>
      {title && <Txt k="title" as="h2" className="finder-title" value={title} />}
      <div className="finder-box">
        <Icon name="search" size={20} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder || tr("Search")} aria-label={tr("Search")} />
        <button className="btn" disabled={!hits.length}>{tr("Show plans")}</button>
      </div>
      {hits.length > 0 && (
        <ul className="finder-hits">
          {hits.map((d) => (
            <li key={d.code}><button type="button" onClick={() => go(d)}><img className="flag" src={flagUrl(d.code)} alt="" />{d.name}<b>{tr("from")} {money(d.from_price, d.currency)}</b></button></li>
          ))}
        </ul>
      )}
      {quick.length > 0 && (
        <p className="quick"><span>{tr("Popular:")}</span>{quick.map((d) => <a key={d.code} href={`#/d/${d.code}`}>{d.name}</a>)}</p>
      )}
    </form>
  );
}

function Country({ d, look, price }: { d: Destination; look: string; price: boolean }) {
  return (
    <a className={`dest look-${look}`} href={`#/d/${d.code}`}>
      <img className="flag" src={flagUrl(d.code)} alt="" loading="lazy" />
      <span className="dest-name">{d.name}</span>
      {price && d.from_price != null && <span className="dest-price"><small>{tr("from")}</small> {money(d.from_price, d.currency)}</span>}
      {look === "tiles" && <span className="dest-plans">{d.plans} {d.plans === 1 ? tr("plan") : tr("plans")}</span>}
      {look !== "list" && look !== "flags" && <Icon name="arrow" size={16} className="dest-go" />}
    </a>
  );
}

export function PlanCard({ p, href, hot, label, buy, look = "cards", where }: {
  p: Plan; href: string; hot?: boolean; label?: string; buy: string; look?: string; where?: string;
}) {
  return (
    <article className={`plan look-${look}${hot ? " hot" : ""}`}>
      {hot && label && <span className="ribbon">{label}</span>}
      <div className="plan-main">
        <p className="plan-data">{p.data}</p>
        <p className="plan-days">{p.validity_days} {tr("days")}</p>
      </div>
      <ul className="plan-list">
        <li>{p.service === "full" ? extras(p) : tr("Data only")}</li>
        <li>{p.kind === "single" ? `${tr("Works in")} ${where ?? ""}`.trim() : `${p.countries} ${tr("countries")} · ${p.catalogue_name}`}</li>
      </ul>
      <div className="plan-foot">
        <span className="plan-price">{money(p.price, p.currency)}<TokenTag info={tokenInfo()} tokens={planTokens(p)} className="plan-tok" /></span>
        <a className="btn" href={href}>{buy}</a>
      </div>
    </article>
  );
}

function bestValue(list: Plan[]): string | null {
  const per = list.filter((p) => p.data_unit === "GB" && p.data_amount > 0);
  return per.length ? per.reduce((a, b) => (b.price / b.data_amount < a.price / a.data_amount ? b : a)).id : null;
}

/* ------------------------------------------------------------------ blocks */

export function SearchBlock({ b }: { b: Block }) {
  return <Finder title={str(b, "title")} placeholder={str(b, "placeholder")} popular={prop<boolean>(b, "show_popular")} look={str(b, "look")} />;
}

export function Destinations({ b }: { b: Block }) {
  const all = useDestinations();
  const source = str(b, "source");
  const count = Number(prop(b, "count")) || 8;
  const shown = useMemo(() => {
    if (!all) return [];
    if (source === "picked") return featured(all, str(b, "countries"), count);
    if (source === "continent") return all.filter((d) => d.continent === str(b, "continent")).slice(0, count);
    if (source === "all") return all.slice(0, count);
    return featured(all, "", count);
  }, [all, source, count, b]);
  const look = str(b, "look");
  return (
    <div>
      <div className="head-row">
        <Head title={str(b, "title")} subtitle={str(b, "subtitle")} />
        {(str(b, "more_label") || inBuilder) && <a className="lnk more" href="#/destinations"><Txt k="more_label" /> →</a>}
      </div>
      {all === null ? <div className="grid" style={{ ["--cols" as string]: prop(b, "columns") }}>{[0, 1, 2, 3].map((i) => <div key={i} className="dest skeleton" />)}</div>
        : shown.length === 0 ? (inBuilder ? <Placeholder>{tr("No plans on sale here right now.")}</Placeholder> : null)
        : (
          <div className={`grid dests look-${look}`} style={{ ["--cols" as string]: prop(b, "columns") }}>
            {shown.map((d) => <Country key={d.code} d={d} look={look} price={prop<boolean>(b, "show_price")} />)}
          </div>
        )}
    </div>
  );
}

export function Continents({ b }: { b: Block }) {
  const all = useDestinations();
  const per = Number(prop(b, "per_tab")) || 16;
  const groups = useMemo(() => {
    const m = new Map<string, Destination[]>();
    for (const d of all ?? []) m.set(d.continent || "Other", [...(m.get(d.continent || "Other") ?? []), d]);
    return [...m.entries()].sort(([x, a], [y, c]) => c.length - a.length || x.localeCompare(y));
  }, [all]);
  const [tab, setTab] = useState<string | null>(null);
  const current = groups.find(([g]) => g === tab) ?? groups[0];
  return (
    <div>
      <Head title={str(b, "title")} />
      {current && (
        <>
          <div className="chips" role="tablist">
            {groups.map(([g, l]) => (
              <button key={g} type="button" role="tab" aria-selected={g === current[0]} className={g === current[0] ? "chip on" : "chip"} onClick={() => setTab(g)}>{g} <small>{l.length}</small></button>
            ))}
          </div>
          <div className="grid dests look-list" style={{ ["--cols" as string]: 4 }}>
            {current[1].slice(0, per).map((d) => <Country key={d.code} d={d} look="list" price />)}
          </div>
        </>
      )}
    </div>
  );
}

export function Plans({ b }: { b: Block }) {
  const source = str(b, "source");
  const code = str(b, "country") || "JP";
  const cats = useCatalogues();
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const catId = str(b, "catalogue");
  useEffect(() => {
    if (source === "catalogue") return;
    let on = true;
    setPlans(null);
    countryPlans(code).then((p) => on && setPlans(p)).catch(() => on && setPlans([]));
    return () => { on = false; };
  }, [source, code]);
  const cat = source === "catalogue" ? cats?.find((c) => c.id === catId) ?? null : null;
  const list = (source === "catalogue" ? cat?.plans ?? (cats ? [] : null) : plans)?.slice(0, Number(prop(b, "count")) || 4) ?? null;
  const all = useDestinations();
  const where = all?.find((d) => d.code === code)?.name ?? code;
  const hl = str(b, "highlight");
  const hot = list ? (hl === "best_value" ? bestValue(list) : hl === "popular" ? list.find((p) => p.popular)?.id ?? null : null) : null;
  const checkoutCode = source === "catalogue" ? (cat?.countries[0]?.code ?? code) : code;
  if (source === "catalogue" && !catId && inBuilder) return <><Head title={str(b, "title")} /><Placeholder>{tr("Pick a catalogue.")}</Placeholder></>;
  return (
    <div>
      <Head title={str(b, "title")} />
      <div className={`plans look-${str(b, "look")}`}>
        {list === null ? [0, 1, 2].map((i) => <div key={i} className="plan skeleton" />)
          : list.length === 0 ? <p className="muted">{tr("No plans on sale here right now.")}</p>
          : list.map((p) => (
            <PlanCard key={p.id} p={p} look={str(b, "look")} hot={p.id === hot} label={hl === "popular" ? tr("Popular") : tr("Best value")}
              buy={str(b, "buy_label")} where={where} href={`#/checkout/${checkoutCode}/${p.id}`} />
          ))}
      </div>
    </div>
  );
}

export function Catalogues({ b }: { b: Block }) {
  const cats = useCatalogues();
  const kind = str(b, "kind");
  const shown = (cats ?? []).filter((c) => c.plans.length > 0 && (kind === "all" || (kind === "regional_global" ? c.kind !== "single" : c.kind === kind)))
    .slice(0, Number(prop(b, "count")) || 3);
  return (
    <div>
      <Head title={str(b, "title")} />
      <div className="grid packs" style={{ ["--cols" as string]: Math.min(3, Math.max(1, shown.length)) }}>
        {cats === null ? [0, 1, 2].map((i) => <div key={i} className="pack skeleton" />) : shown.map((c) => {
          const cheapest = [...c.plans].sort((x, y) => x.price - y.price)[0];
          return (
            <a key={c.id} className="pack" href={cheapest ? `#/checkout/${c.countries[0]?.code ?? "XX"}/${cheapest.id}` : "#/destinations"}>
              <span className="pack-icon"><Icon name={c.kind === "global" ? "globe" : "map"} size={26} /></span>
              <h3>{c.name}</h3>
              <p className="muted">{c.countries.length} {tr("countries")} · {c.plans.length} {tr("plans")}</p>
              {cheapest && <p className="pack-price"><small>{tr("from")}</small> {money(cheapest.price, cheapest.currency)}</p>}
            </a>
          );
        })}
      </div>
    </div>
  );
}

export function Offers({ b }: { b: Block }) {
  const offers = useShopOffers(offersClient);
  if (!offers?.length) return inBuilder ? <Placeholder>{tr("No offers are running now: customers don't see this block.")}</Placeholder> : null;
  return (
    <div>
      <Txt k="title" as="h2" className="title small" />
      <OffersStrip client={offersClient} money={money} currency={store.currency} look={offerLook(str(b, "look"))} animate={prop<boolean>(b, "animate") !== false} />
    </div>
  );
}

export function Wallet({ b }: { b: Block }) {
  const info = tokenInfo();
  if (!info?.wallets) return inBuilder ? <Placeholder>{tr("Tokens are off for this shop: customers don't see this block.")}</Placeholder> : null;
  return (
    <div className="wallet">
      <div className="wallet-copy">
        <Txt k="title" as="h2" className="title" />
        <Txt k="text" as="p" className="lead" />
        <a className="btn" href="#/account/wallet"><Txt k="button_label" /></a>
      </div>
      <div className="wallet-packs">
        {info.packs.slice(0, 3).map((p) => (
          <a key={p.tokens} className="wallet-pack" href="#/account/wallet">
            <b>{fmtTokens(p.tokens, info.symbol)}</b>
            {p.bonus > 0 && <span className="bonus">+{fmtTokens(p.bonus)} {tr("bonus")}</span>}
            <span>{money(p.price, info.currency)}</span>
          </a>
        ))}
      </div>
    </div>
  );
}

export function AccountCta({ b }: { b: Block }) {
  const signedIn = useSignedIn(store.slug);
  if (!store.accounts) return inBuilder ? <Placeholder>Customer accounts are off for this shop.</Placeholder> : null;
  return (
    <div className="account-cta">
      <span className="pack-icon"><Icon name="user" size={26} /></span>
      <div>
        <Txt k="title" as="h2" className="title small" />
        <Txt k="text" as="p" className="lead" />
      </div>
      <a className="btn" href="#/account">{signedIn ? tr("My account") : <Txt k="button_label" />}</a>
    </div>
  );
}

/* ------------------------------------------------------------------ core blocks */

export function DestinationList({ b }: { b: Block }) {
  const all = useDestinations();
  const [q, setQ] = useState("");
  const shown = useMemo(() => (all ? search(all, q) : []), [all, q]);
  const groups = useMemo(() => {
    if (str(b, "group") !== "continent" || q.trim()) return [["", shown] as const];
    const m = new Map<string, Destination[]>();
    for (const d of shown) m.set(d.continent || "Other", [...(m.get(d.continent || "Other") ?? []), d]);
    return [...m.entries()].sort(([x], [y]) => x.localeCompare(y));
  }, [shown, b, q]);
  return (
    <div>
      <Txt k="title" as="h1" className="title page-title" />
      <div className="finder-box big">
        <Icon name="search" size={20} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={str(b, "placeholder")} aria-label={tr("Search")} />
      </div>
      {all === null ? <p className="muted">{tr("Loading…")}</p> : shown.length === 0 ? <p className="muted">{tr("No match for")} “{q}”.</p> : groups.map(([g, list]) => (
        <div key={g} className="dest-group">
          {g && <h3 className="group-title">{g} <small>{list.length}</small></h3>}
          <div className="grid dests look-list" style={{ ["--cols" as string]: 4 }}>
            {list.map((d) => <Country key={d.code} d={d} look="list" price={prop<boolean>(b, "show_price")} />)}
          </div>
        </div>
      ))}
    </div>
  );
}

export function CountryPlans({ b }: { b: Block }) {
  const env = useEnv();
  const all = useDestinations();
  const code = (env.country === "_" ? all ? (featured(all, "", 1)[0]?.code ?? null) : null : env.country) ?? null;
  const d = all?.find((x) => x.code.toLowerCase() === (code ?? "").toLowerCase());
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [error, setError] = useState(false);
  const [tab, setTab] = useState<"own" | "wide">("own");
  useEffect(() => {
    if (!code) return;
    let on = true;
    setPlans(null); setError(false); setTab("own");
    countryPlans(code).then((p) => on && setPlans(p)).catch(() => on && setError(true));
    return () => { on = false; };
  }, [code]);
  const own = plans?.filter((p) => p.kind === "single") ?? [];
  const wide = plans?.filter((p) => p.kind !== "single") ?? [];
  const list = tab === "own" && own.length ? own : wide.length ? wide : own;
  const best = bestValue(list);
  if (all && code && !d) {
    return (
      <div className="center-box">
        <h1 className="title">{tr("We don't cover that one yet")}</h1>
        <a className="btn" href="#/destinations">{tr("All destinations")}</a>
      </div>
    );
  }
  const title = str(b, "title").replace("{country}", d?.name ?? "");
  const tokens = tokenInfo();
  return (
    <div>
      <a className="crumb" href="#/destinations">← {tr("All destinations")}</a>
      <div className="country-head">
        {code && <img className="flag big" src={flagUrl(code)} alt="" />}
        <div>
          <Txt k="title" as="h1" className="title page-title" value={title} />
          <Txt k="lead" as="p" className="lead" />
        </div>
      </div>
      {prop<boolean>(b, "show_offers") && <OffersStrip client={offersClient} money={money} currency={store.currency} look={offerLook(store.settings.offers_look)} animate={store.settings.offers_animate !== false} />}
      {own.length > 0 && wide.length > 0 && (
        <div className="chips left">
          <button type="button" className={tab === "own" ? "chip on" : "chip"} onClick={() => setTab("own")}>{d?.name} {tr("only")} <small>{own.length}</small></button>
          <button type="button" className={tab === "wide" ? "chip on" : "chip"} onClick={() => setTab("wide")}>{tr("Regional & global")} <small>{wide.length}</small></button>
        </div>
      )}
      {error && <p className="muted">{tr("Plans couldn't be loaded. Please try again.")}</p>}
      {plans && plans.length === 0 && <p className="muted">{tr("No plans on sale here right now.")}</p>}
      <div className={`plans look-${str(b, "look")}`}>
        {plans === null && !error && [0, 1, 2, 3].map((i) => <div key={i} className="plan skeleton" />)}
        {list.map((p) => (
          <PlanCard key={p.id} p={p} look={str(b, "look")} hot={p.id === best} label={tr("Best value")} buy={str(b, "buy_label")}
            where={d?.name} href={`#/checkout/${code}/${p.id}`} />
        ))}
      </div>
      {tokens?.show_prices && <p className="fine">{tokens.name}: 1 {tokens.symbol} = {money(tokens.value, tokens.currency)}</p>}
      <Txt k="note" as="p" className="fine" />
    </div>
  );
}
