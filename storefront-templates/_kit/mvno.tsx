/** Mobile plans with a permanent number (MVNO): the plans page with its roaming prices,
 *  subscribing, coming back from the payment page, and the customer's own plan in the customer
 *  area (renewing, automatic payments, the saved card, PIN and PUK, keeping or taking a number).
 *
 *  React only, like _kit/account.tsx: pass the shop's `client`. The shop says it sells these
 *  plans with `store.mvno`; `travel: false` means it sells nothing else. */
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { AccountSignIn, accountToken, resumeAccount, useSignedIn, type Account, type AccountClient, type AccountTab, type ShopBrand } from "./account";
import { CustomerFields, NO_FORM, checkoutBody, countryName, countryOptions, missing, useAnswers, type CustomerForm } from "./customer";

export type MvnoInfo = { title: string | null; travel: boolean };
/** False for a shop that sells only mobile plans: it opens with them and has no destinations. */
export const sellsTravel = (info: MvnoInfo | null | undefined) => !info || info.travel;
type Term = 1 | 3 | 6 | 12;
type SimForm = "esim" | "psim";
type Classes = { button: string; ghost: string };

type Facts = {
  countries: string[]; region_name: string | null; data_mb: number | null; data_unlimited: boolean;
  voice_minutes: number | null; voice_unlimited: boolean; sms_count: number | null; sms_unlimited: boolean;
};
export type MobilePlan = Facts & {
  id: string; name: string; tagline: string | null; popular: boolean; allowance: string; prices: Record<string, number>;
};
type Rate = { country: string; data_mb: number | null; call_out: number | null; call_in: number | null; sms: number | null };
export type MobileShelf = {
  open: boolean; title: string | null; intro: string | null; currency: string; checkout: boolean;
  payment: { provider: string; mode: "test" | "live" } | null; accounts: boolean; forms: SimForm[]; port_in: boolean;
  plans: MobilePlan[]; roaming: { plans: string[]; rates: Rate[] }[]; countries: Record<string, string>; customer_form?: CustomerForm;
};

type Port = {
  id: string; kind: "in" | "out"; status: string; msisdn: string; operator: string | null; scheduled_on: string | null; wanted_on: string | null;
  note: string | null; code: string | null; can_cancel: boolean; created_at: string | null;
};
/** Use abroad that goes on the next bill, one line per country and kind of use. */
type Abroad = { country: string; kind: "data_mb" | "call_out" | "call_in" | "sms"; quantity: number; amount: number };
/** What is used of this month's allowance, from the network's usage files. */
type Used = { from: string | null; until: string | null; data_mb: number; minutes: number; sms: number; last_at: string | null };
type Subscription = {
  id: string; number: string; status: string; plan: Facts; plan_name: string; allowance: string; term: number; price: number; currency: string;
  mode: "test" | "live"; form: SimForm; iccid: string | null; msisdn: string | null; tracking: string | null; started_at: string | null;
  period_start: string | null; period_end: string | null; ended_at: string | null; days_left: number; cancel_at_end: boolean; auto_debit: boolean;
  debits: boolean; card: { brand: string | null; last4: string; expires: string | null } | null; remind: boolean; debit_on: string | null;
  stops_on: string | null; due: number; roaming_waiting: number; roaming_lines?: Abroad[]; used?: Used; failure: string | null; can_pay: boolean; can_save_card: boolean; has_codes: boolean;
  ports: Port[];
  bills: { number: string; kind: string; status: string; amount: number; roaming: number; currency: string; paid_at: string | null; period_end: string | null }[];
};

/* ------------------------------------------------------------------ helpers */

function cash(n: number | null | undefined, currency: string, digits = 2): string {
  if (n == null) return "—";
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: digits }).format(n);
  } catch {
    return `${n.toFixed(2)} ${currency}`;
  }
}

/** A date from the server. A plain date (no time) is that day everywhere, whatever the time zone. */
const day = (s: string | null | undefined) => {
  if (!s) return "—";
  const plain = s.length === 10;
  return new Date(plain ? `${s}T00:00:00Z` : s).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", ...(plain ? { timeZone: "UTC" } : {}) });
};
const gb = (mb: number) => (mb >= 1024 ? `${+(mb / 1024).toFixed(2)} GB` : `${mb} MB`);
const cardName = (b: string | null | undefined) => (b ? b[0].toUpperCase() + b.slice(1) : "card");
const termText = (n: number) => (n === 12 ? "1 year" : n === 1 ? "1 month" : `${n} months`);
const everyText = (n: number) => (n === 12 ? "every year" : n === 1 ? "every month" : `every ${n} months`);
const dataText = (f: Facts) => (f.data_unlimited ? "Unlimited" : f.data_mb ? gb(f.data_mb) : null);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

function placeText(f: Facts, names: Record<string, string> = {}): string {
  if (f.region_name) return f.region_name;
  return f.countries.map((c) => names[c] ?? countryName(c)).join(", ");
}

function sayError(client: AccountClient, e: unknown, fallback: string): string {
  const s = client.status(e);
  if (e instanceof Error && e.message && !e.message.startsWith("Store API")) return e.message;
  if (s === 409) return "Online payment isn’t open right now.";
  if (s === 429) return "Too many tries. Wait a minute and try again.";
  if (s === 401) return "Please sign in again.";
  return fallback;
}

/** This page's address, to come back to after paying (without what an earlier visit added). */
function hereUrl(): string {
  const url = new URL(window.location.href);
  url.hash = "";
  for (const k of ["subscription", "skey", "charge", "card", "cancelled", "order", "key", "topup", "resume", "plan"]) url.searchParams.delete(k);
  return url.toString();
}

/** The payment page. In a frame (the shop's preview) it can't open inside, so it takes the window. */
const goPay = (url: string) => window.location.assign(url);

function Includes({ f, skipData }: { f: Facts; skipData?: boolean }) {
  const voice = f.voice_unlimited ? "Unlimited calls" : f.voice_minutes ? `${f.voice_minutes} minutes` : null;
  const sms = f.sms_unlimited ? "Unlimited SMS" : f.sms_count ? `${f.sms_count} SMS` : null;
  const data = skipData ? null : dataText(f);
  return (
    <ul className="kk-mob-inc">
      {[data && `${data} data`, voice, sms].filter(Boolean).map((x) => <li key={x as string}><Tick />{x}</li>)}
    </ul>
  );
}

