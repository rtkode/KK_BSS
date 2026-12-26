/** The customer area of a shop: sign in with an emailed code (no password; a new email signs up),
 *  then see your eSIMs and plans, your orders, your details and where to get help, and buy
 *  another plan. Talks to the Store API's /account calls (see the README).
 *
 *  React only, so every template can use it, including ones with their own store code: pass a
 *  `client` that calls the Store API. The markup uses `field` labels like the checkout and
 *  `kk-acc-*` classes; each template styles them. Buttons take the template's own classes. */
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { TokenIcon, fmtTokens, type TokenInfo } from "./tokens";

export type AccountClient = {
  /** False for the demo (sample data, nothing is sent). */
  live: boolean;
  /** The shop's slug: keeps one sign-in per shop. */
  slug: string;
  call: <T>(path: string, init?: { method?: string; body?: unknown; token?: string | null }) => Promise<T>;
  /** Thrown errors: the HTTP status, and a sentence for people when the server sent one. */
  status: (e: unknown) => number | null;
};

export type AccountService = {
  id: string;
  plan_name: string;
  service: "data" | "full";
  status: "pending_kyc" | "awaiting_stock" | "ready" | "active" | "expired" | "suspended" | "cancelled";
  status_note: string | null;
  iccid: string | null;
  data_mb: number | null;
  data_unlimited?: boolean;
  data_used_mb: number | null;
  voice_used_minutes?: number | null;
  sms_used?: number | null;
  last_used_at?: string | null;
  voice_minutes: number | null;
  sms_count: number | null;
  validity_days: number | null;
  countries: number;
  issued_at: string | null;
  activated_at: string | null;
  expires_at: string | null;
  days_left: number | null;
  order_number: string | null;
  billing_type: string;
  renews_at: string | null;
  can_resend: boolean;
};

export type AccountOrder = {
  id: string;
  key: string;
  number: string;
  status: string;
  fulfilment: string | null;
  plan_name: string;
  data: string | null;
  validity_days: number | null;
  total: number | null;
  currency: string;
  promo_code: string | null;
  mode: "test" | "live";
  created_at: string | null;
  paid_at: string | null;
  /** "tokens" when paid from the token wallet (`tokens` says how many). */
  paid_with?: "card" | "tokens" | "split";
  /** What the card paid (the total, less the wallet's part for "split"). */
  card_amount?: number | null;
  tokens?: number | null;
};

export type WalletEntry = {
  id: number;
  kind: "top_up" | "bonus" | "purchase" | "refund" | "reversal" | "adjustment";
  tokens: number;
  balance_after: number;
  amount: number | null;
  currency: string | null;
  /** A paid top-up's receipt (a page to print or save as PDF). */
  receipt_url?: string | null;
  reference: string | null;
  description: string | null;
  mode: "test" | "live";
  created_at: string | null;
};

/** The customer's token wallet (only when the shop has tokens on). */
export type Wallet = {
  balance: number;
  /** Tokens kept aside for a card payment in progress (wallet + card), and what is free. */
  held?: number;
  available?: number;
  value: number;
  currency: string;
  topped_up: number;
  spent: number;
  frozen: boolean;
  entries: WalletEntry[];
  more: boolean;
  token: TokenInfo;
};

export type TopUp = {
  id: string; number: string; status: "pending" | "paid" | "failed" | "expired" | "cancelled" | "refunded";
  tokens: number; bonus: number; amount: number; currency: string; mode: "test" | "live";
  created_at: string | null; paid_at: string | null; checkout_url: string | null; balance?: number;
  receipt_url?: string | null;
};

export type Account = {
  /** The token wallet, when the shop has tokens on. */
  wallet?: Wallet | null;
  customer: { email: string; first_name: string | null; last_name: string | null; phone: string | null; name: string;
    marketing_opt_in: boolean; kyc_status: string; since: string | null };
  services: AccountService[];
  orders: AccountOrder[];
  help: { shop_name: string; support_email: string | null };
};

/* ------------------------------------------------------------------ the session */

const memory = new Map<string, string>();
const keyOf = (slug: string) => `kk-account:${slug}`;

/** On the platform's address (/s/<shop>/) the page is sandboxed: nothing it stores survives a
 *  refresh. The server keeps the sign-in in a cookie of the shop's pages instead, and hands it
 *  back in a tag on the next page load. */
