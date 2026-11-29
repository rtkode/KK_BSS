import { FormEvent, ReactNode, useEffect, useState } from "react";
import { signedInEmail } from "@kit/account";
import { CustomerFields, asksMore, deliveryText, missing, useAnswers, useVisitor } from "@kit/customer";
import { checkoutOpen, customerForm, extras, formatPrice, getCountryPlans, getOrder, getVisitor, quote, startCheckout, testMode, type Order, type Plan, type Quote } from "./plans";
import { countryHref, useCountry } from "./search";
import { live, setting, store } from "./store";

export type CheckoutStep = "review" | "pay" | "done";

type Props = { slug: string; planId: string; step: CheckoutStep };

export function checkoutHref(slug: string, planId: string, step: CheckoutStep) {
  return `#/checkout/${slug}/${planId}/${step}`;
}

// Remembers progress for this browser tab so steps can't be skipped via the URL. On the
// platform's address the shop runs sandboxed, where sessionStorage is not allowed, so progress
// is also kept in memory for this page view.
const progressKey = (slug: string, planId: string) => `emosim-checkout:${slug}:${planId}`;
type Progress = { reviewed?: boolean; paid?: boolean };
const memory = new Map<string, Progress>();
function readProgress(key: string): Progress {
  let stored: Progress = {};
  try {
    stored = JSON.parse(sessionStorage.getItem(key) || "{}");
  } catch {
    /* storage unavailable */
  }
  return { ...stored, ...memory.get(key) };
}
function saveProgress(key: string, value: Progress) {
  const next = { ...readProgress(key), ...value };
  memory.set(key, next);
  try {
    sessionStorage.setItem(key, JSON.stringify(next));
  } catch {
    /* storage unavailable: the in-memory copy keeps the flow working */
  }
}

export default function CheckoutPage({ slug, planId, step }: Props) {
  const country = useCountry(slug);
  const [plan, setPlan] = useState<Plan | null | undefined>(undefined);
  const key = progressKey(slug, planId);

  useEffect(() => {
    if (!country) return;
    let current = true;
    getCountryPlans(country)
      .then((plans) => current && setPlan(plans.find((p) => p.id === planId) ?? null))
      .catch(() => current && setPlan(null));
    return () => {
      current = false;
    };
  }, [country?.name, planId]);

  // Guard: send people back to the right step if they open a later one directly.
  useEffect(() => {
    const progress = readProgress(key);
    if (step === "pay" && !progress.reviewed) window.location.replace(checkoutHref(slug, planId, "review"));
    if (step === "done" && !progress.paid)
      window.location.replace(checkoutHref(slug, planId, progress.reviewed ? "pay" : "review"));
  }, [key, step, slug, planId]);

  if (country === null || plan === null) {
    return (
      <main className="checkout-page">
        <h1>We couldn’t find that plan.</h1>
        <div className="checkout-panel">
          <p className="checkout-text">The package may have changed. Please choose again.</p>
          <a className="checkout-button" href={country ? countryHref(country.name) : "#/destinations"}>
            Back to plans
          </a>
        </div>
      </main>
    );
  }
  if (country === undefined || plan === undefined) {
    return (
      <main className="checkout-page" aria-busy="true">
        <div className="checkout-skeleton" />
      </main>
    );
  }

  const title = {
    review: `Review your ${country.name} plan`,
    pay: "Complete your purchase",
    done: "Your eSIM is ready",
  }[step];

  return (
    <main className="checkout-page">
      {step !== "done" && (
        <a
          className="checkout-back"
          href={step === "review" ? countryHref(country.name) : checkoutHref(slug, planId, "review")}
        >
          <span aria-hidden="true">←</span> {step === "review" ? "Back to plans" : "Back to review"}
        </a>
      )}
      <h1>{title}</h1>
      <ol className="checkout-steps" aria-label="Checkout progress">
        {(["review", "pay", "done"] as const).map((s, i) => (
          <li
            key={s}
            className={s === step ? "current" : i < ["review", "pay", "done"].indexOf(step) ? "complete" : ""}
            aria-current={s === step ? "step" : undefined}
          >
            {["Review", "Payment", "Install"][i]}
          </li>
        ))}
      </ol>

      <div className="checkout-grid">
        <div className="checkout-panel">
          {step === "review" && (
            <ReviewStep plan={plan} onContinue={() => {
              saveProgress(key, { reviewed: true });
              window.location.hash = checkoutHref(slug, planId, "pay");
            }} />
          )}
          {step === "pay" && (
            <PaymentStep plan={plan} country={country.code} onPaid={() => {
              saveProgress(key, { paid: true });
              window.location.hash = checkoutHref(slug, planId, "done");
            }} />
          )}
          {step === "done" && <DoneStep />}
        </div>
        <PlanSummary plan={plan} country={country.name} flag={country.flag} />
      </div>
    </main>
  );
}

