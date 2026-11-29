import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { accountClient, live, logoUrl, on, rows, store, text } from "@kit/store";
import { CustomerArea, signedInEmail, useSignedIn } from "@kit/account";
import "@kit/account.css";
import { CustomerFields, asksMore, deliveryText, missing, useAnswers, useVisitor } from "@kit/customer";
import {
  checkoutOpen, countryPlans, customerForm, extras, featured, flagUrl, getVisitor, hashQuery, money, quote, search, startCheckout, testMode,
  useDestinations, useOrder, useRoute, type Destination, type Plan, type Quote,
} from "@kit/shop";

export default function App() {
  const route = useRoute();
  const [page, a, b] = route;
  return (
    <>
      <Nav />
      {page === "destinations" ? <Destinations />
        : page === "d" && a ? <Country code={a} />
        : page === "checkout" && a && b ? <Checkout code={a} planId={b} />
        : page === "account" && store.accounts ? <Account />
        : page === "order" && a && b ? <OrderPage id={a} orderKey={b} cancelled={route[3] === "cancelled"} />
        : <Home />}
      <Footer />
    </>
  );
}

/* ------------------------------------------------------------------ shell */

function Logo() {
  const url = logoUrl();
  const [broken, setBroken] = useState(false);
  return (
    <a href="#/" className="logo" aria-label={`${store.name} home`}>
      {url && !broken ? <img src={url} alt={store.name} onError={() => setBroken(true)} /> : <span>{store.name}</span>}
    </a>
  );
}

function Nav() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const close = () => setOpen(false);
    window.addEventListener("hashchange", close);
    return () => window.removeEventListener("hashchange", close);
  }, []);
  return (
    <header className="nav">
      <div className="nav-inner">
        <Logo />
        <nav className={open ? "nav-links open" : "nav-links"}>
          <a href="#/destinations">Destinations</a>
          {on("show_how") && <a href="#/" onClick={() => setTimeout(() => document.getElementById("how")?.scrollIntoView({ behavior: "smooth" }), 50)}>How it works</a>}
          {on("show_faq") && <a href="#/" onClick={() => setTimeout(() => document.getElementById("faq")?.scrollIntoView({ behavior: "smooth" }), 50)}>Help</a>}
          {store.accounts && <AccountLink />}
        </nav>
        <a className="pill small" href="#/destinations">{text("nav_button", "Get an eSIM")}</a>
        <button className="menu" aria-label="Menu" onClick={() => setOpen(!open)}><span /><span /></button>
      </div>
    </header>
  );
}

function Footer() {
  const links = rows<{ label: string; url: string }>("footer_links", [
    { label: "Terms", url: "https://example.com/terms" }, { label: "Privacy", url: "https://example.com/privacy" },
  ]);
  const email = text("contact_email", "") || store.support_email || "";
  return (
    <footer className="footer">
      <div className="wrap">
        <p className="footer-note">{text("footer_note", "eSIM plans work on unlocked, eSIM-ready phones. Data speeds depend on the local network.")}</p>
        <div className="footer-row">
          <span>© {new Date().getFullYear()} {text("legal_name", "") || store.name}. All rights reserved.</span>
          <span className="footer-links">
            {links.map((l) => <a key={l.label} href={l.url} target="_blank" rel="noreferrer">{l.label}</a>)}
            {email && <a href={`mailto:${email}`}>{email}</a>}
          </span>
        </div>
      </div>
    </footer>
  );
}

/* ------------------------------------------------------------------ home */