const sandboxPath = (() => {
  if (typeof window === "undefined") return null;
  try {
    void window.localStorage;
    return null;
  } catch {
    return window.location.pathname.match(/^\/s\/[^/]+\//)?.[0] ?? null;
  }
})();

let kept: { token: string; email: string | null } | null = (() => {
  if (!sandboxPath) return null;
  const tag = document.querySelector<HTMLMetaElement>('meta[name="kk-signed-in"]');
  const found = tag?.content ? { token: tag.content, email: tag.dataset.email ?? null } : null;
  tag?.remove();
  return found;
})();

/** Remember (or, with null, forget) the sign-in for the next page load. A form, since a sandboxed
 *  page's own calls can't set cookies; the server answers "no content", so the page stays. */
function keepSignedIn(token: string | null) {
  kept = null;
  if (!sandboxPath || window.top !== window) return;
  const form = document.createElement("form");
  form.method = "POST";
  form.action = `${sandboxPath}signed-in`;
  form.hidden = true;
  const field = document.createElement("input");
  field.name = "token";
  field.value = token ?? "";
  form.append(field);
  document.body.append(form);
  form.submit();
  form.remove();
}

function readToken(slug: string): string | null {
  try {
    const v = window.localStorage.getItem(keyOf(slug));
    if (v) return v;
  } catch {
    /* storage blocked (sandboxed page): memory only */
  }
  return memory.get(slug) ?? kept?.token ?? null;
}

function writeToken(slug: string, token: string | null) {
  if (token) memory.set(slug, token);
  else memory.delete(slug);
  try {
    if (token) window.localStorage.setItem(keyOf(slug), token);
    else window.localStorage.removeItem(keyOf(slug));
  } catch {
    keepSignedIn(token); // storage blocked
  }
  window.dispatchEvent(new Event("kk-account"));
}

/** The signed-in customer's session for this shop (sent with a checkout paid from the wallet). */
export const accountToken = (slug: string): string | null => readToken(slug);

/** Back from the payment page with a one-time key (?resume=<key>) that signs the customer in
 *  again: a sandboxed shop page keeps nothing once it is left. Read once, taken out of the address. */
let resumeKey: string | null = (() => {
  try {
    const url = new URL(window.location.href);
    const key = url.searchParams.get("resume");
    if (!key) return null;
    url.searchParams.delete("resume");
    window.history.replaceState(null, "", url.toString());
    return key;
  } catch {
    return null;
  }
})();
let resuming: Promise<(Account & { token: string }) | null> | null = null;

/** Sign back in with the key from the address (once, shared by everyone asking). */
function resumeSession(client: AccountClient): Promise<(Account & { token: string }) | null> {
  if (!resuming) {
    const key = resumeKey;
    resumeKey = null;
    resuming = !key || !client.live || readToken(client.slug)
      ? Promise.resolve(null)
      : client.call<Account & { token: string }>("/account/resume", { method: "POST", body: { key } })
        .then((a) => {
          writeToken(client.slug, a.token);
          rememberEmail(client.slug, a.customer.email);
          return a;
        })
        .catch(() => null);
  }
  return resuming;
}

/** Back from paying for a top-up (?topup=<id>, &cancelled=1): read once when the page loads,
 *  taken out of the address; the customer area shows the tokens arriving, then the dashboard. */
const topUpReturn = (() => {
  try {
    const url = new URL(window.location.href);
    const id = url.searchParams.get("topup");
    if (!id) return null;
    const cancelled = !!url.searchParams.get("cancelled");
    for (const k of ["topup", "cancelled"]) url.searchParams.delete(k);
    url.hash = "#/account";
    window.history.replaceState(null, "", url.toString());
    return { id, cancelled };
  } catch {
    return null;
  }
})();
let topUpSeen = false;

/** Whether someone is signed in to this shop (for a "Sign in" / "My account" link). */
export function useSignedIn(slug: string): boolean {
  const [on, setOn] = useState(() => !!readToken(slug));
  useEffect(() => {
    const f = () => setOn(!!readToken(slug));
    window.addEventListener("kk-account", f);
    window.addEventListener("storage", f);
    return () => { window.removeEventListener("kk-account", f); window.removeEventListener("storage", f); };
  }, [slug]);
  return on;
}

/** The signed-in customer's token balance, for a chip in the shop's header (null: not signed in,
 *  tokens off, or not loaded). Reloads when someone signs in or out and when the tab comes back. */
export function useWalletBalance(client: AccountClient): { balance: number; available: number; token: TokenInfo } | null {
  const signedIn = useSignedIn(client.slug);
  const [w, setW] = useState<{ balance: number; available: number; token: TokenInfo } | null>(null);
  useEffect(() => { if (resumeKey && client.live) void resumeSession(client); }, [client]);
  useEffect(() => {
    if (!client.live) {
      setW(signedIn ? { balance: DEMO.wallet!.balance, available: DEMO.wallet!.balance, token: DEMO.wallet!.token } : null);
      return;
    }
    const token = readToken(client.slug);
    if (!signedIn || !token) { setW(null); return; }
    let on = true;
    const load = () => client.call<Wallet & { available?: number }>("/account/wallet", { token })
      .then((x) => on && setW({ balance: x.balance, available: x.available ?? x.balance, token: x.token }))
      .catch(() => on && setW(null));
    void load();
    const again = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", again);
    window.addEventListener("kk-wallet", again);
    return () => { on = false; document.removeEventListener("visibilitychange", again); window.removeEventListener("kk-wallet", again); };
  }, [client, signedIn]);
  return w;
}

/** The balance chip for the shop's header: the token picture and the balance, linking to the
 *  wallet. Renders nothing unless a signed-in customer has a wallet. */
export function WalletChip({ client, href = "#/account/wallet", className }: { client: AccountClient; href?: string; className?: string }) {
  const w = useWalletBalance(client);
  if (!w) return null;
  return (
    <a className={`kk-wallet-chip${className ? ` ${className}` : ""}`} href={href} title={`Your ${w.token.name} balance`}>
      <TokenIcon info={w.token} size={15} /><span>{fmtTokens(w.balance, w.token.symbol)}</span>
    </a>
  );
}

/** The signed-in customer's email, to fill in at checkout. */
export function signedInEmail(slug: string): string | null {
  try {
    return window.localStorage.getItem(`${keyOf(slug)}:email`);
  } catch {
    return memory.get(`${slug}:email`) ?? kept?.email ?? null;
  }
}

function rememberEmail(slug: string, email: string | null) {
  if (email) memory.set(`${slug}:email`, email);
  else memory.delete(`${slug}:email`);
  try {
    if (email) window.localStorage.setItem(`${keyOf(slug)}:email`, email);
    else window.localStorage.removeItem(`${keyOf(slug)}:email`);
  } catch {
    /* storage blocked */
  }
}

/* ------------------------------------------------------------------ demo data */

const DEMO: Account = {
  customer: { email: "you@example.com", first_name: "Asha", last_name: "Verma", phone: null, name: "Asha Verma",
    marketing_opt_in: false, kyc_status: "none", since: new Date(Date.now() - 86400e3 * 40).toISOString() },
  services: [
    { id: "s1", plan_name: "Japan 5 GB", service: "data", status: "active", status_note: null, iccid: "8944500102198304826",
      data_mb: 5120, data_used_mb: 1830, voice_minutes: null, sms_count: null, validity_days: 30, countries: 1,
      issued_at: new Date(Date.now() - 86400e3 * 9).toISOString(), activated_at: new Date(Date.now() - 86400e3 * 8).toISOString(),
      expires_at: new Date(Date.now() + 86400e3 * 22).toISOString(), days_left: 22, order_number: "DEMO-7K3M9Q",
      billing_type: "one_time", renews_at: null, can_resend: true },
    { id: "s2", plan_name: "Europe 3 GB", service: "data", status: "expired", status_note: null, iccid: "8944500102198300117",
      data_mb: 3072, data_used_mb: 3072, voice_minutes: null, sms_count: null, validity_days: 15, countries: 39,
      issued_at: new Date(Date.now() - 86400e3 * 40).toISOString(), activated_at: new Date(Date.now() - 86400e3 * 38).toISOString(),
      expires_at: new Date(Date.now() - 86400e3 * 23).toISOString(), days_left: 0, order_number: "DEMO-2P8Q1A",
      billing_type: "one_time", renews_at: null, can_resend: false },
  ],
  orders: [
    { id: "demo", key: "demo", number: "DEMO-7K3M9Q", status: "paid", fulfilment: "delivered", plan_name: "Japan 5 GB", data: "5 GB",
      validity_days: 30, total: 12, currency: "USD", promo_code: null, mode: "test", created_at: new Date(Date.now() - 86400e3 * 9).toISOString(),
      paid_at: new Date(Date.now() - 86400e3 * 9).toISOString() },
    { id: "demo2", key: "demo", number: "DEMO-2P8Q1A", status: "paid", fulfilment: "delivered", plan_name: "Europe 3 GB", data: "3 GB",
      validity_days: 15, total: 9.5, currency: "USD", promo_code: "WELCOME10", mode: "test", created_at: new Date(Date.now() - 86400e3 * 40).toISOString(),
      paid_at: new Date(Date.now() - 86400e3 * 40).toISOString() },
  ],
  help: { shop_name: "Demo Mobile", support_email: "help@example.com" },
  wallet: {
    balance: 40, value: 40, currency: "USD", topped_up: 57, spent: 17, frozen: false, more: false,
    token: { name: "Credits", symbol: "CR", value: 1, currency: "USD", decimals: 0, pay: true, show_prices: true, wallets: true,
      packs: [{ tokens: 10, bonus: 0, price: 10 }, { tokens: 25, bonus: 2, price: 25 }, { tokens: 50, bonus: 6, price: 50 }],
      custom: { min: 5, max: 200 }, max_balance: null },
    entries: [
      { id: 4, kind: "purchase", tokens: -12, balance_after: 40, amount: 12, currency: "USD", reference: "DEMO-7K3M9Q", description: "Japan 5 GB", mode: "test", created_at: new Date(Date.now() - 86400e3 * 9).toISOString() },
      { id: 3, kind: "bonus", tokens: 2, balance_after: 52, amount: null, currency: null, reference: "TU-4F2K", description: "Bonus with the 25 pack", mode: "test", created_at: new Date(Date.now() - 86400e3 * 12).toISOString() },
      { id: 2, kind: "top_up", tokens: 25, balance_after: 50, amount: 25, currency: "USD", reference: "TU-4F2K", description: "Top-up", mode: "test", created_at: new Date(Date.now() - 86400e3 * 12).toISOString() },
      { id: 1, kind: "top_up", tokens: 30, balance_after: 25, amount: 30, currency: "USD", reference: "TU-1A9C", description: "Top-up", mode: "test", created_at: new Date(Date.now() - 86400e3 * 30).toISOString() },
    ],
  },
};

/* ------------------------------------------------------------------ helpers */

const STATUS: Record<AccountService["status"], [string, "ok" | "wait" | "off"]> = {
  active: ["Active", "ok"],
  ready: ["Ready to install", "ok"],
  pending_kyc: ["Checking your details", "wait"],
  awaiting_stock: ["Being prepared", "wait"],
  suspended: ["Paused", "wait"],
  expired: ["Ended", "off"],
  cancelled: ["Cancelled", "off"],
};

export function fmtData(mb: number | null): string {
  if (mb == null) return "—";
  return mb >= 1024 ? `${+(mb / 1024).toFixed(2)} GB` : `${Math.round(mb)} MB`;
}

const day = (s: string | null) => (s ? new Date(s).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—");

function money(n: number | null, currency: string): string {
  if (n == null) return "—";
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(n);
  } catch {
    return `${n.toFixed(2)} ${currency}`;
  }
}

/* ------------------------------------------------------------------ the area */

type Classes = {
  /** The template's main button, e.g. "pill" or "btn". */
  button: string;
  /** A quieter button. */
  ghost: string;
};

/** The shop the customer signs in to: its name (and help address) on the sign-in step, so the
 *  page says whose account this is. */
export type ShopBrand = { name: string; support_email?: string | null };

/** One more tab in the customer area, such as mobile plans (_kit/mvno.tsx). */
export type AccountTab = { key: string; label: string; render: (token: string | null) => ReactNode };

export function CustomerArea({ client, onBuy, classes, orderHref, brand, extra, travel = true }: {
  client: AccountClient;
  /** A tab of the shop's own. Opened by #/account/<key>, and first when the shop sells no travel plans. */
  extra?: AccountTab | null;
  /** False: the shop sells no travel eSIMs, so their tabs show only to customers who have some. */
  travel?: boolean;
  /** The shop's name and help address for the sign-in step. */
  brand?: ShopBrand;
  /** Go to the plans (buy another plan). */
  onBuy: () => void;
  classes: Classes;
  /** The template's order page link for an order, if it has one. */
  orderHref?: (o: AccountOrder) => string;
}) {
  const [token, setToken] = useState<string | null>(() => (client.live ? readToken(client.slug) : null));
  const [account, setAccount] = useState<Account | null>(null);
  const [demoIn, setDemoIn] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resumingNow, setResumingNow] = useState(() => client.live && !token && !!(resumeKey || resuming));

  const load = useCallback(async (t: string) => {
    setLoading(true);
    try {
      setAccount(await client.call<Account>("/account", { token: t }));
    } catch (e) {
      if (client.status(e) === 401 || client.status(e) === 404) {
        writeToken(client.slug, null);
        setToken(null);
      }
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    if (client.live && token) void load(token);
  }, [client.live, token, load]);

  // Back from the payment page: signed in again with the key in the address.
  useEffect(() => {
    if (!resumingNow) return;
    let on = true;
    void resumeSession(client).then((a) => {
      if (!on) return;
      if (a) { setToken(a.token); setAccount(a); }
      setResumingNow(false);
    });
    return () => { on = false; };
  }, [client, resumingNow]);

  const signedIn = (t: string, a: Account) => {
    writeToken(client.slug, t);
    rememberEmail(client.slug, a.customer.email);
    setToken(t);
    setAccount(a);
  };
  const signOut = async () => {
    if (client.live && token) await client.call("/account/sign-out", { method: "POST", token }).catch(() => undefined);
    writeToken(client.slug, null);
    rememberEmail(client.slug, null);
    setToken(null);
    setAccount(null);
    setDemoIn(false);
  };

  if (!client.live) {
    return demoIn
      ? <AccountView account={DEMO} client={client} token={null} classes={classes} onBuy={onBuy} onSignOut={signOut} onChange={() => undefined} orderHref={orderHref} extra={extra} travel={travel} />
      : <SignIn client={client} classes={classes} brand={brand} onDone={() => setDemoIn(true)} />;
  }
  if (!token && resumingNow) return <div className="kk-acc"><p className="kk-acc-muted">Signing you back in…</p></div>;
  if (!token) return <SignIn client={client} classes={classes} brand={brand} onDone={signedIn} />;
  if (!account) return <div className="kk-acc"><p className="kk-acc-muted">{loading ? "Loading your account…" : "Couldn’t load your account. Please try again."}</p></div>;
  return (
    <>
      {topUpReturn && !topUpSeen && account.wallet && (
        <TopUpArrival client={client} token={token} account={account} onChange={setAccount} classes={classes} />
      )}
      <AccountView account={account} client={client} token={token} classes={classes} onBuy={onBuy} onSignOut={signOut} onChange={setAccount} orderHref={orderHref} extra={extra} travel={travel} />
    </>
  );
}

/** Signed back in after a payment page, for parts of a shop outside the customer area. */
export const resumeAccount = (client: AccountClient) => resumeSession(client);

/** The sign-in step on its own, for a page that needs a customer before it can go on. */
export function AccountSignIn({ client, classes, brand, onDone }: {
  client: AccountClient; classes: Classes; brand?: ShopBrand; onDone?: (a: Account) => void;
}) {
  return (
    <SignIn client={client} classes={classes} brand={brand} onDone={(t, a) => {
      if (client.live) {
        writeToken(client.slug, t);
        rememberEmail(client.slug, a.customer.email);
      }
      onDone?.(a);
    }} />
  );
}

/* ------------------------------------------------------------------ sign in */

function SignIn({ client, classes, brand, onDone }: {
  client: AccountClient; classes: Classes; brand?: ShopBrand; onDone: (token: string, a: Account) => void;
}) {
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  const fail = (e: unknown, fallback: string) => {
    const s = client.status(e);
    setError(e instanceof Error && e.message && !e.message.startsWith("Store API") ? e.message
      : s === 429 ? "Too many tries. Wait a minute and try again." : fallback);
  };

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    setError("");
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError("Enter your email address.");
    setBusy(true);
    try {
      if (client.live) await client.call("/account/code", { method: "POST", body: { email: email.trim() } });
      setStep("code");
      setNote(`We’ve sent a 6-digit code to ${email.trim()}. It works for 10 minutes.`);
    } catch (err) {
      fail(err, "The code couldn’t be sent. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (code.replace(/\D/g, "").length !== 6) return setError("Enter the 6-digit code from the email.");
    setBusy(true);
    try {
      if (!client.live) return onDone("demo", DEMO);
      const r = await client.call<Account & { token: string }>("/account/verify", {
        method: "POST", body: { email: email.trim(), code, first_name: first || null, last_name: last || null },
      });
      onDone(r.token, r);
    } catch (err) {
      fail(err, "That code didn’t work. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="kk-acc kk-acc-signin">
      <h2 className="kk-acc-title">
        {step === "code" ? "Check your email" : brand?.name ? `Sign in to ${brand.name}` : "Sign in or create an account"}
      </h2>
      <p className="kk-acc-muted">
        {step === "code" ? note : brand?.name
          ? `We’ll email you a code, so there’s no password to remember. New to ${brand.name}? The same steps create your account.`
          : "No password needed: we’ll email you a code. See your eSIMs, buy another plan and find your orders."}
      </p>
      {step === "email" ? (
        <form onSubmit={send}>
          <label className="field"><span>Email address</span>
            <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
          </label>
          {error && <p className="kk-acc-error" role="alert">{error}</p>}
          <button className={classes.button} disabled={busy}>{busy ? "Sending…" : "Email me a code"}</button>
          {brand?.support_email && (
            <p className="kk-acc-muted kk-acc-small kk-acc-help-line">
              Trouble signing in? <a href={`mailto:${brand.support_email}`}>{brand.support_email}</a>
            </p>
          )}
        </form>
      ) : (
        <form onSubmit={verify}>
          <label className="field"><span>6-digit code</span>
            <input inputMode="numeric" autoComplete="one-time-code" required maxLength={7} value={code}
              onChange={(e) => setCode(e.target.value.replace(/[^\d ]/g, ""))} placeholder="123456" className="kk-acc-code" />
          </label>
          <details className="kk-acc-new">
            <summary>New here? Add your name (optional)</summary>
            <div className="kk-row">
              <label className="field"><span>First name</span><input autoComplete="given-name" value={first} onChange={(e) => setFirst(e.target.value)} /></label>
              <label className="field"><span>Last name</span><input autoComplete="family-name" value={last} onChange={(e) => setLast(e.target.value)} /></label>
            </div>
          </details>
          {error && <p className="kk-acc-error" role="alert">{error}</p>}
          <button className={classes.button} disabled={busy}>{busy ? "Checking…" : "Sign in"}</button>
          <p className="kk-acc-muted kk-acc-small">
            No email? Check your spam folder, or{" "}
            <button type="button" className="kk-acc-link" onClick={() => void send()} disabled={busy}>send a new code</button>
            {" "}·{" "}
            <button type="button" className="kk-acc-link" onClick={() => { setStep("email"); setCode(""); setError(""); }}>use another email</button>
          </p>
        </form>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ top-up arrival */

const reducedMotion = () => {
  try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch { return false; }
};

/** A number counting from one value to another (eased), for the balance as tokens arrive. */
function useCountUp(from: number, to: number, run: boolean, ms = 1600): number {
  const [n, setN] = useState(from);
  useEffect(() => {
    if (!run) { setN(from); return; }
    if (reducedMotion()) { setN(to); return; }
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      setN(from + (to - from) * e);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [from, to, run, ms]);
  return n;
}

/** Back from paying for a top-up: confirms the payment, shows the tokens flying into the
 *  wallet while the balance counts up, then hands over to the account's dashboard. */
function TopUpArrival({ client, token, account, onChange, classes }: {
  client: AccountClient; token: string; account: Account; onChange: (a: Account) => void; classes: Classes;
}) {
  const ret = topUpReturn!;
  const info = account.wallet!.token;
  const [t, setT] = useState<TopUp | null>(null);
  const [failed, setFailed] = useState(false);
  const [phase, setPhase] = useState<"wait" | "fly" | "done" | "off" | "closing">(ret.cancelled ? "off" : "wait");
  const [after, setAfter] = useState<number | null>(null);
  const [open, setOpen] = useState(true);
  const added = t ? t.tokens + t.bonus : 0;
  const end = after ?? (t?.balance ?? account.wallet!.balance);
  const shown = useCountUp(Math.max(0, end - added), end, phase === "fly" || phase === "done");

  const close = useCallback(() => {
    topUpSeen = true;
    setPhase("closing");
    window.setTimeout(() => setOpen(false), 350);
  }, []);

  // Check the top-up, again every 2 s while the payment is being confirmed.
  useEffect(() => {
    let tries = 0;
    let stop = false;
    const load = () => {
      client.call<TopUp>(`/account/wallet/top-ups/${encodeURIComponent(ret.id)}`, { token }).then((x) => {
        if (stop) return;
        setT(x);
        if (x.status === "pending" && !ret.cancelled && tries++ < 20) window.setTimeout(load, 2000);
        else if (x.status === "paid") {
          setPhase("fly");
          void client.call<Account>("/account", { token }).then((a) => {
            if (stop) return;
            setAfter(a.wallet?.balance ?? null);
            onChange(a);
          }).catch(() => undefined);
          window.dispatchEvent(new Event("kk-wallet"));
        } else setPhase("off");
      }).catch(() => { if (!stop) { setFailed(true); setPhase("off"); } });
    };
    load();
    return () => { stop = true; };
  }, [client, token, ret, onChange]);

  // The coins land, the balance settles, then the dashboard.
  useEffect(() => {
    if (phase === "fly") {
      const a = window.setTimeout(() => setPhase("done"), reducedMotion() ? 200 : 2000);
      return () => window.clearTimeout(a);
    }
    if (phase === "done") {
      const b = window.setTimeout(close, 2200);
      return () => window.clearTimeout(b);
    }
  }, [phase, close]);

  if (!open) return null;
  const paid = phase === "fly" || phase === "done" || (phase === "closing" && t?.status === "paid");
  const coins = Array.from({ length: Math.min(12, Math.max(5, Math.round(added / 10))) }, (_, i) => i);
  return (
    <div className={`kk-arrive${phase === "closing" ? " is-closing" : ""}`} role="dialog" aria-modal="true" aria-live="polite"
      aria-label={paid ? `${fmtTokens(added, info.symbol)} added to your wallet` : "Your top-up"}>
      <div className="kk-arrive-card">
        {!paid && phase !== "off" && !(phase === "closing") && (
          <>
            <div className="kk-arrive-spin" aria-hidden="true" />
            <h3 className="kk-arrive-title">Confirming your payment…</h3>
            <p className="kk-acc-muted">This takes a few seconds. Please keep this page open.</p>
          </>
        )}
        {(phase === "off" || (phase === "closing" && t?.status !== "paid")) && (
          <>
            <div className="kk-arrive-icon is-off" aria-hidden="true">!</div>
            <h3 className="kk-arrive-title">{ret.cancelled ? "Top-up cancelled" : failed ? "We couldn’t check your top-up" : t?.status === "pending" ? "Still confirming your payment" : "The top-up didn’t go through"}</h3>
            <p className="kk-acc-muted">
              {ret.cancelled || (t && t.status !== "pending") ? "No money was taken." : "Your tokens arrive in your wallet as soon as the payment is confirmed."}
            </p>
            <button type="button" className={classes.button} onClick={close}>Go to my account</button>
          </>
        )}
        {paid && t && (
          <>
            <div className="kk-arrive-ok" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg></div>
            <h3 className="kk-arrive-title">Payment successful</h3>
            <p className="kk-acc-muted kk-acc-small">Top-up {t.number} · {money(t.amount, t.currency)}</p>
            <div className="kk-arrive-stage" aria-hidden="true">
              <div className="kk-arrive-from"><span>{money(t.amount, t.currency)}</span></div>
              <div className="kk-arrive-path">
                {coins.map((i) => (
                  <span key={i} className="kk-arrive-coin" style={{ animationDelay: `${i * 110}ms` }}>
                    <TokenIcon info={info} size={18} />
                  </span>
                ))}
              </div>
              <div className={`kk-arrive-wallet${phase === "done" ? " is-full" : ""}`}><TokenIcon info={info} size={30} /></div>
            </div>
            <p className="kk-arrive-plus">+{fmtTokens(added, info.symbol)}{t.bonus > 0 ? <span> ({fmtTokens(t.bonus)} free)</span> : null}</p>
            <p className="kk-arrive-balance">{fmtTokens(Math.round(shown * 100) / 100, info.symbol)}</p>
            <p className="kk-acc-muted kk-acc-small">Your new balance</p>
            <button type="button" className={classes.ghost} onClick={close}>{phase === "done" ? "Go to my account" : "Skip"}</button>
            {t.receipt_url && <p className="kk-acc-small kk-arrive-receipt"><a className="kk-acc-link" href={t.receipt_url} target="_blank" rel="noopener">View receipt</a></p>}
          </>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ signed in */

type Tab = string;

/** The tab an address asks for: #/account/<tab>, or /account?tab=<tab> on a shop with real addresses. */
const askedTab = (): Tab =>
  window.location.hash.match(/^#\/account\/([a-z]+)/)?.[1] ?? new URLSearchParams(window.location.search).get("tab") ?? "";

function AccountView({ account, client, token, classes, onBuy, onSignOut, onChange, orderHref, extra, travel }: {
  extra?: AccountTab | null; travel: boolean;
  account: Account; client: AccountClient; token: string | null; classes: Classes;
  onBuy: () => void; onSignOut: () => void; onChange: (a: Account) => void; orderHref?: (o: AccountOrder) => string;
}) {
  const c = account.customer;
  const w = account.wallet;
  const current = account.services.filter((s) => !["expired", "cancelled"].includes(s.status));
  const past = account.services.filter((s) => ["expired", "cancelled"].includes(s.status));
  const own: [Tab, string][] = extra ? [[extra.key, extra.label]] : [];
  const esims: [Tab, string][] = travel || account.services.length > 0 ? [["esims", "My eSIMs"]] : [];
  const orders: [Tab, string][] = travel || account.orders.length > 0 ? [["orders", "Orders"]] : [];
  const tabs: [Tab, string][] = [...(travel ? [...esims, ...own] : [...own, ...esims]), ...(w ? [["wallet", w.token.name] as [Tab, string]] : []),
    ...orders, ["profile", "My details"], ["help", "Help"]];
  const [tab, setTab] = useState<Tab>(() => {
    const asked = askedTab();
    return tabs.some(([k]) => k === asked) ? asked : tabs[0][0];
  });
  return (
    <div className="kk-acc">
      <div className="kk-acc-head">
        <div>
          <h2 className="kk-acc-title">Hello{c.first_name ? `, ${c.first_name}` : ""}</h2>
          <p className="kk-acc-muted">{c.email}</p>
        </div>
        {w && (
          <button type="button" className="kk-acc-balance" onClick={() => setTab("wallet")}>
            <TokenIcon info={w.token} size={16} /><span>{fmtTokens(w.balance, w.token.symbol)}</span>
          </button>
        )}
        <div className="kk-acc-actions">
          <button className={classes.button} onClick={onBuy}>Buy another plan</button>
          <button className={classes.ghost} onClick={onSignOut}>Sign out</button>
        </div>
      </div>
      <nav className="kk-acc-tabs" role="tablist">
        {tabs.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>
            {label}{k === "esims" && current.length > 0 ? ` (${current.length})` : ""}
          </button>
        ))}
      </nav>

      {tab === "esims" && (
        <div className="kk-acc-list">
          {account.services.length === 0 && (
            <Empty text="No eSIMs yet. Pick a plan for your next trip and it will show here." action={<button className={classes.button} onClick={onBuy}>Browse plans</button>} />
          )}
          {current.map((s) => <EsimCard key={s.id} s={s} client={client} token={token} classes={classes} />)}
          {past.length > 0 && <h3 className="kk-acc-sub">Past plans</h3>}
          {past.map((s) => <EsimCard key={s.id} s={s} client={client} token={token} classes={classes} />)}
        </div>
      )}

      {extra && tab === extra.key && extra.render(token)}

      {tab === "wallet" && w && <WalletView wallet={w} account={account} client={client} token={token} classes={classes} onChange={onChange} />}

      {tab === "orders" && (
        <div className="kk-acc-list">
          {account.orders.length === 0 && <Empty text="No orders yet." />}
          {account.orders.map((o) => (
            <div key={o.id} className="kk-acc-card kk-acc-order">
              <div>
                <strong>{o.plan_name}</strong>
                <span className="kk-acc-muted"> · {o.number}</span>
                <div className="kk-acc-muted kk-acc-small">{day(o.paid_at ?? o.created_at)}{o.promo_code ? ` · code ${o.promo_code}` : ""}{o.mode === "test" ? " · test payment" : ""}</div>
              </div>
              <div className="kk-acc-right">
                <strong>{o.paid_with === "tokens" && o.tokens != null && w ? fmtTokens(o.tokens, w.token.symbol)
                  : o.paid_with === "split" && o.tokens != null && w ? `${fmtTokens(o.tokens, w.token.symbol)} + ${money(o.card_amount ?? 0, o.currency)}`
                  : money(o.total, o.currency)}</strong>
                <div className={`kk-acc-badge is-${o.status === "paid" ? "ok" : o.status === "pending" ? "wait" : "off"}`}>
                  {o.status === "paid" ? "Paid" : o.status === "refunded" ? "Refunded" : o.status === "pending" ? "Not paid" : o.status}
                </div>
                {orderHref && client.live && <a className="kk-acc-link kk-acc-small" href={orderHref(o)}>View</a>}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === "profile" && <Profile account={account} client={client} token={token} classes={classes} onChange={onChange} />}

      {tab === "help" && (
        <div className="kk-acc-help">
          {esims.length > 0 && <h3 className="kk-acc-sub">Getting connected</h3>}
          {esims.length > 0 && <ul>
            <li><b>Install before you travel.</b> Open the eSIM email on another screen and scan the QR code with your phone, while you have Wi-Fi.</li>
            <li><b>Switch it on when you land.</b> Choose the eSIM for mobile data and turn on data roaming for it.</li>
            <li><b>Not connecting?</b> Restart your phone, check data roaming is on, and pick a network by hand in your mobile settings.</li>
            <li><b>Lost the email?</b> Use “Email my eSIM again” on the plan in My eSIMs.</li>
            <li><b>Validity</b> starts when the eSIM first connects, not when you buy it.</li>
          </ul>}
          <h3 className="kk-acc-sub">Still need help?</h3>
          <p>
            {account.help.support_email
              ? <>Write to <a href={`mailto:${account.help.support_email}`}>{account.help.support_email}</a> with your order number, and the {account.help.shop_name} team will help.</>
              : <>Reply to your order email with your order number, and the {account.help.shop_name} team will help.</>}
          </p>
        </div>
      )}
    </div>
  );
}

function Empty({ text, action }: { text: string; action?: ReactNode }) {
  return <div className="kk-acc-card kk-acc-empty"><p className="kk-acc-muted">{text}</p>{action}</div>;
}

function EsimCard({ s, client, token, classes }: { s: AccountService; client: AccountClient; token: string | null; classes: Classes }) {
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [label, tone] = STATUS[s.status] ?? [s.status, "off"];
  // Used so far, from the networks' usage files (a plan can be in use before its status says so).
  const shown = s.data_used_mb != null && s.status !== "cancelled";
  const used = shown && s.data_mb && !s.data_unlimited ? Math.min(100, (s.data_used_mb! / s.data_mb) * 100) : null;
  const resend = async () => {
    setBusy(true);
    setMsg("");
    try {
      if (!client.live) setMsg("We’ve emailed your eSIM to you@example.com.");
      else setMsg((await client.call<{ message: string }>(`/account/services/${s.id}/resend`, { method: "POST", token })).message);
    } catch (e) {
      setMsg(e instanceof Error && e.message && !e.message.startsWith("Store API") ? e.message : "It couldn’t be sent. Please try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`kk-acc-card kk-acc-esim is-${tone}`}>
      <div className="kk-acc-esim-top">
        <div>
          <strong className="kk-acc-plan">{s.plan_name}</strong>
          <div className="kk-acc-muted kk-acc-small">
            {s.service === "full" ? "Data, calls and texts" : "Data only"}
            {s.countries > 1 ? ` · ${s.countries} countries` : ""}
            {s.order_number ? ` · order ${s.order_number}` : ""}
          </div>
        </div>
        <span className={`kk-acc-badge is-${tone}`}>{label}</span>
      </div>
      {s.status_note && <p className="kk-acc-muted kk-acc-small">{s.status_note}</p>}
      {used != null && (
        <div className="kk-acc-meter" aria-label={`${fmtData(s.data_used_mb)} of ${fmtData(s.data_mb)} used`}>
          <div style={{ width: `${used}%` }} />
        </div>
      )}
      <dl className="kk-acc-facts">
        <div><dt>Data</dt><dd>{!shown ? (s.data_unlimited ? "Unlimited" : fmtData(s.data_mb)) : s.data_unlimited ? `${fmtData(s.data_used_mb)} used, unlimited` : `${fmtData(s.data_used_mb)} of ${fmtData(s.data_mb)} used`}</dd></div>
        {s.service === "full" && <div><dt>Calls / texts</dt><dd>{shown && s.voice_used_minutes != null
          ? `${Math.ceil(s.voice_used_minutes)} of ${s.voice_minutes ?? 0} min · ${s.sms_used ?? 0} of ${s.sms_count ?? 0} SMS used` : `${s.voice_minutes ?? 0} min · ${s.sms_count ?? 0} SMS`}</dd></div>}
        {shown && s.last_used_at && <div><dt>Last used</dt><dd>{day(s.last_used_at)}</dd></div>}
        <div><dt>{s.status === "active" ? "Ends" : s.status === "expired" ? "Ended" : "Valid for"}</dt>
          <dd>{s.expires_at ? `${day(s.expires_at)}${s.status === "active" && s.days_left != null ? ` (${s.days_left} days left)` : ""}` : s.validity_days ? `${s.validity_days} days from first use` : "—"}</dd></div>
        {s.iccid && <div><dt>ICCID</dt><dd className="kk-acc-mono">{s.iccid}</dd></div>}
        {s.billing_type === "recurring" && s.renews_at && <div><dt>Renews</dt><dd>{day(s.renews_at)}</dd></div>}
      </dl>
      {s.can_resend && (
        <div className="kk-acc-row-actions">
          <button className={classes.ghost} onClick={resend} disabled={busy}>{busy ? "Sending…" : "Email my eSIM again"}</button>
          {msg && <span className="kk-acc-muted kk-acc-small" role="status">{msg}</span>}
        </div>
      )}
    </div>
  );
}

function Profile({ account, client, token, classes, onChange }: {
  account: Account; client: AccountClient; token: string | null; classes: Classes; onChange: (a: Account) => void;
}) {
  const c = account.customer;
  const [form, setForm] = useState({ first_name: c.first_name ?? "", last_name: c.last_name ?? "", phone: c.phone ?? "", marketing_opt_in: c.marketing_opt_in });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      if (client.live) onChange(await client.call<Account>("/account", { method: "PUT", token, body: form }));
      setMsg({ ok: true, text: "Saved." });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error && err.message && !err.message.startsWith("Store API") ? err.message : "Couldn’t save. Please try again." });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="kk-acc-card kk-acc-profile" onSubmit={save}>
      <div className="kk-row">
        <label className="field"><span>First name</span><input value={form.first_name} autoComplete="given-name" onChange={(e) => setForm({ ...form, first_name: e.target.value })} /></label>
        <label className="field"><span>Last name</span><input value={form.last_name} autoComplete="family-name" onChange={(e) => setForm({ ...form, last_name: e.target.value })} /></label>
      </div>
      <label className="field"><span>Phone (optional)</span><input type="tel" value={form.phone} autoComplete="tel" placeholder="+44 7700 900123" onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
      <label className="field"><span>Email</span><input value={c.email} disabled /></label>
      <label className="kk-check">
        <input type="checkbox" checked={form.marketing_opt_in} onChange={(e) => setForm({ ...form, marketing_opt_in: e.target.checked })} />
        <span>Send me offers and travel tips by email.</span>
      </label>
      {msg && <p className={msg.ok ? "kk-acc-ok" : "kk-acc-error"} role="status">{msg.text}</p>}
      <button className={classes.button} disabled={busy}>{busy ? "Saving…" : "Save"}</button>
    </form>
  );
}

/* ------------------------------------------------------------------ the token wallet */

const KIND: Record<WalletEntry["kind"], string> = {
  top_up: "Top-up", bonus: "Bonus", purchase: "Plan", refund: "Refund", reversal: "Payment refunded", adjustment: "Correction",
};

function WalletView({ wallet, account, client, token, classes, onChange }: {
  wallet: Wallet; account: Account; client: AccountClient; token: string | null; classes: Classes; onChange: (a: Account) => void;
}) {
  const info = wallet.token;
  const [pack, setPack] = useState<number | null>(() => info.packs[Math.min(1, info.packs.length - 1)]?.tokens ?? null);
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [entries, setEntries] = useState(wallet.entries);
  const [more, setMore] = useState(wallet.more);
  useEffect(() => { setEntries(wallet.entries); setMore(wallet.more); }, [wallet]);

  const amount = custom ? Number(custom) : null;
  const chosen = amount ? null : info.packs.find((p) => p.tokens === pack) ?? null;
  const price = chosen ? chosen.price : amount ? Math.round(amount * info.value * 100) / 100 : null;
  const buy = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (!chosen && !amount) return setError("Pick a pack or type how many to buy.");
    if (amount && info.custom && (amount < info.custom.min || amount > info.custom.max)) {
      return setError(`Top up between ${fmtTokens(info.custom.min)} and ${fmtTokens(info.custom.max, info.symbol)}.`);
    }
    setBusy(true);
    try {
      if (!client.live) {
        setError("This is a demo shop: nothing is charged.");
        return;
      }
      const backTo = new URL(window.location.href);
      backTo.hash = "";
      const t = await client.call<TopUp>("/account/wallet/top-ups", {
        method: "POST", token, body: { pack: chosen ? chosen.tokens : null, tokens: chosen ? null : amount, return_url: backTo.toString() },
      });
      if (t.checkout_url) window.location.assign(t.checkout_url);
    } catch (err) {
      const s = client.status(err);
      setError(err instanceof Error && err.message && !err.message.startsWith("Store API") ? err.message
        : s === 409 ? "Online payment isn't open right now." : s === 429 ? "Too many tries. Wait a minute and try again."
        : "The payment page couldn't be opened. Please try again.");
    } finally {
      setBusy(false);
    }
  };
  const older = async () => {
    const last = entries[entries.length - 1];
    if (!last || !client.live) return;
    const r = await client.call<Wallet>(`/account/wallet?before=${last.id}`, { token }).catch(() => null);
    if (r) { setEntries((xs) => [...xs, ...r.entries]); setMore(r.more); }
  };

  return (
    <div className="kk-acc-list">
      <div className="kk-acc-card kk-wal-head">
        <div className={`kk-wal-coin${info.icon === "image" && info.icon_url ? " is-img" : ""}`}><TokenIcon info={info} size={info.icon === "image" ? 62 : 30} /></div>
        <div>
          <p className="kk-acc-muted kk-acc-small">Your {info.name}</p>
          <p className="kk-wal-balance">{fmtTokens(wallet.balance, info.symbol)}</p>
          <p className="kk-acc-muted kk-acc-small">
            Worth {money(wallet.balance * info.value, info.currency)} · 1 {info.symbol} = {money(info.value, info.currency)}{info.pay ? " · use them to pay for plans, alone or with a card" : ""}
          </p>
          {(wallet.held ?? 0) > 0 && (
            <p className="kk-acc-muted kk-acc-small">
              {fmtTokens(wallet.held, info.symbol)} kept aside for a card payment in progress · {fmtTokens(wallet.available ?? 0, info.symbol)} free to spend
            </p>
          )}
          <p className="kk-acc-muted kk-acc-small">Bought {fmtTokens(wallet.topped_up, info.symbol)} · spent {fmtTokens(wallet.spent, info.symbol)} so far</p>
        </div>
        <button className={classes.ghost} onClick={() => window.location.assign("#/destinations")}>Browse plans</button>
      </div>
      {wallet.frozen && <p className="kk-acc-error">Your wallet is on hold, so it can't be topped up or used. Please contact {account.help.shop_name}.</p>}

      {!wallet.frozen && (info.packs.length > 0 || info.custom) && (
        <form className="kk-acc-card" onSubmit={buy}>
          <h3 className="kk-acc-sub kk-wal-title">Top up</h3>
          {info.packs.length > 0 && (
            <div className="kk-wal-packs" role="radiogroup" aria-label="Packs">
              {info.packs.map((p) => (
                <button key={p.tokens} type="button" role="radio" aria-checked={!custom && pack === p.tokens}
                  className={!custom && pack === p.tokens ? "on" : ""} onClick={() => { setPack(p.tokens); setCustom(""); }}>
                  {p.bonus > 0 && <span className="kk-wal-bonus">+{fmtTokens(p.bonus)} free</span>}
                  <strong>{fmtTokens(p.tokens)}</strong>
                  <span className="kk-acc-muted kk-acc-small">{info.symbol}</span>
                  <span className="kk-wal-price">{money(p.price, info.currency)}</span>
                </button>
              ))}
            </div>
          )}
          {info.custom && (
            <label className="field">
              <span>{info.packs.length ? "Or another amount" : "How many"} ({fmtTokens(info.custom.min)}–{fmtTokens(info.custom.max, info.symbol)})</span>
              <input inputMode="decimal" value={custom} placeholder={String(info.custom.min)} onChange={(e) => setCustom(e.target.value.replace(/[^\d.]/g, ""))} />
            </label>
          )}
          {error && <p className="kk-acc-error" role="alert">{error}</p>}
          <button className={classes.button} disabled={busy || price == null}>
            {busy ? "Opening secure payment…" : price != null ? `Pay ${money(price, info.currency)}` : "Top up"}
          </button>
        </form>
      )}

      <div className="kk-acc-card">
        <h3 className="kk-acc-sub kk-wal-title">History</h3>
        {entries.length === 0 ? <p className="kk-acc-muted">Nothing yet. Your top-ups and the plans you pay with {info.name} show here.</p> : (
          <ul className="kk-wal-history">
            {entries.map((e) => (
              <li key={e.id}>
                <div>
                  <strong>{e.description || KIND[e.kind]}</strong>
                  <div className="kk-acc-muted kk-acc-small">{KIND[e.kind]} · {day(e.created_at)}{e.reference ? ` · ${e.reference}` : ""}{e.mode === "test" ? " · test" : ""}
                    {e.receipt_url && client.live && <> · <a className="kk-acc-link" href={e.receipt_url} target="_blank" rel="noopener">Receipt</a></>}
                  </div>
                </div>
                <div className="kk-acc-right">
                  <strong className={e.tokens >= 0 ? "kk-wal-in" : ""}>{e.tokens > 0 ? "+" : ""}{fmtTokens(e.tokens, info.symbol)}</strong>
                  <span className="kk-acc-muted kk-acc-small">{fmtTokens(e.balance_after)} after</span>
                </div>
              </li>
            ))}
          </ul>
        )}
        {more && <button type="button" className="kk-acc-link kk-acc-small" onClick={() => void older()}>Show older</button>}
      </div>
    </div>
  );
}
