import { useState } from "react";
import {
  CustomerFields, NO_FORM, checkoutBody, emptyAnswers, missing, type Answers,
} from "@kit/customer";
import { money, type Ctx, type Plan, type StoreInfo } from "../lib/store";

/** Email (and whatever the shop asks: name, identity, terms), then off to the payment page. */
export function BuyDialog({ ctx, store, plan, country, onClose }: {
  ctx: Ctx; store: StoreInfo; plan: Plan; country: string; onClose: () => void;
}) {
  const form = store.customer_form ?? NO_FORM;
  const [email, setEmail] = useState("");
  const [answers, setAnswers] = useState<Answers>(() => emptyAnswers(form));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gaps = missing(form, plan.service, answers);

  async function buy(e: React.FormEvent) {
    e.preventDefault();
    if (gaps.length) { setError(`Please fill in: ${gaps.join(", ")}.`); return; }
    setBusy(true);
    setError(null);
    const q = ctx.preview ? `?preview=${encodeURIComponent(ctx.preview)}` : "";
    const back = `${window.location.origin}${ctx.base}order${q}`;
    try {
      const r = await fetch(`${ctx.api}/checkout${q}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan_id: plan.id, email, country, return_url: back, ...checkoutBody(form, plan.service, answers) }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(typeof body.detail === "string" ? body.detail : Array.isArray(body.detail) ? body.detail.map((d: { msg?: string }) => d.msg ?? d).join(" ") : "Something went wrong. Please try again.");
      window.location.assign(body.checkout_url);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <div className="dialog-back" role="presentation" onClick={onClose}>
      <form className="dialog" role="dialog" aria-modal="true" aria-label={`Buy ${plan.name}`} onClick={(e) => e.stopPropagation()} onSubmit={buy}>
        <button type="button" className="x" aria-label="Close" onClick={onClose}>×</button>
        <h2>{plan.data} · {plan.validity_days} days</h2>
        <p className="muted">{plan.catalogue_name}</p>
        <label className="field">
          <span>Email for your eSIM</span>
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
        </label>
        <CustomerFields form={form} service={plan.service} answers={answers} onChange={setAnswers} />
        {error && <p className="error" role="alert">{error}</p>}
        <div className="total"><span>Total</span><b>{money(plan.price, plan.currency)}</b></div>
        <button className="btn wide" type="submit" disabled={busy}>{busy ? "Opening payment…" : "Continue to payment"}</button>
        {store.payment?.mode === "test" && <p className="muted small">Test mode: no real money is taken.</p>}
      </form>
    </div>
  );
}
