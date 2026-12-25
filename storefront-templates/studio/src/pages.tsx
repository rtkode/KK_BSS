/** The shop's own pages that the builder doesn't lay out: checkout, the order page after paying
 *  and the customer area. They take the builder's theme, header and footer. */
import { useEffect, useState, type ReactNode } from "react";
import { accountClient, offersClient, offersLook, store, text } from "@kit/store";
import { CheckoutOffers, useCheckoutOffers } from "@kit/offers";
import { CustomerArea, signedInEmail } from "@kit/account";
import { PayChoice, TokenTag, cardDue, fmtTokens, paidWithText, usePayChoice } from "@kit/tokens";
import { CustomerFields, asksMore, deliveryText, missing, useAnswers, useVisitor } from "@kit/customer";
import { EsimChoice, OrderEsimCard, esimMissing, useEsimChoice } from "@kit/esim";
import "@kit/esim.css";
import { MobileArrival, MobilePlansPage, MobilePlansSection, mobileTab, sellsTravel } from "@kit/mvno";
import "@kit/mvno.css";
import {
  checkoutOpen, countryPlans, customerForm, extras, flagUrl, getVisitor, money, startCheckout, testMode, tokenInfo,
  loadOwnEsims, useDestinations, useOrder, type Plan,
} from "@kit/shop";
import { loadCatalogues } from "./data";
import { tr } from "./i18n";

function Frame({ children }: { children: ReactNode }) {
  return <main className="sec pt-m pb-l w-normal"><div className="sec-in">{children}</div></main>;
}

function Line({ k, v }: { k: ReactNode; v: ReactNode }) {
  return <div className="line"><span>{k}</span><b>{v}</b></div>;
}

export function NotFound() {
  return (
    <Frame>
      <div className="center-box">
        <h1 className="title">{tr("Page not found")}</h1>
        <a className="btn" href="#/">{tr("Go to the home page")}</a>
      </div>
    </Frame>
  );
}

/** A plan from a country's list, or from a catalogue (packs and the Plans block). */
async function findPlan(code: string, planId: string): Promise<Plan | null> {
  const fromCountry = await countryPlans(code).catch(() => [] as Plan[]);
  const hit = fromCountry.find((p) => p.id === planId);
  if (hit) return hit;
  const cats = await loadCatalogues().catch(() => []);
  return cats.flatMap((c) => c.plans).find((p) => p.id === planId) ?? null;
}

export function Checkout({ code, planId }: { code: string; planId: string }) {
  const all = useDestinations();
  const d = all?.find((x) => x.code.toLowerCase() === code.toLowerCase());
  const [plan, setPlan] = useState<Plan | null | undefined>(undefined);
  const [email, setEmail] = useState(() => (store.accounts && signedInEmail(store.slug)) || "");
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState("");
  const form = customerForm();
  const [answers, setAnswers] = useAnswers(form);
  const visitor = useVisitor(getVisitor);
  useEffect(() => { findPlan(code, planId).then(setPlan).catch(() => setPlan(null)); }, [code, planId]);
  const offers = useCheckoutOffers(offersClient, plan ?? null);
  const payChoice = usePayChoice(accountClient, tokenInfo(), plan ? offers.total : null);
  const esimPick = useEsimChoice(loadOwnEsims, plan?.id ?? null, email);
  if (plan === null) return <NotFound />;
  if (!plan) return <Frame><p className="muted">{tr("Loading…")}</p></Frame>;
  const q = offers.applied;
  const total = offers.total;
  const blocked = !!visitor && !visitor.allowed;
  const open = checkoutOpen() && !blocked;
  const gaps = [...missing(form, plan.service, answers), ...esimMissing(esimPick)];
  const pay = async () => {
    setError("");
    if (gaps.length) return setError(`${tr("Still needed:")} ${gaps.join(", ")}.`);
    setPaying(true);
    try {
      await startCheckout({ planId: plan.id, email, code: null, offer: offers.choice, country: d ? code : null,
        service: plan.service, answers, payWith: payChoice.method, token: payChoice.token, esim: esimPick.body });
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Something went wrong."));
      setPaying(false);
    }
  };
  return (
    <Frame>
      <a className="crumb" href={d ? `#/d/${code}` : "#/"}>← {tr("Back")}</a>
      <div className="checkout">
        <div className="card">
          <h2>{tr("Your details")}</h2>
          <label className="field"><span>{tr("Email address")}</span>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={tr("We send your eSIM QR code here")} autoComplete="email" />
          </label>
          <EsimChoice pick={esimPick} />
          {asksMore(form, plan.service) && <CustomerFields form={form} service={plan.service} answers={answers} onChange={setAnswers} />}
          <h2 className="offers-title">{tr("Offers")}</h2>
          <CheckoutOffers state={offers} money={money} currency={plan.currency} classes={{ ghost: "btn second" }} {...offersLook()} />
          {blocked && <p className="notice" role="alert">{visitor?.message}</p>}
          {!open && !blocked && <p className="notice">{text("checkout_notice", "Online payment is coming soon. You can check your plan and price now.")}</p>}
          {open && testMode() && payChoice.method !== "tokens" && <p className="notice">{tr("Test mode: pay with card 4242 4242 4242 4242, any future date and any CVC. No real money is charged.")}</p>}
        </div>
        <aside className="card summary">
          <h2>{tr("Order summary")}</h2>
          <Line k={<>{d && <img className="flag" src={flagUrl(code)} alt="" />} {d?.name ?? plan.catalogue_name}</>} v={plan.data} />
          <Line k={tr("Validity")} v={`${plan.validity_days} ${tr("days")}`} />
          <Line k={tr("Includes")} v={plan.kind === "single" ? extras(plan) : `${plan.countries} ${tr("countries")}`} />
          <Line k={tr("Price")} v={money(q?.price ?? plan.price, plan.currency)} />
          {q && q.discount > 0 && <Line k={q.promotion ? `${tr("Discount")} (${q.promotion.badge || q.promotion.name})` : tr("Discount")} v={`− ${money(q.discount, q.currency)}`} />}
          <div className="total"><span>{tr("Total")}</span><b>{money(total, plan.currency)}</b></div>
          <TokenTag info={tokenInfo()} price={total} prefix="or " className="total-tok" />
          {open && <PayChoice state={payChoice} money={money} />}
          <button className="btn block" disabled={!open || paying || !/^\S+@\S+\.\S+$/.test(email)} onClick={pay}>
            {blocked ? tr("Not available here") : !open ? tr("Payment coming soon")
              : payChoice.method === "tokens" ? (paying ? tr("Paying…") : `${tr("Pay")} ${fmtTokens(payChoice.needed, tokenInfo()?.symbol)}`)
              : paying ? tr("Opening secure payment…") : `${tr("Pay")} ${money(cardDue(payChoice, total), plan.currency)}${payChoice.method === "split" ? ` ${tr("by card")}` : ""}`}
          </button>
          {error && <p className="warn" role="alert">{error}</p>}
          <p className="fine center-text">{tr("Secure payment page · eSIM by email")}</p>
        </aside>
      </div>
    </Frame>
  );
}