function Home() {
  const all = useDestinations();
  const picks = useMemo(() => (all ? featured(all, text("featured_destinations", ""), 8) : []), [all]);
  const highlights = rows<{ title: string; text: string }>("highlights", [
    { title: "Online in minutes.", text: "Scan one QR code and you're connected the moment you land. No shop, no queue, no plastic." },
    { title: "Keep your number.", text: "Your eSIM sits beside your usual SIM, so calls and messages still reach you." },
    { title: "Prices that stay put.", text: "One price, paid once. No roaming surprises when you get home." },
  ]);
  const steps = rows<{ title: string; text: string }>("steps", [
    { title: "Choose", text: "Pick where you're going and the data you need." },
    { title: "Install", text: "Scan the QR code we email you. It takes a minute." },
    { title: "Arrive", text: "Switch on data roaming when you land. That's it." },
  ]);
  return (
    <main>
      <section className="hero">
        <p className="eyebrow">{text("hero_eyebrow", "eSIM for travel")}</p>
        <h1>{lines(text("hero_title", "The world.\nConnected."))}</h1>
        <p className="lead">{text("hero_lead", "Data for over a hundred countries, ready before you take off. Choose a plan, scan a code, and you're on.")}</p>
        <SearchBox />
        <p className="hero-links">
          <a href="#/destinations">Browse all destinations ›</a>
        </p>
        <Visual />
      </section>

      {picks.length > 0 && (
        <section className="section">
          <div className="wrap">
            <h2 className="title">{text("popular_title", "Where people are going.")}</h2>
            <div className="dest-grid">
              {picks.map((d) => <DestTile key={d.code} d={d} />)}
            </div>
          </div>
        </section>
      )}

      {highlights.length > 0 && (
        <section className="section surface">
          <div className="wrap">
            <h2 className="title">{text("highlights_title", "Simply better travel data.")}</h2>
            <div className="bento">
              {highlights.map((h, i) => (
                <article key={i} className={i === 0 ? "bento-card wide" : "bento-card"}>
                  <h3>{h.title}</h3>
                  <p>{h.text}</p>
                </article>
              ))}
            </div>
          </div>
        </section>
      )}

      {on("show_how") && steps.length > 0 && (
        <section className="section" id="how">
          <div className="wrap">
            <h2 className="title center">{text("how_title", "Three steps. That's all.")}</h2>
            <ol className="steps">
              {steps.map((s, i) => (
                <li key={i}><span className="step-n">{i + 1}</span><h3>{s.title}</h3><p>{s.text}</p></li>
              ))}
            </ol>
          </div>
        </section>
      )}

      {on("show_faq") && <Faq />}
    </main>
  );
}

function lines(s: string) {
  return s.split("\n").map((l, i, a) => <span key={i}>{l}{i < a.length - 1 && <br />}</span>);
}

function Visual() {
  return (
    <div className="visual" aria-hidden="true">
      <div className="visual-card">
        <div className="chip" />
        <div className="visual-bars"><i /><i /><i /><i /></div>
        <p className="visual-label">eSIM</p>
        <p className="visual-name">{store.name}</p>
      </div>
    </div>
  );
}

function DestTile({ d }: { d: Destination }) {
  return (
    <a className="dest" href={`#/d/${d.code}`}>
      <img className="flag" src={flagUrl(d.code)} alt="" />
      <span className="dest-name">{d.name}</span>
      {d.from_price != null && <span className="dest-price">From {money(d.from_price, d.currency)}</span>}
    </a>
  );
}