function PlanSummary({ plan, country, flag }: { plan: Plan; country: string; flag: string }) {
  return (
    <aside className="checkout-summary" aria-label="Order summary">
      <h2>
        <img src={flag} alt="" aria-hidden="true" />
        Your {country} plan
      </h2>
      <p className="summary-plan">
        {plan.data} • {plan.days} days
      </p>
      <p className="summary-meta">{extras(plan)}</p>
      {plan.kind !== "single" && (
        <p className="summary-meta">
          {plan.catalogue} • works in {plan.countries} countries
        </p>
      )}
      <p className="summary-price">{formatPrice(plan.price, plan.currency)}</p>
      <p className="summary-note">
        <span>One-time purchase</span>
        <span>Check package coverage before payment.</span>
      </p>
    </aside>
  );
}

function ReviewStep({ plan, onContinue }: { plan: Plan; onContinue: () => void }) {
  const [device, setDevice] = useState(false);
  const [coverage, setCoverage] = useState(false);
  const ready = device && coverage;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onContinue();
      }}
    >
      <h2>A plan that travels with you</h2>
      <ul className="checkout-facts">
        <li>Data allowance: {plan.data}</li>
        <li>Validity: {plan.days} days</li>
        {plan.minutes != null && <li>Calls: {plan.minutes} minutes</li>}
        {plan.sms != null && <li>Text messages: {plan.sms} SMS</li>}
        {plan.minutes == null && plan.sms == null && <li>Data only: no calls or text messages</li>}
      </ul>
      <div className="checkout-checks">
        <label>
          <input type="checkbox" checked={device} onChange={(e) => setDevice(e.target.checked)} />
          My device supports eSIM and is unlocked.
        </label>
        <label>
          <input type="checkbox" checked={coverage} onChange={(e) => setCoverage(e.target.checked)} />
          I have checked coverage for my destination.
        </label>
      </div>
      <button className="checkout-button" type="submit" disabled={!ready}>
        Continue to Purchase
      </button>
      {!ready && <p className="checkout-hint">Tick both boxes to continue.</p>}
    </form>
  );
}

function PaymentStep({ plan, country, onPaid }: { plan: Plan; country: string; onPaid: () => void }) {
  if (!checkoutOpen()) return <PaymentSoon plan={plan} />;
  return <PaymentForm plan={plan} country={country} onPaid={onPaid} />;
}

/** Until online payment is switched on for the shop: the price (with a promo code) and how to
 * get in touch. */
function PaymentSoon({ plan }: { plan: Plan }) {
  const [code, setCode] = useState("");
  const [result, setResult] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const email = setting<string>("contact_email", "") || store.support_email || "";
  const check = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      setResult(await quote(plan.id, code.trim() || null));
    } catch {
      setResult({ ok: false, message: "That code couldn’t be checked. Please try again.", price: plan.price, discount: 0, final: plan.price, currency: plan.currency, promotion: null });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <h2>Payment</h2>
      <div className="checkout-notice" role="status">
        <b>{setting("checkout_soon_title", "Online payment opens soon")}</b>
        {setting("checkout_soon_text", "You can’t pay here just yet.")}{" "}
        {email && (
          <>
            Write to <a href={`mailto:${email}`}>{email}</a> and we’ll set up your eSIM.
          </>
        )}
      </div>
      {live && (
        <form className="checkout-promo" onSubmit={check}>
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Promo code" aria-label="Promo code" maxLength={40} />
          <button type="submit" disabled={busy}>
            {busy ? "Checking…" : "Apply"}
          </button>
        </form>
      )}
      {result && (
        <p className={`checkout-promo-result ${result.ok ? "ok" : "bad"}`} role="status">
          {result.ok
            ? `${result.promotion?.name ?? "Offer"}: ${formatPrice(result.final, result.currency)} instead of ${formatPrice(result.price, result.currency)}`
            : (result.message ?? "That code doesn’t apply to this plan.")}
        </p>
      )}
    </div>
  );
}

