/** Subscriber tokens: a shop's own prepaid currency (KK BSS, Partners > Tokens).
 *
 *  When the shop has tokens on, `store.tokens` says what one is worth and how it is shown.
 *  Plans then carry `token_price`, customers top up their token wallet in the customer area
 *  (`_kit/account.tsx`, the Wallet tab) and, signed in, can pay for a plan from it at checkout.
 *
 *  React only, with no imports from a template, so every template can use it. */
import { useEffect, useState } from "react";
import { accountToken, type AccountClient } from "./account";
import "./tokens.css";

export type TokenPack = { tokens: number; bonus: number; price: number };

export type TokenInfo = {
  /** Shown as the partner typed it (any case). */
  name: string;
  symbol: string;
  /** The token's picture: a built-in icon ("coin", "star", "gem", "bolt", "crown", "heart",
   *  "leaf", "flame", "rocket", "gift"), or "image" with `icon_url`. Missing on older servers. */
  icon?: string;
  icon_url?: string | null;
  /** What one token is worth, in `currency`. */
  value: number;
  currency: string;
  /** Token prices round up to whole tokens (0) or to 0.01 (2). */
  decimals: number;
  /** Signed-in customers can pay for plans with tokens. */
  pay: boolean;
  /** Show plan prices in tokens next to the money price. */
  show_prices: boolean;
  packs: TokenPack[];
  /** Customers can top up an amount of their own, within these limits. */
  custom: { min: number; max: number } | null;
  max_balance: number | null;
  /** Customers have a wallet (customer accounts are on). */
  wallets?: boolean;
};

export function fmtTokens(n: number | null | undefined, symbol?: string | null): string {
  if (n == null) return "";
  const whole = Math.abs(n - Math.round(n)) < 1e-9;
  const s = new Intl.NumberFormat(undefined, { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }).format(n);
  return symbol ? `${s} ${symbol}` : s;
}

/** A money price in tokens, rounded up like the server does. */
export function toTokens(price: number | null | undefined, info: Pick<TokenInfo, "value" | "decimals"> | null | undefined): number | null {
  if (price == null || !info || info.value <= 0) return null;
  const step = info.decimals === 0 ? 1 : 100;
  const raw = Math.round((price / info.value) * 1e6) / 1e6;
  return Math.ceil(raw * step - 1e-9) / step;
}

/** "or 12 CR" beside a price, when the shop shows token prices. */
export function TokenTag({ info, price, tokens, prefix = "", className }: {
  info: TokenInfo | null | undefined; price?: number | null; tokens?: number | null; prefix?: string; className?: string;
}) {
  if (!info?.show_prices) return null;
  const n = tokens ?? toTokens(price, info);
  if (n == null) return null;
  return (
    <span className={`kk-tok${className ? ` ${className}` : ""}`} title={info.name}>
      <TokenIcon info={info} />{prefix}{fmtTokens(n, info.symbol)}
    </span>
  );
}

/* Built-in token icons, drawn on a 24 x 24 grid with a stroke (the coin is the default). */
const ICON_PATHS: Record<string, string[]> = {
  star: ["M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z"],
  gem: ["M6 3h12l4 6-10 13L2 9z", "M11 3 8 9l4 13 4-13-3-6", "M2 9h20"],
  bolt: ["M13 2 3 14h9l-1 8 10-12h-9z"],
  crown: ["M3 18 2 7l5 4 5-7 5 7 5-4-1 11z", "M3 21h18"],
  heart: ["M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78L12 21.23l8.84-8.84a5.5 5.5 0 0 0 0-7.78z"],
  leaf: ["M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z", "M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"],
  flame: ["M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"],
  rocket: ["M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z", "M12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z", "M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0", "M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"],
  gift: ["M3 8h18v4H3z", "M12 8v13", "M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7", "M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5"],
};

