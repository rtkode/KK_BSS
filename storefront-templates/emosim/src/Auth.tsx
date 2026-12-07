import { CustomerArea, useSignedIn } from "@kit/account";
import "@kit/account.css";
import { accountClient as client, store } from "./store";

/** #/login, #/signup and #/account: one page. Customers sign in with an emailed code (a new
 *  email makes an account), then see their eSIMs, orders and details. */
export function AccountPage() {
  return (
    <main className="auth-page">
      <section className="auth-card kk-acc-card-wide">
        <div className="auth-inner kk-acc-inner-wide">
          <a className="auth-back" href="#/">
            <span aria-hidden="true">←</span> Back to {store.name}
          </a>
          <CustomerArea
            client={client}
            classes={{ button: "auth-submit", ghost: "kk-acc-ghost" }}
            onBuy={() => {
              window.location.hash = "#/destinations";
            }}
            orderHref={(o) => `#/order/${encodeURIComponent(o.id)}/${encodeURIComponent(o.key)}`}
          />
        </div>
      </section>
    </main>
  );
}

/** The header link's words. */
export function useAccountLabel(): string {
  return useSignedIn(store.slug) ? "My account" : "Login/Signup";
}
