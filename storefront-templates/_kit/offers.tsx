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

/** The offers box for the checkout: "2 offers available", the one applied with Remove, each
 *  offer with Details and Apply, and a promo code field. */
export function CheckoutOffers({ state, money, currency, classes = {}, showCode = true }: {
  state: CheckoutOffersState; money: Money; currency: string | null; classes?: Classes; showCode?: boolean;
}) {
  const { offers, usable, applied, choice, busy, error } = state;
  const now = useNow();
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [codeOpen, setCodeOpen] = useState(false);
  const list = offers ?? [];
  const current = applied?.ok ? applied.promotion : null;
  const typed = choice.code && current && !current.in_shop ? current : null;
  // Opened by default when there are offers and none is applied yet.
  useEffect(() => { if (offers && usable.length && !applied?.ok) setOpen(true); }, [offers]); // eslint-disable-line react-hooks/exhaustive-deps

  const submitCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    if (await state.applyCode(code)) { setCode(""); setCodeOpen(false); }
  };

  if (offers === null) return <div className="kk-off kk-off-loading" aria-busy="true" />;
  return (
    <section className="kk-off" aria-label="Offers">
      {list.length > 0 && (
        <button type="button" className="kk-off-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="kk-off-tag" aria-hidden="true">%</span>
          <span className="kk-off-count">
            <b>{usable.length === list.length ? `${list.length} ${list.length === 1 ? "offer" : "offers"} available`
              : `${usable.length} of ${list.length} offers fit this plan`}</b>
            <small>{current ? `${current.badge || current.name} applied` : usable.length ? "Pick one to save on this plan" : "None covers this plan"}</small>
          </span>
          <span className="kk-off-toggle">{open ? "Hide" : "View offers"}<i aria-hidden="true">{open ? "▴" : "▾"}</i></span>
        </button>
      )}

      {current && (
        <div className="kk-off-applied" style={current.color ? ({ "--kk-off-color": current.color } as CSSProperties) : undefined} role="status">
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

      {open && list.length > 0 && (
        <ul className="kk-off-list">
          {list.map((o) => {
            const fits = o.plan?.ok !== false;
            const on = current?.id === o.id;
            const ends = endsText(o.ends_at, now);
            const soon = o.ends_at && new Date(o.ends_at).getTime() - now < 86400000;
            const showing = details === o.id;
            return (
              <li key={o.id} className={`kk-off-card${on ? " is-on" : ""}${fits ? "" : " is-off"}`}
                style={o.color ? ({ "--kk-off-color": o.color } as CSSProperties) : undefined}>
                <div className="kk-off-stub">
                  <b>{offerHeadline(o, money, currency)}</b>
                  {o.badge && <small>{o.badge}</small>}
                </div>
                <div className="kk-off-body">
                  <div className="kk-off-title">
                    <b>{o.name}</b>
                    {ends && <span className={`kk-off-ends${soon ? " is-soon" : ""}`}>{ends}</span>}
                  </div>
                  <p className="kk-off-save">
                    {!fits ? (o.plan?.message ?? "Doesn't cover this plan.")
                      : o.plan && o.plan.discount > 0 ? <>You pay <b>{money(o.plan.final, currency)}</b> <s>{money(o.plan.price, currency)}</s></>
                      : o.plan?.extra_data_mb ? <>+{Math.round(o.plan.extra_data_mb)} MB data at the same price</>
                      : o.description}
                  </p>
                  <div className="kk-off-actions">
                    <button type="button" className="kk-off-link" aria-expanded={showing} onClick={() => setDetails(showing ? null : o.id)}>
                      {showing ? "Hide details" : "Details"}
                    </button>
                    {on ? (
                      <button type="button" className={`kk-off-btn is-on ${classes.ghost ?? ""}`} disabled={!!busy} onClick={() => state.remove()}>
                        {busy === "remove" ? "Removing…" : "Applied · Remove"}
                      </button>
                    ) : (
                      <button type="button" className={`kk-off-btn ${classes.button ?? ""}`} disabled={!fits || !!busy} onClick={() => state.apply(o.id)}>
                        {busy === o.id ? "Applying…" : current ? "Switch to this" : "Apply"}
                      </button>
                    )}
                  </div>
                  {showing && (
                    <div className="kk-off-details">
                      {o.description && <p>{o.description}</p>}
                      <ul>{conditions(o, money, currency).map((c) => <li key={c}>{c}</li>)}</ul>
                      {o.terms && <p className="kk-off-terms">{o.terms}</p>}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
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

/** A strip for the plan pages: "Black Friday: 25% off · Ends in 2 days" and how many more. */
export function OffersStrip({ client, money, currency }: { client: OffersClient; money: Money; currency: string | null }) {
  const offers = useShopOffers(client);
  const now = useNow();
  if (!offers?.length) return null;
  const [first, ...rest] = offers;
  const ends = endsText(first.ends_at, now);
  return (
    <div className="kk-off-strip" style={first.color ? ({ "--kk-off-color": first.color } as CSSProperties) : undefined} role="note">
      <span className="kk-off-tag" aria-hidden="true">%</span>
      <span>
        <b>{first.badge || first.name}: {offerHeadline(first, money, currency)}</b>
        {ends && <> · {ends}</>}
        {rest.length > 0 && <> · {rest.length === 1 ? "1 more offer" : `${rest.length} more offers`}</>}
        <small> · Pick it at checkout</small>
      </span>
    </div>
  );
}
