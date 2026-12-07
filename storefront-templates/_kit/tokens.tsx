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
  name: string;
  symbol: string;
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
      <Coin />{prefix}{fmtTokens(n, info.symbol)}
    </span>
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
        <Coin size={14} /> Have {info.name.toLowerCase()}? <a href={accountHref}>Sign in</a> to pay with them.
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
