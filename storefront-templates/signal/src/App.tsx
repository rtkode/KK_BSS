import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { accountClient, logoUrl, offersClient, offersLook, on, rows, store, text } from "@kit/store";
import { CheckoutOffers, OffersLookPreview, OffersStrip, useCheckoutOffers } from "@kit/offers";
import "@kit/offers.css";
import { CustomerArea, WalletChip, signedInEmail, useSignedIn } from "@kit/account";
import "@kit/account.css";
import { PayChoice, TokenTag, cardDue, fmtTokens, paidWithText, usePayChoice } from "@kit/tokens";
import { CustomerFields, asksMore, deliveryText, missing, useAnswers, useVisitor } from "@kit/customer";
import { EsimChoice, OrderEsimCard, esimMissing, useEsimChoice } from "@kit/esim";
import "@kit/esim.css";
import { MobileArrival, MobilePlansPage, MobilePlansSection, mobileTab, sellsTravel } from "@kit/mvno";
import "@kit/mvno.css";
import {
  checkoutOpen, countryPlans, customerForm, getVisitor, extras, featured, flagUrl, hashQuery, money, planTokens, search, startCheckout, testMode, tokenInfo,
  loadOwnEsims, useDestinations, useOrder, useRoute, type Destination, type Plan,
} from "@kit/shop";

export default function App() {
  const route = useRoute();
  const [page, a, b] = route;
  // The admin shows this beside the "How offers look" setting.
  if (page === "offers-look") {
    return <OffersLookPreview money={money} currency={store.currency} classes={{ ghost: "btn ghost" }} initial={offersLook()} />;
  }
  return (
    <>
      {on("show_top_bar") && <TopBar />}
      <Header />
      {store.mvno && (page === "mobile" || (!page && !store.mvno.travel)) ? <Mobile />
        : page === "destinations" ? <Destinations />
        : page === "d" && a ? <Country code={a} />
        : page === "checkout" && a && b ? <Checkout code={a} planId={b} />
        : page === "account" && store.accounts ? <Account />
        : page === "order" && a && b ? <OrderPage id={a} orderKey={b} cancelled={route[3] === "cancelled"} />
        : <Home />}
      <Footer />
      <MobileArrival client={accountClient} classes={mobileClasses} onAccount={openMobile} />
    </>
  );
}

const scrollTo = (id: string) => setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth" }), 60);

/* ------------------------------------------------------------------ shell */

function TopBar() {
  const phone = text("support_phone", "");
  return (
    <div className="topbar">
      <div className="wrap topbar-in">
        <span>{text("top_bar_text", "New here? Get 10% off your first eSIM with code WELCOME10")}</span>
        <span className="topbar-right">
          {phone && <a href={`tel:${phone.replace(/\s/g, "")}`}>Support {phone}</a>}
          <a href="#/" onClick={() => scrollTo("help")}>Help centre</a>
        </span>
      </div>
    </div>
  );
}

function Logo({ light }: { light?: boolean }) {
  const url = logoUrl();
  const [broken, setBroken] = useState(false);
  return (
    <a href="#/" className={light ? "logo light" : "logo"} aria-label={`${store.name} home`}>
      {url && !broken ? <img src={url} alt={store.name} onError={() => setBroken(true)} /> : <><span className="logo-mark" aria-hidden="true" />{store.name}</>}
    </a>
  );
}

