import { FormEvent, ReactNode, useEffect, useState } from "react";
import { checkoutOpen, extras, formatPrice, getCountryPlans, quote, submitPayment, type Plan, type Quote } from "./plans";
import { countryHref, useCountry } from "./search";
import { live, setting, store } from "./store";

export type CheckoutStep = "review" | "pay" | "done";

type Props = { slug: string; planId: string; step: CheckoutStep };

export function checkoutHref(slug: string, planId: string, step: CheckoutStep) {
  return `#/checkout/${slug}/${planId}/${step}`;
}

// Remembers progress for this browser tab so steps can't be skipped via the URL.
const progressKey = (slug: string, planId: string) => `emosim-checkout:${slug}:${planId}`;
function readProgress(key: string): { reviewed?: boolean; paid?: boolean } {
  try {
    return JSON.parse(sessionStorage.getItem(key) || "{}");
  } catch {
    return {};
  }
}
function saveProgress(key: string, value: { reviewed?: boolean; paid?: boolean }) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ ...readProgress(key), ...value }));
  } catch {
    /* storage unavailable: flow still works within this page view */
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
            <PaymentStep plan={plan} country={country.name} onPaid={() => {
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

function PaymentForm({ plan, country, onPaid }: { plan: Plan; country: string; onPaid: () => void }) {
  const [card, setCard] = useState("");
  const [expiry, setExpiry] = useState("");
  const [cvc, setCvc] = useState("");
  const [status, setStatus] = useState<"idle" | "paying" | "error">("idle");
  const [error, setError] = useState("");

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const digits = card.replace(/\D/g, "");
    if (digits.length < 13) return setError("Enter a valid card number.");
    const [mm, yy] = expiry.split("/").map((v) => parseInt(v, 10));
    const now = new Date();
    const expired = !mm || mm > 12 || !yy || 2000 + yy < now.getFullYear() ||
      (2000 + yy === now.getFullYear() && mm < now.getMonth() + 1);
    if (expired) return setError("Enter a valid expiry date (MM/YY).");
    if (cvc.length < 3) return setError("Enter the 3 or 4 digit security code.");
    setError("");
    setStatus("paying");
    try {
      await submitPayment({
        planId: plan.id,
        country,
        email: String(form.get("email")),
        nameOnCard: String(form.get("name")),
        cardNumber: digits,
        expiry,
        cvc,
      });
      onPaid();
    } catch {
      setStatus("error");
      setError("Payment didn’t go through. Please check your details and try again.");
    }
  };

  return (
    <form onSubmit={submit} onInput={() => error && setError("")}>
      <h2>Payment details</h2>
      <div className="checkout-fields">
        <input name="email" type="email" required placeholder="Email address" aria-label="Email address" autoComplete="email" />
        <input name="name" required placeholder="Name on card" aria-label="Name on card" autoComplete="cc-name" />
        <input
          required
          placeholder="Card number"
          aria-label="Card number"
          inputMode="numeric"
          autoComplete="cc-number"
          value={card}
          onChange={(e) =>
            setCard(e.target.value.replace(/\D/g, "").slice(0, 19).replace(/(\d{4})(?=\d)/g, "$1 "))
          }
        />
        <div className="checkout-split">
          <input
            required
            placeholder="Expiry date"
            aria-label="Expiry date (MM/YY)"
            inputMode="numeric"
            autoComplete="cc-exp"
            value={expiry}
            onChange={(e) => {
              const d = e.target.value.replace(/\D/g, "").slice(0, 4);
              setExpiry(d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d);
            }}
          />
          <input
            required
            placeholder="Security code"
            aria-label="Security code"
            inputMode="numeric"
            autoComplete="cc-csc"
            value={cvc}
            onChange={(e) => setCvc(e.target.value.replace(/\D/g, "").slice(0, 4))}
          />
        </div>
      </div>
      {error && (
        <p className="checkout-error" role="alert">
          {error}
        </p>
      )}
      <button className="checkout-button" type="submit" disabled={status === "paying"}>
        {status === "paying" ? "Processing…" : `Pay ${formatPrice(plan.price, plan.currency)}`}
      </button>
    </form>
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