function PaymentForm({ plan, country }: { plan: Plan; country: string; onPaid: () => void }) {
  const [email, setEmail] = useState(() => (store.accounts && signedInEmail(store.slug)) || "");
  const [code, setCode] = useState("");
  const [result, setResult] = useState<Quote | null>(null);
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState<"idle" | "paying">("idle");
  const [error, setError] = useState("");
  const form = customerForm();
  const [answers, setAnswers] = useAnswers(form);
  const visitor = useVisitor(getVisitor);
  const blocked = !!visitor && !visitor.allowed;
  const total = result?.ok ? result.final : plan.price;

  const check = async () => {
    if (!code.trim()) return;
    setChecking(true);
    try {
      setResult(await quote(plan.id, code.trim()));
    } catch {
      setResult({ ok: false, message: "That code couldn’t be checked. Please try again.", price: plan.price, discount: 0, final: plan.price, currency: plan.currency, promotion: null });
    } finally {
      setChecking(false);
    }
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email)) return setError("Enter the email address your eSIM should go to.");
    const gaps = missing(form, plan.service, answers);
    if (gaps.length) return setError(`Still needed: ${gaps.join(", ")}.`);
    setError("");
    setStatus("paying");
    try {
      await startCheckout({ planId: plan.id, email, code: result?.ok && code.trim() ? code.trim() : null, country,
        service: plan.service, answers });
    } catch (err) {
      setStatus("idle");
      setError(err instanceof Error ? err.message : "Payment didn’t start. Please try again.");
    }
  };

  return (
    <form onSubmit={submit} onInput={() => error && setError("")}>
      <h2>Payment</h2>
      <p className="checkout-text">You’ll pay on a secure payment page, then come straight back here.</p>
      <div className="checkout-fields">
        <input name="email" type="email" required placeholder="Email address for your eSIM" aria-label="Email address" autoComplete="email"
          value={email} onChange={(e) => setEmail(e.target.value)} />
        {asksMore(form, plan.service) && <CustomerFields form={form} service={plan.service} answers={answers} onChange={setAnswers} />}
      </div>
      <div className="checkout-promo">
        <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="Promo code" aria-label="Promo code" maxLength={40} />
        <button type="button" disabled={checking || !code.trim()} onClick={check}>
          {checking ? "Checking…" : "Apply"}
        </button>
      </div>
      {result && (
        <p className={`checkout-promo-result ${result.ok ? "ok" : "bad"}`} role="status">
          {result.ok
            ? `${result.promotion?.name ?? "Offer"}: ${formatPrice(result.final, result.currency)} instead of ${formatPrice(result.price, result.currency)}`
            : (result.message ?? "That code doesn’t apply to this plan.")}
        </p>
      )}
      {testMode() && (
        <div className="checkout-notice" role="note">
          <b>Test mode</b>
          Pay with card 4242 4242 4242 4242, any future date and any security code. No real money is charged.
        </div>
      )}
      {error && (
        <p className="checkout-error" role="alert">
          {error}
        </p>
      )}
      {blocked && (
        <p className="checkout-error" role="alert">
          {visitor?.message}
        </p>
      )}
      <button className="checkout-button" type="submit" disabled={status === "paying" || blocked}>
        {blocked ? "Not available here" : status === "paying" ? "Opening secure payment…" : `Pay ${formatPrice(total, plan.currency)}`}
      </button>
    </form>
  );
}

/** Back from the payment page: the order, checked again for a little while until the payment
 * is confirmed. */