function Header() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const close = () => setOpen(false);
    window.addEventListener("hashchange", close);
    return () => window.removeEventListener("hashchange", close);
  }, []);
  return (
    <header className="header">
      <div className="wrap header-in">
        <Logo />
        <nav className={open ? "menu open" : "menu"}>
          {sellsTravel(store.mvno) && <a href="#/destinations">Destinations</a>}
          {store.mvno && <a href="#/mobile">{store.mvno.title || "Mobile plans"}</a>}
          {sellsTravel(store.mvno) && <a href="#/" onClick={() => scrollTo("deals")}>Deals</a>}
          {sellsTravel(store.mvno) && <a href="#/" onClick={() => scrollTo("why")}>Why {store.name}</a>}
          {on("show_faq") && sellsTravel(store.mvno) && <a href="#/" onClick={() => scrollTo("help")}>Help</a>}
          {store.accounts && <AccountLink />}
        </nav>
        <a className="btn" href={sellsTravel(store.mvno) ? "#/destinations" : "#/mobile"}>{text("header_button", "Shop plans")}</a>
        <button className="burger" aria-label="Menu" onClick={() => setOpen(!open)}><i /><i /><i /></button>
      </div>
    </header>
  );
}

function Footer() {
  const links = rows<{ label: string; url: string }>("footer_links", [
    { label: "Terms of service", url: "https://example.com/terms" },
    { label: "Privacy policy", url: "https://example.com/privacy" },
    { label: "Refunds", url: "https://example.com/refunds" },
  ]);
  const email = text("contact_email", "") || store.support_email || "";
  const phone = text("support_phone", "");
  return (
    <footer className="footer">
      <div className="wrap footer-grid">
        <div>
          <Logo light />
          <p className="footer-about">{text("footer_about", "Travel eSIMs with fair prices and real people on support, in more than a hundred countries.")}</p>
        </div>
        <div>
          <h4>Shop</h4>
          {sellsTravel(store.mvno) && <a href="#/destinations">All destinations</a>}
          {store.mvno && <a href="#/mobile">{store.mvno.title || "Mobile plans"}</a>}
          {sellsTravel(store.mvno) && <a href="#/" onClick={() => scrollTo("deals")}>Deals</a>}
        </div>
        <div>
          <h4>Help</h4>
          {on("show_faq") && sellsTravel(store.mvno) && <a href="#/" onClick={() => scrollTo("help")}>Questions</a>}
          {email && <a href={`mailto:${email}`}>{email}</a>}
          {phone && <a href={`tel:${phone.replace(/\s/g, "")}`}>{phone}</a>}
        </div>
        <div>
          <h4>Legal</h4>
          {links.map((l) => <a key={l.label} href={l.url} target="_blank" rel="noreferrer">{l.label}</a>)}
        </div>
      </div>
      <div className="wrap footer-base">© {new Date().getFullYear()} {text("legal_name", "") || store.name}</div>
    </footer>
  );
}

/* ------------------------------------------------------------------ mobile plans (MVNO) */

const mobileClasses = { button: "btn", ghost: "btn ghost" };
const openMobile = () => { window.location.hash = "#/account/mobile"; };

function Mobile() {
  return (
    <main>
      <MobilePlansPage client={accountClient} classes={mobileClasses} brand={{ name: store.name, support_email: store.support_email }} onAccount={openMobile} />
    </main>
  );
}

/* ------------------------------------------------------------------ home */