const Tick = () => <svg className="kk-mob-tick" viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 10.5l3.6 3.6 7.4-8" /></svg>;

/* ------------------------------------------------------------------ the plans page */

export function MobilePlansPage({ client, classes, brand, onAccount, initial = null }: {
  /** The plans, when the page was made on the server (storefront-next). */
  initial?: MobileShelf | null;
  client: AccountClient; classes: Classes; brand?: ShopBrand;
  /** Open the customer area on the mobile plan tab. */
  onAccount: () => void;
}) {
  const [shelf, setShelf] = useState<MobileShelf | null>(initial);
  const [error, setError] = useState(false);
  const [term, setTerm] = useState<Term>(() => startTerm(initial));
  const [place, setPlace] = useState("");
  const [pick, setPick] = useState<MobilePlan | null>(null);
  useEffect(() => {
    if (!client.live || initial) return;
    let on = true;
    client.call<MobileShelf>("/mvno").then((s) => {
      if (!on) return;
      setShelf(s);
      setTerm(startTerm(s));
    }).catch(() => on && setError(true));
    return () => { on = false; };
  }, [client, initial]);
  // Opened from a plan on the front page: straight to that plan.
  useEffect(() => {
    const id = askedPlan();
    const asked = id ? shelf?.plans?.find((p) => p.id === id) : undefined;
    if (!asked) return;
    setPick(asked);
    setTerm(startTermOf([asked]));
    window.scrollTo(0, 0);
  }, [shelf]);
  const places = useMemo(() => [...new Set((shelf?.plans ?? []).map((p) => placeText(p, shelf?.countries)))], [shelf]);

  if (error) return <div className="kk-mob"><p className="kk-mob-muted">The plans couldn’t be loaded. Please try again.</p></div>;
  if (!shelf) return <div className="kk-mob" aria-busy="true"><div className="kk-mob-grid">{[0, 1, 2].map((i) => <div key={i} className="kk-mob-card kk-mob-skel" />)}</div></div>;
  if (!shelf.open) return <div className="kk-mob"><p className="kk-mob-muted">There are no mobile plans on sale right now.</p></div>;
  if (pick) return <Subscribe shelf={shelf} plan={pick} term={term} client={client} classes={classes} brand={brand} onAccount={onAccount} onBack={() => { setPick(null); window.scrollTo(0, 0); }} />;

  const terms = termsOf(shelf.plans);
  const shown = shelf.plans.filter((p) => !place || placeText(p, shelf.countries) === place);
  return (
    <div className="kk-mob">
      <header className="kk-mob-head">
        <h1>{shelf.title || "Mobile plans"}</h1>
        <p>{shelf.intro || "A number that’s yours, with data, calls and texts every month."}</p>
      </header>
      {(terms.length > 1 || places.length > 1) && (
        <div className="kk-mob-bar">
          {terms.length > 1 && (
            <div className="kk-mob-seg" role="group" aria-label="Pay for">
              {terms.map((n) => <button key={n} type="button" aria-pressed={term === n} onClick={() => setTerm(n)}>{termText(n)}</button>)}
            </div>
          )}
          {places.length > 1 && (
            <select aria-label="Where" value={place} onChange={(e) => setPlace(e.target.value)}>
              <option value="">All countries</option>
              {places.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          )}
        </div>
      )}
      <div className="kk-mob-grid">
        {shown.map((p) => (
          <OfferCard key={p.id} shelf={shelf} p={p} term={term} action={(sold) => (
            <button type="button" className={classes.button} disabled={!sold} onClick={() => { setPick(p); window.scrollTo(0, 0); }}>Choose</button>
          )} />
        ))}
      </div>
      {shelf.roaming.length > 0 && <Roaming shelf={shelf} />}
    </div>
  );
}

function OfferCard({ shelf, p, term, action }: { shelf: MobileShelf; p: MobilePlan; term: Term; action: (sold: boolean) => ReactNode }) {
  const price = p.prices[term];
  const save = term > 1 && p.prices["1"] ? Math.floor((1 - price / (p.prices["1"] * term)) * 100) : 0;
  const data = dataText(p);
  return (
    <article className={`kk-mob-card${p.popular ? " is-top" : ""}`}>
      {p.popular && <span className="kk-mob-flag">Most popular</span>}
      <h3>{p.name}</h3>
      <p className="kk-mob-muted">{p.tagline || placeText(p, shelf.countries)}</p>
      <p className="kk-mob-data">{data ?? (p.voice_unlimited ? "Unlimited" : `${p.voice_minutes ?? 0} min`)}<small>{data ? "data a month" : "calls a month"}</small></p>
      <Includes f={p} skipData />
      <p className="kk-mob-muted kk-mob-small">Works in {placeText(p, shelf.countries)}</p>
      <div className="kk-mob-foot">
        {price == null ? <p className="kk-mob-muted">Not sold for {termText(term)}.</p> : (
          <>
            <p className="kk-mob-price"><strong>{cash(term > 1 ? price / term : price, shelf.currency)}</strong> a month</p>
            <p className="kk-mob-muted kk-mob-small">{term > 1 ? `${cash(price, shelf.currency)} ${everyText(term)}` : "Paid monthly. Cancel any time."}{save > 0 && <b className="kk-mob-save">Save {save}%</b>}</p>
          </>
        )}
        {action(price != null)}
      </div>
    </article>
  );
}

/** Monthly when it is sold, else the shortest that is. */
const startTermOf = (plans: MobilePlan[]): Term => { const sold = termsOf(plans); return sold.includes(1) ? 1 : (sold[0] ?? 1); };
const startTerm = (s: MobileShelf | null) => startTermOf(s?.plans ?? []);
const termsOf = (plans: MobilePlan[]): Term[] => ([1, 3, 6, 12] as Term[]).filter((n) => plans.some((p) => p.prices[n] != null));

/** What use outside the plan's countries costs. Its own section: it is billed on top of the plan. */
function Roaming({ shelf }: { shelf: MobileShelf }) {
  const [group, setGroup] = useState(0);
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  const g = shelf.roaming[Math.min(group, shelf.roaming.length - 1)];
  const name = (c: string) => shelf.countries[c] ?? countryName(c);
  const hits = g.rates.filter((r) => name(r.country).toLowerCase().includes(q.trim().toLowerCase()));
  /** The plans that already work there: no roaming charge with those. */
  const included = (c: string) => shelf.plans.filter((p) => g.plans.includes(p.id) && p.countries.includes(c)).map((p) => p.name).join(", ");
  const rows = all || q ? hits : hits.slice(0, 8);
  const planNames = (ids: string[]) => shelf.plans.filter((p) => ids.includes(p.id)).map((p) => p.name).join(", ");
  return (
    <section className="kk-mob-roam" id="roaming">
      <div className="kk-mob-roam-head">
        <div>
          <h2>Roaming</h2>
          <p className="kk-mob-muted">Using your phone outside your plan’s countries is charged on top, with your next bill.</p>
        </div>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Where are you going?" aria-label="Find a country" />
      </div>
      {shelf.roaming.length > 1 && (
        <select className="kk-mob-roam-pick" aria-label="Plans" value={group} onChange={(e) => setGroup(Number(e.target.value))}>
          {shelf.roaming.map((x, i) => <option key={i} value={i}>{planNames(x.plans)}</option>)}
        </select>
      )}
      <div className="kk-mob-table">
        <table>
          <thead><tr><th>Country</th><th>Data, 1 GB</th><th>Calls you make, 1 min</th><th>Calls you get, 1 min</th><th>SMS</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.country}>
                <th scope="row">{name(r.country)}{included(r.country) && <small>Included with {included(r.country)}</small>}</th>
                <td data-k="Data, 1 GB">{r.data_mb == null ? "—" : cash(r.data_mb * 1024, shelf.currency)}</td>
                {([["call_out", "Calls you make, 1 min"], ["call_in", "Calls you get, 1 min"], ["sms", "SMS"]] as const).map(([k, label]) => (
                  <td key={k} data-k={label}>{cash(r[k], shelf.currency, 4)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="kk-mob-muted">No roaming there with these plans.</p>}
      </div>
      {!all && !q && hits.length > 8 && <button type="button" className="kk-acc-link" onClick={() => setAll(true)}>Show all {hits.length} countries</button>}
    </section>
  );
}

const HOME_PLANS = 3;

/** The mobile plans on the shop's front page: a section of its own among the travel ones. Draws
 *  nothing when the shop has no mobile plans. `href` is the plans page; a plan's button opens it
 *  on that plan (`?plan=`, see `askedPlan`). */
export function MobilePlansSection({ info, client, href, className, initial = null }: {
  info: MvnoInfo | null | undefined; client: AccountClient; href: string; className: string; initial?: MobileShelf | null;
}) {
  const [shelf, setShelf] = useState<MobileShelf | null>(initial);
  const sells = !!info;
  useEffect(() => {
    if (!sells || !client.live || initial) return;
    let on = true;
    client.call<MobileShelf>("/mvno").then((s) => on && setShelf(s)).catch(() => undefined);
    return () => { on = false; };
  }, [client, initial, sells]);
  if (!info || (shelf && !shelf.open)) return null;
  const plans = shelf?.plans ?? [];
  // The popular ones first when there are more than fit.
  const shown = plans.length > HOME_PLANS ? [...plans].sort((a, b) => Number(b.popular) - Number(a.popular)).slice(0, HOME_PLANS) : plans;
  return (
    <section className="kk-mob-sec" id="mobile-plans">
      <div className="kk-mob">
        <header className="kk-mob-head">
          <h2>{info.title || "Mobile plans"}</h2>
          <p>{shelf?.intro || "A number that’s yours, with data, calls and texts every month."}</p>
        </header>
        {shown.length > 0 && (
          <div className="kk-mob-grid">
            {shown.map((p) => (
              <OfferCard key={p.id} shelf={shelf!} p={p} term={startTermOf([p])}
                action={() => <a className={className} href={`${href}${href.includes("?") ? "&" : "?"}plan=${encodeURIComponent(p.id)}`}>Choose</a>} />
            ))}
          </div>
        )}
        <p className="kk-mob-more"><a href={href}>{plans.length > HOME_PLANS ? `See all ${plans.length} mobile plans` : "See mobile plans in full"} ›</a></p>
      </div>
    </section>
  );
}

/** The plan a front page button asked for: "#/mobile?plan=<id>", or "/mobile?plan=<id>". */
function askedPlan(): string | null {
  const inHash = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("plan");
  return inHash ?? new URLSearchParams(window.location.search).get("plan");
}

/* ------------------------------------------------------------------ subscribing */

const NO_ADDRESS = { name: "", line1: "", line2: "", city: "", state: "", postcode: "", country: "" };
const NO_PORT = { msisdn: "", operator: "", account_number: "", code: "", wanted_on: "" };

function Subscribe({ shelf, plan, term: first, client, classes, brand, onAccount, onBack }: {
  shelf: MobileShelf; plan: MobilePlan; term: Term; client: AccountClient; classes: Classes; brand?: ShopBrand; onAccount: () => void; onBack: () => void;
}) {
  const signedIn = useSignedIn(client.slug);
  const [who, setWho] = useState<Account["customer"] | null>(null);
  const [term, setTerm] = useState<Term>(first);
  const [form, setForm] = useState<SimForm>(shelf.forms[0] ?? "esim");
  const [bring, setBring] = useState(false);
  const [port, setPort] = useState(NO_PORT);
  const [address, setAddress] = useState(NO_ADDRESS);
  const [auto, setAuto] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const base = shelf.customer_form ?? NO_FORM;
  // Someone whose identity document is on file isn't asked for it again.
  const checked = who?.kyc_status === "approved" || who?.kyc_status === "submitted";
  const ask: CustomerForm = checked ? { ...base, kyc: { ...base.kyc, full: false } } : base;
  const [answers, setAnswers] = useAnswers(base);

  useEffect(() => {
    if (!signedIn) { setWho(null); return; }
    let on = true;
    client.call<Account>("/account", { token: accountToken(client.slug) }).then((a) => {
      if (!on) return;
      const c = a.customer;
      setWho(c);
      setAnswers((old) => ({ ...old, marketing: old.marketing || c.marketing_opt_in,
        values: { ...Object.fromEntries(([["first_name", c.first_name], ["last_name", c.last_name], ["phone", c.phone]] as const).filter(([, v]) => v)) as Record<string, string>, ...old.values } }));
      setAddress((old) => (old.name ? old : { ...old, name: c.name && c.name !== c.email ? c.name : "" }));
    }).catch(() => undefined);
    return () => { on = false; };
  }, [client, signedIn, setAnswers]);

  const price = plan.prices[term];
  const terms = termsOf([plan]);
  const gaps = [
    ...missing(ask, "full", answers),
    ...(form === "psim" ? ([["name", "Name on the parcel"], ["line1", "Address"], ["city", "City"], ["postcode", "Postcode"], ["country", "Country"]] as const).filter(([k]) => !address[k].trim()).map(([, l]) => l) : []),
    ...(bring ? [!port.msisdn.trim() && "The number you’re bringing", !port.operator.trim() && "Your current operator", !port.code.trim() && !port.account_number.trim() && "A transfer code or account number"].filter(Boolean) as string[] : []),
  ];
  const go = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (gaps.length) return setError(`Still needed: ${gaps.join(", ")}.`);
    setBusy(true);
    try {
      const r = await client.call<{ checkout_url: string }>("/mvno/subscribe", {
        method: "POST", token: accountToken(client.slug),
        body: {
          plan_id: plan.id, term, form, auto_debit: auto, return_url: hereUrl(),
          port_in: bring ? { msisdn: port.msisdn, operator: port.operator, account_number: port.account_number || null, code: port.code || null, wanted_on: port.wanted_on || null } : null,
          delivery: form === "psim" ? { ...address, line2: address.line2 || null, state: address.state || null } : null,
          ...checkoutBody(ask, "full", answers),
        },
      });
      goPay(r.checkout_url);
    } catch (err) {
      setError(sayError(client, err, "The payment page couldn’t be opened. Please try again."));
      setBusy(false);
    }
  };
  const step = (n: number, title: string, body: ReactNode) => (
    <section className="kk-mob-step"><h2><span>{n}</span>{title}</h2>{body}</section>
  );
  let n = 0;
  return (
    <div className="kk-mob">
      <button type="button" className="kk-mob-back" onClick={onBack}>‹ All plans</button>
      <div className="kk-mob-buy">
        <div>
          <h1 className="kk-mob-title">{plan.name}</h1>
          {!signedIn ? (
            <div className="kk-mob-step kk-mob-signin">
              <AccountSignIn client={client} classes={classes} brand={brand} />
            </div>
          ) : (
            <form id="kk-mob-form" onSubmit={go}>
              {step(++n, "Your SIM", (
                <div className="kk-mob-opts" role="radiogroup" aria-label="Your SIM">
                  {shelf.forms.map((f) => (
                    <button key={f} type="button" role="radio" aria-checked={form === f} className={form === f ? "on" : ""} onClick={() => setForm(f)}>
                      <strong>{f === "esim" ? "eSIM" : "SIM card"}</strong>
                      <small>{f === "esim" ? "By email, ready in minutes. Your phone must support eSIM." : "Sent by post. Your plan starts when the card is switched on."}</small>
                    </button>
                  ))}
                </div>
              ))}
              {form === "psim" && step(++n, "Where to send it", <Address a={address} set={setAddress} />)}
              {shelf.port_in && step(++n, "Your number", (
                <>
                  <div className="kk-mob-opts" role="radiogroup" aria-label="Your number">
                    <button type="button" role="radio" aria-checked={!bring} className={bring ? "" : "on"} onClick={() => setBring(false)}><strong>Give me a new number</strong><small>It’s yours for as long as you keep the plan.</small></button>
                    <button type="button" role="radio" aria-checked={bring} className={bring ? "on" : ""} onClick={() => setBring(true)}><strong>Keep my number</strong><small>We move it from your current operator. Until then you have a new one.</small></button>
                  </div>
                  {bring && <PortIn p={port} set={setPort} />}
                </>
              ))}
              {(ask.fields.full.length > 0 || ask.kyc.full || ask.terms.required || ask.marketing) && step(++n, "Your details",
                <CustomerFields form={ask} service="full" answers={answers} onChange={setAnswers} />)}
              {step(++n, "Paying", (
                <label className="kk-mob-switch">
                  <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
                  <span><strong>Pay automatically</strong>
                    <small>I agree that {cash(price, shelf.currency)} plus any roaming is taken from my saved card {everyText(term)}. I’m told by email before and after each payment, and can turn this off any time.</small></span>
                </label>
              ))}
            </form>
          )}
        </div>
        <aside className="kk-mob-sum">
          <p className="kk-mob-muted">{plan.name}</p>
          <Includes f={plan} />
          <p className="kk-mob-muted kk-mob-small">Every month, in {placeText(plan, shelf.countries)}</p>
          {terms.length > 1 && (
            <label className="field"><span>Pay for</span>
              <select value={term} onChange={(e) => setTerm(Number(e.target.value) as Term)}>{terms.map((x) => <option key={x} value={x}>{termText(x)}: {cash(plan.prices[x], shelf.currency)}</option>)}</select>
            </label>
          )}
          <p className="kk-mob-total">{cash(price, shelf.currency)}</p>
          <p className="kk-mob-muted kk-mob-small">{auto ? `Then ${cash(price, shelf.currency)} ${everyText(term)}, taken automatically.` : `For ${termText(term)}. We remind you before it ends.`}</p>
          {error && <p className="kk-acc-error" role="alert">{error}</p>}
          {signedIn && (shelf.checkout
            ? <button form="kk-mob-form" className={classes.button} disabled={busy}>{busy ? "Opening secure payment…" : `Subscribe and pay ${cash(price, shelf.currency)}`}</button>
            : <p className="kk-mob-muted">Online payment opens soon.</p>)}
          {signedIn && shelf.checkout && <p className="kk-mob-muted kk-mob-small">{shelf.payment?.mode === "test" ? "Test mode: use card 4242 4242 4242 4242, any future date and any CVC." : "You pay on a secure page, then come back here."}</p>}
          {signedIn && <button type="button" className="kk-acc-link kk-mob-small" onClick={onAccount}>I already have a plan</button>}
        </aside>
      </div>
    </div>
  );
}

function Address({ a, set }: { a: typeof NO_ADDRESS; set: (a: typeof NO_ADDRESS) => void }) {
  const f = (k: keyof typeof NO_ADDRESS, label: string, auto: string, required = true) => (
    <label className="field"><span>{label}{required ? "" : " (optional)"}</span>
      <input required={required} autoComplete={auto} maxLength={k === "postcode" ? 16 : k === "city" || k === "state" ? 80 : 120} value={a[k]} onChange={(e) => set({ ...a, [k]: e.target.value })} /></label>
  );
  return (
    <>
      {f("name", "Name on the parcel", "shipping name")}
      {f("line1", "Address", "shipping address-line1")}
      {f("line2", "Flat, floor", "shipping address-line2", false)}
      <div className="kk-row">{f("city", "City", "shipping address-level2")}{f("postcode", "Postcode", "shipping postal-code")}</div>
      <div className="kk-row">
        {f("state", "State or region", "shipping address-level1", false)}
        <label className="field"><span>Country</span>
          <select required autoComplete="shipping country" value={a.country} onChange={(e) => set({ ...a, country: e.target.value })}>
            <option value="">Choose a country…</option>
            {countryOptions(null).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select></label>
      </div>
    </>
  );
}

function PortIn({ p, set }: { p: typeof NO_PORT; set: (p: typeof NO_PORT) => void }) {
  return (
    <div className="kk-mob-port">
      <div className="kk-row">
        <label className="field"><span>Your number</span><input type="tel" required maxLength={24} placeholder="+44 7700 900123" value={p.msisdn} onChange={(e) => set({ ...p, msisdn: e.target.value })} /></label>
        <label className="field"><span>Current operator</span><input required maxLength={80} value={p.operator} onChange={(e) => set({ ...p, operator: e.target.value })} /></label>
      </div>
      <div className="kk-row">
        <label className="field"><span>Transfer code (PAC)</span><input maxLength={60} autoComplete="off" value={p.code} onChange={(e) => set({ ...p, code: e.target.value })} /></label>
        <label className="field"><span>Or account number</span><input maxLength={60} autoComplete="off" value={p.account_number} onChange={(e) => set({ ...p, account_number: e.target.value })} /></label>
      </div>
      <label className="field"><span>Move it on (optional)</span><input type="date" min={today()} value={p.wanted_on} onChange={(e) => set({ ...p, wanted_on: e.target.value })} /></label>
      <p className="kk-mob-muted kk-mob-small">Your current operator gives you the code. Keep your old SIM working until we tell you the number has moved.</p>
    </div>
  );
}

/* ------------------------------------------------------------------ back from the payment page */

/** ?subscription=<id>&skey=<key>&charge=<id> (or &card=1, &cancelled=1): read once, taken out of the address. */
const cameBack = (() => {
  try {
    const url = new URL(window.location.href);
    const id = url.searchParams.get("subscription");
    const key = url.searchParams.get("skey");
    if (!id || !key) return null;
    const out = { id, key, charge: url.searchParams.get("charge"), card: !!url.searchParams.get("card"), cancelled: !!url.searchParams.get("cancelled") };
    for (const k of ["subscription", "skey", "charge", "card", "cancelled"]) url.searchParams.delete(k);
    window.history.replaceState(null, "", url.toString());
    return out;
  } catch {
    return null;
  }
})();
let arrivalSeen = false;

type Arrived = { number: string; status: string; plan_name: string; msisdn: string | null; form: SimForm; period_end: string | null; paid: boolean; auto_debit: boolean; card_saved: boolean };

/** Shown over any page of the shop when the customer comes back from paying or saving a card. */
export function MobileArrival({ client, classes, onAccount }: { client: AccountClient; classes: Classes; onAccount: () => void }) {
  const [open, setOpen] = useState(false); // opened after mounting: the server's page never has it
  const [r, setR] = useState<Arrived | null>(null);
  const [failed, setFailed] = useState(false);
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!cameBack || arrivalSeen || !client.live) return;
    setOpen(true);
    void resumeAccount(client);
    let tries = 0;
    let stop = false;
    let timer: number | undefined;
    const load = () => {
      const q = new URLSearchParams({ key: cameBack.key, ...(cameBack.charge ? { charge: cameBack.charge } : {}) });
      client.call<Arrived>(`/mvno/return/${encodeURIComponent(cameBack.id)}?${q}`).then((x) => {
        if (stop) return;
        setR(x);
        if (cameBack.cancelled || (cameBack.card ? x.card_saved : x.paid)) return;
        if (tries++ < 15) timer = window.setTimeout(load, 2000);
        else setLate(true);
      }).catch(() => !stop && setFailed(true));
    };
    load();
    return () => { stop = true; window.clearTimeout(timer); };
  }, [client]);
  if (!open || !cameBack) return null;
  const close = () => { arrivalSeen = true; setOpen(false); onAccount(); };
  const ok = !!r && !cameBack.cancelled && (cameBack.card ? r.card_saved : r.paid);
  const off = cameBack.cancelled || failed || late;
  const text = !r ? "" : cameBack.card ? "Your card is saved for automatic payments."
    : r.status === "active" && r.msisdn ? `Paid until ${day(r.period_end)}.`
    : r.status === "pending_kyc" ? "We’re checking your details. Your number comes by email once that’s done."
    : r.status === "shipping" ? "Your SIM card is being sent. Your plan starts when it’s switched on."
    : "Your number is being prepared. We’ll email you as soon as it’s ready.";
  return (
    <div className="kk-arrive" role="dialog" aria-modal="true" aria-live="polite" aria-label="Your mobile plan">
      <div className="kk-arrive-card">
        {ok && r ? (
          <>
            <div className="kk-arrive-ok" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg></div>
            <h3 className="kk-arrive-title">{cameBack.card ? "Card saved" : r.status === "active" && r.msisdn ? "You’re connected" : "Payment received"}</h3>
            {!cameBack.card && r.msisdn && <p className="kk-mob-bignum">{r.msisdn}</p>}
            <p className="kk-acc-muted">{r.plan_name}</p>
            <p className="kk-acc-muted">{text}</p>
            <button type="button" className={classes.button} onClick={close}>Go to my plan</button>
          </>
        ) : off ? (
          <>
            <div className="kk-arrive-icon is-off" aria-hidden="true">!</div>
            <h3 className="kk-arrive-title">{cameBack.cancelled ? (cameBack.card ? "No card saved" : "Payment not completed") : failed ? "We couldn’t check your payment" : "Still confirming"}</h3>
            <p className="kk-acc-muted">{cameBack.cancelled ? "No money was taken." : "If you paid, we’ll email you as soon as it’s confirmed."}</p>
            <button type="button" className={classes.button} onClick={() => { arrivalSeen = true; setOpen(false); if (!cameBack!.cancelled) onAccount(); }}>{cameBack.cancelled ? "Back to the shop" : "Go to my plan"}</button>
          </>
        ) : (
          <>
            <div className="kk-arrive-spin" aria-hidden="true" />
            <h3 className="kk-arrive-title">{cameBack.card ? "Saving your card…" : "Confirming your payment…"}</h3>
            <p className="kk-acc-muted">This takes a few seconds. Please keep this page open.</p>
          </>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ the customer's own plan */

/** The "Mobile plan" tab for the customer area (null when the shop has none). */
export function mobileTab(info: MvnoInfo | null | undefined, client: AccountClient, classes: Classes, onPlans: () => void): AccountTab | null {
  if (!info) return null;
  return { key: "mobile", label: "Mobile plan", render: (token) => <MyMobilePlans client={client} token={token} classes={classes} onPlans={onPlans} /> };
}

const STATE: Record<string, [string, "ok" | "wait" | "off"]> = {
  active: ["Active", "ok"], pending_kyc: ["Checking your details", "wait"], awaiting_sim: ["Being prepared", "wait"], shipping: ["SIM on its way", "wait"],
  past_due: ["Payment overdue", "wait"], suspended: ["Paused", "off"], ended: ["Ended", "off"], ported_out: ["Number moved away", "off"],
};
const PORT: Record<string, string> = {
  requested: "We have your request", submitted: "Sent to the network", scheduled: "Date set", completed: "Done", rejected: "Couldn’t be done", cancelled: "Cancelled",
};

function MyMobilePlans({ client, token, classes, onPlans }: { client: AccountClient; token: string | null; classes: Classes; onPlans: () => void }) {
  const [subs, setSubs] = useState<Subscription[] | null>(null);
  const [error, setError] = useState(false);
  const load = useCallback(() => {
    if (!client.live) { setSubs([]); return; }
    client.call<Subscription[]>("/account/subscriptions", { token }).then((x) => { setSubs(x); setError(false); }).catch(() => setError(true));
  }, [client, token]);
  useEffect(() => load(), [load]);
  if (error) return <p className="kk-acc-error">Your plan couldn’t be loaded. <button type="button" className="kk-acc-link" onClick={load}>Try again</button></p>;
  if (!subs) return <p className="kk-acc-muted">Loading your plan…</p>;
  return (
    <div className="kk-acc-list">
      {subs.length === 0 && (
        <div className="kk-acc-card kk-acc-empty"><p className="kk-acc-muted">No mobile plan yet. Pick one and get a number that’s yours.</p><button type="button" className={classes.button} onClick={onPlans}>See mobile plans</button></div>
      )}
      {subs.map((s) => <PlanCard key={s.id} s={s} client={client} token={token} classes={classes} onChange={(x) => setSubs((all) => (all ?? []).map((y) => (y.id === x.id ? x : y)))} />)}
      {subs.length > 0 && <p><button type="button" className="kk-acc-link" onClick={onPlans}>Add another plan</button></p>}
    </div>
  );
}

function PlanCard({ s, client, token, classes, onChange }: {
  s: Subscription; client: AccountClient; token: string | null; classes: Classes; onChange: (s: Subscription) => void;
}) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [codes, setCodes] = useState<Record<string, string> | null>(null);
  const [panel, setPanel] = useState<"" | "port" | "cancel" | "bills">("");
  const [label, tone] = STATE[s.status] ?? [s.status, "off"];
  const ended = ["ended", "ported_out"].includes(s.status);
  const port = s.ports.find((p) => ["requested", "submitted", "scheduled"].includes(p.status));
  const lastPort = port ?? s.ports[0];
  const path = `/account/subscriptions/${s.id}`;
  const run = async (key: string, f: () => Promise<void>, fallback = "That didn’t work. Please try again.") => {
    setBusy(key);
    setError("");
    try {
      await f();
    } catch (e) {
      setError(sayError(client, e, fallback));
    } finally {
      setBusy("");
    }
  };
  const post = <T,>(sub: string, body: unknown = {}) => client.call<T>(`${path}${sub}`, { method: "POST", token, body });
  const pay = () => run("pay", async () => goPay((await post<{ checkout_url: string }>("/pay", { return_url: hereUrl() })).checkout_url), "The payment page couldn’t be opened. Please try again.");
  const card = () => run("card", async () => goPay((await post<{ checkout_url: string }>("/card", { return_url: hereUrl() })).checkout_url), "The page couldn’t be opened. Please try again.");
  const change = (body: { auto_debit?: boolean; cancel?: boolean }) => run("change", async () => { onChange(await post<Subscription>("", body)); setPanel(""); });
  const share = s.period_start && s.period_end ? Math.min(100, Math.max(0, ((Date.now() - +new Date(s.period_start)) / (+new Date(s.period_end) - +new Date(s.period_start))) * 100)) : null;
  return (
    <article className={`kk-acc-card kk-mob-mine is-${tone}`}>
      {s.remind && (
        <div className={`kk-mob-note${s.status === "active" ? "" : " is-late"}`} role="status">
          <div>
            <strong>{s.status === "active" ? (s.days_left <= 1 ? "Your plan ends today or tomorrow" : `Your plan ends in ${s.days_left} days`) : s.status === "past_due" ? "Your payment is overdue" : "Your number is paused"}</strong>
            <p>{s.status === "active" ? `Renew before ${day(s.period_end)} to keep your number working.`
              : s.status === "past_due" ? `Pay by ${day(s.stops_on)} to keep your number working.` : "Pay to switch it back on. Your number is kept for you."}{s.failure ? ` Last try: ${s.failure}` : ""}</p>
          </div>
          <button type="button" className={classes.button} disabled={!!busy} onClick={pay}>{busy === "pay" ? "Opening…" : `Pay ${cash(s.due, s.currency)}`}</button>
        </div>
      )}
      {s.debit_on && <div className="kk-mob-note is-info" role="status"><div><strong>{cash(s.due, s.currency)} will be taken on {day(s.debit_on)}</strong><p>From your {cardName(s.card?.brand)} ending {s.card?.last4}.</p></div></div>}
      <div className="kk-acc-esim-top">
        <div>
          <p className="kk-mob-bignum">{s.msisdn ?? "Your number is coming"}</p>
          <p className="kk-acc-muted">{s.plan_name}{s.mode === "test" ? " · test" : ""}</p>
        </div>
        <span className={`kk-acc-badge is-${tone}`}>{label}</span>
      </div>
      {s.status === "shipping" && <p className="kk-acc-muted kk-acc-small">Your SIM card is on its way.{s.tracking ? ` Tracking: ${s.tracking}.` : ""} Your plan starts when it’s switched on.</p>}
      {share != null && s.status === "active" && <div className="kk-acc-meter" aria-label={`${s.days_left} days left`}><div style={{ width: `${share}%` }} /></div>}
      <dl className="kk-acc-facts">
        <div><dt>Every month</dt><dd>{s.allowance}</dd></div>
        <div><dt>Price</dt><dd>{cash(s.price, s.currency)} for {termText(s.term)}</dd></div>
        {s.period_end && !ended && <div><dt>{s.cancel_at_end ? "Ends" : s.status === "active" ? "Renews" : "Paid until"}</dt><dd>{day(s.period_end)}{s.status === "active" ? ` (${s.days_left} days)` : ""}</dd></div>}
        {ended && <div><dt>Ended</dt><dd>{day(s.ended_at)}</dd></div>}
        {s.roaming_waiting > 0 && <div><dt>Roaming so far</dt><dd>{cash(s.roaming_waiting, s.currency)}, on your next bill</dd></div>}
        {s.iccid && <div><dt>{s.form === "esim" ? "eSIM" : "SIM card"}</dt><dd className="kk-acc-mono">{s.iccid}</dd></div>}
      </dl>
      {s.used && s.period_start && !ended && <Usage u={s.used} f={s.plan} />}
      {!!s.roaming_lines?.length && <Roamed rows={s.roaming_lines} currency={s.currency} />}

      {!ended && (
        <label className="kk-mob-switch">
          <input type="checkbox" checked={s.auto_debit} disabled={!!busy} onChange={(e) => {
            if (e.target.checked && !s.card) void card();
            else void change({ auto_debit: e.target.checked });
          }} />
          <span><strong>Pay automatically</strong>
            <small>{s.auto_debit && s.card ? `From your ${cardName(s.card.brand)} ending ${s.card.last4}. We email you before and after each payment.`
              : s.card ? `${cash(s.price, s.currency)} plus any roaming, ${everyText(s.term)}, from your card ending ${s.card.last4}. We email you before and after.`
              : `Save a card and we take ${cash(s.price, s.currency)} plus any roaming ${everyText(s.term)}. We email you before and after.`}</small></span>
        </label>
      )}

      {lastPort && (port || lastPort.status === "rejected") && (
        <div className="kk-mob-note is-info">
          <div>
            <strong>{lastPort.kind === "in" ? `Bringing ${lastPort.msisdn}` : `Moving ${lastPort.msisdn} away`}: {PORT[lastPort.status] ?? lastPort.status}</strong>
            <p>{[lastPort.scheduled_on && `On ${day(lastPort.scheduled_on)}.`, lastPort.note, lastPort.kind === "out" && port && !lastPort.code && "Your transfer code shows here when it’s ready."].filter(Boolean).join(" ")}</p>
            {lastPort.code && <p>Give this code to your new operator: <b className="kk-acc-mono kk-mob-code">{lastPort.code}</b></p>}
          </div>
          {lastPort.can_cancel && <button type="button" className={classes.ghost} disabled={!!busy} onClick={() => run("stop", async () => onChange(await post<Subscription>(`/ports/${lastPort.id}/cancel`)))}>Stop</button>}
        </div>
      )}

      {error && <p className="kk-acc-error" role="alert">{error}</p>}
      <div className="kk-acc-row-actions">
        {!s.remind && s.can_pay && <button type="button" className={classes.ghost} disabled={!!busy} onClick={pay}>{busy === "pay" ? "Opening…" : ended ? `Pay ${cash(s.due, s.currency)}` : "Renew now"}</button>}
        {s.can_save_card && s.card && !ended && <button type="button" className={classes.ghost} disabled={!!busy} onClick={card}>Change card</button>}
        {s.has_codes && !ended && <button type="button" className={classes.ghost} disabled={!!busy} onClick={() => (codes ? setCodes(null) : void run("codes", async () => setCodes(await post<Record<string, string>>("/codes"))))}>{codes ? "Hide PIN and PUK" : "PIN and PUK"}</button>}
        {!ended && !port && <button type="button" className={classes.ghost} onClick={() => setPanel(panel === "port" ? "" : "port")}>Move my number</button>}
        {["active", "past_due", "suspended"].includes(s.status) && (s.cancel_at_end
          ? <button type="button" className={classes.ghost} disabled={!!busy} onClick={() => change({ cancel: false })}>Keep my plan</button>
          : <button type="button" className={classes.ghost} onClick={() => setPanel(panel === "cancel" ? "" : "cancel")}>Cancel plan</button>)}
        {s.bills.length > 0 && <button type="button" className={classes.ghost} onClick={() => setPanel(panel === "bills" ? "" : "bills")}>Payments</button>}
      </div>

      {codes && (
        <dl className="kk-mob-codes">
          {([["pin1", "PIN"], ["puk1", "PUK"], ["pin2", "PIN 2"], ["puk2", "PUK 2"], ["activation_code", "eSIM activation code"]] as const).filter(([k]) => codes[k]).map(([k, l]) => <div key={k}><dt>{l}</dt><dd>{codes[k]}</dd></div>)}
        </dl>
      )}
      {panel === "cancel" && (
        <div className="kk-mob-panel">
          <p>{s.period_end && +new Date(s.period_end) > Date.now() ? <>Your plan keeps working until <b>{day(s.period_end)}</b>, then your number stops. Nothing more is taken.</> : "Your number stops and nothing more is taken."} To keep the number with another operator, move it first.</p>
          <div className="kk-acc-row-actions"><button type="button" className={classes.button} disabled={!!busy} onClick={() => change({ cancel: true })}>Cancel my plan</button><button type="button" className={classes.ghost} onClick={() => setPanel("")}>Keep it</button></div>
        </div>
      )}
      {panel === "port" && <MovePanel s={s} classes={classes} busy={!!busy} onSend={(body) => run("port", async () => { onChange(await post<Subscription>("/ports", body)); setPanel(""); })} />}
      {panel === "bills" && (
        <ul className="kk-wal-history kk-mob-panel">
          {s.bills.map((b) => (
            <li key={b.number}><div><strong>{b.kind === "first" ? "First payment" : b.kind === "final" ? "Final roaming" : "Renewal"}</strong><div className="kk-acc-muted kk-acc-small">{day(b.paid_at)} · {b.number}{b.roaming > 0 ? ` · with ${cash(b.roaming, b.currency)} roaming` : ""}</div></div>
              <div className="kk-acc-right"><strong>{cash(b.amount, b.currency)}</strong>{b.status === "refunded" && <span className="kk-acc-muted kk-acc-small">Refunded</span>}</div></li>
          ))}
        </ul>
      )}
    </article>
  );
}

const round = (n: number) => +n.toFixed(1);
const usedData = (mb: number) => gb(mb >= 1024 ? mb : round(mb));

function Usage({ u, f }: { u: Used; f: Facts }) {
  const rows = [
    { name: "Data", used: usedData(u.data_mb), all: f.data_unlimited ? null : gb(f.data_mb ?? 0), part: f.data_mb ? u.data_mb / f.data_mb : 0, has: f.data_unlimited || !!f.data_mb || u.data_mb > 0 },
    { name: "Calls", used: `${round(u.minutes)} min`, all: f.voice_unlimited ? null : `${f.voice_minutes ?? 0} min`, part: f.voice_minutes ? u.minutes / f.voice_minutes : 0, has: f.voice_unlimited || !!f.voice_minutes || u.minutes > 0 },
    { name: "Texts", used: `${u.sms}`, all: f.sms_unlimited ? null : `${f.sms_count ?? 0}`, part: f.sms_count ? u.sms / f.sms_count : 0, has: f.sms_unlimited || !!f.sms_count || u.sms > 0 },
  ].filter((r) => r.has);
  return (
    <section className="kk-mob-used" aria-label="Used this month">
      <h4>Used this month{u.until ? <small>Starts again on {day(u.until)}</small> : null}</h4>
      <div>
        {rows.map((r) => (
          <div key={r.name}>
            <span>{r.name}</span>
            <strong>{r.used}</strong>
            <small>{r.all ? `of ${r.all}` : "Unlimited"}</small>
            {r.all && <div className="kk-acc-meter" aria-hidden="true"><div style={{ width: `${Math.min(100, r.part * 100)}%` }} /></div>}
          </div>
        ))}
      </div>
      <p className="kk-acc-muted kk-acc-small">{u.last_at ? `Last used ${day(u.last_at)}. The newest use can take a few hours to show.` : "Nothing used yet. New use can take a few hours to show."}</p>
    </section>
  );
}

const ABROAD: Record<Abroad["kind"], (n: number) => string> = {
  data_mb: (n) => `${usedData(n)} data`,
  call_out: (n) => `${round(n)} min calls made`,
  call_in: (n) => `${round(n)} min calls received`,
  sms: (n) => `${n} SMS`,
};

function Roamed({ rows, currency }: { rows: Abroad[]; currency: string }) {
  return (
    <section className="kk-mob-used" aria-label="Used abroad">
      <h4>Used abroad<small>On your next bill</small></h4>
      <ul>
        {rows.map((r) => <li key={`${r.country}-${r.kind}-${r.amount}`}><span>{countryName(r.country)} · {ABROAD[r.kind](r.quantity)}</span><strong>{cash(r.amount, currency)}</strong></li>)}
      </ul>
    </section>
  );
}

/** Bring a number to this plan, or take this one to another operator. */
function MovePanel({ s, classes, busy, onSend }: { s: Subscription; classes: Classes; busy: boolean; onSend: (body: Record<string, unknown>) => void }) {
  const [kind, setKind] = useState<"in" | "out">("in");
  const [p, setP] = useState(NO_PORT);
  const send = (e: FormEvent) => {
    e.preventDefault();
    onSend(kind === "in" ? { kind, msisdn: p.msisdn, operator: p.operator, account_number: p.account_number || null, code: p.code || null, wanted_on: p.wanted_on || null }
      : { kind, operator: p.operator || null, wanted_on: p.wanted_on || null });
  };
  return (
    <form className="kk-mob-panel" onSubmit={send}>
      <div className="kk-mob-seg" role="group" aria-label="Move my number">
        <button type="button" aria-pressed={kind === "in"} onClick={() => setKind("in")}>Bring my old number here</button>
        <button type="button" aria-pressed={kind === "out"} disabled={!s.msisdn} onClick={() => setKind("out")}>Take my number away</button>
      </div>
      {kind === "in" ? <PortIn p={p} set={setP} /> : (
        <>
          <p>We give you a code for your new operator. Your plan here ends when <b>{s.msisdn}</b> has moved, and money already paid isn’t returned.</p>
          <div className="kk-row">
            <label className="field"><span>New operator (optional)</span><input maxLength={80} value={p.operator} onChange={(e) => setP({ ...p, operator: e.target.value })} /></label>
            <label className="field"><span>Move it on (optional)</span><input type="date" min={today()} value={p.wanted_on} onChange={(e) => setP({ ...p, wanted_on: e.target.value })} /></label>
          </div>
        </>
      )}
      <button type="submit" className={classes.button} disabled={busy}>{busy ? "Sending…" : kind === "in" ? "Bring my number" : "Ask for my code"}</button>
    </form>
  );
}