export function OrderPage({ id, orderKey, cancelled }: { id: string; orderKey: string; cancelled: boolean }) {
  const [order, setOrder] = useState<Order | null | "missing">(null);
  useEffect(() => {
    let tries = 0;
    let stop = false;
    let timer: number | undefined;
    const load = () => {
      getOrder(id, orderKey)
        .then((o) => {
          if (stop) return;
          setOrder(o);
          const busy = o.status === "pending" || (o.status === "paid" && (o.fulfilment ?? "waiting") === "waiting");
          if (busy && tries++ < 15) timer = window.setTimeout(load, 2000);
        })
        .catch(() => !stop && setOrder("missing"));
    };
    load();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [id, orderKey]);

  if (order === "missing") {
    return (
      <main className="checkout-page">
        <h1>We couldn’t find that order.</h1>
        <div className="checkout-panel">
          <a className="checkout-button" href="#/destinations">Explore plans</a>
        </div>
      </main>
    );
  }
  if (!order) {
    return (
      <main className="checkout-page" aria-busy="true">
        <div className="checkout-skeleton" />
      </main>
    );
  }
  const paid = order.status === "paid";
  const waiting = order.status === "pending" && !cancelled;
  const next = deliveryText(order.fulfilment, order.email);
  return (
    <main className="checkout-page">
      <a className="checkout-back" href="#/">← Home</a>
      <ol className="checkout-steps" aria-label="Checkout progress">
        {["Review", "Payment", "Install"].map((label, i) => (
          <li key={label} className={i < (paid ? 2 : 1) ? "done" : i === (paid ? 2 : 1) ? "current" : ""}>
            <span>{i + 1}</span>
            {label}
          </li>
        ))}
      </ol>
      <div className="checkout-grid">
        <div className="checkout-panel">
          {paid ? (
            <div>
              <h2>{order.fulfilment === "delivered" ? "Purchase confirmed" : next.title}</h2>
              <p className="checkout-text">
                Order <b>{order.number}</b>.{" "}
                {order.fulfilment === "delivered" ? <>Your eSIM QR code is on its way to <b>{order.email}</b>.</> : next.body}
              </p>
              {next.tone !== "off" && <ol className="checkout-guide">
                <li>Connect your device to Wi-Fi.</li>
                <li>Open the email and the eSIM installation guide.</li>
                <li>Add your eSIM using the QR code.</li>
                <li>Switch it on when you arrive.</li>
              </ol>}
              <a className="checkout-button" href="#/destinations">Explore more plans</a>
            </div>
          ) : waiting ? (
            <div>
              <h2>Confirming your payment…</h2>
              <p className="checkout-text">This only takes a few seconds.</p>
            </div>
          ) : (
            <div>
              <h2>{order.status === "refunded" ? "This order was refunded" : "Payment not completed"}</h2>
              <p className="checkout-text">No money was taken. You can try again whenever you like.</p>
              {order.status !== "refunded" &&
                (order.checkout_url ? (
                  <a className="checkout-button" href={order.checkout_url}>Try paying again</a>
                ) : (
                  <a className="checkout-button" href="#/destinations">Choose a plan</a>
                ))}
            </div>
          )}
        </div>
        <aside className="checkout-summary" aria-label="Order summary">
          <h2>Order {order.number}</h2>
          <p className="summary-plan">
            {order.plan_name}
            {order.validity_days ? ` • ${order.validity_days} days` : ""}
          </p>
          {order.discount > 0 && <p className="summary-meta">Saved {formatPrice(order.discount, order.currency)}{order.promo_code ? ` with ${order.promo_code}` : ""}</p>}
          <p className="summary-price">{formatPrice(order.total, order.currency)}</p>
          <p className="summary-note">
            <span>{paid ? "Paid" : "Not paid yet"}</span>
            <span>{order.mode === "test" ? "Test payment: no real money charged." : "One-time purchase"}</span>
          </p>
        </aside>
      </div>
    </main>
  );
}

function DoneStep(): ReactNode {
  return (
    <div>
      <h2>Purchase confirmed</h2>
      <ol className="checkout-guide">
        <li>Connect your device to Wi-Fi.</li>
        <li>Open the eSIM installation guide.</li>
        <li>Add your eSIM using the provided code.</li>
        <li>Follow the guide to connect at your destination.</li>
      </ol>
      <a className="checkout-button" href="#/destinations">
        Explore more plans
      </a>
    </div>
  );
}