function Home() {
  const all = useDestinations();
  const deals = useMemo(() => (all ? featured(all, text("featured_destinations", ""), 4) : []), [all]);
  const perks = rows<{ title: string; text: string }>("perks", [
    { title: "Fast local networks", text: "4G and 5G on the best network wherever you land." },
    { title: "Live in minutes", text: "Scan a QR code and you're online. No store visit." },
    { title: "Help, day and night", text: "Real people on chat and email, every day of the year." },
    { title: "No contract", text: "Pay once per trip. Nothing renews behind your back." },
  ]);
  return (
    <main>
      <section className="hero">
        <div className="wrap hero-in">
          <div className="hero-copy">
            {text("hero_badge", "") && <span className="tag">{text("hero_badge", "Travel eSIM")}</span>}
            <h1>{text("hero_title", "Unlimited places. One smart eSIM.")}</h1>
            <p>{text("hero_lead", "Land, switch on and stay connected in over 100 countries. No roaming bills, no SIM swaps.")}</p>
            <ul className="hero-ticks">
              {[text("tick_1", "Instant QR delivery"), text("tick_2", "Keep your WhatsApp number"), text("tick_3", "Top up any time")].filter(Boolean).map((t) => <li key={t}>{t}</li>)}
            </ul>
          </div>
          <Finder />
        </div>
      </section>

      {deals.length > 0 && (
        <section className="section" id="deals">
          <div className="wrap">
            <div className="section-head">
              <h2>{text("deals_title", "Top travel deals")}</h2>
              <a className="link" href="#/destinations">See all destinations →</a>
            </div>
            <div className="deals">
              {deals.map((d, i) => (
                <a key={d.code} className="deal" href={`#/d/${d.code}`}>
                  {i === 0 && <span className="ribbon">{text("best_seller_label", "Best seller")}</span>}
                  <img className="flag deal-flag" src={flagUrl(d.code)} alt="" />
                  <h3>{d.name}</h3>
                  <p className="deal-plans">{d.plans} {d.plans === 1 ? "plan" : "plans"}</p>
                  <p className="deal-from">from</p>
                  <p className="deal-price">{money(d.from_price, d.currency)}</p>
                  <span className="btn small">Shop now</span>
                </a>
              ))}
            </div>
          </div>
        </section>
      )}

      <MobilePlansSection info={store.mvno} client={accountClient} href="#/mobile" className="btn" />

      {on("show_promo") && (
        <section className="wrap">
          <div className="promo-band">
            <div>
              <h2>{text("promo_title", "First trip with us?")}</h2>
              <p>{text("promo_text", "Take 10% off any plan. Enter the code at checkout.")}</p>
            </div>
            {text("promo_code", "WELCOME10") && <div className="code">{text("promo_code", "WELCOME10")}</div>}
          </div>
        </section>
      )}

      {perks.length > 0 && (
        <section className="section" id="why">
          <div className="wrap">
            <h2 className="center">{text("perks_title", "Why travellers switch to us")}</h2>
            <div className="perks">
              {perks.map((p, i) => (
                <div key={i} className="perk">
                  <span className="perk-ico" aria-hidden="true">{["⚡", "✓", "☎", "∞", "★", "◎"][i % 6]}</span>
                  <h3>{p.title}</h3>
                  <p>{p.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      <Coverage all={all} />
      {on("show_faq") && <Faq />}
    </main>
  );
}

function Finder() {
  const all = useDestinations();
  const [q, setQ] = useState("");
  const hits = useMemo(() => (all && q.trim() ? search(all, q).slice(0, 5) : []), [all, q]);
  const go = (d?: Destination) => { if (d) window.location.hash = `#/d/${d.code}`; };
  const quick = all ? featured(all, text("featured_destinations", ""), 5) : [];
  return (
    <form className="finder" onSubmit={(e) => { e.preventDefault(); go(hits[0]); }}>
      <h2>{text("finder_title", "Find your plan")}</h2>
      <label className="finder-field">
        <span>Where are you travelling?</span>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search 100+ countries" aria-label="Destination" />
      </label>
      {hits.length > 0 && (
        <ul className="finder-hits">
          {hits.map((d) => (
            <li key={d.code}><button type="button" onClick={() => go(d)}><img className="flag" src={flagUrl(d.code)} alt="" />{d.name}<b>{money(d.from_price, d.currency)}</b></button></li>
          ))}
        </ul>
      )}
      <button className="btn block" disabled={!hits.length}>Show plans</button>
      {quick.length > 0 && (
        <div className="quick">
          <span>Popular:</span>
          {quick.map((d) => <a key={d.code} href={`#/d/${d.code}`}>{d.name}</a>)}
        </div>
      )}
    </form>
  );
}

function Coverage({ all }: { all: Destination[] | null }) {
  const groups = useMemo(() => {
    const m = new Map<string, Destination[]>();
    for (const d of all ?? []) m.set(d.continent || "Other", [...(m.get(d.continent || "Other") ?? []), d]);
    return [...m.entries()].sort(([x, a], [y, b]) => b.length - a.length || x.localeCompare(y));
  }, [all]);
  const [tab, setTab] = useState<string | null>(null);
  const current = groups.find(([g]) => g === tab) ?? groups[0];
  if (!current) return null;
  return (
    <section className="section tint">
      <div className="wrap">
        <h2 className="center">{text("coverage_title", "Coverage on every continent")}</h2>
        <div className="chips" role="tablist">
          {groups.map(([g, l]) => (
            <button key={g} role="tab" aria-selected={g === current[0]} className={g === current[0] ? "chip on" : "chip"} onClick={() => setTab(g)}>{g} <small>{l.length}</small></button>
          ))}
        </div>
        <div className="countries">
          {current[1].slice(0, 16).map((d) => (
            <a key={d.code} className="country" href={`#/d/${d.code}`}><img className="flag" src={flagUrl(d.code)} alt="" /><span>{d.name}</span><b>{money(d.from_price, d.currency)}</b></a>
          ))}
        </div>
        {current[1].length > 16 && <p className="center"><a className="link" href="#/destinations">All {current[1].length} in {current[0]} →</a></p>}
      </div>
    </section>
  );
}

function Faq() {
  const faqs = rows<{ q: string; a: string }>("faqs", [
    { q: "Which phones work with eSIM?", a: "Most recent iPhone, Samsung Galaxy and Google Pixel models do. The phone must be unlocked." },
    { q: "When does my plan start?", a: "When your phone first connects to a network at your destination, not when you buy it." },
    { q: "Can I use WhatsApp with my own number?", a: "Yes. WhatsApp and similar apps keep your number; the eSIM only carries the data." },
    { q: "Can I top up?", a: "Yes. Buy another plan for the same destination and it is added to your phone." },
    { q: "Do I get a phone number?", a: "Data plans have no number. Plans with minutes and SMS include one." },
    { q: "What if it doesn't work?", a: "Contact us and we'll fix it or refund you." },
  ]);
  return (
    <section className="section" id="help">
      <div className="wrap">
        <h2 className="center">{text("faq_title", "Questions, answered")}</h2>
        <div className="faq">
          {faqs.map((f, i) => (
            <details key={i}>
              <summary>{f.q}</summary>
              <p>{f.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ destinations */

function Destinations() {
  const all = useDestinations();
  const [q, setQ] = useState(hashQuery("q"));
  const shown = useMemo(() => (all ? search(all, q) : []), [all, q]);
  return (
    <main>
      <section className="band">
        <div className="wrap">
          <h1>{text("destinations_title", "Pick your destination")}</h1>
          <input className="band-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search countries" aria-label="Search countries" autoFocus />
        </div>
      </section>
      <section className="section">
        <div className="wrap">
          {all === null ? <p className="muted">Loading…</p> : shown.length === 0 ? <p className="muted">Nothing matches “{q}”.</p> : (
            <div className="countries">
              {shown.map((d) => (
                <a key={d.code} className="country" href={`#/d/${d.code}`}><img className="flag" src={flagUrl(d.code)} alt="" /><span>{d.name}</span><b>{money(d.from_price, d.currency)}</b></a>
              ))}
            </div>
          )}
        </div>
      </section>
    </main>
  );
}

/* ------------------------------------------------------------------ a country */

function Country({ code }: { code: string }) {
  const all = useDestinations();
  const d = all?.find((x) => x.code.toLowerCase() === code.toLowerCase());
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [error, setError] = useState(false);
  const [tab, setTab] = useState<"own" | "wide">("own");
  useEffect(() => {
    let current = true;
    setPlans(null); setError(false); setTab("own");
    countryPlans(code).then((p) => current && setPlans(p)).catch(() => current && setError(true));
    return () => { current = false; };
  }, [code]);
  const own = plans?.filter((p) => p.kind === "single") ?? [];
  const wide = plans?.filter((p) => p.kind !== "single") ?? [];
  const list = tab === "own" && own.length ? own : wide.length ? wide : own;
  const showTabs = own.length > 0 && wide.length > 0;
  const best = useMemo(() => {
    const per = list.filter((p) => p.data_unit === "GB" && p.data_amount > 0);
    return per.length ? per.reduce((a, b) => (b.price / b.data_amount < a.price / a.data_amount ? b : a)).id : null;
  }, [list]);
  if (all && !d) return <Missing />;
  return (
    <main>
      <section className="band">
        <div className="wrap">
          <a className="crumb" href="#/destinations">← All destinations</a>
          <div className="band-title">
            <img className="flag big" src={flagUrl(code)} alt="" />
            <div>
              <h1>{d?.name ?? " "} eSIM</h1>
              <p>{text("plans_lead", "Prepaid data plans. Instant delivery. No contract.")}</p>
            </div>
          </div>
        </div>
      </section>
      <section className="section">
        <div className="wrap">
          <OffersStrip client={offersClient} money={money} currency={store.currency} {...offersLook()} />
          {showTabs && (
            <div className="chips left">
              <button className={tab === "own" ? "chip on" : "chip"} onClick={() => setTab("own")}>{d?.name} only <small>{own.length}</small></button>
              <button className={tab === "wide" ? "chip on" : "chip"} onClick={() => setTab("wide")}>Regional &amp; global <small>{wide.length}</small></button>
            </div>
          )}
          {error && <p className="muted">Plans couldn't be loaded. Please try again.</p>}
          {plans && plans.length === 0 && <p className="muted">No plans on sale for {d?.name} right now.</p>}
          <div className="offers">
            {plans === null && !error && [0, 1, 2, 3].map((i) => <div key={i} className="offer skeleton" />)}
            {list.map((p) => (
              <article key={p.id} className={p.id === best ? "offer hot" : "offer"}>
                {p.id === best && <span className="ribbon">{text("best_value_label", "Best value")}</span>}
                <p className="offer-days">{p.validity_days} days</p>
                <p className="offer-data">{p.data}</p>
                <ul className="offer-list">
                  <li>{extras(p)}</li>
                  <li>{p.kind === "single" ? `Works in ${d?.name ?? "this country"}` : `${p.countries} countries · ${p.catalogue_name}`}</li>
                  <li>4G / 5G where available</li>
                  <li>Hotspot allowed</li>
                </ul>
                <div className="offer-foot">
                  <span className="offer-price">{money(p.price, p.currency)}<TokenTag info={tokenInfo()} tokens={planTokens(p)} className="offer-tok" /></span>
                  <a className="btn" href={`#/checkout/${code}/${p.id}`}>Buy now</a>
                </div>
              </article>
            ))}
          </div>
          <p className="fine">{text("plans_note", "Prices include all taxes. Your plan starts when you first connect at your destination.")}</p>
        </div>
      </section>
    </main>
  );
}

function Missing() {
  return (
    <main className="section">
      <div className="wrap center">
        <h1>We don't cover that one yet</h1>
        <p className="muted">See the full list of destinations.</p>
        <a className="btn" href="#/destinations">All destinations</a>
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ checkout */

function Checkout({ code, planId }: { code: string; planId: string }) {
  const all = useDestinations();
  const d = all?.find((x) => x.code.toLowerCase() === code.toLowerCase());
  const [plan, setPlan] = useState<Plan | null | undefined>(undefined);
  const [email, setEmail] = useState(() => (store.accounts && signedInEmail(store.slug)) || "");
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState("");
  const form = customerForm();
  const [answers, setAnswers] = useAnswers(form);
  const visitor = useVisitor(getVisitor);
  useEffect(() => {
    countryPlans(code).then((p) => setPlan(p.find((x) => x.id === planId) ?? null)).catch(() => setPlan(null));
  }, [code, planId]);
  const offers = useCheckoutOffers(offersClient, plan ?? null);
  const payChoice = usePayChoice(accountClient, tokenInfo(), plan ? offers.total : null);
  const esimPick = useEsimChoice(loadOwnEsims, plan?.id ?? null, email);
  if (plan === null) return <Missing />;
  if (!plan) return <main className="section"><div className="wrap"><p className="muted">Loading…</p></div></main>;
  const q = offers.applied;
  const total = offers.total;
  const blocked = !!visitor && !visitor.allowed;
  const open = checkoutOpen() && !blocked;
  const gaps = [...missing(form, plan.service, answers), ...esimMissing(esimPick)];
  const pay = async () => {
    setError("");
    if (gaps.length) return setError(`Still needed: ${gaps.join(", ")}.`);
    setPaying(true);
    try {
      await startCheckout({ planId: plan.id, email, code: null, offer: offers.choice, country: code,
        service: plan.service, answers, payWith: payChoice.method, token: payChoice.token, esim: esimPick.body });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setPaying(false);
    }
  };
  return (
    <main className="section">
      <div className="wrap">
        <a className="crumb dark" href={`#/d/${code}`}>← Back to {d?.name ?? "plans"}</a>
        <ol className="stepper"><li className="done">Plan</li><li className="on">Your details</li><li>Payment</li></ol>
        <div className="checkout">
          <div className="card">
            <h2>Your details</h2>
            <label className="field"><span>Email address</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="We send your eSIM QR code here" autoComplete="email" />
            </label>
            <EsimChoice pick={esimPick} />
            {asksMore(form, plan.service) && <CustomerFields form={form} service={plan.service} answers={answers} onChange={setAnswers} />}
            <h2 className="offers-title">Offers</h2>
            <CheckoutOffers state={offers} money={money} currency={plan.currency} classes={{ ghost: "btn ghost" }} {...offersLook()} />
            {blocked && <p className="notice" role="alert">{visitor?.message}</p>}
            {!open && !blocked && <p className="notice">{text("checkout_notice", "Online payment is coming soon. You can check your plan, price and promo code now.")}</p>}
            {open && testMode() && payChoice.method !== "tokens" && <p className="notice">Test mode: pay with card 4242 4242 4242 4242, any future date and any CVC. No real money is charged.</p>}
          </div>
          <aside className="card summary">
            <h2>Order summary</h2>
            <Line k={<><img className="flag" src={flagUrl(code)} alt="" /> {d?.name ?? code}</>} v={plan.data} />
            <Line k="Validity" v={`${plan.validity_days} days`} />
            <Line k="Includes" v={plan.kind === "single" ? extras(plan) : `${plan.countries} countries`} />
            <Line k="Price" v={money(q?.price ?? plan.price, plan.currency)} />
            {q && q.discount > 0 && <Line k={q.promotion ? `Discount (${q.promotion.badge || q.promotion.name})` : "Discount"} v={`− ${money(q.discount, q.currency)}`} />}
            <div className="total"><span>Total</span><b>{money(total, plan.currency)}</b></div>
            <TokenTag info={tokenInfo()} price={total} prefix="or " className="total-tok" />
            {open && <PayChoice state={payChoice} money={money} />}
            <button className="btn block" disabled={!open || paying || !/^\S+@\S+\.\S+$/.test(email)} onClick={pay}>
              {blocked ? "Not available here" : !open ? "Payment coming soon"
                : payChoice.method === "tokens" ? (paying ? "Paying…" : `Pay ${fmtTokens(payChoice.needed, tokenInfo()?.symbol)}`)
                : paying ? "Opening secure payment…" : `Pay ${money(cardDue(payChoice, total), plan.currency)}${payChoice.method === "split" ? " by card" : ""}`}
            </button>
            {error && <p className="warn" role="alert">{error}</p>}
            <p className="fine center">Secure payment page · eSIM by email</p>
          </aside>
        </div>
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ order (back from paying) */

function OrderPage({ id, orderKey, cancelled }: { id: string; orderKey: string; cancelled: boolean }) {
  const order = useOrder(id, orderKey);
  if (order === "missing") return <Missing />;
  if (!order) return <main className="section"><div className="wrap"><p className="muted">Loading your order…</p></div></main>;
  const paid = order.status === "paid";
  const waiting = order.status === "pending" && !cancelled;
  const next = deliveryText(order.fulfilment, order.email, order.esim);
  const tone = paid ? (next.tone === "ok" ? "is-paid" : next.tone === "wait" ? "is-wait" : "is-off") : waiting ? "is-wait" : "is-off";
  return (
    <main className="section">
      <div className="wrap">
        <ol className="stepper"><li className="done">Plan</li><li className="done">Your details</li><li className={paid ? "done" : "on"}>Payment</li></ol>
        <div className="checkout">
          <div className={`card order-card ${tone}`}>
            <span className="order-mark" aria-hidden="true">{paid ? (next.tone === "off" ? "!" : "✓") : waiting ? "…" : "!"}</span>
            <h2>{paid ? (order.fulfilment === "delivered" ? text("order_paid_title", "Payment received — you're connected!") : next.title)
              : waiting ? "Confirming your payment…"
              : order.status === "refunded" ? "This order was refunded"
              : "Payment not completed"}</h2>
            <p className="lede">
              {paid ? (order.fulfilment === "delivered" && !order.esim?.added ? <>Your eSIM QR code is on its way to <b>{order.email}</b>. Install it before you travel and switch it on when you land.</> : next.body)
                : waiting ? "This only takes a few seconds."
                : "No money was taken. You can try again any time."}
            </p>
            {paid && <OrderEsimCard esim={order.esim} />}
            {!paid && !waiting && order.status !== "refunded" && (
              order.checkout_url ? <a className="btn" href={order.checkout_url}>Try paying again</a> : <a className="btn" href="#/destinations">Choose a plan</a>
            )}
            {paid && <a className="btn ghost" href="#/">Back to the shop</a>}
          </div>
          <aside className="card summary">
            <h2>Order {order.number}</h2>
            <Line k="Plan" v={order.plan_name} />
            {order.validity_days != null && <Line k="Validity" v={`${order.validity_days} days`} />}
            <Line k="Price" v={money(order.price, order.currency)} />
            {order.discount > 0 && <Line k={`Discount${order.promo_code ? ` (${order.promo_code})` : ""}`} v={`− ${money(order.discount, order.currency)}`} />}
            <div className="total"><span>{paid ? "Paid" : "Total"}</span><b>{money(order.total, order.currency)}</b></div>
            {paid && paidWithText(order, tokenInfo(), money) && <p className="fine center">{paidWithText(order, tokenInfo(), money)}</p>}
            {order.mode === "test" && <p className="fine center">Test payment · no real money charged</p>}
          </aside>
        </div>
      </div>
    </main>
  );
}

function Line({ k, v }: { k: ReactNode; v: ReactNode }) {
  return <div className="line"><span>{k}</span><b>{v}</b></div>;
}

/* ------------------------------------------------------------------ customer area */

function AccountLink() {
  const signedIn = useSignedIn(store.slug);
  return <><WalletChip client={accountClient} /><a href="#/account">{signedIn ? "My account" : "Sign in"}</a></>;
}

function Account() {
  return (
    <CustomerArea client={accountClient} classes={{ button: "btn", ghost: "btn ghost" }}
        brand={{ name: store.name, support_email: store.support_email }}
      extra={mobileTab(store.mvno, accountClient, mobileClasses, () => { window.location.hash = "#/mobile"; })} travel={sellsTravel(store.mvno)}
      onBuy={() => { window.location.hash = sellsTravel(store.mvno) ? "#/destinations" : "#/mobile"; }}
      orderHref={(o) => `#/order/${encodeURIComponent(o.id)}/${encodeURIComponent(o.key)}`} />
  );
}