export function OrderPage({ id, orderKey, cancelled }: { id: string; orderKey: string; cancelled: boolean }) {
  const order = useOrder(id, orderKey);
  if (order === "missing") return <NotFound />;
  if (!order) return <Frame><p className="muted">{tr("Loading your order…")}</p></Frame>;
  const paid = order.status === "paid";
  const waiting = order.status === "pending" && !cancelled;
  const next = deliveryText(order.fulfilment, order.email, order.esim);
  const tone = paid ? (next.tone === "ok" ? "is-paid" : next.tone === "wait" ? "is-wait" : "is-off") : waiting ? "is-wait" : "is-off";
  return (
    <Frame>
      <div className="checkout">
        <div className={`card order-card ${tone}`}>
          <span className="order-mark" aria-hidden="true">{paid ? (next.tone === "off" ? "!" : "✓") : waiting ? "…" : "!"}</span>
          <h2>{paid ? (order.fulfilment === "delivered" ? tr("Payment received — you're connected!") : next.title)
            : waiting ? tr("Confirming your payment…") : order.status === "refunded" ? tr("This order was refunded") : tr("Payment not completed")}</h2>
          <p className="lead">
            {paid ? (order.fulfilment === "delivered" && !order.esim?.added ? <>{tr("Your eSIM QR code is on its way to")} <b>{order.email}</b>.</> : next.body)
              : waiting ? tr("This only takes a few seconds.") : tr("No money was taken. You can try again any time.")}
          </p>
          {paid && <OrderEsimCard esim={order.esim} />}
          {!paid && !waiting && order.status !== "refunded" && (
            order.checkout_url ? <a className="btn" href={order.checkout_url}>{tr("Try paying again")}</a> : <a className="btn" href="#/destinations">{tr("Choose a plan")}</a>
          )}
          {paid && <a className="btn second" href="#/">{tr("Back to the shop")}</a>}
        </div>
        <aside className="card summary">
          <h2>{tr("Order")} {order.number}</h2>
          <Line k={tr("Plan")} v={order.plan_name} />
          {order.validity_days != null && <Line k={tr("Validity")} v={`${order.validity_days} ${tr("days")}`} />}
          <Line k={tr("Price")} v={money(order.price, order.currency)} />
          {order.discount > 0 && <Line k={`${tr("Discount")}${order.promo_code ? ` (${order.promo_code})` : ""}`} v={`− ${money(order.discount, order.currency)}`} />}
          <div className="total"><span>{paid ? tr("Paid") : tr("Total")}</span><b>{money(order.total, order.currency)}</b></div>
          {paid && paidWithText(order, tokenInfo(), money) && <p className="fine center-text">{paidWithText(order, tokenInfo(), money)}</p>}
          {order.mode === "test" && <p className="fine center-text">{tr("Test payment · no real money charged")}</p>}
        </aside>
      </div>
    </Frame>
  );
}

const mobileClasses = { button: "btn", ghost: "btn second" };
const openMobile = () => { window.location.hash = "#/account/mobile"; };

/** Mobile plans with a permanent number (MVNO). */
export function Mobile() {
  return (
    <Frame>
      <MobilePlansPage client={accountClient} classes={mobileClasses} brand={{ name: store.name, support_email: store.support_email }} onAccount={openMobile} />
    </Frame>
  );
}

/** The same plans as a section below the home page's own blocks. */
export const MobileSection = () => <MobilePlansSection info={store.mvno} client={accountClient} href="#/mobile" className="btn" />;

export const Arrival = () => <MobileArrival client={accountClient} classes={mobileClasses} onAccount={openMobile} />;

export function Account() {
  return (
    <Frame>
      <CustomerArea client={accountClient} classes={{ button: "btn", ghost: "btn second" }}
        brand={{ name: store.name, support_email: store.support_email }}
        extra={mobileTab(store.mvno, accountClient, mobileClasses, () => { window.location.hash = "#/mobile"; })} travel={sellsTravel(store.mvno)}
        onBuy={() => { window.location.hash = sellsTravel(store.mvno) ? "#/destinations" : "#/mobile"; }}
        orderHref={(o) => `#/order/${encodeURIComponent(o.id)}/${encodeURIComponent(o.key)}`} />
    </Frame>
  );
}