function SearchBox({ autoFocus }: { autoFocus?: boolean }) {
  const all = useDestinations();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const hits = useMemo(() => (all && q.trim() ? search(all, q).slice(0, 6) : []), [all, q]);
  const go = (d?: Destination) => { if (d) window.location.hash = `#/d/${d.code}`; };
  return (
    <form className="search" role="search" onSubmit={(e) => { e.preventDefault(); go(hits[active]); }}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
      <input value={q} autoFocus={autoFocus} onChange={(e) => { setQ(e.target.value); setActive(0); }} placeholder={text("search_placeholder", "Where are you going?")}
        aria-label="Destination" onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
        }} />
      {hits.length > 0 && (
        <ul className="suggest" role="listbox">
          {hits.map((d, i) => (
            <li key={d.code} role="option" aria-selected={i === active}>
              <button type="button" onMouseEnter={() => setActive(i)} onClick={() => go(d)}>
                <img className="flag" src={flagUrl(d.code)} alt="" />{d.name}
                {d.from_price != null && <span>From {money(d.from_price, d.currency)}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}

function Faq() {
  const faqs = rows<{ q: string; a: string }>("faqs", [
    { q: "Will my phone work?", a: "Most phones from the last few years support eSIM. Your phone must be unlocked. Check Settings for “Add eSIM” or “Add mobile plan”." },
    { q: "When should I install it?", a: "Any time before you leave. Your plan starts when it first connects to a network at your destination." },
    { q: "Can I keep my own number?", a: "Yes. The eSIM is for data; your own SIM stays in place for calls and messages." },
    { q: "What if I run out of data?", a: "Buy another plan for the same destination and add it in the same way." },
  ]);
  return (
    <section className="section surface" id="faq">
      <div className="wrap narrow">
        <h2 className="title center">{text("faq_title", "Questions? Answers.")}</h2>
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
  const groups = useMemo(() => {
    const m = new Map<string, Destination[]>();
    for (const d of shown) m.set(d.continent || "Other", [...(m.get(d.continent || "Other") ?? []), d]);
    return [...m.entries()].sort(([x], [y]) => x.localeCompare(y));
  }, [shown]);
  return (
    <main className="page">
      <div className="wrap">
        <h1 className="page-title">{text("destinations_title", "Every destination.")}</h1>
        <div className="filter">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search countries" aria-label="Search countries" autoFocus />
        </div>
        {all === null ? <p className="muted">Loading…</p>
          : shown.length === 0 ? <p className="muted">No destinations match “{q}”.</p>
          : groups.map(([g, list]) => (
            <section key={g} className="group">
              <h2>{g}</h2>
              <div className="dest-grid">{list.map((d) => <DestTile key={d.code} d={d} />)}</div>
            </section>
          ))}
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ a country */

function Country({ code }: { code: string }) {
  const all = useDestinations();
  const d = all?.find((x) => x.code.toLowerCase() === code.toLowerCase());
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [error, setError] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    setPlans(null); setError(false); setPick(null);
    countryPlans(code).then((p) => {
      if (!current) return;
      setPlans(p);
      const own = p.filter((x) => x.kind === "single");
      setPick(bestValue(own) ?? (own[0] ?? p[0])?.id ?? null);
    }).catch(() => current && setError(true));
    return () => { current = false; };
  }, [code]);
  if (all && !d) return <NotFound />;
  const own = plans?.filter((p) => p.kind === "single") ?? [];
  const wider = plans?.filter((p) => p.kind !== "single") ?? [];
  const chosen = plans?.find((p) => p.id === pick);
  return (
    <main className="page">
      <div className="wrap">
        <a className="back" href="#/destinations">‹ All destinations</a>
        <div className="country-head">
          <img className="flag big" src={flagUrl(code)} alt="" />
          <h1 className="page-title">{d?.name ?? " "}</h1>
          <p className="lead left">{text("plans_lead", "Pick the data you need. Prices include everything.")}</p>
        </div>
        {error && <p className="muted">Plans couldn't be loaded. Please try again.</p>}
        {plans && plans.length === 0 && <p className="muted">Nothing on sale for {d?.name} right now.</p>}
        <div className="buy">
          <div>
            {(plans === null && !error) && <div className="plans">{[0, 1, 2, 3].map((i) => <div key={i} className="plan skeleton" />)}</div>}
            {own.length > 0 && <PlanGroup title={`${d?.name ?? ""} plans`} plans={own} pick={pick} setPick={setPick} />}
            {wider.length > 0 && <PlanGroup title="Regional and global plans" note="Also cover other countries on the same trip." plans={wider} pick={pick} setPick={setPick} />}
          </div>
          {chosen && (
            <aside className="summary">
              <p className="summary-k">Your plan</p>
              <p className="summary-data">{chosen.data}</p>
              <p className="muted">{chosen.validity_days} days · {extras(chosen)}{chosen.kind !== "single" ? ` · ${chosen.countries} countries` : ""}</p>
              <p className="summary-price">{money(chosen.price, chosen.currency)}</p>
              <a className="pill block" href={`#/checkout/${code}/${chosen.id}`}>Continue</a>
              <p className="tiny">One-time payment. No contract.</p>
            </aside>
          )}
        </div>
      </div>
    </main>
  );
}

/** The plan with the lowest price per GB (shown as "Best value"). */
function bestValue(plans: Plan[]) {
  const gb = plans.filter((p) => p.data_unit === "GB" && p.data_amount > 0);
  return gb.length > 1 ? gb.reduce((a, b) => (b.price / b.data_amount < a.price / a.data_amount ? b : a)).id : null;
}

function PlanGroup({ title, note, plans, pick, setPick }: { title: string; note?: string; plans: Plan[]; pick: string | null; setPick: (id: string) => void }) {
  const best = bestValue(plans);
  return (
    <section className="plan-group">
      <h2>{title}</h2>
      {note && <p className="muted">{note}</p>}
      <div className="plans" role="radiogroup" aria-label={title}>
        {plans.map((p) => (
          <button key={p.id} type="button" role="radio" aria-checked={pick === p.id} className={pick === p.id ? "plan on" : "plan"} onClick={() => setPick(p.id)}>
            {p.id === best && <span className="badge">{text("best_value_label", "Best value")}</span>}
            <span className="plan-data">{p.data}</span>
            <span className="plan-days">{p.validity_days} days</span>
            <span className="plan-extra">{p.kind !== "single" ? `${p.catalogue_name} · ${p.countries} countries` : extras(p)}</span>
            <span className="plan-price">{money(p.price, p.currency)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function NotFound() {
  return (
    <main className="page">
      <div className="wrap narrow center">
        <h1 className="page-title">Not here yet.</h1>
        <p className="lead">We don't sell plans for that destination. Have a look at the full list.</p>
        <a className="pill" href="#/destinations">All destinations</a>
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
  const [promo, setPromo] = useState("");
  const [q, setQ] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState("");
  const form = customerForm();
  const [answers, setAnswers] = useAnswers(form);
  const visitor = useVisitor(getVisitor);
  useEffect(() => {
    countryPlans(code).then((p) => setPlan(p.find((x) => x.id === planId) ?? null)).catch(() => setPlan(null));
  }, [code, planId]);
  useEffect(() => {
    if (plan && live) quote(plan.id, null).then(setQ).catch(() => undefined);
  }, [plan]);
  if (plan === null) return <NotFound />;
  if (!plan) return <main className="page"><div className="wrap"><p className="muted">Loading…</p></div></main>;
  const apply = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { setQ(await quote(plan.id, promo.trim() || null)); } catch { setQ(null); } finally { setBusy(false); }
  };
  const total = q && q.ok ? q.final : plan.price;
  const blocked = visitor && !visitor.allowed;
  const open = checkoutOpen() && !blocked;
  const gaps = missing(form, plan.service, answers);
  const pay = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (gaps.length) return setError(`Still needed: ${gaps.join(", ")}.`);
    setPaying(true);
    try {
      await startCheckout({ planId: plan.id, email, code: q && q.ok && promo.trim() ? promo.trim() : null, country: code,
        service: plan.service, answers });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setPaying(false);
    }
  };
  return (
    <main className="page">
      <div className="wrap checkout">
        <a className="back" href={`#/d/${code}`}>‹ {d?.name ?? "Plans"}</a>
        <h1 className="page-title">Review your plan.</h1>
        <div className="buy">
          <div className="panel">
            <Row k="Destination" v={<><img className="flag" src={flagUrl(code)} alt="" /> {d?.name ?? code}</>} />
            <Row k="Data" v={plan.data} />
            <Row k="Valid for" v={`${plan.validity_days} days from first use`} />
            <Row k="Includes" v={plan.kind !== "single" ? `${plan.catalogue_name} · ${plan.countries} countries` : extras(plan)} />
            <form className="promo" onSubmit={apply}>
              <input value={promo} onChange={(e) => setPromo(e.target.value.toUpperCase())} placeholder="Promo code" aria-label="Promo code" />
              <button className="ghost" disabled={busy || !promo.trim()}>Apply</button>
            </form>
            {q && q.message && <p className={q.ok ? "ok" : "warn"}>{q.message}</p>}
            {q && q.promotion && q.discount > 0 && <p className="ok">{q.promotion.badge || q.promotion.name} applied.</p>}
            <label className="field">
              <span>Email for your QR code</span>
              <input type="email" form="pay" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" />
            </label>
            {asksMore(form, plan.service) && <CustomerFields form={form} service={plan.service} answers={answers} onChange={setAnswers} formId="pay" />}
          </div>
          <aside className="summary">
            <p className="summary-k">Total</p>
            {q && q.discount > 0 && <p className="strike">{money(q.price, q.currency)}</p>}
            <p className="summary-price">{money(total, plan.currency)}</p>
            {open ? (
              <form id="pay" onSubmit={pay}>
                <button className="pill block" disabled={paying || !email.includes("@")}>{paying ? "Opening secure payment…" : `Pay ${money(total, plan.currency)}`}</button>
                {error && <p className="warn" role="alert">{error}</p>}
                <p className="fine">{testMode() ? "Test mode: use card 4242 4242 4242 4242, any future date and any CVC." : "You’ll pay on a secure page, then come back here."}</p>
              </form>
            ) : blocked ? (
              <>
                <p className="notice" role="alert">{visitor?.message}</p>
                <button className="pill block" disabled>Not available here</button>
              </>
            ) : (
              <>
                <p className="notice">{text("checkout_notice", "Online payment opens soon. Your plan and price are shown as they will be.")}</p>
                <button className="pill block" disabled>Payment opens soon</button>
              </>
            )}
          </aside>
        </div>
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ order (back from paying) */

function OrderPage({ id, orderKey, cancelled }: { id: string; orderKey: string; cancelled: boolean }) {
  const order = useOrder(id, orderKey);
  if (order === "missing") return <NotFound />;
  if (!order) return <main className="page"><div className="wrap"><p className="muted">Loading your order…</p></div></main>;
  const paid = order.status === "paid";
  const waiting = order.status === "pending" && !cancelled;
  const next = deliveryText(order.fulfilment, order.email);
  const mark = paid ? (next.tone === "ok" ? "is-paid" : next.tone === "wait" ? "is-wait" : "is-off") : waiting ? "is-wait" : "is-off";
  return (
    <main className="page">
      <div className="wrap checkout">
        <div className="order-head">
          <span className={`order-mark ${mark}`} aria-hidden="true">{paid ? (next.tone === "off" ? "!" : "✓") : waiting ? "…" : "!"}</span>
          <h1 className="page-title">
            {paid ? (order.fulfilment === "delivered" ? text("order_paid_title", "You’re all set.") : next.title)
              : waiting ? "Confirming your payment…"
              : order.status === "refunded" ? "This order was refunded."
              : "Payment not completed."}
          </h1>
          <p className="lede">
            {paid ? next.body
              : waiting ? "This takes a few seconds. You can keep this page open."
              : "No money was taken. You can try again whenever you like."}
          </p>
        </div>
        <div className="buy">
          <div className="panel">
            <Row k="Order" v={order.number} />
            <Row k="Plan" v={`${order.plan_name}${order.validity_days ? ` · ${order.validity_days} days` : ""}`} />
            {order.promo_code && <Row k="Promo code" v={order.promo_code} />}
            <Row k="Email" v={order.email} />
          </div>
          <aside className="summary">
            <p className="summary-k">{paid ? "Paid" : "Total"}</p>
            {order.discount > 0 && <p className="strike">{money(order.price, order.currency)}</p>}
            <p className="summary-price">{money(order.total, order.currency)}</p>
            {order.mode === "test" && <p className="fine">Test payment: no real money was charged.</p>}
            {!paid && !waiting && order.status !== "refunded" && (
              order.checkout_url
                ? <a className="pill block" href={order.checkout_url}>Try paying again</a>
                : <a className="pill block" href="#/destinations">Choose a plan</a>
            )}
            {paid && <a className="pill block ghost-pill" href="#/">Back to the shop</a>}
          </aside>
        </div>
      </div>
    </main>
  );
}

function Row({ k, v }: { k: string; v: ReactNode }) {
  return <div className="row"><span>{k}</span><strong>{v}</strong></div>;
}

/* ------------------------------------------------------------------ customer area */

function AccountLink() {
  const signedIn = useSignedIn(store.slug);
  return <a href="#/account">{signedIn ? "My account" : "Sign in"}</a>;
}

function Account() {
  return (
    <CustomerArea client={accountClient} classes={{ button: "pill", ghost: "pill ghost-pill" }}
      onBuy={() => { window.location.hash = "#/destinations"; }}
      orderHref={(o) => `#/order/${encodeURIComponent(o.id)}/${encodeURIComponent(o.key)}`} />
  );
}
