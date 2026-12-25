import type { ReactNode } from "react";
import { CustomerArea, useSignedIn } from "@kit/account";
import { mobileTab, sellsTravel } from "@kit/mvno";
import "@kit/account.css";
import { ShopLogo } from "./Brand";
import { accountClient as client, setting, store } from "./store";

/** The shop's help address: its own contact email, else the account's support email. */
const helpEmail = () => setting("contact_email", "") || store.support_email || null;

/** #/login, #/signup and #/account: one page. Customers sign in with an emailed code (a new
 *  email makes an account), then see their eSIMs, orders and details.
 *
 *  Signed out, the page is the shop's own sign-in: its logo, name and colours beside the form,
 *  so customers can see whose account they are signing in to. Signed in, the shop's header
 *  stays on top of the account. */
export function AccountPage({ header }: { header: ReactNode }) {
  const signedIn = useSignedIn(store.slug);
  const classes = { button: "auth-submit", ghost: "kk-acc-ghost" };
  const travel = sellsTravel(store.mvno);
  const area = (
    <CustomerArea
      client={client}
      classes={classes}
      extra={mobileTab(store.mvno, client, classes, () => { window.location.hash = "#/mobile"; })}
      travel={travel}
      brand={{ name: store.name, support_email: helpEmail() }}
      onBuy={() => {
        window.location.hash = travel ? "#/destinations" : "#/mobile";
      }}
      orderHref={(o) => `#/order/${encodeURIComponent(o.id)}/${encodeURIComponent(o.key)}`}
    />
  );
  if (signedIn) {
    return (
      <main className="auth-page auth-page--in">
        <div className="header-wrap">{header}</div>
        <section className="auth-card kk-acc-card-wide">
          <div className="auth-inner kk-acc-inner-wide">{area}</div>
        </section>
      </main>
    );
  }
  return (
    <main className="auth-page auth-brand-page">
      <div className="auth-split">
        <aside className="auth-brand" aria-label={store.name}>
          <a className="auth-brand-logo" href="#/" aria-label={`${store.name} home`}>
            <ShopLogo />
          </a>
          <div className="auth-brand-copy">
            <p className="auth-brand-eyebrow">Your {store.name} account</p>
            <h2>{travel ? "Your eSIMs and plans, all in one place." : "Your number and plan, all in one place."}</h2>
            <ul>
              {travel && <li>See your eSIMs and the data you have left</li>}
              {travel && <li>Buy a new plan or add one to your eSIM</li>}
              {store.mvno && <li>Renew your mobile plan and manage your number</li>}
              {store.mvno && <li>Set up automatic payments</li>}
              <li>Find every {travel ? "order" : "payment"} and receipt</li>
            </ul>
          </div>
          <span className="auth-brand-shape auth-brand-shape--a" aria-hidden="true" />
          <span className="auth-brand-shape auth-brand-shape--b" aria-hidden="true" />
        </aside>
        <section className="auth-form-side">
          <a className="auth-back" href="#/">
            <span aria-hidden="true">←</span> Back to {store.name}
          </a>
          <div className="auth-form-logo">
            <ShopLogo />
          </div>
          {area}
        </section>
      </div>
    </main>
  );
}

/** The header link's words. */
export function useAccountLabel(): string {
  return useSignedIn(store.slug) ? "My account" : "Login/Signup";
}
