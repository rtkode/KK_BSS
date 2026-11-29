/** The shop's offers in the purchase journey: Black Friday, New Year or any sale the account
 *  runs for a while (Partners > Promotions, "Show in the shop as an offer").
 *
 *  At checkout the customer sees how many offers there are, opens each one's details (what it
 *  gives, the small print, when it ends) and applies one, takes it off or switches to another.
 *  One offer per order; a typed promo code replaces it. An automatic offer starts applied.
 *
 *  React only, like account.tsx: pass a `client` that calls the Store API. Markup uses
 *  `kk-off-*` classes (offers.css) and takes the template's own button and input classes. */
import { useCallback, useEffect, useMemo, useState, type CSSProperties, type FormEvent } from "react";

export type OffersClient = {
  /** False for the demo (sample offers, nothing is sent). */
  live: boolean;
  call: <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>;
};

/** What a plan costs with an offer (or why the offer doesn't cover it). */
export type OfferPrice = {
  ok: boolean;
  reason: string | null;
  message: string | null;
  price: number;
  discount: number;
  final: number;
  extra_data_mb?: number;
  currency: string | null;
};

export type ShopOffer = {
  id: string;
  name: string;
  badge: string | null;
  color: string | null;
  description: string | null;
  terms: string | null;
  offer: "percent" | "amount" | "price" | "bonus_data";
  value: number;
  max_discount: number | null;
  min_price: number | null;
  /** The shared code (also works typed), or null for an automatic offer. */
  code: string | null;
  automatic: boolean;
  starts_at: string;
  ends_at: string | null;
  new_customers: boolean;
  per_customer: number | null;
  in_shop?: boolean;
  /** With ?plan_id=: what it does to that plan. */
  plan?: OfferPrice;
};

export type OfferQuote = OfferPrice & { promotion: ShopOffer | null };

/** What goes with the checkout call: a typed code, the offer picked, or "none, thanks". */
export type OfferChoice = { code: string | null; offer_id: string | null; no_offer: boolean };

type Money = (amount: number | null | undefined, currency?: string | null) => string;

// ---------------------------------------------------------------- demo

const inDays = (d: number) => new Date(Date.now() + d * 86400000).toISOString();
const DEMO_OFFERS: ShopOffer[] = [
  { id: "demo-bf", name: "Black Friday", badge: "Black Friday", color: "#111827", offer: "percent", value: 25,
    max_discount: null, min_price: null, code: "BF25", automatic: false, starts_at: inDays(-2), ends_at: inDays(2.3),
    new_customers: false, per_customer: 1, description: "A quarter off every plan, this week only.",
    terms: "One offer per order. Can't be combined with other codes." },
  { id: "demo-ny", name: "New Year offer", badge: "New Year", color: "#b45309", offer: "amount", value: 3,
    max_discount: null, min_price: null, code: null, automatic: true, starts_at: inDays(-1), ends_at: inDays(9),
    new_customers: false, per_customer: null, description: "3 off any plan to start the year connected.", terms: null },
  { id: "demo-big", name: "Bigger plans", badge: "Data boost", color: "#0f766e", offer: "bonus_data", value: 50,
    max_discount: null, min_price: 20, code: "BOOST50", automatic: false, starts_at: inDays(-5), ends_at: null,
    new_customers: true, per_customer: 1, description: "50% more data on plans from 20.", terms: "First order only." },
];

function demoPrice(o: ShopOffer, price: number, currency: string | null): OfferPrice {
  const base = { price, currency, extra_data_mb: 0 };
  if (o.min_price != null && price < o.min_price) {
    return { ...base, ok: false, reason: "not_this_bundle", message: "This offer doesn't cover this plan.", discount: 0, final: price };
  }
  let d = 0;
  if (o.offer === "percent") d = Math.min(price * o.value / 100, o.max_discount ?? Infinity);
  else if (o.offer === "amount") d = o.value;
  else if (o.offer === "price") d = price - o.value;
  d = Math.max(0, Math.min(price, Math.round(d * 100) / 100));
  return { ...base, ok: true, reason: null, message: null, discount: d, final: Math.round((price - d) * 100) / 100 };
}