/** The shop's token picture: the partner's upload, a built-in icon, or the coin. */
export function TokenIcon({ info, size = 12 }: { info: Pick<TokenInfo, "icon" | "icon_url"> | null | undefined; size?: number }) {
  if (info?.icon === "image" && info.icon_url) {
    return <img className="kk-tok-coin kk-tok-img" src={info.icon_url} width={size} height={size} alt="" />;
  }
  const paths = info?.icon ? ICON_PATHS[info.icon] : undefined;
  if (!paths) return <Coin size={size} />;
  return (
    <svg className="kk-tok-coin" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths.map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

export function Coin({ size = 12 }: { size?: number }) {
  return (
    <svg className="kk-tok-coin" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="7" fill="currentColor" opacity=".18" />
      <circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

/* ------------------------------------------------------------------ paying with tokens */

export type PayMethod = "card" | "tokens";

export type PayChoiceState = {
  /** The shop takes tokens for plans. */
  offered: boolean;
  signedIn: boolean;
  /** The wallet balance, once loaded (null: not signed in or not loaded). */
  balance: number | null;
  frozen: boolean;
  needed: number | null;
  enough: boolean;
  method: PayMethod;
  setMethod: (m: PayMethod) => void;
  /** The customer's sign-in, sent with a token payment. */
  token: string | null;
  info: TokenInfo | null;
};

/** Whether this checkout can be paid with tokens, and the customer's choice. */
export function usePayChoice(client: AccountClient, info: TokenInfo | null | undefined, total: number | null): PayChoiceState {
  const offered = !!info?.pay && info.wallets !== false;
  const token = client.live ? accountToken(client.slug) : offered ? "demo" : null;
  const [wallet, setWallet] = useState<{ balance: number; frozen: boolean } | null>(null);
  const [method, setMethod] = useState<PayMethod>("card");
  useEffect(() => {
    if (!offered || !token) return;
    if (!client.live) {
      setWallet({ balance: 40, frozen: false });
      return;
    }
    let on = true;
    client.call<{ balance: number; frozen: boolean }>("/account/wallet", { token })
      .then((w) => on && setWallet({ balance: w.balance, frozen: w.frozen }))
      .catch(() => on && setWallet(null));
    return () => { on = false; };
  }, [client, offered, token]);
  const needed = offered ? toTokens(total, info) : null;
  const enough = wallet != null && needed != null && !wallet.frozen && wallet.balance + 1e-9 >= needed;
  return {
    offered, signedIn: !!token, balance: wallet?.balance ?? null, frozen: !!wallet?.frozen, needed, enough,
    method: enough ? method : "card", setMethod, token, info: info ?? null,
  };
}

/** Card or tokens, at checkout. Renders nothing when the shop doesn't take tokens. */
export function PayChoice({ state, money, accountHref = "#/account" }: {
  state: PayChoiceState;
  /** The template's money formatter. */
  money: (amount: number, currency?: string | null) => string;
  /** The template's customer area (where the Wallet tab is). */
  accountHref?: string;
}) {
  const { info } = state;
  if (!state.offered || !info) return null;
  if (!state.signedIn) {
    return (
      <p className="kk-pay-hint">
        <TokenIcon info={info} size={14} /> Have {info.name}? <a href={accountHref}>Sign in</a> to pay with them.
      </p>
    );
  }
  const short = state.balance != null && state.needed != null && state.balance < state.needed;
  return (
    <div className="kk-pay" role="radiogroup" aria-label="How to pay">
      <button type="button" role="radio" aria-checked={state.method === "card"} className={state.method === "card" ? "on" : ""}
        onClick={() => state.setMethod("card")}>
        <span className="kk-pay-dot" />
        <span className="kk-pay-body"><strong>Card</strong><small>Pay on a secure page</small></span>
      </button>
      <button type="button" role="radio" aria-checked={state.method === "tokens"} className={state.method === "tokens" ? "on" : ""}
        disabled={!state.enough} onClick={() => state.setMethod("tokens")}>
        <span className="kk-pay-dot" />
        <span className="kk-pay-body">
          <strong>{info.name}{state.needed != null ? ` · ${fmtTokens(state.needed, info.symbol)}` : ""}</strong>
          <small>
            {state.balance == null ? "Checking your wallet…"
              : state.frozen ? "Your wallet is on hold."
              : `You have ${fmtTokens(state.balance, info.symbol)}`}
            {short && <> · <a href={`${accountHref}/wallet`} onClick={(e) => e.stopPropagation()}>Top up</a></>}
          </small>
        </span>
      </button>
      {state.method === "tokens" && state.needed != null && (
        <p className="kk-pay-note">
          {fmtTokens(state.needed, info.symbol)} ({money(state.needed * info.value, info.currency)}) come out of your wallet right away.
          {state.balance != null && ` ${fmtTokens(state.balance - state.needed, info.symbol)} left after.`}
        </p>
      )}
    </div>
  );
}

/** The Store API's answer to a checkout paid with tokens. */
export type TokenCheckout = { order_id: string; key: string; number: string; paid: boolean; tokens: number };

/** Errors from a token payment, as sentences for people. */
export function tokenPayError(status: number | null, detail: string | null): string {
  if (status === 401) return "Your sign-in has ended. Sign in again to pay with your wallet.";
  if (status === 429) return "Too many tries. Wait a minute and try again.";
  return detail || "The payment couldn't be made. Please try again.";
}