// ---------------------------------------------------------------- words

/** "25% off", "$5.00 off", "Now $9.99", "+50% data". */
export function offerHeadline(o: Pick<ShopOffer, "offer" | "value" | "max_discount">, money: Money, currency?: string | null) {
  if (o.offer === "percent") return `${+o.value.toFixed(2)}% off`;
  if (o.offer === "amount") return `${money(o.value, currency)} off`;
  if (o.offer === "price") return `Now ${money(o.value, currency)}`;
  return `+${+o.value.toFixed(0)}% data`;
}

/** "Ends in 2 days", "Ends in 5 h 12 min", "Ends in 40 min", or null with no end. */
export function endsText(ends: string | null, now: number): string | null {
  if (!ends) return null;
  const ms = new Date(ends).getTime() - now;
  if (ms <= 0) return "Ended";
  const min = Math.floor(ms / 60000);
  if (min < 60) return `Ends in ${Math.max(1, min)} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `Ends in ${h} h ${min % 60} min`;
  return `Ends in ${Math.floor(h / 24)} days`;
}

/** The time now, ticking every 30 seconds (for the countdowns). */
export function useNow(every = 30000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), every);
    return () => window.clearInterval(t);
  }, [every]);
  return now;
}

function conditions(o: ShopOffer, money: Money, currency: string | null): string[] {
  const out: string[] = [];
  if (o.max_discount != null && o.offer === "percent") out.push(`Up to ${money(o.max_discount, currency)} off`);
  if (o.min_price != null) out.push(`On plans from ${money(o.min_price, currency)}`);
  if (o.new_customers) out.push("Your first order only");
  if (o.per_customer) out.push(o.per_customer === 1 ? "Once per customer" : `Up to ${o.per_customer} times per customer`);
  if (o.ends_at) out.push(`Until ${new Date(o.ends_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`);
  if (o.code) out.push(`Code ${o.code}`);
  return out;
}

// ---------------------------------------------------------------- data

/** The offers running in the shop now (no plan): for a banner on the plan pages. */
export function useShopOffers(client: OffersClient) {
  const [offers, setOffers] = useState<ShopOffer[] | null>(null);
  useEffect(() => {
    if (!client.live) return setOffers(DEMO_OFFERS);
    client.call<{ offers: ShopOffer[] }>("/offers").then((r) => setOffers(r.offers)).catch(() => setOffers([]));
  }, [client]);
  return offers;
}

const NONE: OfferChoice = { code: null, offer_id: null, no_offer: false };

/** Everything the checkout needs: the offers with their price on this plan, the one applied
 *  and how to change it. Send `choice` with the checkout call. */
export function useCheckoutOffers(client: OffersClient, plan: { id: string; price: number; currency: string | null } | null) {
  const [offers, setOffers] = useState<ShopOffer[] | null>(null);
  const [applied, setApplied] = useState<OfferQuote | null>(null);
  const [choice, setChoice] = useState<OfferChoice>(NONE);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const planId = plan?.id ?? null;

  const ask = useCallback(async (body: Partial<OfferChoice>): Promise<OfferQuote> => {
    if (!plan) throw new Error("no plan");
    if (!client.live) {
      const typed = body.code ? DEMO_OFFERS.find((o) => o.code === body.code!.toUpperCase()) : null;
      const o = body.no_offer ? null : typed ?? (body.offer_id ? DEMO_OFFERS.find((x) => x.id === body.offer_id) : DEMO_OFFERS.find((x) => x.automatic));
      if (body.code && !typed) return { ok: false, reason: "unknown_code", message: "There is no such code.", price: plan.price, discount: 0, final: plan.price, currency: plan.currency, promotion: null };
      if (!o) return { ok: false, reason: "no_promotion", message: null, price: plan.price, discount: 0, final: plan.price, currency: plan.currency, promotion: null };
      const p = demoPrice(o, plan.price, plan.currency);
      return { ...p, promotion: p.ok ? o : null };
    }
    return client.call<OfferQuote>("/quote", { method: "POST", body: { plan_id: plan.id, ...body } });
  }, [client, planId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!plan) return;
    let current = true;
    setOffers(null);
    setChoice(NONE);
    setError(null);
    const list = client.live
      ? client.call<{ offers: ShopOffer[] }>(`/offers?plan_id=${encodeURIComponent(plan.id)}`).then((r) => r.offers)
      : Promise.resolve(DEMO_OFFERS.map((o) => ({ ...o, plan: demoPrice(o, plan.price, plan.currency) })));
    list.then((o) => current && setOffers(o)).catch(() => current && setOffers([]));
    // With nothing chosen the shop applies its best automatic offer, if any.
    ask({}).then((q) => {
      if (!current) return;
      setApplied(q.ok ? q : null);
      if (q.ok && q.promotion?.id) setChoice({ ...NONE, offer_id: q.promotion.id });
    }).catch(() => current && setApplied(null));
    return () => { current = false; };
  }, [planId]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (key: string, body: Partial<OfferChoice>, next: OfferChoice) => {
    setBusy(key);
    setError(null);
    try {
      const q = await ask(body);
      if (body.no_offer) {
        setApplied(null);
        setChoice(next);
        return true;
      }
      if (!q.ok) {
        setError(q.message ?? "That offer doesn't apply to this plan.");
        return false;
      }
      setApplied(q);
      setChoice(next);
      return true;
    } catch {
      setError("That couldn't be checked. Please try again.");
      return false;
    } finally {
      setBusy(null);
    }
  };

  return {
    offers,
    /** Offers that cover this plan. */
    usable: useMemo(() => (offers ?? []).filter((o) => o.plan?.ok !== false), [offers]),
    applied,
    choice,
    busy,
    error,
    clearError: () => setError(null),
    total: applied?.ok ? applied.final : plan?.price ?? 0,
    apply: (id: string) => run(id, { offer_id: id }, { ...NONE, offer_id: id }),
    remove: () => run("remove", { no_offer: true }, { ...NONE, no_offer: true }),
    applyCode: (code: string) => {
      const c = code.trim().toUpperCase();
      // A shop offer's own code: the same as picking the offer.
      const known = offers?.find((o) => o.code === c);
      return known ? run(known.id, { offer_id: known.id }, { ...NONE, offer_id: known.id })
        : run("code", { code: c }, { ...NONE, code: c });
    },
  };
}

export type CheckoutOffersState = ReturnType<typeof useCheckoutOffers>;

// ---------------------------------------------------------------- the panel

type Classes = { button?: string; ghost?: string; input?: string };

/** How the offers look. Each shop picks one (template setting `offers_look`). */
export const OFFER_LOOKS = ["ticket", "elegant", "detailed", "compact", "minimal"] as const;
export type OfferLook = (typeof OFFER_LOOKS)[number];
export const offerLook = (v: unknown): OfferLook => (OFFER_LOOKS.includes(v as OfferLook) ? (v as OfferLook) : "ticket");

const colorStyle = (c: string | null | undefined, i = 0) =>
  ({ ...(c ? { "--kk-off-color": c } : {}), "--kk-off-i": i } as CSSProperties);

/** "2d 05h 12m" pieces for the detailed look's live countdown. */
function countdown(ends: string | null, now: number): [string, string][] | null {
  if (!ends) return null;
  let s = Math.max(0, Math.floor((new Date(ends).getTime() - now) / 1000));
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60);
  return [[String(d), "days"], [String(h).padStart(2, "0"), "hrs"], [String(m).padStart(2, "0"), "min"], [String(s % 60).padStart(2, "0"), "sec"]];
}

/** How far through its run an offer is (0..1), for the detailed look's bar. */
function elapsed(o: ShopOffer, now: number) {
  if (!o.ends_at) return null;
  const a = new Date(o.starts_at).getTime();
  const b = new Date(o.ends_at).getTime();
  return b > a ? Math.min(1, Math.max(0, (now - a) / (b - a))) : null;
}

/** The offers box for the checkout: "2 offers available", the one applied with Remove, each
 *  offer with Details and Apply, and a promo code field. `look` picks one of five styles;
 *  `animate` (default on) adds gentle motion, never for people who ask for reduced motion. */
export function CheckoutOffers({ state, money, currency, classes = {}, showCode = true, look = "ticket", animate = true, defaultOpen = false }: {
  state: CheckoutOffersState; money: Money; currency: string | null; classes?: Classes; showCode?: boolean;
  look?: OfferLook; animate?: boolean; defaultOpen?: boolean;
}) {
  const { offers, usable, applied, choice, busy, error } = state;
  const now = useNow(look === "detailed" ? 1000 : 30000);
  const [open, setOpen] = useState(defaultOpen);
  const [details, setDetails] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [codeOpen, setCodeOpen] = useState(false);
  const list = offers ?? [];
  const current = applied?.ok ? applied.promotion : null;
  const typed = choice.code && current && !current.in_shop ? current : null;
  // Opened by default when there are offers and none is applied yet; the compact and minimal
  // looks are short enough to stay open.
  const alwaysOpen = look === "compact" || look === "minimal";
  useEffect(() => { if (offers && usable.length && !applied?.ok) setOpen(true); }, [offers]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = open || alwaysOpen;

  const submitCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    if (await state.applyCode(code)) { setCode(""); setCodeOpen(false); }
  };
  const cls = `kk-off look-${look}${animate ? " is-animated" : ""}`;
  if (offers === null) return <div className={`${cls} kk-off-loading`} aria-busy="true" />;

  const countText = usable.length === list.length ? `${list.length} ${list.length === 1 ? "offer" : "offers"} available`
    : `${usable.length} of ${list.length} offers fit this plan`;
  const saving = (o: ShopOffer, fits: boolean) => !fits ? (o.plan?.message ?? "Doesn't cover this plan.")
    : o.plan && o.plan.discount > 0 ? <>You pay <b>{money(o.plan.final, currency)}</b> <s>{money(o.plan.price, currency)}</s></>
    : o.plan?.extra_data_mb ? <>+{Math.round(o.plan.extra_data_mb)} MB data at the same price</>
    : "Applies to this plan.";
  const detailsBlock = (o: ShopOffer) => (
    <div className="kk-off-details">
      {o.description && <p>{o.description}</p>}
      <ul>{conditions(o, money, currency).map((c) => <li key={c}>{c}</li>)}</ul>
      {o.terms && <p className="kk-off-terms">{o.terms}</p>}
    </div>
  );
  const action = (o: ShopOffer, fits: boolean, on: boolean, label?: string) => on ? (
    <button type="button" className={`kk-off-btn is-on ${classes.ghost ?? ""}`} disabled={!!busy} onClick={() => state.remove()}>
      {busy === "remove" ? "Removing…" : label ?? "Applied · Remove"}
    </button>
  ) : (
    <button type="button" className={`kk-off-btn ${classes.button ?? ""}`} disabled={!fits || !!busy} onClick={() => state.apply(o.id)}>
      {busy === o.id ? "Applying…" : current ? "Switch to this" : "Apply"}
    </button>
  );
  const detailsToggle = (o: ShopOffer, short = false) => {
    const showing = details === o.id;
    return (
      <button type="button" className="kk-off-link" aria-expanded={showing} onClick={() => setDetails(showing ? null : o.id)}>
        {short ? (showing ? "Less" : "Details") : showing ? "Hide details" : "Details"}
      </button>
    );
  };

  const card = (o: ShopOffer, i: number) => {
    const fits = o.plan?.ok !== false;
    const on = current?.id === o.id;
    const ends = endsText(o.ends_at, now);
    const soon = !!o.ends_at && new Date(o.ends_at).getTime() - now < 86400000;
    const showing = details === o.id;
    const base = `kk-off-card${on ? " is-on" : ""}${fits ? "" : " is-off"}`;
    const headline = offerHeadline(o, money, currency);

    if (look === "compact") {
      return (
        <li key={o.id} className={base} style={colorStyle(o.color, i)}>
          <div className="kk-off-row">
            <button type="button" className="kk-off-radio" role="radio" aria-checked={on} disabled={!fits || !!busy}
              onClick={() => (on ? state.remove() : state.apply(o.id))} aria-label={on ? `Remove ${o.name}` : `Apply ${o.name}`}>
              <span className="kk-off-dot" aria-hidden="true" />
              <span className="kk-off-chip">{headline}</span>
              <b className="kk-off-name">{o.name}</b>
              <span className="kk-off-meta">
                {fits && o.plan && o.plan.discount > 0 ? `−${money(o.plan.discount, currency)}` : !fits ? "Not for this plan" : ""}
                {ends && <em className={soon ? "is-soon" : ""}>{ends.replace("Ends in ", "")}</em>}
              </span>
            </button>
            <button type="button" className="kk-off-info" aria-expanded={showing} aria-label={`Details of ${o.name}`}
              onClick={() => setDetails(showing ? null : o.id)}>i</button>
          </div>
          {showing && detailsBlock(o)}
        </li>
      );
    }
    if (look === "minimal") {
      return (
        <li key={o.id} className={base} style={colorStyle(o.color, i)}>
          <div className="kk-off-line">
            <span><b>{o.name}</b> <span className="kk-off-sep">—</span> {headline}{ends && <span className="kk-off-ends"> · {ends.toLowerCase()}</span>}</span>
            <span className="kk-off-line-actions">
              {detailsToggle(o, true)}
              {on ? <button type="button" className="kk-off-link is-on" disabled={!!busy} onClick={() => state.remove()}>✓ Applied</button>
                : <button type="button" className="kk-off-link strong" disabled={!fits || !!busy} onClick={() => state.apply(o.id)}>{busy === o.id ? "…" : current ? "Switch" : "Apply"}</button>}
            </span>
          </div>
          {!fits && <small className="kk-off-why">{o.plan?.message}</small>}
          {showing && detailsBlock(o)}
        </li>
      );
    }
    if (look === "elegant") {
      return (
        <li key={o.id} className={base} style={colorStyle(o.color, i)}>
          <p className="kk-off-eyebrow">{o.badge || "Limited offer"}{ends && <span className={`kk-off-ends${soon ? " is-soon" : ""}`}>{ends}</span>}</p>
          <p className="kk-off-display">{headline}</p>
          <p className="kk-off-title"><b>{o.name}</b></p>
          <p className="kk-off-save">{saving(o, fits)}</p>
          <div className="kk-off-actions">{detailsToggle(o)}{action(o, fits, on)}</div>
          {showing && detailsBlock(o)}
        </li>
      );
    }
    if (look === "detailed") {
      const cd = countdown(o.ends_at, now);
      const bar = elapsed(o, now);
      return (
        <li key={o.id} className={base} style={colorStyle(o.color, i)}>
          <div className="kk-off-top">
            <span className="kk-off-badge">{o.badge || "Offer"}</span>
            {o.plan && o.plan.discount > 0 && fits && <span className="kk-off-savepill">Save {money(o.plan.discount, currency)}</span>}
          </div>
          <div className="kk-off-main">
            <div>
              <p className="kk-off-display">{headline}</p>
              <p className="kk-off-title"><b>{o.name}</b></p>
              <p className="kk-off-save">{saving(o, fits)}</p>
            </div>
            {cd && (
              <div className={`kk-off-clock${soon ? " is-soon" : ""}`} aria-label={endsText(o.ends_at, now) ?? undefined}>
                {cd.map(([v, u]) => <span key={u}><b>{v}</b><small>{u}</small></span>)}
              </div>
            )}
          </div>
          {bar != null && <div className="kk-off-bar" aria-hidden="true"><i style={{ width: `${Math.round((1 - bar) * 100)}%` }} /></div>}
          {o.description && <p className="kk-off-desc">{o.description}</p>}
          <ul className="kk-off-conds">{conditions(o, money, currency).filter((c) => !c.startsWith("Until")).map((c) => <li key={c}>{c}</li>)}</ul>
          {o.terms && <p className="kk-off-terms">{o.terms}</p>}
          <div className="kk-off-actions">{action(o, fits, on)}</div>
        </li>
      );
    }
    // ticket
    return (
      <li key={o.id} className={base} style={colorStyle(o.color, i)}>
        <div className="kk-off-stub">
          <b>{headline}</b>
          {o.badge && <small>{o.badge}</small>}
        </div>
        <div className="kk-off-body">
          <div className="kk-off-title">
            <b>{o.name}</b>
            {ends && <span className={`kk-off-ends${soon ? " is-soon" : ""}`}>{ends}</span>}
          </div>
          <p className="kk-off-save">{saving(o, fits)}</p>
          <div className="kk-off-actions">{detailsToggle(o)}{action(o, fits, on)}</div>
          {showing && detailsBlock(o)}
        </div>
      </li>
    );
  };

  return (
    <section className={cls} aria-label="Offers">
      {list.length > 0 && (alwaysOpen ? (
        <p className="kk-off-heading">
          <b>{look === "minimal" ? `Offers (${list.length})` : countText}</b>
          {look === "compact" && <small>{current ? `${current.badge || current.name} applied` : "Tap one to apply"}</small>}
        </p>
      ) : (
        <button type="button" className="kk-off-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="kk-off-tag" aria-hidden="true">%</span>
          <span className="kk-off-count">
            <b>{countText}</b>
            <small>{current ? `${current.badge || current.name} applied` : usable.length ? "Pick one to save on this plan" : "None covers this plan"}</small>
          </span>
          <span className="kk-off-toggle">{open ? "Hide" : "View offers"}<i aria-hidden="true">{open ? "▴" : "▾"}</i></span>
        </button>
      ))}

      {current && (!alwaysOpen || typed) && (
        <div key={current.id} className="kk-off-applied" style={colorStyle(current.color)} role="status">
          <span className="kk-off-check" aria-hidden="true">✓</span>
          <span className="kk-off-applied-text">
            <b>{current.name}</b>
            <small>{typed ? `Code ${choice.code}` : offerHeadline(current, money, currency)}
              {applied && applied.discount > 0 ? ` · you save ${money(applied.discount, currency)}` : ""}
              {applied?.extra_data_mb ? ` · +${Math.round(applied.extra_data_mb)} MB data` : ""}</small>
          </span>
          <button type="button" className={`kk-off-link ${classes.ghost ?? ""}`} disabled={!!busy} onClick={() => state.remove()}>
            {busy === "remove" ? "Removing…" : "Remove"}
          </button>
        </div>
      )}

      {shown && list.length > 0 && (
        <ul className="kk-off-list" role={look === "compact" ? "radiogroup" : undefined}>{list.map(card)}</ul>
      )}

      {error && <p className="kk-off-error" role="alert">{error}</p>}

      {showCode && (codeOpen || (!list.length && !current) ? (
        <form className="kk-off-code" onSubmit={submitCode}>
          <input className={classes.input} value={code} onChange={(e) => { setCode(e.target.value.toUpperCase()); state.clearError(); }}
            placeholder="Promo code" aria-label="Promo code" maxLength={40} />
          <button className={classes.ghost} disabled={busy === "code" || !code.trim()}>{busy === "code" ? "Checking…" : "Apply"}</button>
        </form>
      ) : (
        <button type="button" className="kk-off-link kk-off-havecode" onClick={() => setCodeOpen(true)}>Have a promo code?</button>
      ))}
      {list.length > 0 && <p className="kk-off-fine">One offer per order.</p>}
    </section>
  );
}

/** A strip for the plan pages: "Black Friday: 25% off · Ends in 2 days" and how many more,
 *  in the shop's offers look. */
export function OffersStrip({ client, money, currency, look = "ticket", animate = true }: {
  client: OffersClient; money: Money; currency: string | null; look?: OfferLook; animate?: boolean;
}) {
  const offers = useShopOffers(client);
  const now = useNow(look === "detailed" ? 1000 : 30000);
  if (!offers?.length) return null;
  const [first, ...rest] = offers;
  const ends = endsText(first.ends_at, now);
  const cd = look === "detailed" ? countdown(first.ends_at, now) : null;
  return (
    <div className={`kk-off-strip look-${look}${animate ? " is-animated" : ""}`} style={colorStyle(first.color)} role="note">
      {look !== "minimal" && look !== "elegant" && <span className="kk-off-tag" aria-hidden="true">%</span>}
      <span className="kk-off-strip-text">
        {look === "elegant" && <small className="kk-off-eyebrow">{first.badge || "Limited offer"}</small>}
        <b>{look === "elegant" ? (first.badge && first.badge !== first.name ? `${first.name}: ` : "") + offerHeadline(first, money, currency) : `${first.badge || first.name}: ${offerHeadline(first, money, currency)}`}</b>
        {ends && !cd && <> · {ends}</>}
        {rest.length > 0 && <> · {rest.length === 1 ? "1 more offer" : `${rest.length} more offers`}</>}
        <small> · Pick it at checkout</small>
      </span>
      {cd && <span className="kk-off-clock">{cd.map(([v, u]) => <span key={u}><b>{v}</b><small>{u}</small></span>)}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- look preview

const SAMPLE: OffersClient = { live: false, call: () => Promise.reject(new Error("sample")) };

/** The page the admin shows beside the "How offers look" setting (route #/offers-look): sample
 *  offers on a sample plan, in the shop's own colours and fonts, as the plan pages and the
 *  checkout show them. The admin sends the unsaved settings with postMessage
 *  ({type: "kk-preview-settings", settings}) and {type: "kk-preview-replay"} to play the motion
 *  again; nothing here reaches the Store API. */
export function OffersLookPreview({ money, currency, classes, initial, plan = "Japan · 5 GB · 30 days", price = 18.88 }: {
  money: Money; currency: string | null; classes?: Classes; initial: { look: OfferLook; animate: boolean };
  plan?: string; price?: number;
}) {
  const [view, setView] = useState(initial);
  const [run, setRun] = useState(0);
  useEffect(() => {
    const on = (e: MessageEvent) => {
      const d = e.data as { type?: string; settings?: Record<string, unknown> } | null;
      if (d?.type === "kk-preview-settings" && d.settings) {
        const next = {
          look: offerLook(String(d.settings.offers_look ?? "ticket").toLowerCase()),
          animate: d.settings.offers_animate !== false,
        };
        setView((v) => {
          if (v.look === next.look && v.animate === next.animate) return v;
          setRun((r) => r + 1);
          return next;
        });
      } else if (d?.type === "kk-preview-replay") setRun((r) => r + 1);
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, []);
  const sample = useMemo(() => ({ id: "sample-plan", price, currency }), [price, currency]);
  return (
    <div className="kk-off-preview" key={run}>
      <p className="kk-off-preview-label">On the plan pages</p>
      <OffersStrip client={SAMPLE} money={money} currency={currency} look={view.look} animate={view.animate} />
      <p className="kk-off-preview-label">At checkout</p>
      <div className="kk-off-preview-plan">
        <span>{plan}</span>
        <b>{money(price, currency)}</b>
      </div>
      <PreviewCheckout plan={sample} money={money} currency={currency} classes={classes} look={view.look} animate={view.animate} />
      <p className="kk-off-preview-note">Sample offers. Your customers see the offers you run in Promotions.</p>
    </div>
  );
}

function PreviewCheckout({ plan, money, currency, classes, look, animate }: {
  plan: { id: string; price: number; currency: string | null }; money: Money; currency: string | null;
  classes?: Classes; look: OfferLook; animate: boolean;
}) {
  const state = useCheckoutOffers(SAMPLE, plan);
  return <CheckoutOffers state={state} money={money} currency={currency} classes={classes} look={look} animate={animate} defaultOpen />;
}
